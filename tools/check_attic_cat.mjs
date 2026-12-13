#!/usr/bin/env node
// The real menu bank and sound timeline, with reproducible Socrates choices.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {Attic} from "../src/js/attic.js";
import {readJsonDisk} from "./lib/disk-json.mjs";

const load=file=>readJsonDisk(new URL("../data/web/"+file,import.meta.url));
const {clips}=load("menu/Alice/rig.json");
const schedule=load("attic-audio.json");
function make(rolls=[],books=[0]) {
  const heard=[];
  const a=new Attic({clips,schedule,books,selected:0,random:()=>.99,
    catRandom:()=>rolls.shift()??.99,
    sound:(key,level)=>{if(key==="catMeow") heard.push([a.time,a.catPose,a.catTime,level]);}});
  a.heard=heard;
  return a;
}
function until(a,test,max=800) {
  for (let i=0;i<max && !test();i++) a.step(1);
  assert(test(),[a.time,a.phase,a.pose,a.catPose,a.x,a.positions.get(-1)].join(" "));
}
for (const [roll,ticks] of [[0,120],[.5,180],[.9999,240]]) {
  const a=make([roll,.99,.1,.95]);
  a.enter();
  a.step(ticks-1);
  assert.equal(a.positions.get(-1),450);
  assert.equal(a.catPose,"CAT_IDLE");
  a.step(1);
  assert.equal(a.catPose,"CAT_TURN");
  assert.equal(a.catFace,-1);
  a.step(35);assert.equal(a.catPose,"CAT_TURN");
  a.step(1);assert.equal(a.catPose,"CAT_MOVE_2");
  assert.equal(a.catSpeed,1.6);
  until(a,()=>a.catPose==="CAT_MOVE_END");
  assert(a.x===85 && a.positions.get(-1)-a.x<40);
  a.step(1);assert.equal(a.catSpeed,1.3);
  a.step(14);
  assert.equal(a.catPose,"CAT_IDLE");
  assert(Math.abs(a.positions.get(-1)-a.x-35)<2);
}
console.log("PASS cat starts during entry, turns toward live Alice and brakes on arrival");

for (const [roll,pose,duration] of [[0,"CAT_IDLE_B",159],[.5,"CAT_IDLE_C",175],[.99,"CAT_IDLE_E",680]]) {
  const a=make([.99,0,.95,roll]);
  a.step(120);assert.equal(a.catPose,pose);
  a.step(duration-1);assert.equal(a.catPose,pose);
  assert.equal(a.positions.get(-1),450);
  a.step(1);
  assert.equal(a.catPose,"CAT_IDLE");
  assert.deepEqual(a.heard,[]);
}
const quiet=make();
quiet.step(240+369);
assert.deepEqual(quiet.heard,[]);
quiet.step(2);
assert.deepEqual(quiet.heard,[[610,"CAT_IDLE",370,80]]);
console.log("PASS three distinct idle poses including full 680-frame rest and idle OTM meow");

for (const [dx,greet] of [[14.99,false],[15,true],[60,true],[60.1,false],[-40,false]]) {
  const a=make([0,.99,.9,.1]);
  a.x=450+dx;
  a.step(120);
  assert.equal(a.catPose==="CAT_IDLE_D",greet);
  assert.equal(a.pose==="ALICE_IDLE_C",greet);
  if (!greet) continue;
  a.step(29);assert.deepEqual(a.heard,[]);
  a.step(1);assert.deepEqual(a.heard,[[150,"CAT_IDLE_D",30,80]]);
  a.step(219);assert.equal(a.catPose,"CAT_IDLE");
  assert.equal(a.pose,"ALICE_IDLE_C");
  a.step(24);assert.equal(a.pose,"ALICE_IDLE");
}
const leaving=make([.99,0,.1]);
leaving.x=480;leaving.step(120);
assert.equal(leaving.catPose,"CAT_IDLE_D");
leaving.direction(-1);leaving.step(1);
assert(leaving.catTime>=223 && leaving.pose.startsWith("ALICE_MOVE"));
leaving.step(30);
assert.deepEqual(leaving.heard,[],"no stale greeting when Alice walks away");
console.log("PASS two greeting paths, facing and range, Alice reply, OTM and interrupted exit");

const chase=make([0,.99,.45,.9,.78]);
chase.step(120);
assert.equal(chase.catPose,"CAT_MOVE_1");
chase.approach(-1);
chase.step(30);
assert.equal(chase.catPose,"CAT_MOVE_2");
assert(chase.positions.get(-1)>490 && chase.catFace===1);
assert.equal(chase.target.x,chase.positions.get(-1));
until(chase,()=>chase.phase==="carry");
assert.equal(chase.picked,-1);
assert.equal(chase.x,chase.positions.get(-1));
const heldAt=chase.x;
chase.step(710);
assert.equal(chase.positions.get(-1),heldAt);
assert.deepEqual(chase.heard,[]);
chase.drop();
until(chase,()=>chase.phase==="free");
chase.step(611);
assert.equal(chase.heard[0]?.[1],"CAT_IDLE","release resumes independent cat timeline");

const seven=make([],[0,1,2,3,4,5,6]);
seven.positions.set(-1,seven.positions.get(3));
seven.approach(3);
until(seven,()=>seven.phase==="carry");
assert.equal(seven.picked,3);
const asleep=make([.99,0,.99,.99]);
asleep.step(310);
assert.equal(asleep.catPose,"CAT_IDLE_E");
asleep.approach(-1);
until(asleep,()=>asleep.phase==="pickup");
assert.equal(asleep.catTime,635);
until(asleep,()=>asleep.phase==="carry");
assert.equal(asleep.picked,-1);
console.log("PASS moving and resting cat pickup, held silence, release and overlapping book target");
