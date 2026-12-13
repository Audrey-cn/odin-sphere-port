#!/usr/bin/env node
// Fixed 60 Hz input. The only seeded ability is loaded through the ordinary
// exploration save reader, in a temporary browser context.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {openGame} from "./playtest_browser.mjs";
import {Abilities} from "../src/js/growth.js";
import {readJsonDisk} from "./lib/disk-json.mjs";

const file=p=>readJsonDisk(new URL("../data/web/"+p+".json",import.meta.url));
const b=await openGame({freezeAtStart:true});
const {ev,go,shot}=b;
const frame=async (n=1,draw=false)=>ev(`(()=>{
  const r=__test.advance(${n},${draw}),m=__test.motion();
  return {x:r.x,y:r.y,cam:r.camY,ground:r.grounded,vy:r.vy,hp:r.hp,face:r.facing,
    name:m.name,frame:m.frame,layers:m.layers,hidden:m.hidden,invulnerable:m.invulnerable};
})()`);
const press=(code,v=true)=>ev(`__test.setKey("${code}",${v})`);
const approx=(x,y)=>assert(Math.abs(x-y)<.01,x+" != "+y);
async function seek(name,limit) {
  let r=await frame(0);
  for(let k=0;k<limit && r.name!==name;k++) r=await frame();
  assert.equal(r.name,name,JSON.stringify(r));
  return r;
}
const still=async (n,name)=>{
  const r=await frame(n,true);
  assert.equal(r.name,name);
  assert(r.layers>0 && r.hidden===0,JSON.stringify(r));
  assert(r.cam-r.y>=-10 && r.cam-r.y<=176,JSON.stringify(r));
  await shot("aerial-"+name.toLowerCase()+"-"+n);
  return r;
};
const stage=async hero=>{
  await go("?practice=1&scene=none&char="+hero);
  await ev("__test.clearEnemies();__test.clearProps()");
  return frame(1);
};
try {
  await b.resize(960,540);
  await stage("oswald");
  await press("Space");await frame(6);await press("Space",false);
  assert((await frame(5)).vy>0);
  await press("Space");await frame(2);await press("Space",false);
  assert.equal((await frame(1)).name,"DOUBLE_JUMP");
  assert((await frame(100)).ground);
  await press("Space");
  const start=await seek("WARP_START",45);
  const {warp}=file("techniques/oswald");
  assert.equal(start.invulnerable,false);
  const begin=await still(warp.start-1,"WARP_START");
  approx(start.y,begin.y);approx(start.x,begin.x);
  const first=await frame();
  assert.equal(first.name,"WARP");
  assert(first.invulnerable);
  const right=await still(7,"WARP");
  approx(right.x-first.x,7*warp.x);approx(right.y-first.y,-7*warp.y);
  await press("ArrowLeft");
  const left=await frame(5);
  approx(left.x-right.x,-5*warp.x);
  await press("ArrowLeft",false);
  await press("Space",false);
  const end=await seek("WARP_END",3);
  assert.equal(end.invulnerable,false);
  const close=await still(warp.end-1,"WARP_END");
  approx(end.x,close.x);approx(end.y,close.y);
  assert(!(await frame()).invulnerable);
  assert((await frame(100)).ground);
  await press("Space");await seek("WARP",80);
  assert.equal((await frame(warp.time-1)).name,"WARP");
  assert.equal((await frame()).name,"WARP_END");
  assert((await frame(170)).ground);
  await press("Space",false);
  console.log("PASS Oswald tap, second jump, still, turn, release, end and timeout");

  const {heroes}=file("growth/manifest"),path=[158,162,163,164];
  const learned=new Abilities(heroes.oswald,()=>50,[]);
  assert(!learned.learn(164));
  for(const id of path) assert(learned.learn(id),"failed prerequisite "+id);
  assert(!new Abilities(heroes.mercedes,()=>50,[]).learn(149));
  await go("?campaign=oswald&mode=explore&node=2");
  await ev(`(()=>{
    const key='odin.room.1.oswald',save=JSON.parse(localStorage.getItem(key));
    save.inventory.learned=${JSON.stringify(path)};
    save.inventory.xp=55000;
    localStorage.setItem(key,JSON.stringify(save));
  })()`);
  await go("?campaign=oswald&mode=explore&resume=1");
  await frame(20);await press("Space");await press("ArrowUp");
  const up=await seek("WARP",60),climb=await frame(24,true);
  assert(climb.y>up.y+150,JSON.stringify({up,climb}));
  await shot("aerial-shadow-trip");
  assert.equal(climb.name,"WARP");
  await press("ArrowUp",false);await press("Space",false);
  await seek("WARP_END",3);
  assert((await frame(160)).ground);
  console.log("PASS Shadow Trip after skill prerequisites and saved AP");
  const velvet=await stage("velvet");
  await press("Space");
  const swing=await seek("CHAIN_JUMP",40);
  await press("Space",false);
  const low=await still(48,"CHAIN_JUMP");
  assert(low.y<swing.y-120 && low.y>0 && low.x-swing.x>400,JSON.stringify({swing,low}));
  const rise=await still(22,"CHAIN_JUMP");
  assert(rise.y>low.y+130 && rise.x-swing.x>800);
  const castOff=await seek("CHAIN_JUMP_2",12);
  assert(castOff.vy>840 && castOff.x>rise.x);
  const free=await frame(6);
  approx(free.x-castOff.x,6*8.5);
  assert((await frame(150)).ground);
  await press("ArrowLeft");await press("Space");await frame(6);
  await press("Space",false);await frame(9);
  await press("Space");await frame(2);await press("Space",false);await frame(9);
  await press("Space");
  const again=await seek("CHAIN_JUMP",3);
  await press("Space",false);
  const mid=await frame(45);
  assert(mid.x<again.x-300 && mid.name==="CHAIN_JUMP");
  await press("Space");await seek("CHAIN_JUMP_2",2);
  await press("Space",false);
  const cancel=await frame(6);
  assert(cancel.x<mid.x-60 && cancel.vy>0);
  await press("ArrowLeft",false);
  assert((await frame(150)).ground);
  console.log("PASS Velvet swing, letting go, third tap, reverse and early exit",velvet.x,low.x,rise.x);

  // No intermediate ledge between h=96 and h=3296. Use the lower entrance
  // of the tower, hold jump to fly, then cross the lip and land on the exit.
  await go("?campaign=mercedes&mode=explore&node=123");
  const tower=await frame(15);
  assert(tower.ground && tower.y<120,JSON.stringify(tower));
  const gate=await ev('__test.route().actions.find(m=>m.id==="PORTAL01")');
  assert.equal(gate.height,3296);
  await press("Space");await frame(32);await press("Space",false);
  await press("KeyW");
  const high=await frame(400);
  assert.equal(high.name,"FLY_UP");
  assert(high.y>2200 && high.y<gate.height);
  const peak=await frame(300);
  approx(peak.y,(await frame(120)).y);
  assert(peak.y>gate.height && peak.y<3900);
  await press("KeyW",false);await press("ArrowRight");
  for(let i=0;i<90 && (await frame(1)).x<gate.x-110;i++) {}
  const crossing=await frame(0,true);
  assert(crossing.x>gate.x-115 && crossing.y>gate.height);
  await shot("aerial-mercedes-tower");
  await press("ArrowRight",false);await frame(15);
  await press("Space");await frame();await press("Space",false);
  const at=await frame(80,true);
  assert(at.ground && Math.abs(at.y-gate.height)<30 && Math.abs(at.x-gate.x)<80,JSON.stringify(at));
  await shot("aerial-mercedes-gate");
  console.log("PASS Mercedes tower",tower.y,"to",peak.y,"land",at.y);
  assert.deepEqual(b.errors,[]);
} finally { await b.close(); }
