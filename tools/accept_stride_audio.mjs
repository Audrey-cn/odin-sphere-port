#!/usr/bin/env node
// Exercise real decoding and scheduling in a disposable browser context.
// Only the final signal in this page is silenced. No global audio settings.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {openGame} from "./playtest_browser.mjs";
import {readJsonDisk} from "./lib/disk-json.mjs";

const read=id=>readJsonDisk(new URL("../data/web/"+id+".json",import.meta.url));
const bank=read("audio/runtime"),sheet=read("action-audio");
const waves=name=>bank.actions.cues[name][0].map(([wave])=>wave);
const snow=([,slot])=>waves(sheet.surfaces[slot][2]);
const [left,right]=sheet.heroes.gwen.RUN.map(snow);
assert.deepEqual([left,right],[[989,991],[990,992]]);

function observe() {
  const files=new WeakMap(),loaded=new Set(),rows=[],streams=[],events=new WeakMap();
  window.meter={loaded,rows,streams};
  const bytes=Response.prototype.arrayBuffer,decode=BaseAudioContext.prototype.decodeAudioData;
  Response.prototype.arrayBuffer=async function(...args){
    const buf=await bytes.apply(this,args),id=this.url.match(/all_re\/(\d+)\.wav/);
    if (id) files.set(buf,+id[1]);
    return buf;
  };
  BaseAudioContext.prototype.decodeAudioData=async function(buf,...args){
    const clip=await decode.call(this,buf,...args),id=files.get(buf);
    if (id!=null) {files.set(clip,id);loaded.add(id);}
    return clip;
  };
  const connect=AudioNode.prototype.connect;
  AudioNode.prototype.connect=function(dest,...args) {
    if (dest===this.context.destination) {
      const sink=this.context.createGain();
      sink.gain.value=0;
      connect.call(this,sink);
      connect.call(sink,dest);
      return dest;
    }
    const media=this instanceof MediaElementAudioSourceNode?this.mediaElement:null;
    if (media || this instanceof AudioBufferSourceNode) {
      const row=media ? {file:new URL(media.src).pathname.split("/data/web/audio/")[1]} :
        {wave:files.get(this.buffer),tick:__dbg.steps,clip:__test.motion().name};
      events.set(this,row);
      if (media) streams.push(row);
      const meter=this.context.createAnalyser();
      meter.fftSize=16384;
      connect.call(dest,meter);
      row.peak=0;
      const data=new Float32Array(meter.fftSize);
      const timer=setInterval(()=>{
        meter.getFloatTimeDomainData(data);
        for (const s of data) row.peak=Math.max(row.peak,Math.abs(s));
        if (row.peak>.00001 || (media && !media.src)) clearInterval(timer);
      },25);
      if (!media) this.addEventListener("ended",()=>setTimeout(()=>clearInterval(timer),100));
    }
    return connect.call(this,dest,...args);
  };
  const start=AudioBufferSourceNode.prototype.start,stop=AudioBufferSourceNode.prototype.stop;
  AudioBufferSourceNode.prototype.start=function(at,...args) {
    const out=start.call(this,at,...args);
    const row=events.get(this);
    if (row) rows.push(Object.assign(row,{at,now:this.context.currentTime}));
    return out;
  };
  AudioBufferSourceNode.prototype.stop=function(...args) {
    const row=events.get(this);
    if (row) row.stop=this.context.currentTime;
    return stop.apply(this,args);
  };
}

const b=await openGame({freezeAtStart:true});
const {send,go,ev,wait}=b;
const key=(code,down)=>send("Input.dispatchKeyEvent",{code,key:code,type:down?"keyDown":"keyUp"});
async function tap(code) {await key(code,true);await key(code,false);}
const steps='meter.rows.filter(r=>r.clip==="RUN" && [989,990,991,992].includes(r.wave))';
function checkSteps(rows) {
  assert(rows.length>=4 && rows.length%2===0);
  for (let i=0;i<rows.length;i+=2) {
    const [a,b]=rows.slice(i,i+2);
    assert.deepEqual([a.wave,b.wave],i%4?right:left);
    assert.equal(a.tick,b.tick);
    assert.equal(a.at,b.at,"sole and equipment split");
    if (i) assert(a.at-rows[i-2].at>=.07499,"two feet collapsed onto one transient");
  }
}

