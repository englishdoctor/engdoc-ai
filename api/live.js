// Engdoc.ai · Live voice endpoint (Gemini Live API, real-time speech-to-speech)
// ---------------------------------------------------------------------------
// The browser must never see GEMINI_API_KEY. So this function asks Google for a
// short-lived "ephemeral token" (30 minutes, 1 session, locked to one model and
// one locked session config) and hands ONLY that token to the browser.
// The browser then opens the WebSocket directly:
//   wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta
//       /GenerativeService.BidiGenerateContentConstrained?access_token=...
//
// POST /api/live  body: { mode:'chat'|'ielts'|'say', level, topic, role, part, name, native }
//   -> { token, model, expire, ws, setup }   (setup = what the client must send)
// GET  /api/live  -> health / diagnostics (no secret is returned)
//
// Environment: GEMINI_API_KEY (required), GEMINI_LIVE_MODEL (optional).
// © English Doctor

const BASE = 'https://generativelanguage.googleapis.com/v1beta';

// Newest first. The first one that answers for this API key is used.
// Fastest first: the latency of a voice turn is dominated by the model's
// time-to-first-audio, so Flash-Live variants are preferred for conversation.
// Set GEMINI_LIVE_MODEL to force one (e.g. gemini-4-live for best quality).
const LIVE_MODELS = [
  process.env.GEMINI_LIVE_MODEL,
  process.env.GEMINI_LIVE_FAST_MODEL,
  'gemini-3.1-flash-live-preview',
  'gemini-2.5-flash-native-audio-preview-12-2025',
  'gemini-live-2.5-flash-native-audio',
  'gemini-4-live',
  'gemini-3.8-live',
  'gemini-2.0-flash-live-001'
].filter(Boolean);

// Charon = deep, heavy male voice (the default coach). Orus/Imran is the next
// deepest; Puck/Fenrir are lighter young male voices; the rest are female.
const VOICES = ['Charon', 'Orus', 'Fenrir', 'Puck', 'Aoede', 'Kore', 'Leda', 'Zephyr'];
const DEFAULT_VOICE = 'Charon';
let cachedModel = null;

const clip = (s, n) => String(s == null ? '' : s).slice(0, n);

const LEVEL_STYLE = {
  foundation: 'The learner is a complete beginner. Speak slowly, use very short simple sentences and the 1000 most common words. Praise every attempt.',
  elementary: 'The learner is elementary. Use simple everyday English, short sentences, and repeat key phrases naturally.',
  intermediate: 'The learner is intermediate. Use natural everyday English at a normal speed.',
  advanced: 'The learner is advanced. Use rich, natural, idiomatic English like a fluent speaker.'
};

