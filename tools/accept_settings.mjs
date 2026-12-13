#!/usr/bin/env node
// Observe the mix downstream of the slider gains, with a private silent sink.
// Use a disposable storage partition for keyboard changes and damaged settings.
import assert from "node:assert/strict";
import {openGame} from "./playtest_browser.mjs";
const b=await openGame({freezeAtStart:true});
const {go,ev,send,wait,resize}=b;
const press=(code,down)=>send("Input.dispatchKeyEvent",{type:down?"keyDown":"keyUp",code,key:code});
const tap=async(...codes)=>{for(const k of codes){await press(k,true);await press(k,false);}};
const steps=n=>ev("__test.advance("+n+")");
const url="?campaign=gwen&tutorial=1&reading=1";
const load=async()=>{
  await go(url);
  await ev("import('./js/sfx.js').then(x=>{window.snd=x;})");
  await wait("__test.audio()?.musicId && document.querySelector('#hud.has-gauges canvas#battleHud')");
  await steps(4);
};
const options=async()=>{
  await tap("Escape");
  await wait("document.querySelector('.pause-stage.drawn') && !document.getElementById('overlay').hidden");
  await tap("ArrowUp","ArrowUp","Enter");
  await wait("document.querySelector('#gameOptions')?.dataset.page==='menu'");
};
const leave=async()=>{await tap("Escape","Escape","Escape");await wait("!__test.route().paused");};
const storage=()=>ev("JSON.parse(localStorage.getItem('odin.settings.1'))");
const probe=`{
  const original=AudioNode.prototype.connect;
  const edges=new WeakMap();
  const trace=node=>{
    const levels=[];
    for (let n=node;n;n=edges.get(n)) if(n instanceof GainNode) levels.push(Math.round(n.gain.value*1000)/1000);
    return levels;
  };
  window.effectLevels=[];
  const sources=[];
  window.levels=()=>sources.filter(x=>!x.mediaElement.paused)
    .map(x=>[x.mediaElement.src.split("decoded/").at(-1).split("/")[0],...trace(x)]);
  AudioNode.prototype.connect=function(target,...args){
    if (target===this.context.destination) {
      window.mixOut=this;
      const meter=window.outputMeter=this.context.createAnalyser();
      const mute=this.context.createGain();
      mute.gain.value=0;
      original.call(this,meter);
      original.call(meter,mute);
      original.call(mute,target);
      return target;
    }
    if(this instanceof MediaElementAudioSourceNode) sources.push(this);
    edges.set(this,target);
    return original.call(this,target,...args);
  };
  const start=AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start=function(...args){
    effectLevels.push(trace(this));
    return start.apply(this,args);
  };
  window.peak=()=>{
    const samples=new Float32Array(outputMeter.fftSize);
    outputMeter.getFloatTimeDomainData(samples);
    return samples.reduce((p,v)=>Math.max(p,Math.abs(v)),0);
  };
}`;
const radar=()=>ev(`(()=>{
 const pix=document.querySelector("#battleHud").getContext("2d").getImageData(570,38,6,54).data;
 return pix.filter((v,i)=>i%4===3 && v>32).length;
})()`);
const down="ArrowDown",left="ArrowLeft";
try {
  await send("Page.addScriptToEvaluateOnNewDocument",{source:probe});
  await resize(960,544);
  await load();
  assert((await radar())>35);
  await options();
  await tap("Enter",down,"ArrowRight",down,left,down,left,left,down,left,left,left,down,left,left,left,left);
  assert.equal(await ev("mixOut.channelCount"),1);
  await tap("Escape",down,"Enter","Enter","KeyU","Escape",down,"Enter",down,left);
  await leave();
  const {bgm,se,voice,drama,output,keys}=await storage();
  assert.deepEqual([bgm,se,voice,drama,output,keys.attack],[90,80,70,60,"MONO","KeyU"]);
  await steps(3);
  assert.equal(await radar(),0);
  await wait("__test.audio().musicPlaying && peak()>.0001");
  assert.deepEqual(await ev("levels()"),[["bgm",.31,.9,1]]);
  await ev("snd.setMusicScene({chapter:'Tutorial',battle:true})");
  await wait("levels().length===2");
  assert.deepEqual(await ev("levels()"),[["bgm",.31,.9,1],["bgm",.15,.8,1]]);
  await ev("snd.narrate('A1_1_1')");
  await wait("__test.audio().voice>.1");
  assert.deepEqual((await ev("levels()")).at(-1),["npc_re",.7,1]);
  await ev("snd.enterDramaAudio(true);snd.narrate('A1_2_1_0',0,'event')");
  await wait("__test.audio().eventMix && __test.audio().voice>.1");
  assert.deepEqual(await ev("levels()"),[["event",.6,1]]);
  await ev("snd.stopVoice();snd.enterDramaAudio(false)");
  console.log("PASS stereo→mono, live BGM, ambience, spoken line and premixed drama levels");
  await load();
  assert.deepEqual((await storage()).keys,keys);
  assert.equal(await radar(),0);
  await press("KeyJ",true);await steps(12);await press("KeyJ",false);
  assert.equal(await ev("__test.motion().name"),"IDLE");
  await ev("effectLevels.length=0");
  await press("KeyU",true);await steps(15);await press("KeyU",false);
  assert.equal(await ev("__test.motion().name"),"ATTACK");
  await wait("effectLevels.some(x=>x[1]===.7) && effectLevels.some(x=>x[1]===.8)");
  await steps(140);
  await options();
  await tap("Enter",down,left,down,...Array(9).fill(left));
  assert.equal(await ev("mixOut.channelCount"),2);
  await tap("Escape",down,"Enter","ArrowUp","Enter","Escape",down,"Enter",down,"ArrowRight");
  await leave();
  assert.equal((await storage()).keys.attack,"KeyJ");
  assert.equal((await storage()).bgm,0);
  await steps(3);assert((await radar())>35);
  await wait("__test.audio().musicPlaying && __test.audio().music>0.5 && peak()===0");
  assert.deepEqual(await ev("levels()"),[["bgm",.31,0,1]]);
  console.log("PASS radar pixels, remapped attack, distinct combat voice/SE gains, reset, silent advancing BGM");
  await ev(`localStorage.setItem("odin.settings.1",JSON.stringify({output:"X",bgm:-9,se:130,voice:40,radar:"false",keys:{...JSON.parse(localStorage.getItem("odin.settings.1")).keys,attack:"KeyC"}}))`);
  await load();
  await tap("ArrowLeft");
  await wait("__test.audio().musicPlaying");
  assert.deepEqual(await ev("levels()"),[["bgm",.31,1,1]]);
  assert.equal(await ev("mixOut.channelCount"),2);
  assert((await radar())>35);
  await press("KeyJ",true);await steps(12);await press("KeyJ",false);
  assert.equal(await ev("__test.motion().name"),"ATTACK");
  assert.deepEqual(b.errors,[]);
  console.log("PASS malformed levels and duplicate keyboard bindings are ignored");
} finally {await b.close();}
