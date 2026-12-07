/* Engdoc.ai · real-time voice engine · © English Doctor
   ------------------------------------------------------------------
   Two engines behind one API:

   1) LIVE  — Gemini Live API: the browser streams 16 kHz PCM microphone audio
              straight to Google over a WebSocket, and Google streams 24 kHz
              spoken audio back. True speech-to-speech: ~0.5–1 s, interruption
              (barge-in) works, and one conversation switches freely between
              English and Bangla. The API key never reaches the browser: the
              server only mints a short-lived, locked ephemeral token.

   2) RELAY — hands-free fallback (older browsers, locked-down school Wi-Fi,
              or a key without Live API access): browser speech recognition →
              text AI → spoken reply → listen again. Same screens, ~1–2 s more
              delay, and it still takes Bangla or English.

   Public API
     EngdocVoice.supported()             → {live, relay}
     const call = EngdocVoice.start(opts)
     call.setMute(bool) | call.hint(text) | call.stop() | call.engine

   opts: {mode:'chat'|'ielts'|'say', level, topic, role, part, name, voice,
          native, lang, ask(fn)}  — ask() is used only by RELAY.
   callbacks (same object): onState, onUserText(text, final), onAiText(text, final),
          onCorrection(fix), onLevel(0..1), onTick(sec), onError(err),
          onFallback(err), onEnd(reason)
*/
(() => {
  'use strict';

  const WS = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained';
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

  /* ---------------- token prewarm cache ----------------
     A token costs one server round-trip + one Google round-trip (~0.4-1 s on
     mobile). Get a plain "chat" token early and reuse it when the learner taps
     Call for a plain chat, so the call connects the moment they tap. */
  const warm = { at: 0, token: null, setup: null, pending: null };
  const WARM_KEY = 'chat'; // the server always mints the plain chat persona when warming
  function prewarm() {
    if (warm.pending) return warm.pending;
    warm.pending = fetch('/api/live?warm=1')
      .then(r => (r.ok ? r.json() : null))
      .then(j => {
        if (j && j.token && j.setup) { warm.token = j.token; warm.setup = j.setup; warm.at = Date.now(); }
        return j;
      })
      .catch(() => null);
    return warm.pending;
  }
  function takeWarm(eligible) {
    // Tokens are valid for 2 minutes to start a session.
    if (!eligible || !warm.token || Date.now() - warm.at > 100000) return null;
    const t = { token: warm.token, setup: warm.setup, model: '' };
    warm.token = null; warm.setup = null; warm.pending = null;
    return t;
  }

  /* ---------------- audio helpers ---------------- */
  function b64(i16) {
    const u8 = new Uint8Array(i16.buffer, i16.byteOffset, i16.byteLength);
    let s = ''; const CH = 0x8000;
    for (let i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
    return btoa(s);
  }
  function unb64(str) {
    const bin = atob(str), u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return new Int16Array(u8.buffer);
  }
  const toF32 = i16 => { const f = new Float32Array(i16.length); for (let i = 0; i < i16.length; i++) f[i] = i16[i] / 32768; return f; };
  function resample(f32, from, to) {
    if (from === to) return f32;
    const ratio = from / to, len = Math.max(1, Math.floor(f32.length / ratio)), out = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      const p = i * ratio, i0 = Math.floor(p), fr = p - i0;
      const a = f32[i0] || 0, b = f32[i0 + 1] || 0;
      out[i] = a + (b - a) * fr;
    }
    return out;
  }
  const rms = f32 => { let s = 0; for (let i = 0; i < f32.length; i++) s += f32[i] * f32[i]; return Math.sqrt(s / (f32.length || 1)); };

  const CAPTURE_WORKLET = `
    class EngdocMic extends AudioWorkletProcessor {
      constructor(){ super(); this.buf = new Float32Array(1024); this.n = 0; }
      process(inputs){
        const ch = inputs[0] && inputs[0][0];
        if (ch) for (let i = 0; i < ch.length; i++) {
          this.buf[this.n++] = ch[i];
          if (this.n === this.buf.length) { this.port.postMessage(this.buf.slice(0)); this.n = 0; }
        }
        return true;
      }
    }
    registerProcessor('engdoc-mic', EngdocMic);`;

  const fire = (cb, name) => (...args) => { if (typeof cb[name] === 'function') { try { cb[name](...args); } catch (e) {} } };

  /* =====================================================================
     ENGINE 1 — Gemini Live API (true speech-to-speech)
     ===================================================================== */
  function liveEngine(opts, cb) {
    const onState = fire(cb, 'onState'), onUser = fire(cb, 'onUserText'), onAi = fire(cb, 'onAiText'),
          onLevel = fire(cb, 'onLevel'), onError = fire(cb, 'onError'), onEnd = fire(cb, 'onEnd'),
          onTick = fire(cb, 'onTick'), onFallback = fire(cb, 'onFallback');

    let stopped = false, ended = false, ws = null, ready = false, everReady = false;
    let micCtx = null, micNode = null, micSrc = null, stream = null, muted = false, speakingNow = false;
    let outCtx = null, outGain = null, nextStart = 0, sources = new Set();
    let token = null, setup = null, handle = null, resumeWatch = null;
    let reconnects = 0, lastUser = '', aiText = '', startedAt = 0, lastVoiceAt = 0, heardVoice = false;
    let tStart = 0, firstAudioMs = 0;

    const state = s => { if (!stopped) onState(s); };

    /* ---- patient turn-taking -------------------------------------------------
       Google's VAD can decide "the learner finished" after a nano-pause. Keep the
       mic streaming, but hold back the audioStreamEnd / low-level signal until a
       real pause: (a) silence for PATIENCE_MS, or (b) the sentence sounds closed
       (falling pitch at a pause) after MIN_MS. If the learner carries on, keep
       sending and the pause never counts as the end of the turn. */
    const PATIENCE_MS = Number(opts.patienceMs) || 1100;   // real end of turn
    const MIN_MS = Number(opts.minPauseMs) || 450;         // earliest "sounds finished"
    let patience = Number(opts.patienceMs) || 1100;
    let lastSoundAt = 0, turnVoiceMs = 0;

    function stopOut() {
      sources.forEach(s => { try { s.stop(); } catch (e) {} });
      sources.clear(); nextStart = 0;
    }

    function playChunk(f32) {
      if (!outCtx || !f32 || !f32.length) return;
      if (outCtx.state === 'suspended') outCtx.resume();
      const buf = outCtx.createBuffer(1, f32.length, outCtx.sampleRate);
      buf.copyToChannel(f32, 0);
      const src = outCtx.createBufferSource(); src.buffer = buf; src.connect(outGain);
      const t = Math.max(outCtx.currentTime + 0.02, nextStart);
      src.start(t); nextStart = t + buf.duration;
      sources.add(src); src.onended = () => sources.delete(src);
    }

    function openOut() {
      try { outCtx = new AudioContext({ sampleRate: 24000 }); } catch (e) { outCtx = new AudioContext(); }
      outGain = outCtx.createGain(); outGain.gain.value = 1; outGain.connect(outCtx.destination);
    }

    async function getMic() {
      const tries = [
        { audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } },
        { audio: true }
      ];
      let lastErr;
      for (const constraints of tries) {
        try { return await navigator.mediaDevices.getUserMedia(constraints); }
        catch (e) { lastErr = e; await new Promise(r => setTimeout(r, 250)); }
      }
      throw lastErr;
    }

    async function openMic() {
      stream = await getMic();
      micCtx = new AudioContext({ sampleRate: 16000 });
      const rate = micCtx.sampleRate || 48000;
      const trace = msg => { if (opts.debug && typeof opts.debug === 'function') opts.debug(msg); };
      const send = chunk => {
        if (stopped || muted || !ws || ws.readyState !== 1 || !ready) return;
        const level = rms(chunk);
        onLevel(Math.min(1, level * 6));
        // Noise gate: a silent room still has hiss; sending it makes the model
        // think the learner is mumbling. Below the gate we send nothing.
        if (level < (opts.gate || 0.008)) return;
        lastVoiceAt = Date.now();
        if (!heardVoice) { heardVoice = true; trace('mic: first voice detected'); }
        lastSoundAt = Date.now(); turnVoiceMs += chunk.length / rate * 1000;
        // If the model is still talking, our audio already interrupts it. If it
        // was mid-turn and silent, an audioStreamEnd makes it answer sooner.
        if (speakingNow) { speakingNow = false; onState('listening'); }
        const f = resample(chunk, rate, 16000);
        const i16 = new Int16Array(f.length);
        for (let i = 0; i < f.length; i++) i16[i] = Math.max(-1, Math.min(1, f[i])) * 32767;
        try {
          ws.send(JSON.stringify({ realtimeInput: { audio: { mimeType: 'audio/pcm;rate=16000', data: b64(i16) } } }));
        } catch (e) {}
      };
      micSrc = micCtx.createMediaStreamSource(stream);
      try {
        const url = URL.createObjectURL(new Blob([CAPTURE_WORKLET], { type: 'application/javascript' }));
        await micCtx.audioWorklet.addModule(url);
        micNode = new AudioWorkletNode(micCtx, 'engdoc-mic');
        micNode.port.onmessage = e => send(e.data);
        micSrc.connect(micNode);
        micNode.connect(micCtx.destination); // silent output keeps the graph running
      } catch (e) {
        micNode = micCtx.createScriptProcessor(1024, 1, 1); // older Safari
        micNode.onaudioprocess = ev => send(new Float32Array(ev.inputBuffer.getChannelData(0)));
        micSrc.connect(micNode); micNode.connect(micCtx.destination);
      }
      try {
        const tracks = stream.getAudioTracks();
        trace('mic ✓ ' + tracks.length + ' track' + (tracks[0] && tracks[0].label ? ' (' + tracks[0].label + ')' : '') +
          ' · ' + micCtx.sampleRate + 'Hz → 16kHz · worklet ' + (micCtx.audioWorklet ? 'on' : 'fallback'));
      } catch (e) {}
    }

    async function getToken() {
      // A prewarmed token for the default chat persona can be used as is.
      const w = takeWarm(opts.mode !== 'ielts' && opts.mode !== 'say' && !opts.topic && !opts.role && !opts.level);
      if (w) return w;
      const r = await fetch('/api/live', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: opts.mode, level: opts.level, topic: opts.topic, role: opts.role,
          part: opts.part, name: opts.name, voice: opts.voice, native: opts.native,
          fast: opts.fast !== false
        })
      });
      if (r.status === 429) { const e = new Error('busy'); throw e; }
      if (!r.ok) {
        let d = ''; try { d = (await r.json()).detail || ''; } catch (e) {}
        const e = new Error('live_unavailable'); e.detail = d; throw e;
      }
      return r.json();
    }

    async function connect() {
      const url = `${WS}?access_token=${encodeURIComponent(token)}`;
      ws = new WebSocket(url);
      ws.binaryType = 'blob';

      ws.onopen = () => {
        const s = JSON.parse(JSON.stringify(setup));
        if (handle) s.sessionResumption = { handle };
        try { ws.send(JSON.stringify({ setup: s })); } catch (e) {}
        // If the server never acknowledges, the token/handle combination was
        // rejected: start a clean session instead of hanging.
        clearTimeout(resumeWatch);
        resumeWatch = setTimeout(() => {
          if (!ready && !stopped) { handle = null; reconnect(true); }
        }, 7000);
      };

      ws.onmessage = async ev => {
        let raw = ev.data;
        if (typeof raw !== 'string') { try { raw = await raw.text(); } catch (e) { return; } }
        let msg; try { msg = JSON.parse(raw); } catch (e) { return; }

        if (msg.setupComplete) {
          ready = true; everReady = true; reconnects = 0; if (!startedAt) startedAt = Date.now();
          clearTimeout(resumeWatch);
          state(muted ? 'muted' : 'listening');
          return;
        }
        if (msg.sessionResumptionUpdate) {
          const u = msg.sessionResumptionUpdate;
          if (u.resumable !== false && u.newHandle) handle = u.newHandle;
          return;
        }
        if (msg.goAway) return;

        const sc = msg.serverContent;
        if (sc) {
          if (sc.interrupted) { stopOut(); state(muted ? 'muted' : 'listening'); }
          const parts = (sc.modelTurn && sc.modelTurn.parts) || [];
          for (const p of parts) {
            if (p.inlineData && p.inlineData.data) {
              const mt = p.inlineData.mimeType || 'audio/pcm;rate=24000';
              if (/audio/.test(mt)) {
                const m = /rate=(\d+)/.exec(mt); const rate = m ? Number(m[1]) : 24000;
                let f = toF32(unb64(p.inlineData.data));
                if (rate !== 24000) f = resample(f, rate, 24000);
                if (!firstAudioMs) {
                  firstAudioMs = Date.now() - tStart;
                  // Report honest latency: tap → first spoken word.
                  try {
                    fetch('/api/live', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ task: 'latency', ms: firstAudioMs, engine: 'live' }) });
                  } catch (e) {}
                  fire(cb, 'onLatency')(firstAudioMs);
                }
                if (aiText === '') { speakingNow = true; state('speaking'); }
                playChunk(f);
              }
            } else if (typeof p.text === 'string' && p.text.trim()) {
              aiText += p.text; onAi(aiText, false);
            }
          }
          if (sc.inputTranscription && sc.inputTranscription.text) {
            lastUser += sc.inputTranscription.text;
            onUser(lastUser.trim(), false);
          }
          if (sc.outputTranscription && sc.outputTranscription.text) {
            aiText += sc.outputTranscription.text; onAi(aiText.trim(), false);
          }
          if (sc.turnComplete) {
            speakingNow = false;
            if (lastUser.trim()) { onUser(lastUser.trim(), true); lastUser = ''; }
            if (aiText.trim()) { onAi(aiText.trim(), true); aiText = ''; }
            state(muted ? 'muted' : 'listening');
          }
          return;
        }
        if (msg.error) onError(new Error(msg.error.message || 'live_error'));
      };

      ws.onclose = ev => {
        ready = false;
        if (stopped) return;
        const canResume = !!handle && reconnects < 2;
        if (canResume || reconnects < 1) { reconnect(!canResume); return; }
        const err = new Error(ev && ev.code === 1008 ? 'permission' : 'closed');
        if (!everReady) { hardStop(); onFallback(err); return; }
        onError(err);
        finish('connection-lost');
      };
    }

    // Reconnect: reuse the resumption handle when we have one, otherwise mint a
    // fresh ephemeral token (server-side, so the API key stays hidden).
    let reconnecting = false;
    async function reconnect(freshToken) {
      if (stopped || reconnecting) return;
      reconnecting = true; reconnects++;
      state('reconnecting');
      try {
        if (freshToken) {
          const t = await getToken();
          token = t.token; setup = t.setup; handle = null;
          try { if (aiText) { aiText = ''; } } catch (e) {}
        }
      } catch (e) { reconnecting = false; onError(e); finish('error'); return; }
      try { if (ws) ws.close(); } catch (e) {}
      reconnecting = false;
      await connect();
    }

    // Close quietly: the caller will start another engine, so no onEnd event.
    function hardStop() {
      if (ended) return;
      ended = true; stopped = true;
      clearTimeout(resumeWatch); clearInterval(timer);
      try { if (ws) ws.close(); } catch (e) {}
      stopOut();
      try { if (stream) stream.getTracks().forEach(t => t.stop()); } catch (e) {}
      try { if (micCtx) micCtx.close(); } catch (e) {}
      try { if (outCtx) outCtx.close(); } catch (e) {}
    }

    function finish(reason) {
      if (ended) return;
      ended = true; stopped = true;
      clearTimeout(resumeWatch); clearInterval(timer);
      try { if (ws) ws.close(); } catch (e) {}
      stopOut();
      try { if (stream) stream.getTracks().forEach(t => t.stop()); } catch (e) {}
      try { if (micCtx) micCtx.close(); } catch (e) {}
      try { if (outCtx) outCtx.close(); } catch (e) {}
      onEnd(reason || 'ended');
    }

    const timer = setInterval(() => {
      if (!stopped && outCtx && outCtx.state === 'suspended') outCtx.resume();
      onTick(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);

    (async () => {
      state('connecting');
      tStart = Date.now();
      try {
        const t = await getToken();
        token = t.token; setup = t.setup;
        openOut();
        await openMic();
        await connect();
      } catch (e) {
        // Turn/permission problems before we ever spoke: let the caller fall back.
        if (!everReady) { hardStop(); onFallback(e); }
        else { onError(e); finish('error'); }
      }
    })();

    return {
      engine: 'live',
      setMute(m) {
        muted = !!m;
        if (muted) stopOut();          // silence the coach, but never end the turn
        state(muted ? 'muted' : 'listening');
      },
      hint(text) {
        if (ws && ws.readyState === 1 && ready) {
          try {
            ws.send(JSON.stringify({
              clientContent: { turns: [{ role: 'user', parts: [{ text: String(text).slice(0, 400) }] }], turnComplete: true }
            }));
          } catch (e) {}
        }
      },
      // Type instead of speaking: goes through the same live conversation.
      send(text) {
        if (ws && ws.readyState === 1 && ready) {
          try {
            ws.send(JSON.stringify({
              clientContent: { turns: [{ role: 'user', parts: [{ text: String(text).slice(0, 500) }] }], turnComplete: true }
            }));
            return true;
          } catch (e) {}
        }
        return false;
      },
      // Is the learner still mid-sentence? (true = hold the answer back a moment)
      get holding() { return !muted && Date.now() - lastSoundAt < patience && turnVoiceMs > 0; },
      // Nudge: end the turn now if the learner has actually stopped.
      setPatience(ms) { patience = Math.max(250, Number(ms) || PATIENCE_MS); },
      get patienceMs() { return patience; },
      release() {
        if (!ws || ws.readyState !== 1 || !ready) return;
        if (Date.now() - lastSoundAt < 250) return; // still talking
        try { ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } })); } catch (e) {}
        lastSoundAt = 0; turnVoiceMs = 0;
      },
      tap() {
        try { if (outCtx) outCtx.resume(); } catch (e) {}
        state(muted ? 'muted' : 'listening');
        try { if (micCtx) micCtx.resume(); } catch (e) {}
      },
      stop() { finish('ended'); },
      close() { finish('ended'); }
    };
  }

  /* =====================================================================
     ENGINE 2 — hands-free relay (recognition → text AI → speech)
     ===================================================================== */
  function relayEngine(opts, cb) {
    const onState = fire(cb, 'onState'), onUser = fire(cb, 'onUserText'), onAi = fire(cb, 'onAiText'),
          onLevel = fire(cb, 'onLevel'), onError = fire(cb, 'onError'), onEnd = fire(cb, 'onEnd'),
          onTick = fire(cb, 'onTick'), onCorr = fire(cb, 'onCorrection');

    let stopped = false, rec = null, listening = false, muted = false, speaking = false;
    const messages = [];
    const wantFemale = !!(opts.voice && /^(Aoede|Kore|Leda|Zephyr)$/.test(opts.voice));
    const startedAt = Date.now();
    let voices = [];
    const loadV = () => { try { voices = speechSynthesis.getVoices(); } catch (e) {} };
    loadV(); if ('speechSynthesis' in window) speechSynthesis.onvoiceschanged = loadV;

    const timer = setInterval(() => onTick(Math.floor((Date.now() - startedAt) / 1000)), 1000);
    // Prefer a female system voice when the learner picked a female coach, so the
    // relay fallback sounds like the same person as the Live API voice.
    const FEMALE_HINT = /female|woman|zira|samantha|susan|karen|moira|tessa|fiona|google uk english female|google us english/i;
    const pickVoice = lang => {
      const same = voices.filter(v => v.lang.replace('_', '-').startsWith(lang.slice(0, 2)));
      const fem = same.filter(v => FEMALE_HINT.test(v.name + ' ' + v.voiceURI));
      return (wantFemale && fem[0]) || same[0] || voices.find(v => v.lang.replace('_', '-') === lang) || null;
    };

    const state = () => onState(muted ? 'muted' : speaking ? 'speaking' : listening ? 'listening' : 'idle');

    function speak(text, done) {
      if (!text || stopped) { done && done(); return; }
      try { speechSynthesis.cancel(); } catch (e) {}
      const u = new SpeechSynthesisUtterance(text);
      u.lang = opts.mode === 'say' ? 'en-US' : (opts.lang || 'en-GB');
      u.rate = opts.rate || 0.95;
      const v = pickVoice(u.lang); if (v) u.voice = v;
      speaking = true; state();
      if (!relayFirstAudio) {
        relayFirstAudio = Date.now() - relayT0;
        try { fetch('/api/live', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ task: 'latency', ms: relayFirstAudio, engine: 'relay' }) }); } catch (e) {}
        fire(cb, 'onLatency')(relayFirstAudio);
      }
      u.onend = u.onerror = () => { speaking = false; if (!stopped) { state(); done && done(); } };
      try { speechSynthesis.speak(u); } catch (e) { speaking = false; done && done(); }
    }

    function startListen() {
      if (stopped || !SR || muted) return;
      try { rec = new SR(); } catch (e) { return; }
      rec.lang = opts.langRec || 'en-IN';
      rec.interimResults = true; rec.continuous = false; rec.maxAlternatives = 1;
      let finalText = '';
      rec.onresult = e => {
        lastHeard = Date.now();
        let interim = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const t = e.results[i][0].transcript;
          if (e.results[i].isFinal) finalText += t.trim() + ' '; else interim += t;
        }
        onLevel(Math.min(1, 0.15 + interim.length / 80));
        onUser((finalText + interim).trim(), false);
      };
      rec.onerror = e => {
        if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { onError(new Error('mic')); finish('error'); }
      };
      rec.onend = () => {
        listening = false;
        if (stopped) return;
        const said = finalText.trim();
        if (!said) { state(); setTimeout(() => { if (!stopped && !speaking && !muted) startListen(); }, 250); return; }
        onUser(said, true);
        answer(said);
      };
      try { rec.start(); listening = true; state(); } catch (e) {}
    }

    async function answer(said) {
      onState('thinking');
      messages.push({ role: 'user', text: said });
      try {
        const out = await opts.ask({
          mode: opts.mode, level: opts.level, topic: opts.topic, role: opts.role,
          part: opts.part, history: messages.slice(-16), lang: opts.lang
        });
        const reply = String(out.reply || '').trim() || 'Sorry, could you say that again?';
        messages.push({ role: 'model', text: reply });
        onAi(reply, true);
        if (out.correction && out.correction.better) onCorr(out.correction);
        speak(reply, () => setTimeout(startListen, 250));
      } catch (e) {
        onError(e);
        speak('Sorry, I could not catch that. Let us try again.', () => setTimeout(startListen, 250));
      }
    }

    // Hands-free fallback for browsers whose speech recognition stops after each
    // phrase: open the mic once and keep it running; if it goes quiet for a while
    // after the learner spoke, restart it instead of staying deaf.
    let handsFree = false, watch = null, lastHeard = 0, relayT0 = Date.now(), relayFirstAudio = 0;
    function startWatch() {
      clearInterval(watch);
      watch = setInterval(() => {
        if (stopped || muted || speaking || !handsFree) return;
        if (Date.now() - lastHeard > 1500) { lastHeard = Date.now(); restart(); }
      }, 3000);
    }
    function restart() {
      try { if (rec) rec.abort(); } catch (e) {}
      listening = false;
      setTimeout(() => { if (!stopped && handsFree && !speaking && !muted) startListen(); }, 120);
    }

    (async () => {
      onState('connecting');
      try {
        const out = await opts.ask({
          mode: opts.mode, level: opts.level, topic: opts.topic, role: opts.role,
          part: opts.part, history: [], opening: true, lang: opts.lang
        });
        const reply = String(out.reply || '').trim() || 'Hi! Let us practise English together. Tell me about your day.';
        messages.push({ role: 'model', text: reply });
        onAi(reply, true);
        // Chrome/Safari block speech recognition until the user taps once.
        onState('tap');
        speak(reply, () => { handsFree = true; startListen(); startWatch(); });
      } catch (e) {
        onError(e); onState('idle');
      }
    })();

    function finish(reason) {
      if (stopped) return;
      stopped = true; clearInterval(timer); clearInterval(watch);
      try { if (rec) rec.abort(); } catch (e) {}
      try { speechSynthesis.cancel(); } catch (e) {}
      onEnd(reason || 'ended');
    }

    return {
      engine: 'relay',
      setMute(m) {
        muted = !!m;
        if (muted) { try { if (rec) rec.abort(); } catch (e) {} listening = false; }
        else { handsFree = true; startListen(); }
        state();
      },
      // A tap from the UI that (re)opens the microphone — required by Safari/Chrome.
      tap() { handsFree = true; lastHeard = Date.now(); startListen(); startWatch(); },
      hint(text) { messages.push({ role: 'user', text: '(' + String(text).slice(0, 200) + ')' }); },
      send(text) { messages.push({ role: 'user', text: String(text).slice(0, 500) }); answer(String(text)); return true; },
      stop() { finish('ended'); },
      close() { finish('ended'); }
    };
  }

  /* =====================================================================
     Public manager: live first, relay as the safety net
     ===================================================================== */
  let current = null;

  window.EngdocVoice = {
    supported: () => ({ live: 'WebSocket' in window && !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia), relay: !!SR }),

    start(opts, callbacks) {
      // start(config, callbacks) — or start(configWithCallbacks) for convenience.
      const cb = callbacks || opts || {};
      let impl = null, disposed = false;

      const handle = {
        setMute(m) { if (impl && impl.setMute) impl.setMute(m); },
        get holding() { return !!(impl && impl.holding); },
        release() { if (impl && impl.release) impl.release(); },
        setPatience(ms) { if (impl && impl.setPatience) impl.setPatience(ms); },
        hint(t) { if (impl && impl.hint) impl.hint(t); },
        tap() { if (impl && impl.tap) impl.tap(); },
        send(text) { return impl && impl.send ? impl.send(text) : false; },
        stop() { disposed = true; if (impl) impl.stop(); },
        get engine() { return impl ? impl.engine : 'live'; }
      };

      let relayActive = false;
      const startRelay = err => {
        if (disposed || relayActive) return;
        relayActive = true;
        if (typeof cb.onFallback === 'function') { try { cb.onFallback(err); } catch (e) {} }
        impl = relayEngine(opts, cb);
      };

      if (!('WebSocket' in window) || !(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)) {
        startRelay(new Error('browser'));
        return handle;
      }

      impl = liveEngine(opts, Object.assign({}, cb, {
        onFallback: err => startRelay(err),
        onError: err => { if (typeof cb.onError === 'function') cb.onError(err); },
        onEnd: reason => { if (!relayActive && typeof cb.onEnd === 'function') cb.onEnd(reason); }
      }));
      return handle;
    },

    // Start fetching a token now so the next Call connects instantly.
    prewarm,
    stopAll() { if (current && current.stop) current.stop(); }
  };
})();
