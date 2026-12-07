// Focused test of voice.js engine selection + relay loop, without a browser.
const fs = require('fs');
const vm = require('vm');

function harness({wsWorks = false, micWorks = false, sr = true} = {}) {
  const events = [];
  const g = {
    console: { log: (...a) => console.log('   [page]', ...a) },
    setTimeout, clearTimeout, setInterval, clearInterval,
    Blob: class { constructor(p) { this.parts = p; } },
    URL: { createObjectURL: () => 'blob:x' },
    btoa: s => Buffer.from(s, 'binary').toString('base64'),
    atob: s => Buffer.from(s, 'base64').toString('binary'),
    fetch: (url, opt) => {
      events.push('fetch:' + url);
      const body = JSON.parse(opt.body);
      return Promise.resolve({
        ok: true, status: 200,
        json: () => Promise.resolve({ token: 'tok', setup: { model: 'models/x' }, ws: 'wss://x' })
      });
    },
    navigator: {
      mediaDevices: { getUserMedia: () => micWorks
        ? Promise.resolve({ getTracks: () => [{ stop() {} }] })
        : Promise.reject(new Error('NotAllowedError')) }
    },
    AudioContext: class {
      constructor() { this.state = 'running'; this.sampleRate = 24000; this.currentTime = 0; this.destination = {}; this.audioWorklet = { addModule: () => Promise.resolve() }; }
      resume() {} close() {} createGain() { return { gain: {}, connect() {} }; }
      createBufferSource() { return { connect() {}, start() {}, stop() {}, onended: null }; }
      createBuffer() { return { copyToChannel() {}, duration: 0.1 }; }
      createMediaStreamSource() { return { connect() {} }; }
      createScriptProcessor() { return { connect() {}, onaudioprocess: null }; }
    },
    AudioWorkletNode: class { constructor() { this.port = { onmessage: null }; } connect() {} },
    speechSynthesis: { speak: u => { events.push('speak:' + u.text.slice(0, 20)); setTimeout(() => u.onend && u.onend(), 5); }, cancel() {}, getVoices: () => [{ lang: 'en-GB' }] },
    SpeechSynthesisUtterance: class { constructor(t) { this.text = t; } }
  };
  if (sr) g.SpeechRecognition = class {
    start() { setTimeout(() => { this.onresult && this.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: 'I go to school yesterday' }], { isFinal: true })] }); this.onend && this.onend(); }, 5); }
    abort() {} stop() {}
  };
  if (wsWorks) g.WebSocket = class {
    constructor(url) { events.push('ws-open'); this.readyState = 1; setTimeout(() => this.onopen && this.onopen(), 1); }
    send(d) { events.push('ws-send:' + String(d).slice(0, 40)); }
    close() { events.push('ws-close'); }
  };
  else g.WebSocket = class { constructor() { throw new Error('blocked'); } };

  g.window = g;
  vm.createContext(g);
  vm.runInContext(fs.readFileSync('/home/user/engdoc-ai/voice.js', 'utf8'), g);
  return { g, events };
}

const cb = (tag, events) => ({
  onState: s => events.push(tag + '|state:' + s),
  onUserText: (t, f) => events.push(tag + '|user:' + t + (f ? ' ✓' : '')),
  onAiText: (t, f) => events.push(tag + '|ai:' + t.slice(0, 30) + (f ? ' ✓' : '')),
  onFallback: e => events.push(tag + '|fallback:' + (e && e.message)),
  onError: e => events.push(tag + '|error:' + (e && e.message)),
  onEnd: r => events.push(tag + '|end:' + r),
  ask: d => { events.push(tag + '|ask:' + (d.opening ? 'opening' : 'turn')); return Promise.resolve({ reply: 'Oh nice! What else?' }); }
});

(async () => {
  console.log('A) no WebSocket → relay immediately');
  {
    const { g, events } = harness({ wsWorks: false, sr: true });
    const call = g.window.EngdocVoice.start(Object.assign({ mode: 'chat' }, cb('A', events)));
    await new Promise(r => setTimeout(r, 700));   // mic retry + fallback takes a moment
    call.setMute(true); await new Promise(r => setTimeout(r, 20)); call.setMute(false);
    await new Promise(r => setTimeout(r, 120));
    call.stop(); await new Promise(r => setTimeout(r, 20));
    console.log('   engine:', call.engine);
    console.log('  ', events.join('\n    '));
  }

  console.log('\nB) WebSocket + no microphone → falls back to relay');
  {
    const { g, events } = harness({ wsWorks: true, micWorks: false, sr: true });
    const call = g.window.EngdocVoice.start(Object.assign({ mode: 'chat' }, cb('B', events)));
    await new Promise(r => setTimeout(r, 700));
    console.log('   engine:', call.engine);
    console.log('  ', events.join('\n    '));
    call.stop();
  }

  console.log('\nC) Full Live path: socket opens, setup sent, token requested');
  {
    const { g, events } = harness({ wsWorks: true, micWorks: true, sr: false });
    const call = g.window.EngdocVoice.start(Object.assign({ mode: 'chat', voice: 'Kore' }, cb('C', events)));
    await new Promise(r => setTimeout(r, 150));
    // pretend the server acknowledged the setup and sent audio + transcript
    const ws = call && null; // socket is internal; just check the handshake events
    call.stop();
    console.log('   engine:', call.engine);
    console.log('  ', events.join('\n    '));
  }
})();
