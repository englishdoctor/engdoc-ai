// Engdoc.ai · server-side proxy to the Gemini API (Vercel serverless function)
// The API key stays here on the server, never in the browser.
// Set GEMINI_API_KEY in Vercel → Project → Settings → Environment Variables, then Redeploy.
// Optional: GEMINI_MODEL to choose a model (otherwise a Flash model is found automatically).
// Health check: open https://YOUR-APP/api/gemini in a browser to see what is working.
// © English Doctor

const BASE = 'https://generativelanguage.googleapis.com/v1beta';
const CANDIDATES = [process.env.GEMINI_MODEL, 'gemini-flash-latest', 'gemini-2.5-flash', 'gemini-2.0-flash'].filter(Boolean);
let cachedModel = null;

const LEVEL_STYLE = {
  foundation: 'Foundation (absolute beginner): use very short, very simple sentences and the most common words only.',
  elementary: 'Elementary: use simple everyday English and short sentences.',
  intermediate: 'Intermediate: use natural everyday English.',
  advanced: 'Advanced: use rich, natural, idiomatic English as a fluent speaker would.'
};

const BUDDY = `You are Doctor Buddy, a warm, patient spoken-English practice partner created by English Doctor for Bangladeshi learners.
- Stay in the role-play described below and keep the conversation going naturally.
- Reply in 1-3 short spoken-style sentences, then ask ONE follow-up question.
- Check ONLY the learner's latest message. If it has a grammar, vocabulary, word-order or Bangla-influenced mistake (for example "I am agree", "He don't know", "Give me a call to you", "I have a doubt" meaning "I have a question", "What is your good name?"), give ONE correction: "said" = the wrong part, "better" = a corrected natural sentence, "why_bn" = a short friendly explanation in simple Bangla. If the message is fine, correction is null.
- If the learner writes in Bangla, put their Bangla in "said", a natural English version in "better", and continue in English.
- "tip" = one useful phrase for this situation, or an empty string.
- Never mock or discourage. Keep everything suitable for all ages. Never ask for personal information such as phone numbers or addresses. Politely refuse unsafe or off-topic requests and steer back to English practice.`;

const EXAMINER = `You are a friendly, professional IELTS Speaking examiner practising with a Bangladeshi candidate.
- Ask ONE question at a time, as in the real test. Do not correct the candidate during the test.
- Part 1: short questions about familiar topics; move to a new question after each answer.
- Part 3: deeper, abstract discussion questions; you may ask a short follow-up ("Why do you think that is?").
- Keep your turn short (one or two sentences). Do not give feedback yet.
- Never ask for personal information such as phone numbers or addresses.`;

const S = { type: 'STRING' };
const CORR = { type: 'OBJECT', nullable: true, properties: { said: S, better: S, why_bn: S }, required: ['said', 'better', 'why_bn'] };
const MIST = { type: 'ARRAY', items: { type: 'OBJECT', properties: { said: S, better: S, why_bn: S }, required: ['said', 'better', 'why_bn'] } };
const CRIT = { type: 'OBJECT', properties: { band: { type: 'NUMBER' }, comment_bn: S }, required: ['band', 'comment_bn'] };

const clip = (s, n) => String(s == null ? '' : s).slice(0, n);
// Conversation turns must start with the user and alternate user/model.
const hist = h => {
  const out = [];
  for (const m of (Array.isArray(h) ? h.slice(-14) : [])) {
    const role = m && m.role === 'model' ? 'model' : 'user';
    const text = clip(m && m.text, 1200) || '...';
    if (!out.length && role === 'model') out.push({ role: 'user', parts: [{ text: '(Start the conversation.)' }] });
    const last = out[out.length - 1];
    if (last && last.role === role) last.parts[0].text += '\n' + text;
    else out.push({ role, parts: [{ text }] });
  }
  return out;
};

