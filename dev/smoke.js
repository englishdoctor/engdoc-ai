const fs = require('fs');
const path = require('path');
let JSDOM;
try { ({ JSDOM } = require(process.env.JSDOM_PATH || 'jsdom')); }
catch (e) {
  console.log('This test needs jsdom:  npm i jsdom   (then run: node dev/smoke.js)');
  process.exit(0);
}
const ROOT = '/home/user/engdoc-ai';
const errors = [];
const log = (...a) => console.log('  ', ...a);

function makeWindow(htmlFile, hash) {
  const html = fs.readFileSync(path.join(ROOT, htmlFile), 'utf8');
  const dom = new JSDOM(html.replace(/<script[^>]*><\/script>/g, ''), {
    runScripts: 'outside-only', url: 'http://localhost:3000/' + (hash || ''), pretendToBeVisual: true
  });
  const w = dom.window;
  w.addEventListener('error', e => errors.push('window error: ' + (e.message || e.error)));
  // ---- browser APIs jsdom lacks ----
  w.fetch = (url, opt) => {
    const body = opt && opt.body ? JSON.parse(opt.body) : {};
    let out = { reply: 'Oh nice! What did you do there?', correction: null };
    if (body.task === 'report') out = { top_mistakes: [{said:'I am agree',better:"I agree",why_bn:'agree ক্রিয়া'}], new_phrases: ['It was great fun'], encouragement_bn: 'খুব ভালো করেছ!' };
    if (body.task === 'ielts_feedback') out = { fluency:{band:6,comment_bn:'ভালো'}, lexical:{band:5.5,comment_bn:'আরও শব্দ'}, grammar:{band:6,comment_bn:'ঠিক আছে'}, mistakes:[], better_answer:'Model answer.', tips_bn:['ধীরে বলো'] };
    if (body.task === 'translate') out = { simple: 'I am late.', natural: "I'm running a bit late.", tip_bn: 'tip' };
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(out) });
  };
  const spoken = [];
  w.speechSynthesis = { speak: u => { spoken.push(u.text); setTimeout(() => u.onend && u.onend(), 0); }, cancel() {}, getVoices: () => [{ lang: 'en-GB' }], onvoiceschanged: null };
  w.SpeechSynthesisUtterance = function (t) { this.text = t; };
  w.SpeechRecognition = function () {
    this.start = () => setTimeout(() => { this.onresult && this.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: 'I went to Cox\'s Bazar' }], { isFinal: true })] }); this.onend && this.onend(); }, 5);
    this.abort = () => {}; this.stop = () => {};
  };
  w.AudioContext = function () { this.state = 'running'; this.currentTime = 0; this.sampleRate = 24000; this.destination = {}; this.resume = () => {}; this.close = () => {}; this.createGain = () => ({ gain: {}, connect() {} }); this.createBufferSource = () => ({ connect() {}, start() {}, stop() {}, buffer: null }); this.createBuffer = () => ({ copyToChannel() {} }); };
  w.WebSocket = function () { throw new Error('no ws in test'); };
  w.matchMedia = w.matchMedia || (q => ({ matches: false, media: q, addListener() {}, removeListener() {} }));
  w.scrollTo = () => {};
  w.HTMLElement.prototype.scrollIntoView = () => {};
  if (!w.navigator.mediaDevices) Object.defineProperty(w.navigator, 'mediaDevices', { value: { getUserMedia: () => Promise.reject(new Error('no mic in test')) } });
  for (const f of ['content.js', 'ielts-extra.js', 'ielts.js', 'voice.js', 'app.js']) w.eval(fs.readFileSync(path.join(ROOT, f), 'utf8'));
  return { w, dom, spoken };
}

