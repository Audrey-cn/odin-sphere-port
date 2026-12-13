#!/usr/bin/env node
// Isolated Web Audio playback from NEW GAME. No microphone or system settings.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {openGame} from "./playtest_browser.mjs";
import {readJsonDisk} from "./lib/disk-json.mjs";

const source=readJsonDisk(new URL("../data/web/audio/decoded/audio_manifest.json",import.meta.url));
const cues=new Map(source.cues.filter(c=>c.container==="all_re").map(c=>[c.name,c]));
const waves=new Map(source.waveforms.filter(w=>w.container==="all_re").map(w=>[w.wave,w]));
const b=await openGame({freezeAtStart:true});
const {ev,send,go,wait}=b;
const phase=name=>wait(`document.querySelector('.game-stage')?.dataset.phase==="${name}"`);
const enter=async()=>{
  for (const type of ["keyDown","keyUp"]) await send("Input.dispatchKeyEvent",{type,code:"Enter",key:"Enter"});
};
const step=n=>ev(`__test.advance(${n})`);
const fresh=async()=>{
  await go("?menu=0&boot=0&bgm=off");
  await enter();
  await wait("document.getElementById('newGame')");
  await enter();
  await phase("enter");
};
async function expect(n,name) {
  const expected=cues.get(name).notes.map(({wave})=>waves.get(wave));
  await ev(`notes.length=0;__test.advance(${n})`);
  const actual=await wait(`__test.audio().lastCue==="${name}" && notes.length>=${expected.length} && notes`,3000);
  assert.equal(actual.length,expected.length,name);
  for (const [i,w] of expected.entries()) {
    assert(Math.abs(actual[i][0]-w.samples/w.rate)<.002,name+" wave "+w.wave);
    assert(actual[i][1]>0,name+" must contain audio");
  }
}
try {
  await send("Page.addScriptToEvaluateOnNewDocument",{source:`{
    // Match check_attic_cat's stationary branch. At tick 240 the cat
    // chooses a second idle and starts its 370-frame cue clock over.
    Math.random=()=>.99;
    window.notes=[];
    const connect=AudioNode.prototype.connect;
    AudioNode.prototype.connect=function(target,...args) {
      if (target!==this.context.destination) return connect.call(this,target,...args);
      const silent=this.context.createGain();
      silent.gain.value=0;
      connect.call(this,silent);connect.call(silent,target);
      return target;
    };
    const start=AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start=function(...args) {
      const result=start.apply(this,args);
      notes.push([this.buffer.duration,this.buffer.getChannelData(0).some(v=>Math.abs(v)>.001)]);
      return result;
    };
  }`});
  await fresh();
  await wait("__test.audio().loaded && __test.audio().samples>0");
  await step(74);
  assert.equal(await ev("__test.sfx().atticEnter || 0"),0);
  await expect(1,"ALICE_0403");
  await expect(81,"ALICE_0404");
  for (const n of [39,16,17,16]) await expect(n,"ALICE_0405");
  await step(365);
  assert.equal(await ev("__test.sfx().catMeow || 0"),0);
  await expect(1,"ALICE_0401");
  assert.equal(await ev("__test.sfx().atticStep"),4);
  await ev("document.getElementById('book-gwen').click()");
  await step(136);
  await expect(1,"ALICE_0419");
  await expect(34,"ALICE_0420");
  await expect(21,"ALICE_0419");
  await step(60);
  await phase("carry");
  await ev("document.getElementById('chair').click()");
  await step(127);
  await expect(1,"ALICE_0400");
  await expect(47,"ON_MEMORY_0630");
  await step(55);
  await phase("ask");
  await ev("document.getElementById('answerNo').click()");
  await step(15);
  await expect(1,"ON_MEMORY_0632");
  await expect(48,"ALICE_0415");
  await step(37);
  await phase("carry");
  console.log("PASS attic entry, exact PCM waves, walking, cat, book, chair and stand");
  await send("Network.setBlockedURLs",{urls:["*/data/web/attic-audio.json*","*/data/web/audio/*"]});
  await fresh();
  await step(370);
  await phase("free");
  assert.equal(await ev("notes.length"),0);
  assert.equal(await ev("__test.sfx().atticStep || 0"),0);
  assert.deepEqual(b.errors,[]);
  console.log("PASS no audio pack or timeline, no delayed audio or blocked interaction");
} finally {
  await b.close();
}
