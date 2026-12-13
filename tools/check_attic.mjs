// Deterministic tests over the actual baked tracks, independent of rendering.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {Attic,CHAIR,SHELF} from "../src/js/attic.js";
import {readJsonDisk} from "./lib/disk-json.mjs";
const {clips,poses}=readJsonDisk(new URL("../data/web/menu/Alice/rig.json",import.meta.url));
const schedule=readJsonDisk(new URL("../data/web/attic-audio.json",import.meta.url));
const heard=[];
const make=random=>new Attic({clips,books:[0],selected:0,catRandom:()=>.99,schedule,sound:k=>heard.push(k),random});
const to=(a,phase)=>{
  const path=[];
  for (let i=0;i<1000;i++) {
    if(a.phase===phase) return path;
    if (path.at(-1)!==a.pose) path.push(a.pose);
    a.step(1);
  }
  throw Error("Expected "+phase+" at "+a.phase+" "+path);
};
for (const i of [-1,0]) {
  const a=make(), p=i===-1?"AC_":"AB_";
  a.approach(i);
  const pickup=to(a,"carry");
  assert(pickup.includes(p+"PICK_END"));
  assert.equal(a.picked,i);
  const x=a.x;
  a.direction(1);a.step(54);
  assert(a.x>x+35);
  assert.equal(a.pose,p+"MOVE_2");
  a.direction(-1);a.step(35);
  assert.equal(a.face,-1);assert(a.x<x+54);
  a.direction(0);
  a.use();
  const seq=to(a,"ask");
  assert(seq.includes(p+"SIT_2"));
  assert(seq.includes(p+"SIT_1B"));
  assert.equal(a.face,-1);
  assert.equal(a.x,CHAIR);
  assert.equal(a.picked,i);
  a.cancel();
  if (i===-1) {
    assert.equal(a.phase,"seated");assert.equal(a.picked,-1);
    a.drop();to(a,"seated");assert.equal(a.picked,null);
    a.direction(-1);a.step(30);a.direction(0);assert.equal(a.phase,"seated");
    a.drop();to(a,"free");a.take(-1);
  }
  to(a,"carry");
  a.use();to(a,"ask");a.accept();
  assert.equal(a.phase,"open");
  a.close();
  a.drop();if (i===-1) {to(a,"seated");a.drop();}to(a,"free");
  assert.equal(a.picked,null);
  assert(Math.abs(a.x-a.positions.get(i))<55);
  assert.equal(a.nearest(),i);
}
const immediate=make();
immediate.take(0);immediate.use();to(immediate,"ask");
immediate.cancel();to(immediate,"carry");
immediate.direction(-1); immediate.step(143);immediate.direction(0);
const dx=immediate.x;
immediate.drop();to(immediate,"free");
assert(Math.abs(immediate.positions.get(0)-dx)<10,"drop at feet");
immediate.shelf();to(immediate,"shelfAsk");
assert.equal(immediate.x,SHELF);immediate.cancel();to(immediate,"free");
for (const key of ["atticRustle","bookPickup","atticStep","sit","stand","pageOpen","pageClose"])
  assert(heard.includes(key),key);
for (const {tracks} of Object.entries(clips).filter(([k])=>k.startsWith("AB_")).map(([,c])=>c)) for (const t of tracks) for (const [,n] of t.keys) {
  const variants=poses[n].filter(q=>q.variant!=null).map(q=>q.variant);
  if (variants.length) assert.equal(new Set(variants).size,7);
}
console.log("PASS Alice carry both ways, turn, sit, cancel, accept, put down, shelf, sounds and cover masks");
const full=new Attic({clips,books:[0,1,2,3,4,5,6],selected:6,catRandom:()=>0,sound:()=>{}});
const catMoves=new Set();
for (let i=0;i<440;i++) {full.step(1);catMoves.add(full.catPose);}
assert(catMoves.has("CAT_MOVE_1") && catMoves.has("CAT_MOVE_2") && catMoves.has("CAT_MOVE_END"));
full.take(6);to(full,"carry");full.direction(-1);full.step(116);full.direction(0);full.drop();to(full,"free");
full.step(340);
const ordered=[...full.positions.entries()].filter(([id])=>id>=0).map(([,x])=>x).sort((a,b)=>a-b);
assert(ordered.every((x,i)=>i===0 || x-ordered[i-1]>=69.9));
for (const id of [0,1,2,3,4,5,6,-1]) {
  full.approach(id);to(full,"carry");assert.equal(full.picked,id);full.drop();to(full,"free");full.step(200);
}
console.log("PASS seven books remain accessible after drops, original cat walk off cover");

