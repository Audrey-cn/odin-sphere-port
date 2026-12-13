#!/usr/bin/env node
// Real rAF and Web Audio, in an isolated page. Mute only this page after
// measuring scheduling. Observe logical ticks at source.start(), including
// render frames which consume multiple simulation steps.
import assert from "node:assert/strict";
import {openGame} from "./playtest_browser.mjs";

const b = await openGame({freezeAtStart:true});
const {send,ev,wait,go,resize}=b;
const arrow=down=>send("Input.dispatchKeyEvent",{
  type:down?"keyDown":"keyUp",code:"ArrowRight",key:"ArrowRight",
});
function probe() {
  const connect=AudioNode.prototype.connect;
  AudioNode.prototype.connect=function(target,...rest) {
    if (target!==this.context.destination) return connect.call(this,target,...rest);
    const mute=this.context.createGain();
    mute.gain.value=0;
    connect.call(this,mute);
    connect.call(mute,target);
    return target;
  };
  const wave=new WeakMap(), loaded=new Set();
  const captures=[];
  window.footfalls={captures,loaded};
  const bytes=Response.prototype.arrayBuffer, decode=AudioContext.prototype.decodeAudioData;
  Response.prototype.arrayBuffer=async function(...args) {
    const data=await bytes.apply(this,args);
    const hit=this.url.match(/all_re\/(\d+)\.wav/);
    if (hit) wave.set(data,Number(hit[1]));
    return data;
  };
  AudioContext.prototype.decodeAudioData=async function(blob,...args) {
    const audio=await decode.call(this,blob,...args), id=wave.get(blob);
    if (id) { wave.set(audio,id); loaded.add(id); }
    return audio;
  };
  const start=AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start=function(at,...args) {
    const value=start.call(this,at,...args);
    captures.push([__dbg.steps,wave.get(this.buffer),at,__test.motion().name]);
    return value;
  };
}

try {
  await resize(800,450);
  await send("Page.addScriptToEvaluateOnNewDocument",{source:"("+probe.toString()+")()"});
  // RE MOVE_2 slots 2/3 carry two layers. Slots 0/1 have only the sole.
  for (const [hero,[first,ids]] of Object.entries({gwen:[10,[959,961]],cornelius:[14,[959]],
      mercedes:[16,[960]],oswald:[13,[959,961]],velvet:[11,[960]]})) {
    await go("?practice=1&scene=none&bgm=off&char="+hero);
    await ev("__test.reset();__test.clearEnemies();__test.clearProps();__test.place(0);true");
    // First user gesture unlocks the AudioContext. The frozen test clock
    // leaves the interval between taps unchanged while decoding finishes.
    await arrow(true); await arrow(false);
    await wait("[959,960,961,962,965].every(id=>footfalls.loaded.has(id))");
    await arrow(true);
    await ev("__test.freeze(false)");
    await wait("__dbg.steps > "+first);
    await arrow(false);
    const starts=await ev("footfalls.captures.filter(([,id])=>[959,960,961,962,965].includes(id))");
    assert.deepEqual(starts.filter(([t])=>t<=first).map(([tick,id,,pose])=>[tick,id,pose]),
      ids.map(id=>[first,id,"RUN"]),hero+" native OTM scheduling");
    assert(!starts.some(([,id])=>id===965),"jump sound overlaid on run");
    console.log("PASS",hero,"first source contact",first,ids);
  }
  assert.deepEqual(b.errors,[]);
} finally {await b.close();}