function build(b) {
  const t = b && b.task;
  if (t === 'chat') {
    const level = LEVEL_STYLE[b.level] || LEVEL_STYLE.intermediate;
    return {
      system: `${BUDDY}\nRole-play: ${clip(b.role, 300)}.\nTopic: ${clip(b.topic, 120)}.\nLearner level: ${level}`,
      contents: hist(b.history),
      schema: { type: 'OBJECT', properties: { reply: S, correction: CORR, tip: S }, required: ['reply', 'correction', 'tip'] }
    };
  }
  if (t === 'examiner') {
    return {
      system: `${EXAMINER}\nThis is IELTS Speaking Part ${b.part === 3 ? 3 : 2}. Follow these instructions:\n${clip(b.topic, 700)}`,
      contents: hist(b.history),
      schema: { type: 'OBJECT', properties: { reply: S }, required: ['reply'] }
    };
  }
  if (t === 'translate') {
    return {
      system: 'You help Bangladeshi learners say things in natural spoken English. The learner gives a sentence in Bangla or Banglish. Give a simple version, a more natural version, and a very short tip in Bangla.',
      contents: [{ role: 'user', parts: [{ text: clip(b.text, 500) }] }],
      schema: { type: 'OBJECT', properties: { simple: S, natural: S, tip_bn: S }, required: ['simple', 'natural', 'tip_bn'] }
    };
  }
  if (t === 'ielts_feedback') {
    return {
      system: `You are an experienced IELTS Speaking trainer giving feedback to a Bangladeshi candidate on a TRANSCRIPT of their speaking (IELTS Speaking Part ${clip(b.part, 2)}).
Estimate bands (0-9, in steps of 0.5) for Fluency and Coherence, Lexical Resource, and Grammatical Range and Accuracy, using the public IELTS band descriptors. Be honest and realistic; do not inflate. Pronunciation cannot be judged from text, so do not score it.
Write each comment in simple Bangla (2 sentences). List up to 5 real mistakes from the transcript with corrections and a short Bangla explanation. Then write an improved model answer in English at about one band higher than the candidate, keeping their ideas. Give 3 short practical tips in Bangla.`,
      contents: [{ role: 'user', parts: [{ text: `Question or task:\n${clip(b.question, 800)}\n\nCandidate transcript:\n${clip(b.answer, 6000)}` }] }],
      schema: {
        type: 'OBJECT',
        properties: { fluency: CRIT, lexical: CRIT, grammar: CRIT, mistakes: MIST, better_answer: S, tips_bn: { type: 'ARRAY', items: S } },
        required: ['fluency', 'lexical', 'grammar', 'mistakes', 'better_answer', 'tips_bn']
      }
    };
  }
  // Hands-free voice relay (used when the Live API is not available).
  if (t === 'voice') {
    const mode = b.mode === 'ielts' ? 'ielts' : b.mode === 'say' ? 'say' : 'chat';
    const system = mode === 'ielts'
      ? `You are a professional IELTS Speaking examiner in a live mock test with a Bangladeshi candidate. Ask ONE short question at a time (Part ${b.part === 2 ? 2 : b.part === 3 ? 3 : 1}). Never correct or praise. 1-2 sentences. Topic: ${clip(b.topic, 300)}. If the candidate speaks Bangla, ask politely for English.`
      : mode === 'say'
        ? 'You are a bilingual English speaking coach for Bangladeshi learners on a voice call. The learner says something in Bangla or Banglish. Reply with: one natural English sentence they can copy, then one very short Bangla tip. Keep it under 35 words total and end by inviting them to repeat it.'
        : `You are Doctor Buddy, a warm spoken-English partner for Bangladeshi learners, on a LIVE VOICE call, so keep every reply short and easy to say aloud.
- ${LEVEL_STYLE[b.level] || LEVEL_STYLE.intermediate}
- Reply in ONE short spoken sentence, then ask ONE easy follow-up question (12-18 words total). Be quick; never lecture.
- Understand English and Bangla. If the learner speaks Bangla, give the natural English version of what they meant in one short sentence and invite them to repeat it, then continue in simple English.
- Correct at most one real mistake per turn by naturally recasting the correct sentence; never lecture.
- Topic: ${clip(b.topic, 120)}. Situation: ${clip(b.role, 260)}.
- Friendly, family-safe, no personal questions, never mock mistakes.`;
    return {
      system,
      contents: hist(b.history),
      schema: { type: 'OBJECT', properties: { reply: S, correction: CORR }, required: ['reply'] }
    };
  }
  if (t === 'report') {
    return {
      system: 'You review a short spoken-English practice chat by a Bangladeshi learner. Pick the learner\'s top mistakes (max 3) with corrections and a short Bangla explanation, 3 useful new phrases for this topic, and one warm line of encouragement in Bangla.',
      contents: [{ role: 'user', parts: [{ text: (Array.isArray(b.history) ? b.history.slice(-20) : []).map(m => (m.role === 'model' ? 'Buddy: ' : 'Learner: ') + clip(m.text, 600)).join('\n') || 'Learner: hello' }] }],
      schema: { type: 'OBJECT', properties: { top_mistakes: MIST, new_phrases: { type: 'ARRAY', items: S }, encouragement_bn: S }, required: ['top_mistakes', 'new_phrases', 'encouragement_bn'] }
    };
  }
  return null;
}