// Countdown continues past the ordinary FMBS loop, across 20 to 40 s.
for (const [i,name,duration] of [[null,"ALICE_",377],[-1,"AC_",188],[0,"AB_",421]]) {
  const rolls=[0,.999999];
  const a=make(()=>rolls.shift()??0);
  if (i!==null) {a.approach(i);to(a,"carry");}
  a.step(1199);
  assert.equal(a.pose,name+"IDLE");
  const events=[];
  a.sound=(key,level)=>{if (a.pose===name+"IDLE_B" && key!=="catMeow") events.push([a.frame,key,level]);};
  a.step(1);
  assert.equal(a.pose,name+"IDLE_B");
  assert.equal(a.duration,duration);
  a.step(duration);
  assert.deepEqual(events,i===null?[[6,"aliceIdle",90],[264,"aliceIdle",70]]:i<0?[[132,"atticRustle",80]]:[]);
  if (i===0) {
    a.step(270);
    assert.equal(a.pose,"AB_IDLE_B");
    assert.equal(a.draw().find(row=>row[1]===a.pose).at(-1),0);
  } else {
    a.step(2399);
    assert.equal(a.pose,name+"IDLE");
    a.step(1);
    assert.equal(a.pose,name+"IDLE_B");
  }
  assert.equal(a.picked,i);
  a.direction(-a.face);a.step(1);
  assert.equal(a.pose,name+"MOVE_1B");
  if (i===-1) {
    a.direction(0);a.drop();to(a,"free");
    assert.equal(a.positions.get(-1),a.x-43);
  }
}
for (const [x,key] of [[CHAIR,"byChair"],[SHELF,"byShelf"]]) {
  const a=make();
  for (const side of [-1,1]) {
    a.x=x+50*side;assert.equal(a[key],false);
    a.x=x+49.9*side;assert.equal(a[key],true);
  }
}
console.log("PASS three standing idle variants, source audio, interruption, cat release and room proximity");

// Exercise all source cues whose clips are in the menu bank.
const test=make();
let visits=0;
for (const [pose,events] of Object.entries(schedule.clips)) {
  if (!clips[pose]) {
    assert.equal(pose,"END_BOOK_B");
    continue;
  }
  const actual=[];
  let frame=-1;
  test.sound=(key,level)=>actual.push([frame,key,level]);
  const length=Math.max(...clips[pose].tracks.map(t=>t.length));
  while (++frame<length) test.sounds(pose,frame-1,frame);
  assert.deepEqual(actual,events.map(e=>e.slice(0,3)),pose);
  visits+=actual.length;
}
assert.equal(visits,63);
for (const held of [null,-1,0]) {
  const a=make();
  a.picked=held;
  a.idle();
  a.x=50;
  const ticks=[];
  a.sound=k=>{ if (k==="atticStep") ticks.push(a.frame); };
  a.direction(1);
  while (a.action!=="MOVE_2" && a.time<45) a.step(1);
  assert.equal(a.action,"MOVE_2");
  a.step(100);a.step(.5);a.step(.5);a.step(99);
  assert.deepEqual(ticks,Array.from({length:12},(_,i)=>Math.ceil(((held===null?14:10)+i*28)/1.7)));
  a.direction(-1);a.step(1);
  assert.equal(a.action,"MOVE_1B");
  const n=ticks.length;
  a.step(a.duration);
  assert.equal(ticks.length,n,"no footsteps during turns");
  a.step(10);
  assert.equal(ticks.at(-1),held===null?9:6);
}
const skip=make();
heard.length=0;skip.enter();skip.step(74);skip.skipEntry();skip.step(120);
assert.deepEqual(heard,[],"no queued entry sounds after skip");
const cat=make();
heard.length=0;cat.positions.set(-1,cat.x);
cat.take(-1);cat.step(63);cat.drop();to(cat,"free");
assert.deepEqual(heard,["atticRustle","atticRustle"],"no meow on pickup or return");
console.log("PASS 63 menu notes, intro and two loops, turn, skip and cat pickup");