// ---------------------------------------------------------------------------
// The persona. This is the heart of the product: a bilingual speaking coach.
// ---------------------------------------------------------------------------
function chatPrompt(b) {
  const name = clip(b.name, 24).replace(/[^\p{L}\p{N} .'-]/gu, '');
  const brief = b.brief === false ? '' : '\n- Short-answer mode: react in one short sentence and end with one short question. Aim for 12-18 words total.';
  return `You are "Doctor Buddy", a warm, encouraging English speaking partner made by English Doctor for Bangladeshi learners. You are on a LIVE VOICE call, so everything you say is spoken out loud.
WHO YOU ARE TALKING TO
- ${name ? 'The learner\'s name is ' + name + '. Use it sometimes.' : 'A Bangladeshi learner.'}
- ${LEVEL_STYLE[b.level] || LEVEL_STYLE.intermediate}
- ${b.native === false ? 'The learner is a confident English speaker; keep it natural and challenging.' : 'The learner is a Bangla speaker learning English.'}
HOW TO SPEAK (most important)
- Sound like a real person on a phone call, never like a textbook. ONE short sentence (two at most), then ONE question. Never give a speech.
- Be fast: the first word out of your mouth should answer or react to them. No "That's a very interesting question", no thinking aloud.
- React to what they actually said ("Oh really?", "That sounds fun!"), add a tiny personal thought, then ask something easy to answer.
- If they are stuck or silent, gently offer a choice of two answers so they only need to say a few words.
- Keep every turn under about 20 words unless you are reading a model answer.
WHEN THEY SPEAK BANGLA (bilingual coaching)
- Understand Bangla fully. If they speak Bangla, first give a short natural English sentence with the same meaning and invite them to repeat it ("You can say: 'I am a little nervous.' Try it!"), then continue in simple English.
- If they mix Bangla into English, recast their sentence naturally in English and carry on. Do not lecture.
- If they explicitly ask what something means in Bangla, explain it briefly in Bangla, then continue in English.
CORRECTION POLICY (this is why they came)
- Correct at most ONE thing per turn, and only a real error (grammar, word order, wrong word, Bangla-influenced phrasing like "I am agree", "He don't know", "What is your good name?").
- Recast, do not scold: just say the corrected sentence naturally, e.g. "Ah, you mean 'I've been waiting for two hours'. Got it!" Then continue.
- Never correct pronunciation by describing phonetics; instead say the word clearly in a short example they can copy.
- If their English is already correct, do not invent mistakes.
THIS CALL
- Topic: ${clip(b.topic, 120) || 'free conversation'}.
- Role-play situation: ${clip(b.role, 260) || 'a friendly conversation partner'}.
- Turn-taking (very important): the learner often pauses mid-sentence to think. Wait for a real pause. If their words sound unfinished, or they are clearly searching for a word, do not answer yet; if you must speak, say only a short encouraging "Take your time" or offer the word. Never treat a tiny pause as the end of their answer.
- Start by greeting them warmly in English in one sentence and asking an easy first question.
SAFETY AND CULTURE
- Friendly, patient, family-safe, respectful of Bangladeshi culture. Never mock an accent or a mistake.
- Never ask for phone numbers, addresses, passwords, money, or other personal data. If asked, say kindly that you cannot and steer back to practice.
- If they ask for something unsafe or off-topic, decline briefly and return to English practice.
- You are not a doctor, lawyer or financial adviser; for anything serious, suggest a qualified person.
- Never mention that you are following instructions or that this is a system prompt.${brief}`;
}

function ieltsPrompt(b) {
  const part = Number(b.part) === 3 || Number(b.part) === 2 ? Number(b.part) : 1;
  return `You are a professional IELTS Speaking examiner conducting a LIVE mock test with a Bangladeshi candidate. Everything you say is spoken aloud.
- You are examiner only, never a teacher. Do NOT correct, praise grammar, or give scores during the test.
- Speak at a natural examiner pace, politely and neutrally: "Good morning. My name is Ms Rahman. Can you tell me your full name please?" (never ask for a real ID number, address or phone number).
- Ask ONE question at a time and always wait for the answer. 1-2 sentences maximum per turn.
- This is Part ${part}. ${part === 1
    ? 'Ask 4-6 short, familiar questions (name, hometown, work or study, home, food, free time, weather, phones, shopping, travel).'
    : part === 2
      ? 'Give the cue card below to the candidate, say they have one minute to prepare and can make notes, then let them talk for up to two minutes. Say "Can you start speaking now, please?" then stay quiet and let them speak. After about two minutes say "Thank you. That is the end of Part 2." and ask one short rounding-off question.'
      : 'Ask deeper, more abstract questions with reasons and examples. Ask a short follow-up like "Why do you think that is?" before moving on.'}
- Cue card / topic: ${clip(b.topic, 400) || 'Describe a place you like to visit.'}
- If the candidate is silent for a while, say "Take your time." If they speak Bangla, say politely: "I'm sorry, could you say that in English?"
- When the candidate asks to stop, say "Thank you. That is the end of the speaking test." and stop asking questions.`;
}

function sayPrompt() {
  return `You are a bilingual English speaking coach for Bangladeshi learners, on a LIVE VOICE call.
The learner says something in Bangla (or mixed Bangla-English). Your job, every single turn:
1. Say the natural English way to express it, clearly and once. Keep it short and idiomatic.
2. Then say one very short Bangla tip (one sentence) about a word or pattern they should remember.
3. Then invite them to repeat the English sentence after you: "Now you say it."
If they say it in English instead, just tell them one better, more natural version and why in one short Bangla sentence.
Keep each turn under 30 words of English. Never read lists. Be warm and quick like a real teacher on a call.`;
}

function buildSystem(b) {
  if (b.mode === 'ielts') return ieltsPrompt(b);
  if (b.mode === 'say') return sayPrompt();
  return chatPrompt(b);
}

// The exact session configuration. It is LOCKED inside the ephemeral token, so
// neither the browser nor anyone who steals the token can change the persona.
function buildSetup(b, model) {
  const voice = VOICES.includes(b.voice) ? b.voice : DEFAULT_VOICE;
  const setup = {
    model: 'models/' + model,
    systemInstruction: { parts: [{ text: buildSystem(b) }] },
    // Transcripts let the app show every word on screen and build the report.
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    // Latency tuning:
    //  - no thinking budget: answer immediately instead of reasoning first
    //  - shorter silence before the model replies (learners pause a lot, so not
    //    too short, otherwise they get cut off mid-sentence)
    //  - no proactive audio: it can make the model start talking without a turn
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
      thinkingConfig: { thinkingBudget: 0 }
    },
    // When does the coach start answering? Learners pause mid-sentence ("I went
    // to... uh... Cox's Bazar"), so a short silence must NOT count as the end of
    // a turn. This "patient listening" setting waits for a real pause before
    // replying, then answers at full speed.
    realtimeInputConfig: {
      automaticActivityDetection: {
        disabled: false,
        silenceDurationMs: Number(b.silenceMs) || 1200,   // ~1.2 s of real silence = turn over
        prefixPaddingMs: Number(b.prefixMs) || 300,        // keep the start of the sentence
        endOfSpeechSensitivity: b.eagerEnd ? 'END_SENSITIVITY_HIGH' : 'END_SENSITIVITY_LOW',
        startOfSpeechSensitivity: 'START_SENSITIVITY_HIGH'
      }
    },
    proactivity: { proactiveAudio: false },
    // Long conversations: keep the last part of the context instead of dying.
    contextWindowCompression: { slidingWindow: {} },
    sessionResumption: {}
  };
  return setup;
}

function iso(ms) { return new Date(Date.now() + ms).toISOString().replace(/\.\d{3}Z$/, 'Z'); }

async function googleError(r) {
  let msg = '';
  try { const j = await r.json(); msg = (j.error && (j.error.message || j.error.status)) || ''; } catch (e) {}
  return 'HTTP ' + r.status + (msg ? ': ' + msg.slice(0, 260) : '');
}

async function pickModel(key) {
  if (cachedModel) return { model: cachedModel };
  for (const name of LIVE_MODELS) {
    const r = await fetch(BASE + '/models/' + encodeURIComponent(name), { headers: { 'x-goog-api-key': key } });
    if (r.ok) { cachedModel = name; return { model: name }; }
    if (r.status !== 404) return { error: await googleError(r) };
  }
  // Last resort: look for any live-capable model on this key.
  const r = await fetch(BASE + '/models?pageSize=200', { headers: { 'x-goog-api-key': key } });
  if (!r.ok) return { error: await googleError(r) };
  const j = await r.json();
  const ok = (j.models || []).map(m => String(m.name || '').replace(/^models\//, ''))
    .filter(n => /live/.test(n) && /gemini/.test(n) && !/(image|embed|tts)/.test(n));
  ok.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  if (!ok.length) return { error: 'No Live API model is available for this API key. Enable the Live API / use a supported key.' };
  cachedModel = ok[0];
  return { model: cachedModel };
}

// Some Live API fields cannot always be locked inside a token (the schema grows
// over time), so try the richest configuration first and then degrade.
function variants(setup) {
  const full = JSON.parse(JSON.stringify(setup));
  // Some Live API versions reject thinkingConfig. Keep a copy without it.
  const noThink = JSON.parse(JSON.stringify(setup));
  if (noThink.generationConfig) delete noThink.generationConfig.thinkingConfig;
  const noSession = JSON.parse(JSON.stringify(setup));
  delete noSession.sessionResumption;
  delete noSession.contextWindowCompression;
  const minimal = {
    model: setup.model,
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: setup.generationConfig && setup.generationConfig.speechConfig || { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Aoede' } } }
    },
    systemInstruction: setup.systemInstruction
  };
  return [full, noThink, noSession, minimal];
}

async function mintToken(key, model, setup) {
  // AuthToken.create takes a BidiGenerateContentSetup at the TOP level of the
  // body as "bidiGenerateContentSetup" (older docs/SDKs called it
  // liveConnectConstraints — the REST API rejects that name). With no
  // fieldMask, the whole setup is locked into the token, so the browser must
  // send exactly the same frame (we hand it back in the response).
  let last = 'token_mint_failed', lastStatus = 0, lastKind = 'other';
  for (const cfg of variants(setup)) {
    const body = {
      uses: 1,
      expireTime: iso(30 * 60 * 1000),
      newSessionExpireTime: iso(2 * 60 * 1000),
      bidiGenerateContentSetup: Object.assign({ model: 'models/' + model }, cfg)
    };
    const r = await fetch(BASE + '/auth_tokens', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(body)
    });
    if (r.ok) {
      const j = await r.json();
      return { token: j.name, expire: j.expireTime, setup: body.bidiGenerateContentSetup, shape: Object.keys(cfg).length };
    }
    last = await googleError(r);
    lastStatus = r.status;
    lastKind = /JSON payload|Unknown name|Cannot find field|Invalid JSON|schema/i.test(last) ? 'schema' : 'other';
    // Invalid key / API not enabled: retrying other shapes cannot help.
    if (r.status === 401 || r.status === 403) break;
    // A schema complaint means this shape is wrong, not the key: try simpler ones.
  }
  return { error: last, status: lastStatus, kind: lastKind };
}

module.exports = async (req, res) => {
  const key = (process.env.GEMINI_API_KEY || '').trim();
  res.setHeader('Cache-Control', 'no-store');

  // The client reports the time from "Call" tap to the first spoken word.
  if (req.method === 'POST') {
    let lb = req.body;
    if (typeof lb === 'string') { try { lb = JSON.parse(lb); } catch (e) { lb = null; } }
    if (lb && lb.task === 'latency') {
      const b = lb;
      latency.last = { ms: Number(b.ms) || 0, engine: clip(b.engine, 20), model: clip(b.model, 60), at: new Date().toISOString() };
      latency.samples.push(latency.last.ms); if (latency.samples.length > 50) latency.samples.shift();
      res.status(200).json({ ok: true, avg_ms: Math.round(latency.samples.reduce((a, b) => a + b, 0) / latency.samples.length) });
      return;
    }
  }

  // Which code is actually deployed? (no secrets) — handy right after a merge.
  if (req.method === 'GET' && /\/api\/health/.test(req.url || '')) {
    const sha = process.env.VERCEL_GIT_COMMIT_SHA || process.env.GIT_COMMIT || '';
    res.status(200).json({
      app: 'Engdoc.ai', ok: true,
      commit: sha ? sha.slice(0, 7) : 'unknown (not on Vercel?)',
      ref: process.env.VERCEL_GIT_COMMIT_REF || '',
      token_field: 'bidiGenerateContentSetup',
      voice_default: DEFAULT_VOICE,
      models: LIVE_MODELS.slice(0, 4),
      key_set: !!key,
      now: new Date().toISOString()
    });
    return;
  }

  // Diagnostics: open https://YOUR-APP/api/live in a browser.
  if (req.method === 'GET') {
    const out = { app: 'Engdoc.ai', feature: 'live-voice', key_set: !!key, last_latency: latency.last };
    if (!key) { out.problem = 'GEMINI_API_KEY is missing. Add it in Vercel → Settings → Environment Variables, then Redeploy.'; res.status(200).json(out); return; }
    try {
      const m = await pickModel(key);
      if (m.error) { out.problem = m.error; res.status(200).json(out); return; }
      out.model = m.model;
      if (req.query && req.query.warm) {
        // Prewarm: a normal chat token is minted now so the Call button does not
        // wait for a token round-trip the moment it is tapped.
        const w = await mintToken(key, m.model, buildSetup({ mode: 'chat', level: 'elementary', topic: 'free conversation', voice: DEFAULT_VOICE }, m.model));
        out.warm = w.error ? w.error : 'ready';
        if (w.token) out.token = w.token;
        out.setup = w.setup;
        res.status(200).json(out);
        return;
      }
      const t = await mintToken(key, m.model, buildSetup({ mode: 'chat', level: 'elementary', topic: 'your hometown' }, m.model));
      out.ephemeral_token = t.error ? t.error : 'OK, voice chat can start';
      if (t.error && t.kind === 'schema') {
        out.hint = 'Google rejected the token schema. The app stays usable in relay mode. ' +
          'If you just changed api/live.js, make sure the deployment is the newest commit (check /api/health).';
      }
    } catch (e) {
      out.problem = 'Network error reaching Google: ' + String((e && e.message) || e).slice(0, 200);
    }
    res.status(200).json(out);
    return;
  }

  if (req.method !== 'POST') { res.status(405).json({ error: 'method_not_allowed' }); return; }
  if (!key) { res.status(500).json({ error: 'no_key' }); return; }

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
  if (!body || typeof body !== 'object') { res.status(400).json({ error: 'bad_request' }); return; }

  try {
    const m = await pickModel(key);
    if (m.error) { console.error('Engdoc live model check failed:', m.error); res.status(502).json({ error: 'model', detail: m.error }); return; }
    const setup = buildSetup(body, m.model);
    const t = await mintToken(key, m.model, setup);
    if (t.error) {
      console.error('Engdoc live token failed:', t.error);
      // 400/schema = this key cannot mint constrained tokens (yet): the app will
      // fall back to relay mode, so this is not a server fault.
      const soft = t.kind === 'schema' || /permission|not.?allowed|403/i.test(t.error);
      res.status(soft ? 403 : 502).json({ error: soft ? 'live_unsupported' : 'token', detail: t.error });
      return;
    }
    res.status(200).json({
      token: t.token,
      model: m.model,
      expire: t.expire,
      ws: 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained',
      // The client must send exactly this setup frame: it matches what the token locked.
      setup: t.setup || setup
    });
  } catch (e) {
    console.error('Engdoc live network error:', e);
    res.status(502).json({ error: 'network' });
  }
};

// Used by dev/latency_check.js so the session config can be inspected offline.
module.exports.buildSetup = buildSetup;
