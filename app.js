/* Engdoc.ai app · © English Doctor
   Plain JavaScript, no build step. Progress is saved only on the learner's device (localStorage). */
(() => {
'use strict';
const DAILY_LIMIT = 40;               // AI replies per device per day (protects the free Gemini quota)
const API = '/api/gemini';
const $ = s => document.querySelector(s);
const app = $('#app');
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const LV = {}; const UNIT = {};
LEVELS.forEach(l => { LV[l.id] = l; l.units.forEach((u, i) => { u.level = l.id; u.n = i + 1; UNIT[u.id] = u; }); });
const ALL_UNITS = LEVELS.flatMap(l => l.units);

/* ---------- saved state ---------- */
const KEY = 'engdoc-v1';
const defaults = () => ({name:'', streak:0, last:'', sessions:0, done:{}, best:{}, notebook:[], ai:{day:'', n:0}, accent:'en-GB', auto:true, level:'foundation', voice:'Charon', patience:1.1, vmin:{day:'', min:0}});
let S; try { S = Object.assign(defaults(), JSON.parse(localStorage.getItem(KEY) || '{}')); } catch (e) { S = defaults(); }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {} };
const day = (d = new Date()) => d.toLocaleDateString('en-CA');
function touchStreak() {
  const t = day(); if (S.last === t) return;
  const y = new Date(); y.setDate(y.getDate() - 1);
  S.streak = S.last === day(y) ? S.streak + 1 : 1; S.last = t; save();
}
const aiLeft = () => S.ai.day === day() ? Math.max(0, DAILY_LIMIT - S.ai.n) : DAILY_LIMIT;
function addNote(fix, src) {
  if (!fix || !fix.better) return;
  if (S.notebook.some(n => n.better === fix.better)) return;
  S.notebook.unshift({said: fix.said || '', better: fix.better, why_bn: fix.why_bn || '', src: src || '', date: day()});
  S.notebook = S.notebook.slice(0, 300); save();
}

/* ---------- small UI helpers ---------- */
let toastT;
function toast(msg) {
  let t = $('.toast'); if (!t) { t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); document.body.append(t); }
  t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 3500);
}
const view = html => { app.innerHTML = html; window.scrollTo(0, 0); };
const spinner = '<span class="spin" aria-label="Loading"></span>';

/* ---------- AI ---------- */
async function ai(task, data) {
  if (!navigator.onLine) throw new Error('offline');
  if (aiLeft() <= 0) throw new Error('limit');
  const r = await fetch(API, {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(Object.assign({task}, data))});
  if (r.status === 429) throw new Error('busy');
  if (!r.ok) throw new Error('server');
  const j = await r.json();
  if (S.ai.day !== day()) S.ai = {day: day(), n: 0};
  S.ai.n++; save(); touchStreak();
  return j;
}
function aiError(e) {
  const m = e && e.message;
  if (m === 'limit') return 'আজকের AI অনুশীলন শেষ! Great work today. Come back tomorrow · কাল আবার এসো 🌙';
  if (m === 'offline') return 'ইন্টারনেট নেই। You are offline. Phrase practice still works.';
  if (m === 'busy') return 'অনেকে একসাথে অনুশীলন করছে। Too many requests right now, please try again in a minute.';
  return 'দুঃখিত, এখন উত্তর পাওয়া যাচ্ছে না। Something went wrong. Please try again.';
}

/* ---------- speech: listen and speak ---------- */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
function listen({lang = 'en-US', continuous = false, onText, onEnd}) {
  const r = new SR(); r.lang = lang; r.interimResults = true; r.continuous = continuous; r.maxAlternatives = 1;
  let fin = '', active = true, ended = false;
  r.onresult = e => { let interim = ''; for (let i = e.resultIndex; i < e.results.length; i++) { const t = e.results[i][0].transcript; if (e.results[i].isFinal) fin += t.trim() + ' '; else interim += t; } onText && onText((fin + interim).trim()); };
  r.onerror = e => { if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { active = false; toast('মাইক্রোফোন অনুমতি দাও। Please allow the microphone.'); } };
  r.onend = () => { if (active && continuous) { try { r.start(); return; } catch (x) {} } if (!ended) { ended = true; onEnd && onEnd(fin.trim()); } };
  try { r.start(); } catch (e) { toast('Microphone could not start.'); }
  return { stop() { active = false; try { r.stop(); } catch (e) {} }, text: () => fin.trim() };
}
let voices = [];
const loadVoices = () => { voices = 'speechSynthesis' in window ? speechSynthesis.getVoices() : []; };
if ('speechSynthesis' in window) { loadVoices(); speechSynthesis.onvoiceschanged = loadVoices; }
function speak(text, lang) {
  if (!('speechSynthesis' in window) || !text) return;
  lang = lang || S.accent; speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text); u.lang = lang; u.rate = .95;
  const v = voices.find(v => v.lang.replace('_', '-') === lang) || voices.find(v => v.lang.replace('_', '-').startsWith(lang.slice(0, 2)));
  if (v) u.voice = v; speechSynthesis.speak(u);
}
const stopSpeak = () => { if ('speechSynthesis' in window) speechSynthesis.cancel(); };