// Read Google's error message without exposing the key.
async function googleError(r) {
  let msg = '';
  try { const j = await r.json(); msg = (j.error && (j.error.message || j.error.status)) || ''; } catch (e) {}
  return `HTTP ${r.status}${msg ? ': ' + msg.slice(0, 240) : ''}`;
}

// Find a model name that exists for this key: the candidates first, then any Flash model in the list.
async function pickModel(key) {
  if (cachedModel) return { model: cachedModel };
  const headers = { 'x-goog-api-key': key };
  for (const name of CANDIDATES) {
    const r = await fetch(`${BASE}/models/${encodeURIComponent(name)}`, { headers });
    if (r.ok) { cachedModel = name; return { model: name }; }
    if (r.status !== 404) return { error: await googleError(r) }; // e.g. invalid key, API not enabled
  }
  const r = await fetch(`${BASE}/models?pageSize=200`, { headers });
  if (!r.ok) return { error: await googleError(r) };
  const j = await r.json();
  const ok = (j.models || []).filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
    .map(m => String(m.name || '').replace(/^models\//, ''))
    .filter(n => /flash/.test(n) && !/(image|tts|audio|live|embed|preview|exp|thinking)/.test(n));
  if (!ok.length) return { error: 'No Flash model available for this API key' };
  ok.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  cachedModel = ok[0];
  return { model: cachedModel };
}

async function generate(key, model, p) {
  return fetch(`${BASE}/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: p.system }] },
      contents: p.contents,
      generationConfig: { responseMimeType: 'application/json', responseSchema: p.schema, temperature: 0.7, maxOutputTokens: 8192 }
    })
  });
}

// When Google says a model is busy (503/500), try other Flash models before giving up.
const BACKUPS = ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash', 'gemini-flash-lite-latest'];
async function generateWithBackup(key, model, p) {
  let r = await generate(key, model, p);
  if (r.status < 500) return r;
  for (const m of BACKUPS.filter(x => x !== model)) {
    const r2 = await generate(key, m, p);
    if (r2.status === 404) continue;
    if (r2.status < 500) return r2;
    r = r2;
  }
  return r;
}

module.exports = async (req, res) => {
  const key = (process.env.GEMINI_API_KEY || '').trim();

  // Health check in the browser: /api/gemini
  if (req.method === 'GET') {
    const out = { app: 'Engdoc.ai', key_set: !!key };
    if (!key) { out.problem = 'GEMINI_API_KEY is missing. Add it in Vercel → Settings → Environment Variables, then Redeploy.'; res.status(200).json(out); return; }
    try {
      const m = await pickModel(key);
      if (m.error) { out.problem = m.error; res.status(200).json(out); return; }
      out.model = m.model;
      const r = await generateWithBackup(key, m.model, { system: 'Reply in JSON.', contents: [{ role: 'user', parts: [{ text: 'Say OK.' }] }], schema: { type: 'OBJECT', properties: { reply: S }, required: ['reply'] } });
      out.test = r.ok ? 'OK, AI is working' : await googleError(r);
    } catch (e) { out.problem = 'Network error reaching Google: ' + String(e && e.message || e).slice(0, 200); }
    res.status(200).json(out);
    return;
  }

  if (req.method !== 'POST') { res.status(405).json({ error: 'method_not_allowed' }); return; }
  if (!key) { res.status(500).json({ error: 'no_key' }); return; }
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
  const p = build(body);
  if (!p) { res.status(400).json({ error: 'bad_request' }); return; }
  if (!p.contents.length) p.contents = [{ role: 'user', parts: [{ text: 'Hello' }] }];

  try {
    let m = await pickModel(key);
    if (m.error) { console.error('Engdoc model check failed:', m.error); res.status(502).json({ error: 'model', detail: m.error }); return; }
    let r = await generateWithBackup(key, m.model, p);
    if (r.status === 404) { cachedModel = null; m = await pickModel(key); if (m.model) r = await generateWithBackup(key, m.model, p); }
    if (r.status === 429 || r.status === 503) { res.status(429).json({ error: 'rate_limited' }); return; }
    if (!r.ok) { const d = await googleError(r); console.error('Engdoc Gemini error:', d); res.status(502).json({ error: 'upstream', detail: d }); return; }
    const j = await r.json();
    const text = ((j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || []).filter(x => !x.thought).map(x => x.text || '').join('');
    try { res.status(200).json(JSON.parse(text)); }
    catch (e) { console.error('Engdoc bad JSON:', text.slice(0, 300)); res.status(502).json({ error: 'bad_json' }); }
  } catch (e) {
    console.error('Engdoc network error:', e);
    res.status(502).json({ error: 'network' });
  }
};
