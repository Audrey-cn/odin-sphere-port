#!/usr/bin/env node
// Probe source geometry and decoded footfall waves. Use a disposable profile
// and place the hero at known points in five rooms to isolate surface choice.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {openGame} from "./playtest_browser.mjs";
import {floorMaterial} from "../src/js/action-audio.js";
import {readJsonDisk} from "./lib/disk-json.mjs";

const read=k=>readJsonDisk(new URL("../data/web/"+k+".json",import.meta.url));
const materials=read("surfaces"),audio=read("action-audio"),runtime=read("audio/runtime");
const stages=read("scenes/stage_motion").scenes;
let rows=0;
for(const [id,columns] of Object.entries(materials.scenes)){
  const m=stages[id];
  rows+=columns.length;
  assert.equal(m.floors.length,columns.length);
  for(const column of columns) assert(Number.isInteger(column) && column>=0 && column<=4);
}
assert.equal(rows,11853);
const stack={floors:[[0,0,200,0],[0,-100,200,-100]],floorTypes:[0,1]};
assert.equal(floorMaterial(stack,[1,2],30,100),2);
assert.equal(floorMaterial(stack,[1,2],30,0),1);
assert.equal(floorMaterial(stack,[1,2],30,50),0);
assert.equal(floorMaterial(stack,null,30,0),0);

const b=await openGame({freezeAtStart:true});
const {go,send,ev,wait}=b;
function probe() {
  const data=new WeakMap(), loaded=new Set(), events=[];
  window.floorSound={loaded,events};
  const get=Response.prototype.arrayBuffer;
  Response.prototype.arrayBuffer=async function(...args) {
    const result=await get.apply(this,args),match=this.url.match(/all_re\/(\d+)\.wav/);
    if(match)data.set(result,+match[1]);
    return result;
  };
  const decode=AudioContext.prototype.decodeAudioData;
  AudioContext.prototype.decodeAudioData=async function(bytes,...args) {
    const buffer=await decode.call(this,bytes,...args),id=data.get(bytes);
    if(id){loaded.add(id);data.set(buffer,id);}
    return buffer;
  };
  const start=AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start=function(...args) {
    const result=start.apply(this,args);
    events.push([__dbg.steps,data.get(this.buffer),__test.motion().material]);
    return result;
  };
  const connect=AudioNode.prototype.connect;
  AudioNode.prototype.connect=function(node,...args) {
    if(node!==this.context.destination)return connect.call(this,node,...args);
    const mute=this.context.createGain();
    mute.gain.value=0;
    connect.call(this,mute);connect.call(mute,node);return node;
  };
}
try {
  await send("Page.addScriptToEvaluateOnNewDocument",{source:"("+probe.toString()+")()"});
  await b.resize(960,540);
  for(const [node,x,y,column] of [[2,1200,28.5,0],[6,900,0,1],[37,856,28.5,2],[21,900,0,3],[120,350,0,4]]) {
    await go("?campaign=gwen&node="+node+"&mode=explore&bgm=off");
    await wait("__test.audio().loaded");
    const name=audio.surfaces[3][column];
    const expected=runtime.actions.cues[name][0].map(row=>row[0]);
    await ev("__test.reset();__test.place("+x+","+y+")");
    await send("Input.dispatchKeyEvent",{type:"keyDown",key:"ArrowRight",code:"ArrowRight"});
    await wait(JSON.stringify(expected)+".every(n=>floorSound.loaded.has(n))");
    const actual=await ev("__test.advance(10); floorSound.events");
    assert.deepEqual(actual,expected.map(id=>[8,id,column]),JSON.stringify({node,x,y,name,actual,pose:await ev("__test.motion()")}));
    if(column===4) {
      await ev("__test.advance(110)");
      const logs=await ev("floorSound.events");
      assert(logs.some(([tick,id,col])=>tick>=86 && col===1 && [976,975].includes(id)),JSON.stringify(logs));
      console.log("PASS grass -> hard floor while walking",logs);
    }
    await send("Input.dispatchKeyEvent",{type:"keyUp",key:"ArrowRight",code:"ArrowRight"});
    console.log("PASS",node,name,actual);
  }
  assert.deepEqual(b.errors,[]);
} finally {await b.close();}