/* compare what the learner said with the target phrase (free, no AI) */
const words = s => String(s).toLowerCase().replace(/[’']/g, "'").replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).filter(Boolean);
function compare(target, said) {
  const a = words(target), b = words(said);
  const dp = Array.from({length: a.length + 1}, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const hit = new Set(); let i = 0, j = 0;
  while (i < a.length && j < b.length) { if (a[i] === b[j]) { hit.add(i); i++; j++; } else if (dp[i + 1][j] >= dp[i][j + 1]) i++; else j++; }
  return { pct: a.length ? Math.round(hit.size / a.length * 100) : 0, html: a.map((w, k) => `<span class="${hit.has(k) ? 'hit' : 'miss'}">${esc(w)}</span>`).join(' ') };
}

/* ---------- screens ---------- */
const dailyTopic = () => { const d = new Date(); const n = Math.floor((d - new Date(d.getFullYear(), 0, 0)) / 864e5); return DAILY[n % DAILY.length]; };
const nextUnit = () => ALL_UNITS.find(u => !S.done[u.id]) || ALL_UNITS[ALL_UNITS.length - 1];

function home() {
  const t = dailyTopic(), nu = nextUnit(), done = Object.keys(S.done).length;
  view(`
  ${S.name ? `<h1>Hi, ${esc(S.name)}! 👋</h1><p class="bn">আজ একটু ইংরেজি বলি?</p>` : `
  <div class="card"><h2>Welcome to Engdoc.ai · স্বাগতম!</h2><p class="bn">তোমার নাম লেখো, যাতে Doctor Buddy তোমাকে চিনতে পারে।</p>
  <form class="row" id="nameF"><input type="text" id="nameI" placeholder="Your name" aria-label="Your name" style="flex:1"><button class="btn">Start · শুরু</button></form></div>`}
  <div class="hero"><div class="bn">আজকের টপিক · Topic of the day</div><h2>${esc(t[0])}</h2><p class="bn">${esc(t[1])}</p>
  <p>Real-time voice chat with Doctor Buddy — English বা বাংলা, একসাথে।</p>
  <a class="btn" href="#voice-daily" style="display:inline-grid;place-items:center;min-height:48px;padding:0 22px;border-radius:999px;text-decoration:none;font-weight:700;font-size:17px">🎧 Start voice call · কথা বলি</a>
  <a class="muted" href="#talk-daily" style="display:inline-block;margin-top:8px;text-decoration:underline;color:#F8D9A3">or type instead · লিখে চ্যাট করবো</a></div>
  <div class="stats"><div class="stat"><b>${S.streak}</b>🔥 day streak</div><div class="stat"><b>${done}</b>of ${ALL_UNITS.length} units</div><div class="stat"><b>${voiceMinLeft()}</b>min voice left today</div></div>
  <div class="grid" style="margin-top:12px">
    <a class="tile" style="--c:${LV[nu.level].color}" href="#unit-${nu.id}"><span class="muted">Continue · চালিয়ে যাও</span><b>${esc(nu.en)}</b><span class="bn">${esc(LV[nu.level].en)} · Unit ${nu.n}</span></a>
    <a class="tile" style="--c:#D24B4B" href="#ielts"><span class="muted">Exam prep</span><b>IELTS Speaking</b><span class="bn">Part 1, 2, 3 + band feedback</span></a>
    <a class="tile" style="--c:#2F6FD0" href="#say"><span class="muted">Stuck? · আটকে গেলে</span><b>Say it in English</b><span class="bn">বাংলায় বলো, ইংরেজি শেখো</span></a>
  </div>`);
  const f = $('#nameF'); if (f) f.onsubmit = e => { e.preventDefault(); const v = $('#nameI').value.trim(); if (v) { S.name = v.slice(0, 30); save(); home(); } };
}

function learn() {
  view(`<h1>Learn · শেখো</h1><p class="bn">Foundation থেকে Advanced, ধাপে ধাপে। Each unit: phrases → pronunciation check → AI role-play.</p>
  ${LEVELS.map(l => { const d = l.units.filter(u => S.done[u.id]).length; return `
  <div class="card" style="border-top:6px solid ${l.color}">
    <div class="row" style="justify-content:space-between"><div><h2>${esc(l.en)} · ${esc(l.bn)}</h2><span class="muted">${esc(l.note)}</span></div><span class="muted">${d}/${l.units.length}</span></div>
    <div class="bar" style="margin:10px 0"><i style="width:${d / l.units.length * 100}%;background:${l.color}"></i></div>
    ${l.units.map(u => `<a class="unit" href="#unit-${u.id}"><span class="n" style="background:${l.color}">${S.done[u.id] ? '✓' : u.n}</span><span class="t"><b>${esc(u.en)}</b><small>${esc(u.bn)}</small></span><span aria-hidden="true">›</span></a>`).join('')}
  </div>`; }).join('')}
  <a class="tile" style="--c:#D24B4B" href="#ielts"><b>Next: IELTS Speaking →</b><span class="bn">Advanced শেষ? এবার IELTS প্রস্তুতি।</span></a>`);
}

function unit(id) {
  const u = UNIT[id]; if (!u) return learn();
  const l = LV[u.level];
  view(`<a href="#learn" class="muted">‹ ${esc(l.en)}</a>
  <h1>${esc(u.en)}</h1><p class="bn">${esc(u.bn)} · ${esc(l.en)} Unit ${u.n}</p>
  <div class="card"><h3>1. Learn the phrases · বাক্যগুলো শেখো</h3><p class="muted">🔊 শোনো, তারপর 🎙 চেপে বলো। Listen, then say it. You get a score.</p>
  ${u.phrases.map((p, i) => `<div class="ph"><div class="tx"><b>${esc(p[0])}</b><span class="bn">${esc(p[1])}</span><div class="score" id="sc${i}">${S.best[id + i] ? `Best: ${S.best[id + i]}%` : ''}</div></div>
    <button class="ic" data-say="${i}" aria-label="Listen">🔊</button>${SR ? `<button class="ic" data-rec="${i}" aria-label="Say it">🎙</button>` : ''}</div>`).join('')}
  ${SR ? '' : '<p class="muted">Speech check works in Chrome, Edge and Safari. Here you can listen and repeat aloud.</p>'}
  </div>
  <div class="card"><h3>2. Speaking task · বলার কাজ</h3><p>${esc(u.task[0])}</p><p class="bn">${esc(u.task[1])}</p></div>
  <div class="card"><h3>3. Voice role-play with Doctor Buddy</h3><p class="bn">AI-এর সাথে বাস্তব কথোপকথন, সোজা মুখে বলে। English বা বাংলা — দুটোই বোঝে। Mistakes are corrected in Bangla.</p>
  <div class="row"><a class="btn" href="#voice-${u.id}" style="display:inline-grid;place-items:center;min-height:46px;padding:0 20px;border-radius:999px;text-decoration:none;font-weight:700">🎧 Call · কথা বলি</a>
  <a href="#talk-${u.id}" class="muted" style="text-decoration:underline">type instead · লিখে</a></div></div>
  <button class="${S.done[id] ? '' : 'btn-navy'}" id="doneB" style="width:100%">${S.done[id] ? '✓ Completed · সম্পন্ন (tap to undo)' : 'Mark unit complete · ইউনিট শেষ'}</button>`);
  let rec = null;
  app.onclick = e => {
    const s = e.target.closest('[data-say]'); if (s) { speak(u.phrases[+s.dataset.say][0]); return; }
    const r = e.target.closest('[data-rec]'); if (!r) return;
    const i = +r.dataset.rec, out = $('#sc' + i);
    if (rec) { rec.stop(); return; }
    stopSpeak(); r.classList.add('mic', 'live'); out.textContent = 'Listening… বলো';
    rec = listen({lang: 'en-US', onText: t => { out.textContent = '“' + t + '”'; }, onEnd: said => {
      rec = null; r.classList.remove('mic', 'live');
      if (!said) { out.textContent = 'কিছু শোনা যায়নি। Try again.'; return; }
      const c = compare(u.phrases[i][0], said); const k = id + i;
      if (!S.best[k] || c.pct > S.best[k]) { S.best[k] = c.pct; save(); }
      touchStreak();
      out.innerHTML = `<b>${c.pct}%</b> ${c.pct >= 90 ? '🌟 Excellent!' : c.pct >= 70 ? '👍 Good!' : '🔁 Try again'} · ${c.html}`;
    }});
  };
  $('#doneB').onclick = () => { if (S.done[id]) delete S.done[id]; else { S.done[id] = day(); touchStreak(); toast('Unit complete! ইউনিট সম্পন্ন 🎉'); } save(); unit(id); };
}

/* ---------- chat screen (Doctor Buddy role-play, IELTS examiner) ---------- */
let chat = null;
function talk(key) {
  const u = UNIT[key];
  const t = dailyTopic();
  const cfg = u ? {title: u.en, sub: u.bn, role: u.role, topic: u.en, level: u.level, open: u.open, back: '#unit-' + u.id}
    : {title: t[0], sub: 'আজকের টপিক · Topic of the day', role: 'a friendly conversation partner chatting with the learner about today\'s topic', topic: t[0], level: S.level, open: `Hi${S.name ? ' ' + S.name : ''}! Today's topic is "${t[0]}". What comes to your mind first?`, back: '#home', daily: true};
  chat = {mode: 'buddy', cfg, msgs: [{role: 'model', text: cfg.open}], busy: false, bn: false};
  chatScreen();
  if (S.auto) speak(cfg.open);
}
function examiner(part, topic) {
  if (part === 1) return `Good afternoon. Now, in this first part, I'd like to ask you some questions about yourself. Let's talk about ${topic.toLowerCase()}. ${chat && chat.seed || 'Can you tell me something about it?'}`;
  return `We've been talking about a topic, and now I'd like to discuss with you some more general questions related to ${topic.toLowerCase()}. Let's begin. ${chat && chat.seed || ''}`;
}
function startExam(part, id, topic, seed) {
  chat = {mode: 'exam', part, topicId: id, seed: seed || '', cfg: {title: `IELTS Part ${part}`, sub: topic, topic, back: '#ielts' + part}, msgs: [], busy: false, bn: false};
  const first = part === 1 ? examiner(1, topic) : examiner(3, topic);
  chat.msgs.push({role: 'model', text: first});
  chatScreen();
  if (S.auto) speak(first);
  if (part === 3) sendExam(true);
}
function chatScreen() {
  const c = chat.cfg, exam = chat.mode === 'exam';
  view(`<a href="${c.back}" class="muted">‹ Back</a>
  <div class="row" style="justify-content:space-between"><div><h2>${esc(c.title)}</h2><span class="bn">${esc(c.sub)}</span></div>
  ${c.daily ? `<select id="lvSel" aria-label="Level">${LEVELS.map(l => `<option value="${l.id}" ${S.level === l.id ? 'selected' : ''}>${l.en}</option>`).join('')}</select>` : ''}</div>
  ${exam ? '<p class="muted">Answer like the real test: 2–4 sentences each. Feedback comes at the end · শেষে ফিডব্যাক পাবে।</p>' : ''}
  <div class="chat" id="chat"></div>
  <form class="compose" id="cf">
    ${SR ? '<button type="button" class="mic" id="micB" aria-label="Speak">🎙</button>' : ''}
    <input id="ci" autocomplete="off" placeholder="${SR ? 'Tap 🎙 to speak, or type…' : 'Type your answer…'}" aria-label="Your message">
    <button class="btn" id="sendB" aria-label="Send">➤</button>
  </form>
  <div class="row">${!exam && SR ? '<button type="button" id="bnB">🇧🇩 Speak in Bangla: off</button>' : ''}
  <button type="button" id="autoB">🔊 Read aloud: ${S.auto ? 'on' : 'off'}</button>
  <button type="button" class="btn-navy" id="endB">${exam ? 'Finish & get band feedback' : 'End session · রিপোর্ট দেখো'}</button></div>
  <div id="rep"></div>`);
  drawChat();
  const ls = $('#lvSel'); if (ls) ls.onchange = () => { S.level = ls.value; chat.cfg.level = ls.value; save(); };
  $('#cf').onsubmit = e => { e.preventDefault(); const v = $('#ci').value.trim(); if (!v || chat.busy) return; $('#ci').value = ''; chat.msgs.push({role: 'user', text: v}); drawChat(); exam ? sendExam() : sendBuddy(); };
  $('#autoB').onclick = () => { S.auto = !S.auto; save(); $('#autoB').textContent = '🔊 Read aloud: ' + (S.auto ? 'on' : 'off'); if (!S.auto) stopSpeak(); };
  const bnB = $('#bnB'); if (bnB) bnB.onclick = () => { chat.bn = !chat.bn; bnB.textContent = '🇧🇩 Speak in Bangla: ' + (chat.bn ? 'on' : 'off'); };
  const micB = $('#micB');
  if (micB) { let rec = null; micB.onclick = () => {
    if (rec) { rec.stop(); return; }
    stopSpeak(); micB.classList.add('live'); const ci = $('#ci'); const base = ci.value;
    rec = listen({lang: chat.bn ? 'bn-BD' : 'en-US', continuous: exam, onText: t => { ci.value = (base + ' ' + t).trim(); }, onEnd: () => { rec = null; micB.classList.remove('live'); if (ci.value.trim()) $('#cf').requestSubmit(); }});
  }; }
  $('#endB').onclick = () => exam ? examFeedback() : report();
  $('#chat').onclick = e => { const b = e.target.closest('[data-say]'); if (b) speak(chat.msgs[+b.dataset.say].text); };
}
function drawChat() {
  const el = $('#chat'); if (!el) return;
  el.innerHTML = chat.msgs.map((m, i) => {
    let h = `<div class="m ${m.role === 'model' ? 'ai' : 'me'}">${esc(m.text)}${m.role === 'model' ? ` <button class="say" data-say="${i}" aria-label="Play">🔊</button>` : ''}</div>`;
    if (m.fix) h += `<div class="fix">✏️ <s>${esc(m.fix.said)}</s><br><span class="good">✓ ${esc(m.fix.better)}</span><br><span class="bn">${esc(m.fix.why_bn)}</span></div>`;
    if (m.tip) h += `<div class="tip">💡 Useful: <b>${esc(m.tip)}</b></div>`;
    return h;
  }).join('') + (chat.busy ? `<div class="m ai">${spinner}</div>` : '');
  const last = el.lastElementChild; if (last && last.scrollIntoView) last.scrollIntoView({block: 'nearest'});
}
async function sendBuddy() {
  chat.busy = true; drawChat();
  try {
    const r = await ai('chat', {role: chat.cfg.role, topic: chat.cfg.topic, level: chat.cfg.level, history: chat.msgs.map(m => ({role: m.role, text: m.text}))});
    const me = chat.msgs[chat.msgs.length - 1];
    if (r.correction && r.correction.better) { me.fix = r.correction; addNote(r.correction, chat.cfg.title); }
    const m = {role: 'model', text: String(r.reply || 'Sorry, could you say that again?')}; if (r.tip) m.tip = String(r.tip);
    chat.msgs.push(m); chat.busy = false; drawChat(); if (S.auto) speak(m.text);
  } catch (e) { chat.busy = false; drawChat(); toast(aiError(e)); }
}
async function sendExam(silent) {
  chat.busy = true; drawChat();
  try {
    const r = await ai('examiner', {part: chat.part, topic: chat.cfg.topic, history: chat.msgs.map(m => ({role: m.role, text: m.text}))});
    const m = {role: 'model', text: String(r.reply || 'Thank you. Next question.')};
    if (silent) chat.msgs[0] = {role: 'model', text: chat.msgs[0].text + '\n\n' + m.text}; else chat.msgs.push(m);
    chat.busy = false; drawChat(); if (S.auto) speak(m.text);
  } catch (e) { chat.busy = false; drawChat(); toast(aiError(e)); }
}
async function report() {
  const box = $('#rep'); const n = chat.msgs.filter(m => m.role === 'user').length;
  if (n < 2) { toast('আরও কিছু কথা বলো! Say at least 2 things first.'); return; }
  box.innerHTML = `<div class="card">${spinner} Making your report…</div>`;
  try {
    const r = await ai('report', {history: chat.msgs.map(m => ({role: m.role, text: m.text}))});
    S.sessions++; save();
    box.innerHTML = `<div class="card"><h2>Session report · রিপোর্ট</h2><p>${n} turns spoken · ${n}টি উত্তর দিয়েছো</p>
    <h3>Top mistakes</h3>${(r.top_mistakes || []).length ? r.top_mistakes.map(f => `<div class="fix" style="max-width:100%;margin:8px 0">✏️ <s>${esc(f.said)}</s><br><span class="good">✓ ${esc(f.better)}</span><br><span class="bn">${esc(f.why_bn)}</span></div>`).join('') : '<p>No big mistakes. চমৎকার! 🌟</p>'}
    <h3>New phrases</h3>${(r.new_phrases || []).map(p => `<div class="ph"><div class="tx"><b>${esc(p)}</b></div><button class="ic" data-p="${esc(p)}" aria-label="Listen">🔊</button></div>`).join('')}
    <p style="font-size:18px">💛 ${esc(r.encouragement_bn)}</p></div>`;
    (r.top_mistakes || []).forEach(f => addNote(f, chat.cfg.title));
    box.onclick = e => { const b = e.target.closest('[data-p]'); if (b) speak(b.dataset.p); };
    box.scrollIntoView({block: 'start'});
  } catch (e) { box.innerHTML = ''; toast(aiError(e)); }
}

/* =====================================================================
   REAL-TIME VOICE CALL  ·  English + Bangla, hands-free, low latency
   UI for the EngdocVoice engine (voice.js). Live API first, relay fallback.
   ===================================================================== */
// Voice catalogue: male first (default = heavy male), then female voices.
const VOICE_NAMES = {
  Charon: '👨 Imran · heavy & deep (default)',
  Orus: '👨 Arif · deep, steady',
  Fenrir: '👨 Shawon · low',
  Puck: '👨 Rafiq · young',
  Aoede: '👩 Nadia · warm female',
  Kore: '👩 Mim · calm female',
  Leda: '👩 Tania · clear female',
  Zephyr: '👩 Rumi · bright female'
};
const VOICE_FEMALE = ['Aoede', 'Kore', 'Leda', 'Zephyr'];
const VOICE_LISTEN = 'Hi, I am Imran, your English coach. How is your day going?';
const VOICE_ROLE = {
  f1:'a friendly new classmate meeting the learner on the first day of a course',
  f2:'a friendly neighbour asking about the learner\'s family',
  f3:'a curious friend asking about the learner\'s daily routine',
  f4:'a friendly tea-stall owner chatting about food',
  f5:'a shopkeeper in a small shop; the learner is the customer',
  f6:'a helpful local person on the street; the learner is lost',
  e1:'a friend talking about hobbies and weekends',
  e2:'a foreign friend visiting Bangladesh, curious about the weather',
  e3:'a new friend asking about the learner\'s studies',
  e4:'a close friend planning a weekend outing',
  e5:'an office receptionist answering the phone',
  e6:'a friend on Sunday morning asking about the learner\'s weekend',
  i1:'a polite HR manager interviewing the learner for an entry-level job',
  i2:'a kind general doctor; the learner is the patient (general advice only)',
  i3:'a waiter at a busy restaurant',
  i4:'a ticket counter clerk at a bus company',
  i5:'a friend discussing everyday issues and asking for opinions',
  i6:'a friend who loves stories and asks follow-up questions',
  a1:'a team member in a weekly meeting the learner is leading',
  a2:'an audience member who asks thoughtful questions after a talk',
  a3:'a firm but fair supplier negotiating with the learner',
  a4:'a debate opponent who politely takes the opposite side',
  a5:'an annoyed customer; the learner is the service agent',
  a6:'a thoughtful talk-show host discussing social issues in Bangladesh'
};
const HANDS_FREE_HINT = '🔓 হ্যান্ডস-ফ্রি: শুধু মুখে বলো — English বা বাংলা। কথা শেষ হলে উনি নিজেই উত্তর দেবেন।';
const CALL_LABEL = {
  connecting: ['Connecting…', 'মাইক আর ভয়েস চালু হচ্ছে…'],
  listening: ['Listening · you can speak', '🎙 বলো — English বা বাংলা'],
  speaking: ['Speaking…', 'উনি বলছেন · চাইলে মাঝেই বলো'],
  thinking: ['Thinking…', 'একটু ভাবছি…'],
  muted: ['Microphone off', '🔇 মাইক বন্ধ (tap 🎙)'],
  reconnecting: ['Reconnecting…', 'সংযোগ আবার জোড়া লাগছে…'],
  idle: ['Ready', 'প্রস্তুত'],
  tap: ['Tap the mic to start', '🎙 একবার চাপো, তারপর শুধু মুখে বলো'],
  holding: ['Go on, I\'m listening…', 'বলো, শুনছি — তাড়াহুড়ো নেই'],
  releasing: ['Let me answer…', 'একটু, উত্তর দিচ্ছি…']
};

let call = null;        // live EngdocVoice handle
let callUI = null;      // closes the overlay without building a report

function voiceMinLeft() { return S.vmin && S.vmin.day === day() ? Math.max(0, 60 - S.vmin.min) : 60; }
function voiceAdd(min) {
  if (!S.vmin || S.vmin.day !== day()) S.vmin = {day: day(), min: 0};
  S.vmin.min += min; save();
}

/* Question text handed to the examiner: the cue card + its Part 3 theme, or a
   topic with its seed questions and a couple of follow-up prompts. */
function topicWithSeeds(t) {
  const qs = (t.q || []).join(' / ');
  return `Topic: ${t.en}. Ask these first: ${qs}. Then ask 2-3 natural follow-up questions of your own on the same topic.`;
}
function cueTopic(c) {
  return `Cue card: ${c.title} You should say: ${c.points.join('; ')}. After the long turn, ask one short rounding-off question and then move to Part 3-level questions about: ${c.p3}.`;
}

/* Voice-mode routes look like: #voice-f1, #voice-ielts-1-hometown, #voice-card-c3, #voice-say, #voice-daily */
function voiceSetup(route) {
  const r = route || '';
  if (r === 'voice-daily') {
    const t = dailyTopic();
    return {mode: 'chat', title: t[0], sub: 'আজকের টপিক · free talk with Doctor Buddy', topic: t[0],
      role: 'a friendly conversation partner chatting about today\'s topic', level: S.level, back: '#home'};
  }
  if (r === 'voice-say') {
    return {mode: 'say', title: 'Say it in English', sub: 'বাংলায় বলো, ইংরেজিতে শোনো', topic: 'small talk',
      role: 'a bilingual speaking coach', lang: 'en-US', back: '#say'};
  }
  if (r === 'voice-ielts1' || r === 'voice-ielts2' || r === 'voice-ielts3') {
    if (r === 'voice-ielts2') {
      const c = IELTS.part2[Math.floor(Math.random() * IELTS.part2.length)];
      return {mode: 'ielts', part: 2, title: 'IELTS Part 2', sub: c.title, topic: cueTopic(c), role: '', back: '#ielts2'};
    }
    const part = r === 'voice-ielts3' ? 3 : 1;
    const bank = part === 3 ? IELTS.part3 : IELTS.part1;
    const t = bank[Math.floor(Math.random() * bank.length)];
    return {mode: 'ielts', part, title: 'IELTS Part ' + part, sub: t.en, topic: topicWithSeeds(t), role: '', back: part === 3 ? '#ielts3' : '#ielts1'};
  }
  if (r.indexOf('voice-ielts1-') === 0) {
    const t = IELTS.part1.find(x => x.id === r.slice('voice-ielts1-'.length));
    if (t) return {mode: 'ielts', part: 1, title: 'IELTS Part 1', sub: t.en, topic: topicWithSeeds(t), role: '', back: '#ielts1'};
  }
  if (r.indexOf('voice-ielts3-') === 0) {
    const t = IELTS.part3.find(x => x.id === r.slice('voice-ielts3-'.length));
    if (t) return {mode: 'ielts', part: 3, title: 'IELTS Part 3', sub: t.en, topic: topicWithSeeds(t), role: '', back: '#ielts3'};
  }
  if (r.indexOf('voice-card-') === 0) {
    const c = IELTS.part2.find(x => x.id === r.slice('voice-card-'.length)) || IELTS.part2[0];
    return {mode: 'ielts', part: 2, title: 'IELTS Part 2', sub: c.title, topic: cueTopic(c), role: '', back: '#card-' + c.id};
  }
  if (r.indexOf('voice-') === 0) {
    const u = UNIT[r.slice(6)];
    if (u) return {mode: 'chat', title: u.en, sub: LV[u.level].en + ' · Unit ' + u.n, topic: u.en,
      role: VOICE_ROLE[u.id] || u.role, level: u.level, back: '#unit-' + u.id};
  }
  return null;
}

function startCall(o) {
  if (call) endCall(false);   // a previous call closes quietly
  // No hard daily cap any more: the API quota is the real limit and a learner
  // should never be told to stop practising.
  if (false && voiceMinLeft() <= 0) { toast(''); return; }
  if (!navigator.onLine) { toast('ইন্টারনেট নেই। Voice chat needs internet.'); return; }
  if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)) {
    toast('This browser cannot use the microphone. Try Chrome, Edge or Safari.'); return;
  }

  const session = {
    title: o.title, sub: o.sub, mode: o.mode || 'chat', level: o.level || S.level,
    topic: o.topic, part: o.part || 1, started: new Date(), turns: [], engine: 'live'
  };

  const el = document.createElement('section');
  el.className = 'call';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Voice practice call');
  el.innerHTML = `
  <div class="callTop">
    <button id="cMin" aria-label="Minimise call">⌄</button>
    <div class="t"><b>${esc(o.title || 'Doctor Buddy')}</b><span>${esc(o.sub || 'English + বাংলা voice practice')}</span></div>
    <span class="timer" id="cTime">0:00</span>
    <span class="timer" id="cLat" style="min-width:0;font-size:11px;color:#F8D9A3"></span>
    <button id="cEnd" aria-label="End call">End</button>
  </div>
  <div class="orbWrap"><div class="orb" id="orb"><img src="logo-96.png" alt="English Doctor" width="96" height="96"></div></div>
  <p class="callState" id="cState">Connecting…<small id="cSub">মাইক্রোফোনের অনুমতি দাও</small></p>
  <div class="callTx" id="cTx"></div>
  <div class="callCtl">
    <button id="cMute" class="big" aria-label="Mute microphone" title="Mute">🎙</button>
    <button id="cHelp" aria-label="Help me say it in English" title="Help · বাংলায় সাহায্য">🇧🇩</button>
    <button id="cText" aria-label="Type instead" title="Type instead">⌨️</button>
    <button id="cHold" aria-label="Hold the answer, I am still speaking" title="Hold · আমি এখনো বলছি"><span id="cHoldIco">✋</span></button>
    <button id="cTune" aria-label="Voice settings" title="Voice settings">⚙️</button>
  </div>
  <p class="callHint" id="cHint">${HANDS_FREE_HINT}</p>`;
  document.body.append(el);

  const orb = el.querySelector('#orb'), stateEl = el.querySelector('#cState'), subEl = el.querySelector('#cSub'),
        tx = el.querySelector('#cTx'), timeEl = el.querySelector('#cTime'), hintEl = el.querySelector('#cHint'),
        muteB = el.querySelector('#cMute');
  let muted = false, ended = false, started = 0, phase = '', userBubble = null, aiBubble = null, streaming = false, holdUi = false;

  const addBubble = (kind, text) => {
    const b = document.createElement('div');
    b.className = 'b ' + (kind === 'u' ? 'u' : 'a');
    b.textContent = text;
    tx.append(b);
    tx.scrollTop = tx.scrollHeight;
    return b;
  };
  const setPhase = s => {
    phase = s;
    const L = CALL_LABEL[s] || CALL_LABEL.idle;
    stateEl.innerHTML = esc(L[0]) + '<small>' + esc(L[1]) + '</small>';
    orb.className = 'orb' + (s === 'speaking' ? ' speaking' : s === 'thinking' ? ' thinking' : s === 'muted' ? ' muted' : s === 'holding' ? ' holding' : '');
    orb.style.transform = '';
  };

  const tmr = setInterval(() => {
    if (ended || !started) return;
    const s = Math.floor((Date.now() - started) / 1000);
    timeEl.textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }, 500);

  call = EngdocVoice.start({
    mode: session.mode, level: session.level, topic: session.topic, role: o.role || '',
    part: session.part, name: S.name || '', voice: S.voice || 'Charon', lang: o.lang || 'en-GB',
    ask: d => ai('voice', d)
  }, {
    onState: s => {
      if (s === 'tap') { setPhase('tap'); return; }   // relay: browser blocked autoplay
      if (holdUi && (s === 'thinking' || s === 'speaking')) { setPhase('holding'); return; }
      setPhase(s);
      if (!started && (s === 'speaking' || s === 'listening')) started = Date.now();
      if (s === 'listening' && session.engine !== 'relay') hintEl.textContent = 'সরাসরি বলো — English বা বাংলা। থামলে উনি নিজেই উত্তর দেবেন।';
      if (s === 'listening' && streaming) {
        // a finished AI turn: reset bubbles for the next turn
        userBubble = aiBubble = null; streaming = false;
      }
    },
    onLevel: v => {
      if (phase === 'listening' || phase === 'muted') orb.style.transform = 'scale(' + (1 + Math.min(v, .45) * .14) + ')';
    },
    onUserText: (t, fin) => {
      heardUser = true;
      if (!userBubble) userBubble = addBubble('u', t); else userBubble.textContent = t;
      if (fin) {
        session.turns.push({role: 'user', text: t});
        userBubble = null; streaming = true;
      }
    },
    onAiText: (t, fin) => {
      if (!aiBubble) aiBubble = addBubble('a', t); else aiBubble.textContent = t;
      aiBubble.scrollIntoView && (tx.scrollTop = tx.scrollHeight);
      if (fin) {
        session.turns.push({role: 'model', text: t});
        aiBubble = null; streaming = true;
      }
    },
    onCorrection: f => {
      if (f && f.better) { addNote(f, o.title || 'Voice chat'); session.turns.push({role: 'fix', text: f.better, fix: f}); }
    },
    onFallback: () => {
      session.engine = 'relay';
      hintEl.textContent = 'Relay mode: একটু দেরিতে উত্তর আসবে, কিন্তু কথা বলেই শিখবে।';
    },

    onError: e => {
      const m = e && e.message;
      if (m === 'busy') toast('অনেকেই এখন অনুশীলন করছে। Too many calls — try again shortly.');
      else if (m === 'mic') toast('মাইক্রোফোনের অনুমতি দাও। Please allow the microphone.');
      else if (m === 'permission') toast('এই key দিয়ে Live voice চালু নেই — relay mode চলছে।');
      else if (m === 'server' || m === 'no_key') {
        hintEl.textContent = 'AI key নেই: Vercel → Settings → Environment Variables-এ GEMINI_API_KEY যোগ করে Redeploy করো।';
        setPhase('idle');
      }
      else if (m !== 'relay_mode') toast('সংযোগে সমস্যা হলো। Connection problem — try again.');
    },
    onEnd: () => { if (!ended) stop(session.turns.length > 1); }
  });

  // ✋ hold the answer while I think — the thing learners actually need.
  const holdB = el.querySelector('#cHold');
  function setHold(on) {
    holdUi = !!on;
    holdB.classList.toggle('on', holdUi);
    el.querySelector('#cHoldIco').textContent = holdUi ? '⏳' : '✋';
    try { call && call.setPatience && call.setPatience(holdUi ? 2500 : (S.patience || 1.1) * 1000); } catch (e) {}
    if (!holdUi) { try { call && call.release && call.release(); } catch (e) {} }
    hintEl.textContent = holdUi ? 'তুমি বলছো — উনি চুপ করে শুনছে। শেষ হলে ⏳ চেপে ছেড়ে দাও।' : HANDS_FREE_HINT;
  }
  // Hands-free: nothing needs to be tapped to speak. The mic opens with the call;
  // this button only mutes/unmutes when the learner needs privacy.
  function toggleMute() {
    muted = !muted;
    muteB.classList.toggle('on', muted);
    muteB.textContent = muted ? '🔇' : '🎙';
    try { call && call.setMute(muted); } catch (e) {}
    hintEl.textContent = muted ? '🔇 মাইক বন্ধ — 🎙 চাপলে আবার শুনবে।' : HANDS_FREE_HINT;
  }
  function helpMe() {
    const lastUser = [...session.turns].reverse().find(t => t.role === 'user');
    if (call && call.hint) {
      call.hint(lastUser
        ? 'The learner is stuck. Say the natural English version of what they wanted to say, give one very short Bangla tip, then invite them to repeat it.'
        : 'The learner is stuck and does not know what to say. Offer two very easy English sentences they can choose from, slowly, and invite them to repeat one.');
    }
    toast('সাহায্য চাওয়া হলো · asked the coach for help');
  }
  function typeInstead() {
    const v = prompt('Type in English or Bangla · ইংরেজি বা বাংলায় লেখো:');
    if (!v || !v.trim()) return;
    session.turns.push({role: 'user', text: v.trim()});
    addBubble('u', v.trim());
    const typed = 'The learner typed this instead of speaking: "' + v.trim().slice(0, 300) + '". Answer it out loud naturally and keep the conversation going.';
    const sent = call && call.send ? call.send(typed) : false;
    if (!sent) { if (call && call.hint) call.hint(typed); else sendVoiceTurn(session, v.trim(), el); }
  }

  // ---- diagnostics: "I can't hear you" is the #1 support complaint ----
  let heardUser = false, debugLine = '';
  function diag() {
    const mic = navigator.mediaDevices && navigator.mediaDevices.getUserMedia ? 'mic API ✓' : 'mic API ✗';
    const sec = window.isSecureContext ? 'https ✓' : 'https ✗ (মাইক শুধু https-এ চলে)';
    const eng = session.engine === 'relay' ? 'relay' : 'live';
    const lines = [
      'Engine: ' + eng,
      'Mic heard: ' + (heardUser ? '✓ yes' : '✗ nothing yet'),
      mic + ' · ' + sec,
      debugLine || 'voice.js: no mic trace yet'
    ];
    overlayDiag(lines);
  }
  function overlayDiag(lines) {
    const old = document.querySelector('.callDiag'); if (old) old.remove();
    const box = document.createElement('div');
    box.className = 'callDiag';
    box.innerHTML = '<b>Microphone check · মাইক পরীক্ষা</b><br>' + lines.map(esc).join('<br>') +
      '<div class="row" style="margin-top:8px"><button class="silver" id="dMic">🎙 Test my mic</button><button class="silver" id="dOk">Close</button></div>';
    el.append(box);
    box.querySelector('#dOk').onclick = () => box.remove();
    box.querySelector('#dMic').onclick = async () => {
      try {
        const st = await navigator.mediaDevices.getUserMedia({ audio: true });
        st.getTracks().forEach(t => t.stop());
        box.querySelector('#dMic').textContent = '✓ Mic works — now say a sentence';
      } catch (e) {
        box.querySelector('#dMic').textContent = '✗ Mic blocked: tap the 🔒 in the address bar and allow Microphone';
      }
    };
  }

  muteB.onclick = toggleMute;
  el.querySelector('#cHelp').onclick = helpMe;
  el.querySelector('#cText').onclick = typeInstead;
  el.querySelector('#cTune').onclick = diag;
  orb.onclick = () => { try { call && call.tap && call.tap(); } catch (e) {} };
  holdB.onclick = () => setHold(!holdUi);
  stateEl.onclick = diag;
  el.querySelector('#cEnd').onclick = () => stop(true);
  el.querySelector('#cMin').onclick = () => stop(false);

  function stop(buildReport) {
    if (ended) return;
    ended = true; clearInterval(tmr);
    try { call && call.stop(); } catch (e) {}
    call = null;
    el.remove();
    const mins = Math.max(1, Math.round((Date.now() - (started || Date.now())) / 60000));
    voiceAdd(mins); touchStreak(); S.sessions++; save();
    session.minutes = mins;
    if (buildReport) showReport(session);
    else if (session.turns.length > 1) showReport(session);
  }
  setTimeout(() => {
    if (ended || heardUser) return;
    const b = document.createElement('button');
    b.className = 'silver';
    b.style.cssText = 'margin-top:6px;font-size:13px';
    b.textContent = '🔧 Can\'t hear me? মাইক চেক করো';
    b.onclick = diag;
    el.append(b);
  }, 25000);
  callUI = r => stop(!!r);
}

function endCall(buildReport) { if (callUI) callUI(!!buildReport); callUI = null; }

/* Relay fallback turn: no WebSocket, so the typed text goes through the text AI. */
async function sendVoiceTurn(session, text, el) {
  try {
    const r = await ai('voice', {mode: session.mode, level: session.level, topic: session.topic, part: session.part,
      history: session.turns.map(t => ({role: t.role === 'model' ? 'model' : 'user', text: t.text}))});
    if (r && r.reply) {
      session.turns.push({role: 'model', text: r.reply});
      const b = document.createElement('div');
      b.className = 'b a'; b.textContent = r.reply; (el.querySelector('#cTx') || document.body).append(b);
      if (r.correction && r.correction.better) addNote(r.correction, session.title);
    }
  } catch (e) { toast(aiError(e)); }
}

/* ---------------- post-call report ---------------- */
async function showReport(session) {
  const overlay = document.createElement('section');
  overlay.className = 'call callReport';
  overlay.innerHTML = `<div class="callTop"><div class="t"><b>${esc(session.title)}</b><span>Session report · রিপোর্ট</span></div><button id="rClose">Close</button></div>
  <div id="rBody"><div class="card">${spinner} Analyzing your speaking… তোমার কথার বিশ্লেষণ হচ্ছে…</div></div>`;
  document.body.append(overlay);
  overlay.querySelector('#rClose').onclick = () => overlay.remove();
  const body = overlay.querySelector('#rBody');

  const said = session.turns.filter(t => t.role === 'user');
  if (!said.length) {
    body.innerHTML = `<div class="card"><h2>No speech captured</h2><p class="bn">এই কলে কোনো কথা রেকর্ড হয়নি। মাইক চেক করে আবার চেষ্টা করো।</p></div>`;
    return;
  }
  const transcript = session.turns.map(t => (t.role === 'model' ? 'Coach: ' : t.role === 'fix' ? 'Correction: ' : 'Learner: ') + t.text).join('\n');
  try {
    if (session.mode === 'ielts') {
      const r = await ai('ielts_feedback', {part: session.part, question: session.topic, answer: said.map(t => t.text).join(' ')});
      const crit = [['Fluency and Coherence', r.fluency], ['Lexical Resource', r.lexical], ['Grammatical Range and Accuracy', r.grammar]];
      const avg = Math.round(crit.map(c => Number(c[1] && c[1].band) || 0).reduce((a, b) => a + b, 0) / 3 * 2) / 2;
      (r.mistakes || []).forEach(f => addNote(f, 'IELTS voice'));
      body.innerHTML = `<div class="card"><h2>Estimated band · ${avg.toFixed(1)}</h2>
        <p class="muted">${said.length} answers · ${session.minutes} min · from the transcript only (pronunciation not scored)</p>
        <div class="bands">${crit.map(c => `<div class="band"><b>${esc(Number(c[1] && c[1].band || 0).toFixed(1))}</b><span>${esc(c[0])}</span><p class="bn">${esc(c[1] && c[1].comment_bn)}</p></div>`).join('')}</div>
        <h3 style="margin-top:14px">Mistakes to fix</h3>${(r.mistakes || []).map(f => `<div class="fix" style="max-width:100%;margin:8px 0">✏️ <s>${esc(f.said)}</s><br><span class="good">✓ ${esc(f.better)}</span><br><span class="bn">${esc(f.why_bn)}</span></div>`).join('') || '<p>No major mistakes. 🌟</p>'}
        <h3>Better answer</h3><p style="white-space:pre-wrap">${esc(r.better_answer)}</p>
        <button class="silver" id="rPlay">🔊 Listen</button>
        <h3 style="margin-top:14px">Tips · পরামর্শ</h3><ul>${(r.tips_bn || []).map(t => '<li>' + esc(t) + '</li>').join('')}</ul></div>`;
      const pb = body.querySelector('#rPlay');
      if (pb) pb.onclick = () => speak(r.better_answer);
    } else {
      const r = await ai('report', {history: session.turns.filter(t => t.role !== 'fix').map(t => ({role: t.role, text: t.text}))});
      (r.top_mistakes || []).forEach(f => addNote(f, session.title));
      const words = said.map(t => t.text).join(' ').split(/\s+/).filter(Boolean).length;
      body.innerHTML = `<div class="card"><h2>${session.minutes} min · ${said.length} turns · ~${words} words</h2>
        <p class="muted">${session.engine === 'relay' ? 'Relay mode' : 'Real-time voice'} · streak ${S.streak}🔥</p>
        <h3>Top mistakes · ভুল সংশোধন</h3>${(r.top_mistakes || []).map(f => `<div class="fix" style="max-width:100%;margin:8px 0">✏️ <s>${esc(f.said)}</s><br><span class="good">✓ ${esc(f.better)}</span><br><span class="bn">${esc(f.why_bn)}</span></div>`).join('') || '<p>No big mistakes. চমৎকার! 🌟</p>'}
        <h3>New phrases · নতুন বাক্য</h3>${(r.new_phrases || []).map(p => `<div class="ph"><div class="tx"><b>${esc(p)}</b></div><button class="ic" data-p="${esc(p)}" aria-label="Listen">🔊</button></div>`).join('')}
        <p style="font-size:18px">💛 ${esc(r.encouragement_bn)}</p></div>
        <div class="card"><h3>Transcript · কথোপকথন</h3><p style="font-size:13.5px;white-space:pre-wrap;max-height:240px;overflow:auto">${esc(transcript)}</p></div>`;
      body.onclick = e => { const b = e.target.closest('[data-p]'); if (b) speak(b.dataset.p); };
    }
    S.sessions++; save();
  } catch (e) {
    body.innerHTML = `<div class="card"><p>${esc(aiError(e))}</p><p class="muted" style="white-space:pre-wrap;max-height:260px;overflow:auto">${esc(transcript)}</p></div>`;
  }
}

/* ---------- IELTS · 50 samples in every part ---------- */
function ieltsCount() {
  const ask = t => (t.q || []).length;
  return {
    p1: IELTS.part1.length, p2: IELTS.part2.length, p3: IELTS.part3.length,
    q1: IELTS.part1.reduce((n, t) => n + ask(t), 0),
    q3: IELTS.part3.reduce((n, t) => n + ask(t), 0)
  };
}
function ielts() {
  const n = ieltsCount();
  view(`<h1>IELTS Speaking</h1><p class="bn">আসল পরীক্ষার মতো অনুশীলন — <b>${n.p1 + n.p2 + n.p3}টি স্যাম্পল</b> (Part 1: ${n.p1} টপিক / ${n.q1} প্রশ্ন · Part 2: ${n.p2} cue card · Part 3: ${n.p3} টপিক / ${n.q3} প্রশ্ন), তারপর AI ব্যান্ড ফিডব্যাক।</p>
  <div class="grid">
    <a class="tile" style="--c:#2E9E6A" href="#ielts1"><b>Part 1 · Interview</b><span class="bn">৪–৫ মিনিট · ${n.p1} টপিক, ${n.q1} প্রশ্ন</span></a>
    <a class="tile" style="--c:#F2A93B" href="#ielts2"><b>Part 2 · Cue card</b><span class="bn">১ মিনিট প্রস্তুতি + ২ মিনিট বলা · ${n.p2}টি কার্ড</span></a>
    <a class="tile" style="--c:#D24B4B" href="#ielts3"><b>Part 3 · Discussion</b><span class="bn">৪–৫ মিনিট · ${n.p3} টপিক, ${n.q3} প্রশ্ন</span></a>
  </div>
  <div class="card" style="border-top:6px solid var(--gold)"><h3>🎧 Practice by voice</h3>
  <p class="bn">পরীক্ষকের মতো ইংরেজিতে প্রশ্ন করবে, তুমি মুখে উত্তর দেবে — আসল পরীক্ষার অনুভূতি।</p>
  <div class="row"><a class="btn" href="#voice-ielts1">🎧 Random Part 1</a><a class="btn" href="#voice-ielts2">🎧 Random cue card</a><a class="btn" href="#voice-ielts3">🎧 Random Part 3</a></div>
  <p class="muted">Every topic and cue card below also has a 🎧 button.</p></div>
  <div class="card"><h3>How the feedback works · ফিডব্যাক কীভাবে</h3>
  <p>The AI reads the transcript of what you said and estimates bands for <b>Fluency and Coherence</b>, <b>Lexical Resource</b> and <b>Grammatical Range and Accuracy</b>.</p>
  <p class="bn">উচ্চারণ (Pronunciation) লেখা থেকে মাপা যায় না, তাই এটা স্কোর করা হয় না। এটা আনুমানিক ব্যান্ড, অফিসিয়াল স্কোর নয়।</p></div>`);
}

/* Part 1 and Part 3: searchable list of 50 topics. Each row: read the seed
   questions (listen or read), practise in text, or start a voice call. */
function ieltsPart(p) {
  if (Number(p) === 2) return part2List();
  const bank = Number(p) === 3 ? IELTS.part3 : IELTS.part1;
  const color = Number(p) === 3 ? '#D24B4B' : '#2E9E6A';
  view(`<a href="#ielts" class="muted">‹ IELTS</a><h1>Part ${p} · ${Number(p) === 3 ? 'Discussion' : 'Interview'}</h1>
  <p class="bn">${bank.length}টি টপিক, মোট <b>${bank.reduce((n, t) => n + (t.q || []).length, 0)}টি প্রশ্ন</b>। প্রতিটি টপিকে ${(bank[0].q || []).length}টি প্রশ্ন দেখা যায় — 🔊 শোনো, তারপর 🎧 ভয়েসে বা ⌨️ লিখে উত্তর দাও।</p>
  <input type="search" id="iq" placeholder="Search topics · টপিক খুঁজো (যেমন: food, কাজ)" aria-label="Search topics">
  <p class="muted" id="iqCount"></p>
  <div id="iqList"></div>
  <p class="row" style="margin-top:12px"><button class="btn-navy" id="iqRand">🎲 Random topic · যেকোনো একটা</button><a class="btn" href="#voice-ielts${p}">🎧 Random call</a></p>`);

  const list = $('#iqList');
  const draw = q => {
    const k = (q || '').trim().toLowerCase();
    const rows = bank.filter(t => !k || (t.en + ' ' + t.bn + ' ' + (t.q || []).join(' ')).toLowerCase().includes(k));
    $('#iqCount').textContent = rows.length + ' of ' + bank.length + ' topics';
    list.innerHTML = rows.map(t => `<div class="card" style="padding:12px 14px">
      <div class="row" style="justify-content:space-between"><b>${esc(t.en)}</b><span class="muted">${esc(t.bn)}</span></div>
      ${(t.q || []).length ? `<ul class="muted" style="margin:6px 0 8px 18px;padding:0">${t.q.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
      <div class="row">
        <button class="silver" style="border-color:var(--line);color:var(--ink);background:var(--card)" data-listen="${esc(t.id)}">🔊 Hear questions</button>
        <a class="btn" style="display:inline-grid;place-items:center;min-height:40px;border-radius:999px;text-decoration:none;padding:0 14px" href="#voice-ielts${p}-${esc(t.id)}">🎧 Call</a>
        <a style="display:inline-grid;place-items:center;min-height:40px;padding:0 12px;border-radius:12px;border:1.5px solid var(--line);text-decoration:none" href="#ielts${p}-chat-${esc(t.id)}">⌨️ Type</a>
      </div></div>`).join('') || '<p class="muted">কিছু পাওয়া যায়নি। Try another word.</p>';
    list.querySelectorAll('[data-listen]').forEach(b => b.onclick = () => {
      const t = bank.find(x => x.id === b.dataset.listen);
      speak(((t && t.q) || []).join(' '));
    });
  };
  draw('');
  $('#iq').oninput = e => draw(e.target.value);
  $('#iqRand').onclick = () => {
    const t = bank[Math.floor(Math.random() * bank.length)];
    location.hash = 'voice-ielts' + p + '-' + t.id;
  };
  app.onclick = null;
}

/* Part 2: 50 cue cards, searchable */
function part2List() {
  view(`<a href="#ielts" class="muted">‹ IELTS</a><h1>Part 2 · Cue card</h1>
  <p class="bn">${IELTS.part2.length}টি কার্ড। ১ মিনিট নোট নাও, তারপর ২ মিনিট বলো।</p>
  <button class="btn" id="rnd" style="width:100%;margin-bottom:10px">🎲 Random card · যেকোনো একটা</button>
  <input type="search" id="cq" placeholder="Search cue cards · কার্ড খুঁজো (যেমন: journey, বন্ধু)" aria-label="Search cue cards">
  <p class="muted" id="cqCount"></p>
  <div id="cqList"></div>`);
  const list = $('#cqList');
  const draw = q => {
    const k = (q || '').trim().toLowerCase();
    const rows = IELTS.part2.filter(c => !k || (c.title + ' ' + c.points.join(' ') + ' ' + c.p3).toLowerCase().includes(k));
    $('#cqCount').textContent = rows.length + ' of ' + IELTS.part2.length + ' cards';
    list.innerHTML = rows.map(c => `<div class="unit">
      <a class="n" style="background:#F2A93B;text-decoration:none" href="#card-${c.id}">${c.id.replace('c', '')}</a>
      <a class="t" style="text-decoration:none" href="#card-${c.id}"><b>${esc(c.title)}</b><small>${esc(c.p3)}</small></a>
      <a class="ic" style="display:grid;place-items:center;text-decoration:none;min-width:44px" href="#voice-card-${c.id}" aria-label="Practise by voice">🎧</a></div>`).join('')
      || '<p class="muted">কিছু পাওয়া যায়নি।</p>';
  };
  draw('');
  $('#cq').oninput = e => draw(e.target.value);
  $('#rnd').onclick = () => { location.hash = 'card-' + IELTS.part2[Math.floor(Math.random() * IELTS.part2.length)].id; };
}

let tick = null;
function card(id) {
  const c = IELTS.part2.find(x => x.id === id); if (!c) return part2List();
  clearInterval(tick);
  const nextCard = IELTS.part2[IELTS.part2.indexOf(c) + 1];
  view(`<a href="#ielts2" class="muted">‹ Cue cards</a>
  <div class="cue"><b style="font-size:19px">${esc(c.title)}</b><p>You should say:</p><ul>${c.points.map(p => `<li>${esc(p)}</li>`).join('')}</ul></div>
  <div class="card"><div class="timer" id="tm">1:00</div><p class="muted" style="text-align:center" id="phase">Preparation: 1 minute · প্রস্তুতি ১ মিনিট</p>
  <textarea id="notes" rows="3" placeholder="Notes (keywords only) · নোট লেখো"></textarea>
  <div class="row" style="justify-content:center;margin-top:10px"><button class="btn" id="go">Start preparation</button><button id="skip">Skip to speaking</button></div>
  <p style="margin:10px 0 0"><a class="btn btn-navy" href="#voice-card-${c.id}" style="display:inline-grid;place-items:center;min-height:44px;padding:0 18px;border-radius:999px;text-decoration:none">🎧 Do it as a voice call — examiner listens &amp; times you</a></p></div>
  <div class="card"><h3>Your answer · তোমার উত্তর</h3><p class="muted">${SR ? 'Speaking starts automatically after preparation. Your words appear here. You can also type or edit.' : 'Speech typing is not supported in this browser. Type your answer here.'}</p>
  <textarea id="ans" rows="7" placeholder="Your answer…"></textarea>
  <div class="row" style="margin-top:10px"><button class="btn-navy" id="fb">Get band feedback</button>${nextCard ? `<a class="muted" href="#card-${nextCard.id}">Next card →</a>` : ''}</div></div>
  <div id="rep"></div>`);
  let rec = null;
  const tm = $('#tm'), ph = $('#phase');
  const fmt = s => Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  function run(sec, onDone) { clearInterval(tick); let s = sec; tm.textContent = fmt(s); tick = setInterval(() => { s--; tm.textContent = fmt(Math.max(s, 0)); if (s <= 0) { clearInterval(tick); onDone(); } }, 1000); }
  function speakPhase() {
    ph.textContent = 'Speak now: 2 minutes · এখন ২ মিনিট বলো'; $('#go').hidden = true; $('#skip').textContent = 'Stop'; stopSpeak();
    if (SR) { const a = $('#ans'); const base = a.value; rec = listen({lang: 'en-US', continuous: true, onText: t => { a.value = (base + ' ' + t).trim(); }, onEnd: () => {} }); }
    run(120, stopAll);
    $('#skip').onclick = stopAll;
  }
  function stopAll() { clearInterval(tick); if (rec) { rec.stop(); rec = null; } ph.textContent = 'Time is up. Get your feedback below · সময় শেষ'; $('#skip').hidden = true; $('#go').hidden = true; }
  $('#go').onclick = () => { $('#go').disabled = true; run(60, speakPhase); };
  $('#skip').onclick = speakPhase;
  $('#fb').onclick = () => { stopAll(); const a = $('#ans').value.trim(); if (a.split(/\s+/).length < 25) { toast('উত্তর খুব ছোট। Say a bit more (at least 25 words).'); return; } feedback($('#rep'), 2, c.title + ' You should say: ' + c.points.join('; '), a); };
}

/* ---------- Say it in English ---------- */
function say() {
  view(`<h1>Say it in English</h1><p class="bn">বাংলায় লেখো বা বলো, ইংরেজিতে কীভাবে বলবে তা শেখো।</p>
  <div class="card"><textarea id="bnT" rows="3" placeholder="যেমন: আমি একটু দেরি করে ফেলেছি, দুঃখিত।"></textarea>
  <div class="row" style="margin-top:10px">${SR ? '<button class="mic" id="bnMic" aria-label="Speak in Bangla">🎙</button>' : ''}<button class="btn" id="tr" style="flex:1">ইংরেজিতে বলো · Translate</button></div>
  <a class="btn btn-navy" href="#voice-say" style="display:inline-grid;place-items:center;min-height:46px;margin-top:10px;padding:0 18px;border-radius:999px;text-decoration:none">🎧 Voice mode: বাংলায় বলো, ইংরেজিতে শুনে শেখো</a></div>
  <div id="trOut"></div>`);
  const mic = $('#bnMic'); let rec = null;
  if (mic) mic.onclick = () => { if (rec) { rec.stop(); return; } mic.classList.add('live'); const t = $('#bnT'); rec = listen({lang: 'bn-BD', onText: x => { t.value = x; }, onEnd: () => { rec = null; mic.classList.remove('live'); } }); };
  $('#tr').onclick = async () => {
    const t = $('#bnT').value.trim(); if (!t) return; const out = $('#trOut');
    out.innerHTML = `<div class="card">${spinner}</div>`;
    try {
      const r = await ai('translate', {text: t});
      out.innerHTML = `<div class="card"><div class="ph"><div class="tx"><span class="muted">Simple</span><b>${esc(r.simple)}</b></div><button class="ic" data-p="${esc(r.simple)}" aria-label="Listen">🔊</button></div>
      <div class="ph"><div class="tx"><span class="muted">More natural</span><b>${esc(r.natural)}</b></div><button class="ic" data-p="${esc(r.natural)}" aria-label="Listen">🔊</button></div>
      <p>💡 ${esc(r.tip_bn)}</p><button id="keep">⭐ Save to my notebook</button></div>`;
      out.onclick = e => { const b = e.target.closest('[data-p]'); if (b) speak(b.dataset.p); };
      $('#keep').onclick = () => { addNote({said: t, better: r.natural, why_bn: r.tip_bn}, 'Say it'); toast('Saved · নোটবুকে রাখা হলো'); };
    } catch (e) { out.innerHTML = ''; toast(aiError(e)); }
  };
}

/* ---------- Me: progress, notebook, settings ---------- */
function me() {
  const done = Object.keys(S.done).length;
  view(`<h1>My progress · আমার অগ্রগতি</h1>
  <div class="stats"><div class="stat"><b>${S.streak}</b>🔥 streak</div><div class="stat"><b>${done}</b>units done</div><div class="stat"><b>${S.sessions}</b>sessions</div></div>
  <div class="card">${LEVELS.map(l => { const d = l.units.filter(u => S.done[u.id]).length; return `<p style="margin:8px 0 4px"><b>${esc(l.en)}</b> · ${d}/${l.units.length}</p><div class="bar"><i style="width:${d / l.units.length * 100}%;background:${l.color}"></i></div>`; }).join('')}</div>
  <div class="card"><h2>My mistake notebook · ভুলের খাতা (${S.notebook.length})</h2>
  <input type="search" id="nbS" placeholder="Search · খুঁজো" aria-label="Search notebook"><div id="nb"></div></div>
  <div class="card"><h2>Settings · সেটিংস</h2>
  <label class="row" style="margin:8px 0">Your name <input type="text" id="nmI" value="${esc(S.name)}" style="flex:1"></label>
  <label class="row" style="margin:8px 0">Coach voice <select id="vce">
    <optgroup label="পুরুষ কণ্ঠ · Male">${['Charon','Orus','Fenrir','Puck'].map(v => `<option value="${v}" ${S.voice === v ? 'selected' : ''}>${VOICE_NAMES[v]}</option>`).join('')}</optgroup>
    <optgroup label="মেয়ে কণ্ঠ · Female">${VOICE_FEMALE.map(v => `<option value="${v}" ${S.voice === v ? 'selected' : ''}>${VOICE_NAMES[v]}</option>`).join('')}</optgroup>
  </select></label>
  <div class="row" style="margin:6px 0">
    <button id="vceTry">🔊 Hear this voice</button>
    <button id="vceFem">👩 মেয়ে কণ্ঠে বলো</button>
    <button id="vceMale">👨 পুরুষ কণ্ঠে বলো</button>
  </div>
  <p class="muted">মেয়ে কণ্ঠ: Nadia (উষ্ণ), Mim (শান্ত), Tania (স্পষ্ট), Rumi (প্রাণবন্ত)। বেছে নেওয়ার পর একটা ছোট কলে শুনে নাও।</p>
  <label class="row" style="margin:8px 0">Waiting before answering <select id="pat">${[[0.8,'Quick · দ্রুত'],[1.1,'Normal · স্বাভাবিক'],[1.5,'Patient · ধীরে'],[2,'Very patient · খুব ধীরে']].map(([v,l]) => `<option value="${v}" ${Number(S.patience) === v ? 'selected' : ''}>${l} (${v}s)</option>`).join('')}</select></label>
  <p class="muted">তুমি মাঝপথে থামলে সে আর সাথে সাথে উত্তর দেবে না — বাক্য শেষ হওয়া পর্যন্ত অপেক্ষা করবে।</p>
  <label class="row" style="margin:8px 0">Voice accent <select id="acc"><option value="en-GB" ${S.accent === 'en-GB' ? 'selected' : ''}>British (IELTS)</option><option value="en-US" ${S.accent === 'en-US' ? 'selected' : ''}>American</option></select></label>
  <p class="muted">Voice minutes left today: ${voiceMinLeft()} of 60 · AI replies left: ${aiLeft()} of ${DAILY_LIMIT}. Resets at midnight.</p>
  <button id="erase">Erase my data · সব মুছে ফেলো</button></div>
  <div class="card"><h2>About Engdoc.ai</h2>
  <p>Engdoc.ai is a free spoken-English practice app by <b>English Doctor</b>, from Foundation to IELTS Speaking.</p>
  <p class="bn">ব্যক্তিগত তথ্য (ফোন নম্বর, ঠিকানা, পাসওয়ার্ড) চ্যাটে লিখবে না। Don't share personal information in practice chats. AI can make mistakes.</p>
  <p>Facebook: <a href="https://www.facebook.com/search/top?q=English%20Doctor">English Doctor</a> · WhatsApp: <a href="https://wa.me/8801682888114">01682888114</a></p>
  <p class="muted">Install: Android/PC Chrome → “Install app”. iPhone Safari → Share → “Add to Home Screen”.</p></div>`);
  const nb = $('#nb');
  const draw = q => { const list = S.notebook.filter(n => !q || (n.better + n.said + n.why_bn).toLowerCase().includes(q.toLowerCase()));
    nb.innerHTML = list.length ? list.map(n => `<div class="ph"><div class="tx">${n.said ? `<s class="muted">${esc(n.said)}</s>` : ''}<b>${esc(n.better)}</b><span class="bn">${esc(n.why_bn)}</span></div><button class="ic" data-p="${esc(n.better)}" aria-label="Listen">🔊</button><button class="ic" data-del="${esc(n.better)}" aria-label="Delete">🗑</button></div>`).join('') : '<p class="muted">ভুলগুলো এখানে জমা হবে। Your corrected mistakes will appear here.</p>'; };
  draw('');
  $('#nbS').oninput = e => draw(e.target.value);
  nb.onclick = e => { const p = e.target.closest('[data-p]'); if (p) speak(p.dataset.p); const d = e.target.closest('[data-del]'); if (d) { S.notebook = S.notebook.filter(n => n.better !== d.dataset.del); save(); draw($('#nbS').value); } };
  $('#nmI').onchange = e => { S.name = e.target.value.trim().slice(0, 30); save(); toast('Saved'); };
  $('#acc').onchange = e => { S.accent = e.target.value; save(); speak('Hello! This is how I sound.'); };
  $('#vce').onchange = e => { S.voice = e.target.value; save(); toast('Coach voice saved · পরের কলে শুনবে'); };
  // Quick switches: pick a female/male voice and open a one-tap preview call.
  $('#vceFem').onclick = () => { S.voice = 'Aoede'; save(); me(); location.hash = '#voice-daily'; toast('👩 মেয়ে কণ্ঠ (Nadia) — শুনে নাও'); };
  $('#vceMale').onclick = () => { S.voice = 'Charon'; save(); me(); location.hash = '#voice-daily'; toast('👨 পুরুষ কণ্ঠ (Imran) — শুনে নাও'); };
  $('#vceTry').onclick = () => { location.hash = '#voice-daily'; };
  $('#pat').onchange = e => { S.patience = Number(e.target.value); save(); toast('Saved · পরের কল থেকে এই ধৈর্য'); };
  $('#erase').onclick = () => { const m = document.createElement('div'); m.className = 'modal';
    m.innerHTML = `<div class="card"><h3>Erase all progress?</h3><p class="bn">তোমার সব অগ্রগতি মুছে যাবে।</p><div class="row"><button id="noE">Cancel</button><button class="btn-navy" id="yesE">Erase</button></div></div>`;
    document.body.append(m); $('#noE').onclick = () => m.remove(); $('#yesE').onclick = () => { S = defaults(); save(); m.remove(); me(); }; };
}

/* ---------- router ---------- */
// Keep the screen underneath a voice call non-destructively: render the voice
// route's background page first, then open the overlay on top.
const tabOf = h => h.startsWith('unit-') || h === 'learn' || (h.startsWith('talk-') && h !== 'talk-daily') ? 'learn'
  : h.startsWith('ielts') || h.startsWith('card-') ? 'ielts' : ['say', 'me'].includes(h) ? h : 'home';
function render(h) {
  stopSpeak(); clearInterval(tick); app.onclick = null;
  if (h === 'home') home();
  else if (h === 'learn') learn();
  else if (h.startsWith('unit-')) unit(h.slice(5));
  else if (h.startsWith('talk-')) talk(h.slice(5));
  else if (h === 'ielts') ielts();
  else if (h === 'ielts1') ieltsPart(1);
  else if (h === 'ielts2') ieltsPart(2);
  else if (h === 'ielts3') ieltsPart(3);
  else if (h.indexOf('ielts1-chat-') === 0 || h.indexOf('ielts3-chat-') === 0) {
    const p = h.indexOf('ielts1-chat-') === 0 ? 1 : 3;
    const id = h.slice(('ielts' + p + '-chat-').length);
    const bank = p === 1 ? IELTS.part1 : IELTS.part3;
    const t = bank.find(x => x.id === id) || bank[0];
    startExam(p, t.id, t.en, ((t.q || []).slice(0, 2)).join(' '));
  }
  else if (h === 'ielts1' || h === 'ielts3') ieltsPart(h === 'ielts1' ? 1 : 3);
  else if (h.startsWith('card-')) card(h.slice(5));
  else if (h === 'say') say();
  else if (h === 'me') me();
  else home();
}
function route() {
  const h = location.hash.slice(1) || 'home';
  const o = h.indexOf('voice-') === 0 ? voiceSetup(h) : null;
  if (o) {
    // Open the call over its parent screen without touching the URL.
    const parent = o.back || '#home';
    if (!document.querySelector('section.call')) render(parent.slice(1));
    document.querySelectorAll('.nav a').forEach(a => a.classList.toggle('on', a.dataset.n === tabOf(parent.slice(1))));
    history.replaceState(null, '', parent);
    startCall(o);
    return;
  }
  document.querySelectorAll('.nav a').forEach(a => a.classList.toggle('on', a.dataset.n === tabOf(h)));
  render(h);
}
// Warm a Live token in the background so the first Call connects instantly.
if (window.EngdocVoice && EngdocVoice.prewarm) setTimeout(() => { try { EngdocVoice.prewarm(); } catch (e) {} }, 1500);
window.addEventListener('hashchange', route);
route();

/* ---------- install as an app (PWA) ---------- */
let deferred = null; const ib = $('#installBtn');
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferred = e; ib.hidden = false; });
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) && !window.MSStream;
const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
if (isIOS && !standalone) ib.hidden = false;
ib.onclick = async () => {
  if (deferred) { deferred.prompt(); await deferred.userChoice; deferred = null; ib.hidden = true; return; }
  toast('iPhone: Safari-তে Share ⬆ চাপো, তারপর “Add to Home Screen”।');
};
window.addEventListener('appinstalled', () => { ib.hidden = true; toast('Engdoc.ai installed! 🎉'); });
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
