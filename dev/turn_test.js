// Turn-taking test: the learner pauses mid-sentence; the coach must not treat
// the pause as the end of the answer. Run: node dev/turn_test.js
const fs = require('fs'), vm = require('vm');
const ev = [];
const g = {
  console, setTimeout, clearTimeout, setInterval, clearInterval,
  Blob: class {}, URL: { createObjectURL: () => 'blob:x' },
  btoa: s => Buffer.from(s, 'binary').toString('base64'), atob: s => Buffer.from(s, 'base64').toString('binary'),
  fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({ token: 't', setup: { model: 'models/m' }, ws: 'x' }) }),
  navigator: { mediaDevices: { getUserMedia: () => Promise.resolve({ getAudioTracks: () => [{}], getTracks: () => [{ stop() {} }] }) } },
  AudioContext: class { constructor() { this.state = 'running'; this.sampleRate = 48000; this.currentTime = 0; this.destination = {}; this.audioWorklet = { addModule: () => Promise.resolve() }; } resume() {} close() {} createGain() { return { gain: {}, connect() {} }; } createBufferSource() { return { connect() {}, start() {}, stop() {} }; } createBuffer() { return { copyToChannel() {}, duration: .05 }; } createMediaStreamSource() { return { connect() {} }; } },
  AudioWorkletNode: class { constructor() { g.wn = this; this.port = { onmessage: null }; } connect() {} },
  speechSynthesis: { speak() {}, cancel() {}, getVoices: () => [] }, SpeechSynthesisUtterance: class {}
};
let sock;
const sent = [];
g.WebSocket = class { constructor() { sock = this; this.readyState = 1; setTimeout(() => this.onopen(), 1); } send(d) { sent.push(JSON.parse(d)); } close() {} };
g.window = g; vm.createContext(g);
vm.runInContext(fs.readFileSync(__dirname + '/../voice.js', 'utf8'), g);

const chunk = amp => { const b = new Float32Array(1024); for (let i = 0; i < 1024; i++) b[i] = amp * Math.sin(i / 5); return b; };
const streamEnds = () => sent.filter(f => f.realtimeInput && f.realtimeInput.audioStreamEnd).length;

(async () => {
  const call = g.EngdocVoice.start({ mode: 'chat', patienceMs: 1100 }, { onState: s => ev.push('state:' + s), onError: () => {}, onEnd: () => {} });
  await new Promise(r => setTimeout(r, 60));
  sock.onmessage({ data: JSON.stringify({ setupComplete: {} }) });

  // learner speaks: "I went to..." then a nano-pause (350 ms)
  g.wn.port.onmessage({ data: chunk(0.2) });
  await new Promise(r => setTimeout(r, 350));
  ev.push('after 0.35s pause → mic holding? ' + call.holding + ' | auto stream-end frames: ' + streamEnds());
  // ...continues "...Cox's Bazar" then pauses properly (1.3 s)
  g.wn.port.onmessage({ data: chunk(0.2) });
  await new Promise(r => setTimeout(r, 1300));
  ev.push('after 1.3s silence → mic holding? ' + call.holding);
  call.release();     // the coach may answer now
  ev.push('after release() → audioStreamEnd frames: ' + streamEnds());

  // muted state must not end the turn either
  call.setMute(true); await new Promise(r => setTimeout(r, 20));
  ev.push('after mute → audioStreamEnd frames: ' + streamEnds());
  call.stop();
  console.log(ev.join('\n'));
})();
