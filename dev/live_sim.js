// Simulate the Live API wire protocol end-to-end through voice.js
// Live API wire-protocol simulator: drives voice.js through a fake socket.
// Run: node dev/live_sim.js   (no API key or network needed)
const fs=require('fs'), vm=require('vm');
const events=[];
const g={console,setTimeout,clearTimeout,setInterval,clearInterval,
  Blob:class{constructor(p){this.parts=p}},URL:{createObjectURL:()=>'blob:x'},
  btoa:s=>Buffer.from(s,'binary').toString('base64'),atob:s=>Buffer.from(s,'base64').toString('binary'),
  fetch:()=>Promise.resolve({ok:true,status:200,json:()=>Promise.resolve({token:'tok',setup:{model:'models/m',generationConfig:{responseModalities:['AUDIO']}},ws:'x'})}),
  navigator:{mediaDevices:{getUserMedia:()=>Promise.resolve({getTracks:()=>[{stop(){}}]})}},
  AudioContext:class{constructor(){this.state='running';this.currentTime=0;this.sampleRate=24000;this.destination={};this.audioWorklet={addModule:()=>Promise.resolve()}}resume(){}close(){}createGain(){return{gain:{},connect(){}}}createBufferSource(){return{connect(){},start(){},stop(){},onended:null}}createBuffer(){return{copyToChannel(){},duration:.1}}createMediaStreamSource(){return{connect(){}}}},
  AudioWorkletNode:class{constructor(){this.port={onmessage:null}}connect(){}},
  speechSynthesis:{speak(){},cancel(){},getVoices:()=>[]},SpeechSynthesisUtterance:class{constructor(t){this.text=t}}
};
let sock=null;
g.WebSocket=class{constructor(url){sock=this;this.readyState=1;this.url=url;events.push('ws:'+url.slice(0,120));setTimeout(()=>this.onopen(),1)}send(d){events.push('send:'+String(d).slice(0,60));}close(){events.push('close')}};
g.window=g; vm.createContext(g);
vm.runInContext(fs.readFileSync('/home/user/engdoc-ai/voice.js','utf8'),g);
const pcm=Buffer.alloc(2400); for(let i=0;i<1200;i++){pcm.writeInt16LE(Math.round(8000*Math.sin(i/6)),i*2);}
const audioB64=pcm.toString('base64');
(async()=>{
  const call=g.EngdocVoice.start({mode:'chat',topic:'food',voice:'Kore'},{
    onState:s=>events.push('state:'+s),
    onUserText:(t,f)=>events.push('user('+(f?'final':'interim')+'):'+t),
    onAiText:(t,f)=>events.push('ai('+(f?'final':'interim')+'):'+t.slice(0,40)),
    onError:e=>events.push('error:'+e.message),
    onEnd:r=>events.push('end:'+r),
    onFallback:e=>events.push('fallback:'+e.message),
  });
  await new Promise(r=>setTimeout(r,60));
  // 1. setupComplete
  sock.onmessage({data:JSON.stringify({setupComplete:{}})});
  // 2. learner speaks: input transcription
  sock.onmessage({data:JSON.stringify({serverContent:{inputTranscription:{text:'I go to school yesterday'}}})});
  // 3. model replies with audio + output transcription
  sock.onmessage({data:JSON.stringify({serverContent:{modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm;rate=24000',data:audioB64}}]}}})});
  sock.onmessage({data:JSON.stringify({serverContent:{outputTranscription:{text:'Oh, you went to school yesterday?'}}})});
  sock.onmessage({data:JSON.stringify({serverContent:{turnComplete:true}})});
  // 4. barge-in
  sock.onmessage({data:JSON.stringify({serverContent:{interrupted:true}})});
  // 5. resumption handle update
  sock.onmessage({data:JSON.stringify({sessionResumptionUpdate:{newHandle:'HANDLE-1',resumable:true}})});
  // 6. mute + hint
  call.setMute(true); await new Promise(r=>setTimeout(r,10)); call.setMute(false);
  call.hint('say it in Bangla');
  // 7. connection drops: should reconnect (handle) or mint a fresh token
  sock.onclose({code:1006});
  await new Promise(r=>setTimeout(r,80));
  events.push('--- second socket: '+(sock? 'open':'none'));
  if (sock) sock.onmessage({data:JSON.stringify({setupComplete:{}})});
  // 8. stop
  call.stop(); await new Promise(r=>setTimeout(r,20));
  console.log(events.join('\n'));
})();