async function snowRun() {
  await go("?campaign=gwen&node=37&mode=explore");
  await ev("__test.reset();__test.clearEnemies();__test.clearProps();__test.place(856,28.5)");
  await tap("ArrowRight");
  await wait("[989,990,991,992].every(n=>meter.loaded.has(n))");
  await key("ArrowRight",true);
  // A display frame can consume 15 fixed ticks, covering both contacts.
  await ev("__test.advance(4,false);__test.advance(15,false)");
  await wait(steps+".length===4 && "+steps+".every(r=>r.peak>.00001)",5000);
  const burst=await ev(steps);
  checkSteps(burst);
  assert.deepEqual(burst.map(r=>r.tick),[10,10,18,18]);
  await new Promise(resolve=>setTimeout(resolve,140));
  await ev("__test.advance(7,false)");
  const next=(await ev(steps)).at(-2);
  assert.equal(next.tick,26);
  assert(next.at<=next.now+.005,"normal gait was delayed");
  // Repeat under the real display clock, without forcing a frame stall.
  await ev("__test.freeze(false)");
  await wait("__dbg.steps>=100");
  await ev("__test.freeze(true)");
  await key("ArrowRight",false);
  const run=await ev(steps);
  checkSteps(run);
  console.log("PASS snow RUN",run.length/2,"contacts, first gap",Math.round(1000*(burst[2].at-burst[0].at)),"ms");

  for (const interrupt of ["release","jump","bag"]) {
    await ev(`__test.reset(); __test.place(856,28.5); meter.rows.length=0;
      __test.setKey("ArrowRight",true);__test.setKey("ArrowRight",false);
      __test.setKey("ArrowRight",true);__test.advance(4,false);`);
    // Interrupt within this task, before the queued second step can start.
    const stop=interrupt==="release"?'__test.setKey("ArrowRight",false);__test.advance(1,false)':
      interrupt==="jump"?'__test.setKey("Space",true);__test.advance(1,false)':
      'document.querySelector("#ringKey").click()';
    await ev("__test.advance(15,false);"+stop);
    const rows=await ev(steps);
    checkSteps(rows);
    assert(rows.slice(2).every(r=>r.stop<r.at),interrupt+" missed pending step");
    assert(rows.slice(0,2).every(r=>r.stop==null),"clipped existing contact");
    await new Promise(resolve=>setTimeout(resolve,150));
    assert((await ev(steps)).slice(2).every(r=>r.peak===0),interrupt+" late step audible");
    await ev('__test.setKey("ArrowRight",false);__test.setKey("Space",false)');
  }
  console.log("PASS pending footsteps cancelled on release, jump and inventory");
}

async function mapVisit() {
  await go("?campaign=gwen&chapter=4");
  await wait("__test.audio().loaded && __test.audio().musicId==='BGM43'");
  await tap("KeyM");
  assert(await ev("__test.route().paused"));
  const mark=await ev("meter.rows.length");
  await tap("KeyM");
  await wait("document.querySelector('#travelQuestion')");
  await wait("meter.rows.length>"+mark+" && meter.rows["+mark+"].peak>.00001");
  const hits=await ev("meter.rows.slice("+mark+").map(r=>r.wave)");
  assert.deepEqual(hits,waves("ON_MEMORY_0805"),"confirm overlapped cancel");
  await tap("KeyF");
  await wait("document.querySelector('#worldAtlas section')?.dataset.chapter==='4' && __test.audio().musicId==='BGM04' && __test.audio().music>.25");
  const from=await ev("meter.streams.length-1");
  await tap("KeyJ");
  await tap("KeyF");
  await wait("!__test.route().switching && __test.route().scene==='Area40' && __test.audio().music>.25");
  await wait("meter.streams.slice("+from+").slice(-2).every(r=>r.peak>.00001)");
  const streams=await ev("meter.streams.slice("+from+")");
  assert.deepEqual(streams.map(s=>s.file),["BGM04","BGM19","AMB27"].map(k=>bank.bgm[k]));
  assert(streams.every(s=>s.peak>.00001));
  console.log("PASS M M F J F, confirm only, BGM04 directly to BGM19 and AMB27");
}

try {
  await send("Page.addScriptToEvaluateOnNewDocument",{source:"("+observe.toString()+")()"});
  await b.resize(960,540);
  await snowRun();
  await mapVisit();
  assert.deepEqual(b.errors,[]);
} catch (error) {
  console.error(error,b.errors,await ev("({motion:__test.motion(),audio:__test.audio(),rows:meter.rows.slice(-8),streams:meter.streams})").catch(()=>null));
  process.exitCode=1;
} finally {
  await b.close();
}
