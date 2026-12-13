#!/usr/bin/env node
// Isolated practice room, real chords sampled one tick at a time.
import assert from "node:assert/strict";
import {canPress,spaceBodies,enemyRadius,contactDistance} from "../src/js/bodies.js";
import {Enemy} from "../src/js/enemy.js";
import {openGame} from "./playtest_browser.mjs";

const foe=(x,y=0)=>Object.assign(Object.create(Enemy.prototype),{
  x,y,hp:2,vy:0,state:"IDLE",kind:"elfknight",anims:{ATTACK:{}},
  groundAt:()=>y,anim:{group:{scale:{y:1}}},ai:{attackRange:105}
});
const hero={x:0,y:0,grounded:true,facing:1},e=foe(80);
assert.equal(enemyRadius(e),40);
assert.equal(contactDistance(e,0),80);
assert.equal(contactDistance(e,48),64);
assert.equal(contactDistance(e,100),0);
assert.ok(canPress(hero,{}));
for (const name of ["DODGE","SLIDE","DASH_ATTACK2","CHAIN_JUMP"])
  assert.ok(!canPress(hero,{name}));
for (const fields of [{hp:0},{held:true},{airborne:true},{groundAt:null},{vy:-3},{kind:"extra_beehive"}])
  assert.equal(enemyRadius({...e,...fields}),0);
const wide={...e,stats:{classKey:"29:0"}};
assert.equal(enemyRadius(wide),90);
assert.equal(contactDistance(wide,0),105);
const blocked={...hero,x:8};
spaceBodies(blocked,0,[e],true,from=>from);
assert.deepEqual([blocked.x,e.x],[0,80]);
const rim=foe(80);
rim.groundAt=x=>x>80?-70:0;
spaceBodies({...hero,x:5},0,[rim],true);
assert.equal(rim.x,80,"no pushing over a drop");
const separate=[foe(80),foe(80,110)];
spaceBodies(hero,0,separate,true);
assert.deepEqual(separate.map(a=>a.x),[80,80]);
const pack=[foe(80),foe(80),foe(80)];
for (let i=0;i<16;i++) spaceBodies(hero,0,pack,true);
assert.deepEqual(pack.map(a=>a.x),[80,160,240]);
const corner=[foe(459),foe(459),foe(459)];
for (const a of corner) a.bounds={x1:-500,x2:500};
for (let i=0;i<20;i++) spaceBodies(hero,0,corner,true);
assert.deepEqual(corner.map(a=>a.x),[300,380,460]);
console.log("PASS body spacing, height, free moves, wall and ledge constraints");
if (process.argv.includes("--offline")) process.exit(0);

const b=await openGame({freezeAtStart:true,commandTimeout:90000});
const {ev,go,send,shot}=b;
const key=(code,down)=>send("Input.dispatchKeyEvent",{type:down?"keyDown":"keyUp",code,key:code==="Space"?" ":code});
const tick=(n=1,draw=false)=>ev(`__test.advance(${n},${draw})`);
const tap=async code=>{await key(code,true);await key(code,false);};
async function prepare(xs) {
  await ev("__test.reset(); __test.clearEnemies(); __test.clearProps(); __test.place(0); true");
  for(const x of xs) await ev(`__test.spawnEnemy('elfknight',${x})`);
}
try {
  await b.resize(960,544);
  await go("?practice=1&scene=none&char=gwen");
  for (const side of [1,-1]) {
    const dir=side>0?"KeyD":"KeyA";
    await prepare([side*80,side*80,side*80]);
    await key(dir,true);
    const seq=await ev(`Array.from({length:23},()=>{
      const s=__test.advance(1,false);
      return s.enemies.map(e=>(e.x-s.x)*${side}).sort((x,y)=>x-y)
    })`);
    await key(dir,false);
    assert.ok(seq.every(ds=>ds[0]>=79.99),"no passing on foot "+JSON.stringify(seq));
    const [a,c,d]=seq.at(-1);
    assert.ok(c-a>77 && d-c>77,"crowd stacked "+[a,c,d]);
    if (side===1) {await tick(0,true);await shot("bodies-crowd");}
    console.log("PASS walking against three enemies",side,seq.at(-1));
  }
  await prepare([80]);
  await key("KeyD",true); await tap("Space");
  const air=await tick(24);
  assert.ok(!air.grounded && air.x>air.enemy.x,JSON.stringify(air));
  await key("KeyD",false);
  // Dodge here is a backstep. Start facing right, with the enemy behind.
  await prepare([-80]);
  await tap("KeyL");
  const first=await tick();
  assert.equal(first.state,"DODGE");
  assert.equal(first.x,-20);
  assert.equal((await tick()).x,-39.5);
  const dodge=await tick(11);
  assert.equal(dodge.x,-221);
  assert.ok(dodge.x<dodge.enemy.x,"dodge through contact");
  await prepare([80,80,-80,-80]);
  await tick(10);
  await tap("KeyL");
  const escape=await tick(15);
  assert.ok(escape.x< -80,"crowded dodge must escape");
  console.log("PASS jump, dodge and escape from a group");
  await go("?campaign=gwen&reading=1&node=7");
  await tick(15);
  assert.equal(await ev("__test.route().stage"),"PSYPHER");
  const trace=n=>ev(`Array.from({length:${n}},()=>{
    const {x,y,grounded,vy,state}=__test.advance(1,false);return {x,y,grounded,vy,state}
  })`);
  await tap("KeyL");
  const left=await trace(65);
  assert.ok(left.every(p=>p.grounded && !p.vy && Math.abs(p.x-60.01)<.5),"dodge through left wall");
  await key("KeyD",true);
  const approach=await tick(472);
  assert.ok(approach.x>1290 && approach.x<1440,JSON.stringify(approach));
  await ev(`__test.spawnEnemy("elfknight",${approach.x+80},${approach.y})`);
  await tap("KeyL");
  const wall=await trace(42);
  await key("KeyD",false);
  assert.equal(wall[0].state,"DODGE");
  assert.ok(Math.abs(wall[0].x-approach.x-20)<.01,"directional dodge");
  for(const p of wall) {
    // Last two lower segments and the sloped face of PSYPHER (kind 8).
    const floor=p.x<1391.212?-1024+(1391.212-p.x)/4:-1024+(p.x-1391.212)*2/7;
    const limit=1615.212+(p.y+60+960)/15-60*Math.sqrt(226)/15-.01;
    assert.ok(p.grounded && !p.vy && p.x<=limit+.5 && Math.abs(p.y-floor)<.5,JSON.stringify(p));
  }
  assert.ok(wall.some(p=>Math.abs(p.x-1557.98)<.5));
  console.log("PASS PSYPHER dodge at both walls and through a knight on the incline");
  await go("?practice=1&scene=none&char=velvet");
  for (const x of [0,5,425]) {
    await prepare([x]); await tap("KeyJ");
    const s=await tick(2,true),box=await ev("__test.hitbox().attack");
    assert.equal(s.enemy.hp,x===425?2:1,"first stroke at "+x);
    assert.ok(box.x1>0 && box.x2<300,"do not expand FMBS hit range");
    if (x===0) await shot("bodies-velvet");
    console.log("PASS Velvet vs knight",x,s.enemy.hp,box.x1,box.x2);
  }
  assert.deepEqual(b.errors,[]);
} finally {await b.close();}
