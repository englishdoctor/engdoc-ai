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
    let micCtx = null, micNode = null, micSrc = null, stream = null, muted = false;
    let outCtx = null, outGain = null, nextStart = 0, sources = new Set();
    let token = null, setup = null, handle = null, resumeWatch = null;
    let reconnects = 0, lastUser = '', aiText = '', startedAt = 0;

    const state = s => { if (!stopped) onState(s); };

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

    async function openMic() {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      });
      micCtx = new AudioContext({ sampleRate: 16000 });
      const rate = micCtx.sampleRate || 48000;
      const send = chunk => {
        if (stopped || muted || !ws || ws.readyState !== 1 || !ready) return;
        onLevel(Math.min(1, rms(chunk) * 6));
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
    }

    async function getToken() {
      const r = await fetch('/api/live', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: opts.mode, level: opts.level, topic: opts.topic, role: opts.role,
          part: opts.part, name: opts.name, voice: opts.voice, native: opts.native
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
          ready = true; everReady = true; reconnects = 0;
          clearTimeout(resumeWatch);
          if (!startedAt) startedAt = Date.now();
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
                if (aiText === '') state('speaking');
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
        if (muted) {
          stopOut();
          if (ws && ws.readyState === 1 && ready) {
            try { ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } })); } catch (e) {}
          }
        }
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
    const startedAt = Date.now();
    let voices = [];
    const loadV = () => { try { voices = speechSynthesis.getVoices(); } catch (e) {} };
    loadV(); if ('speechSynthesis' in window) speechSynthesis.onvoiceschanged = loadV;

    const timer = setInterval(() => onTick(Math.floor((Date.now() - startedAt) / 1000)), 1000);
    const pickVoice = lang => voices.find(v => v.lang.replace('_', '-') === lang)
      || voices.find(v => v.lang.replace('_', '-').startsWith(lang.slice(0, 2))) || null;

    const state = () => onState(muted ? 'muted' : speaking ? 'speaking' : listening ? 'listening' : 'idle');

    function speak(text, done) {
      if (!text || stopped) { done && done(); return; }
      try { speechSynthesis.cancel(); } catch (e) {}
      const u = new SpeechSynthesisUtterance(text);
      u.lang = opts.mode === 'say' ? 'en-US' : (opts.lang || 'en-GB');
      u.rate = opts.rate || 0.95;
      const v = pickVoice(u.lang); if (v) u.voice = v;
      speaking = true; state();
      u.onend = u.onerror = () => { speaking = false; if (!stopped) { state(); done && done(); } };
      try { speechSynthesis.speak(u); } catch (e) { speaking = false; done && done(); }
    }

    function startListen() {
      if (stopped || !SR || muted) return;
      try { rec = new SR(); } catch (e) { return; }
      rec.lang = opts.langRec || 'en-US';
      rec.interimResults = true; rec.continuous = false; rec.maxAlternatives = 1;
      let finalText = '';
      rec.onresult = e => {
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
        if (!said) { state(); setTimeout(startListen, 350); return; }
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
        speak(reply, () => setTimeout(startListen, 300));
      } catch (e) {
        // No AI available (missing key, quota, network): keep the call screen up
        // so the learner can read the explanation instead of being kicked out.
        onError(e); onState('idle');
      }
    })();

    function finish(reason) {
      if (stopped) return;
      stopped = true; clearInterval(timer);
      try { if (rec) rec.abort(); } catch (e) {}
      try { speechSynthesis.cancel(); } catch (e) {}
      onEnd(reason || 'ended');
    }

    return {
      engine: 'relay',
      setMute(m) {
        muted = !!m;
        if (muted) { try { if (rec) rec.abort(); } catch (e) {} listening = false; }
        else startListen();
        state();
      },
      hint(text) { messages.push({ role: 'user', text: '(' + String(text).slice(0, 200) + ')' }); },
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
        hint(t) { if (impl && impl.hint) impl.hint(t); },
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

    stopAll() { if (current && current.stop) current.stop(); }
  };
})();