(async () => {
  console.log('1) home renders + voice CTA present');
  const A = makeWindow('index.html', '');
  A.w.eval("location.hash='home'");
  let h = A.w.document.getElementById('app').innerHTML;
  console.log('   voice link:', /#voice-daily/.test(h), '| stats:', /min voice left/.test(h));

  console.log('2) every screen renders without throwing');
  for (const r of ['learn', 'unit-f1', 'unit-a5', 'ielts', 'ielts1', 'ielts2', 'ielts3', 'card-c3', 'say', 'me', 'talk-f1']) {
    A.w.eval(`location.hash='${r}'`);
    h = A.w.document.getElementById('app').innerHTML;
    log(r, '→', h.length > 100 ? 'ok' : 'EMPTY');
  }

  console.log('3) every voice route opens a call overlay');
  for (const r of ['voice-daily', 'voice-say', 'voice-ielts1', 'voice-ielts2', 'voice-ielts3', 'voice-ielts1-food', 'voice-ielts1-learning', 'voice-ielts3-p5', 'voice-ielts3-p50', 'voice-card-c3', 'voice-card-c50', 'voice-f1', 'voice-a6']) {
    A.w.eval(`location.hash='${r}'`);
    await new Promise(x => setTimeout(x, 30));
    const ov = A.w.document.querySelector('section.call');
    log(r, '→ overlay:', !!ov, '| title:', ov ? ov.querySelector('.t b').textContent : '');
    if (ov) { ov.querySelector('#cMin').click(); }
    await new Promise(x => setTimeout(x, 20));
  }

  console.log('3b) IELTS lists hold 50 samples each');
  for (const r of ['ielts1', 'ielts2', 'ielts3']) {
    A.w.eval(`location.hash='${r}'`);
    await new Promise(x => setTimeout(x, 30));
    const d = A.w.document;
    const rows = A.w.eval(r === 'ielts1' ? 'IELTS.part1.length' : r === 'ielts2' ? 'IELTS.part2.length' : 'IELTS.part3.length');
    const qs = A.w.eval(r === 'ielts1' ? 'IELTS.part1.reduce((n,t)=>n+t.q.length,0)' : r === 'ielts3' ? 'IELTS.part3.reduce((n,t)=>n+t.q.length,0)' : '0');
    log('   questions in this part:', qs, '| per topic:', A.w.eval(r === 'ielts1' ? 'IELTS.part1[0].q.length' : r === 'ielts3' ? 'IELTS.part3[0].q.length' : '0'));
    const shown = d.querySelectorAll('#iqList .card, #cqList .unit').length;
    const count = (d.querySelector('#iqCount') || d.querySelector('#cqCount') || {}).textContent;
    log(r, '→ bank:', rows, '| rows rendered:', shown, '|', count);
    // search filter
    const box = d.querySelector('#iq') || d.querySelector('#cq');
    box.value = 'food';
    box.dispatchEvent(new A.w.Event('input'));
    const filtered = d.querySelectorAll('#iqList .card, #cqList .unit').length;
    log('   search "food" →', filtered, 'row(s)');
  }

  console.log('3c) typed IELTS practice from a topic + examiner seed question');
  A.w.eval("location.hash='#ielts1-chat-food'");
  await new Promise(x => setTimeout(x, 80));
  log('chat screen:', /IELTS Part 1/.test(A.w.document.getElementById('app').innerHTML),
      '| first examiner line:', (A.w.document.querySelector('.m.ai') || {}).textContent ? A.w.document.querySelector('.m.ai').textContent.slice(0, 80) : '(none)');
  A.w.eval("location.hash='#ielts3-chat-p9'");
  await new Promise(x => setTimeout(x, 80));
  log('part 3 chat:', /IELTS Part 3/.test(A.w.document.getElementById('app').innerHTML));

  console.log('4) drive a chat call: mute, help, type, end → report');
  A.w.eval("location.hash='#voice-f1'");
  await new Promise(x => setTimeout(x, 60));
  const doc = A.w.document;
  const call = () => doc.querySelector('section.call');
  if (!call()) console.log('   FAIL: no overlay');
  else {
    log('state:', call().querySelector('#cState').textContent.trim().slice(0, 50));
    log('relay note shown:', call().querySelector('#cHint').textContent.slice(0, 30));
    log('hash (call opened over its parent):', A.w.location.hash);
    // fully hands-free: no tap needed, hint says so, mute is the only gate
    log('hands-free hint:', /হ্যান্ডস-ফ্রি/.test(call().querySelector('#cHint').textContent));
    log('buttons:', [...call().querySelectorAll('.callCtl button')].map(b => b.id).join(','));
    // female voice can be selected and saved
    A.w.eval("location.hash='#me'");
    await new Promise(x => setTimeout(x, 60));
    const sel = doc.querySelector('#vce');
    log('female options:', [...sel.querySelectorAll('optgroup')].map(g => g.label + ':' + g.children.length).join(' | '));
    sel.value = 'Aoede'; sel.dispatchEvent(new A.w.Event('change'));
    log('saved voice:', A.w.eval("JSON.parse(localStorage.getItem('engdoc-v1')).voice"));
    log('female shortcut buttons:', !!doc.querySelector('#vceFem'), !!doc.querySelector('#vceMale'));
    A.w.eval("location.hash='#voice-f1'");
    await new Promise(x => setTimeout(x, 60));
    // hold ("I'm still talking") toggle
    const hb = call().querySelector('#cHold');
    hb.click(); log('hold on:', hb.className, '| hint:', call().querySelector('#cHint').textContent.slice(0, 26));
    hb.click(); log('hold off:', hb.className || '(off)');
    // logo in the header and in the call orb
    log('header logo:', !!doc.querySelector('header img.logo'), '| orb logo:', !!call().querySelector('#orb img'));
    call().querySelector('#cMute').click();
    log('mute class:', call().querySelector('#cMute').className || '(none)');
    call().querySelector('#cMute').click();
    call().querySelector('#cHelp').click();
    A.w.prompt = () => 'আমি সকালে উঠি';
    call().querySelector('#cText').click();
    await new Promise(x => setTimeout(x, 150));
    log('bubbles:', [...call().querySelectorAll('.callTx .b')].map(b => b.className + ':' + b.textContent.slice(0, 34)));
    call().querySelector('#cEnd').click();
    await new Promise(x => setTimeout(x, 200));
    const rep = doc.querySelector('section.callReport');
    log('report:', !!rep, rep ? rep.textContent.replace(/\s+/g, ' ').slice(0, 150) : '');
    if (rep) rep.querySelector('#rClose').click();
    log('report closed:', !doc.querySelector('section.callReport'));
  }

  console.log('5) overlay gone, parent screen intact');
  log('no overlay:', !call(), '| unit screen kept:', /Greetings|Voice role-play/.test(doc.getElementById('app').innerHTML));

  console.log('6) IELTS voice call report');
  A.w.eval("location.hash='#voice-ielts1-food'");
  await new Promise(x => setTimeout(x, 80));
  const c2 = doc.querySelector('section.call');
  log('ielts overlay:', !!c2);
  if (c2) {
    // simulate a learner answer so the report has content
    c2.querySelector('#cEnd').click();
    await new Promise(x => setTimeout(x, 250));
    log('ielts report:', doc.querySelector('section.callReport') ? doc.querySelector('section.callReport').textContent.replace(/\s+/g, ' ').slice(0, 140) : 'none (no answers)');
  }

  console.log('\nERRORS:', errors.length ? errors : 'none');
})();
