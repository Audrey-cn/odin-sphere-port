#!/usr/bin/env node
// Verify actual Web Audio submissions and mix groups in an isolated context.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {openGame} from "./playtest_browser.mjs";
import {readJsonDisk} from "./lib/disk-json.mjs";

const read=name=>readJsonDisk(new URL("../data/web/"+name+".json",import.meta.url));
const sheet=read("action-audio"), cues=read("audio/runtime").actions.cues;
assert.equal(sheet.voices.length,245);
for (const name of ["MERCEDES_0268","GWENDLYN_0174","Moony"]) assert(sheet.voices.includes(name));
for (const name of ["MERCEDES_0257","MERCEDES_0260","MERCEDES_0262","OSWALD_0340","VELBET_0350"])
  assert(!sheet.voices.includes(name));
assert.deepEqual(cues.MERCEDES_0260,[[[537,0],[537,0]]]);

function observe() {
  localStorage.setItem("odin.settings.1",JSON.stringify({se:80,voice:30}));
  const files=new WeakMap(),edges=new WeakMap(),loaded=new Set(),rows=[];
  window.meter={loaded,rows};
  const bytes=Response.prototype.arrayBuffer,decode=BaseAudioContext.prototype.decodeAudioData;
  Response.prototype.arrayBuffer=async function(...args) {
    const buf=await bytes.apply(this,args),id=this.url.match(/all_re\/(\d+)\.wav/);
    if (id) files.set(buf,+id[1]);
    return buf;
  };
  BaseAudioContext.prototype.decodeAudioData=async function(buf,...args) {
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
    edges.set(this,dest);
    return connect.call(this,dest,...args);
  };
  const start=AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start=function(...args) {
    const gain=edges.get(this),bus=edges.get(gain);
    const row={wave:files.get(this.buffer),volume:Math.round(gain.gain.value*1000),
      group:Math.round(bus.gain.value*100),peak:0};
    rows.push(row);
    const meter=this.context.createAnalyser();
    meter.fftSize=16384;
    connect.call(gain,meter);
    const values=new Float32Array(meter.fftSize);
    const timer=setInterval(()=>{
      meter.getFloatTimeDomainData(values);
      for (const v of values) row.peak=Math.max(row.peak,Math.abs(v));
      if (row.peak>.0001) clearInterval(timer);
    },20);
    this.addEventListener("ended",()=>setTimeout(()=>clearInterval(timer),100));
    return start.apply(this,args);
  };
}

const b=await openGame({freezeAtStart:true});
const {ev,go,wait,send}=b;
const key=(code,down)=>send("Input.dispatchKeyEvent",{type:down?"keyDown":"keyUp",code,key:code});
const step=n=>ev("__test.advance("+n+",false);__test.shots()");
const selected="meter.rows.filter(r=>[421,422,533,535,537,540,545,256].includes(r.wave))";
const samples=()=>ev(selected);
async function check(expected) {
  const rows=await samples();
  const sort=entries=>entries.sort(([w],[v])=>w-v);
  assert.deepEqual(sort(rows.map(r=>[r.wave,r.volume,r.group])),sort(expected),JSON.stringify(rows));
  await wait(selected+".every(r=>r.peak>.0001)",4000);
  await ev("meter.rows.length=0");
}
const warm="__test.audio().loaded && [421,422,533,535,537,540,545,256].every(n=>meter.loaded.has(n))";
const normal=[[535,260,80],[533,260,80]], impact=[[540,260,80]];
async function shoot(id,delay,hold=0,enemy=false) {
  await ev("__test.reset();__test.clearProps();__test.clearEnemies();__test.place(-185);meter.rows.length=0");
  if (enemy) await ev("__test.spawnEnemy('elfknight',145);true");
  await step(delay);
  if (hold) await key("ArrowDown",true);
  await key("KeyJ",true);
  if (hold) {
    await step(7);
    assert.equal((await samples()).length,0);
    await step(1);
    await wait(selected+".length>=2");
    await step(hold-8);
    await check([[421,208,80],[422,208,80]]);
    await key("KeyJ",false);
  }
  const first=await step(1);
  await key(hold?"ArrowDown":"KeyJ",false);
  assert.deepEqual(first.live.map(row=>row.id),Array(id===269?4:1).fill(id));
  await step(1);
  await check(id===269?[[537,260,80],[537,260,80],[545,260,30]]:normal);
}
try {
  await send("Page.addScriptToEvaluateOnNewDocument",{source:"("+observe.toString()+")()"});
  await b.resize(960,544);
  await go("?practice=1&char=mercedes&scene=none&bgm=off");
  await wait(warm);
  for (const [id,delay,hold] of [[267,1],[272,40],[305,1,27],[269,1,72]]) {
    await shoot(id,delay,hold);
    const life=read("powers/rapid/rapid").arrows[id].life;
    assert.equal((await step(life-3)).live.length,id===269?4:1);
    assert.deepEqual(await samples(),[]);
    assert.equal((await step(1)).live.length,0);
    await check(id===269?Array(4).fill([[540,234,80],[256,130,80]]).flat():impact);
    await step(40);
    assert.deepEqual(await samples(),[]);
    console.log("PASS",id,"launch, continuous flight, terminal effects and cleanup");
  }
  await shoot(272,40,0,true);
  let contact=false;
  for (let i=0;i<23;i++) {
    const state=await step(1);
    if (state.effects.includes("HIT_L")) {contact=true;break;}
  }
  assert(contact);
  await check(impact);
  await step(40);assert.deepEqual(await samples(),[]);

  // Temporary skill unlock in this test context, using the ordinary skill key.
  await go("?campaign=mercedes&mode=explore&bgm=off");
  await ev(`{
    const name="odin.room.1.mercedes",save=JSON.parse(localStorage.getItem(name));
    save.inventory.powers={current:45,ranks:{45:1},pp:99,pow:10000};
    localStorage.setItem(name,JSON.stringify(save));
  }`);
  await go("?campaign=mercedes&resume=1&bgm=off");
  await wait(warm);
  await ev("__test.clearEnemies();__test.clearProps();meter.rows.length=0");
  await key("KeyC",true);await key("KeyC",false);
  await step(37);
  assert.equal(await ev("__test.motion().rapid"),9);
  await check(Array(9).fill([535,260,80]));
  await step(264);
  assert.deepEqual(await samples(),[]);
  await step(36);
  await check(Array(9).fill(impact[0]));
  // SkillShots keeps the same actor until the impact animation retires.
  await step(40);
  assert.equal(await ev("__test.motion().rapid"),0);
  assert.deepEqual(await samples(),[]);
  assert.deepEqual(b.errors,[]);
  console.log("PASS enemy contact, OTM categories, charge, skill 45 × 9 out / hit");
} finally {await b.close();}
