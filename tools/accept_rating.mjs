#!/usr/bin/env node
// Real battle, no injected kills, money, positions, rank or save records.
import {openGame} from "./playtest_browser.mjs";
import assert from "node:assert/strict";
const b=await openGame({freezeAtStart:true});
const {ev,go,resize,wait,shot,close,send}=b;
const oeb="EnemyArrange/VEL/1_Endelphia_ARRANGE08.oeb";
const tick=(n,draw=true)=>ev("__test.advance("+n+","+draw+")");
const bag=()=>ev("__test.inventory()");
const rating=()=>ev("__test.rating()");
const key=async code=>{for (const type of ["keyDown","keyUp"]) await send("Input.dispatchKeyEvent",{type,code,key:code});};
const press=async(code,n)=>{
  await ev('__test.setKey("'+code+'",true)');
  try {return await tick(n);} finally {await ev('__test.setKey("'+code+'",false)');}
};
const chest=async()=>(await bag()).objects.find(o=>o.reward);
const resume=async()=>{
  await go("?campaign=velvet&resume=1");
  assert.equal(await ev("__test.route().step"),8);
  assert.equal(await ev("__test.wave()"),null);
};
try {
  await resize(960,540);
  await go("?campaign=velvet&node=8");
  const initial=await bag();
  let seen=false;
  for (let i=0;i<500;i++) {
    const r=await ev(`(()=>{
      const t=__test, r=t.advance(0,false);
      const foe=r.enemies.filter(e=>e.hp>0).sort((a,b)=>Math.abs(a.x-r.x)-Math.abs(b.x-r.x))[0];
      const dx=(foe?.x??r.x)-r.x;
      t.setKey("ArrowRight",dx>=20);t.setKey("ArrowLeft",dx<=-20);
      t.setKey("KeyJ",!!foe && Math.abs(dx)<90);
      t.advance(12,false);
      return t.rating();
    })()`);
    if (!seen && r.hits>0 && !r.final) {
      await tick(19);
      if ((await rating()).hits) {await shot("rank-hits");seen=true;}
    }
    if (r.final) break;
  }
  assert(seen,"missing live chain");
  await ev("for(const k of ['ArrowRight','ArrowLeft','KeyJ']) __test.setKey(k,false)");
  const r=await rating(),win=await bag();
  assert(r.showing && r.final);
  assert.equal(win.bestRanks[oeb],r.index);
  assert.equal(win.chests[oeb].rank,r.rank);
  assert.deepEqual(win.coins,initial.coins);
  assert.equal(win.money,initial.money);
  assert(!await chest());
  await tick(179-r.age);
  assert(!await ev("!!document.querySelector('#stageReward')"));
  await tick(1);
  assert(await ev("!!document.querySelector('#stageReward')"));
  await tick(55);await shot("rank-enter");
  await tick(98);await tick(1);await shot("rank-result");
  await key("KeyF");await wait('!document.querySelector("#stageReward")');
  await tick(55);
  const before=await chest();
  assert.equal(before.clip,"IDLE_"+r.rank);
  await shot("rank-box");
  await resume();
  assert.deepEqual(await chest(),before);
  assert.deepEqual((await bag()).chests,win.chests);
  const dx=before.x-(await tick(0)).x;
  await press(dx>0?"ArrowRight":"ArrowLeft",Math.round((Math.abs(dx)-66)/2.75));
  await tick(15);
  await press("KeyJ",18);
  await tick(6);await shot("rank-open");
  assert.equal((await chest()).clip,"OPEN_"+r.rank);
  await tick(35);await shot("rank-spill");
  await resume();
  assert((await chest()).opened);
  assert.equal((await bag()).bestRanks[oeb],r.index);
  const walkTo=async x=>{
    const dx=x-(await tick(0)).x;
    await press(dx>0?"ArrowRight":"ArrowLeft",Math.round(Math.abs(dx)/2.75));
    await tick(20);
  };
  await walkTo(before.x-170);
  await ev('__test.setKey("ArrowDown",true)');
  try {await walkTo(before.x+170);} finally {await ev('__test.setKey("ArrowDown",false)');}
  const paid=await bag();
  assert(!paid.chests[oeb],JSON.stringify(paid.chests[oeb]));
  assert.equal(paid.coins[415]||0,r.coins.find(c=>c.id===415)?.count??0);
  assert.equal(paid.money,initial.money+r.coins.reduce((n,c)=>n+(c.id===414?1:c.id===416?10:0)*c.count,0));
  for (const k of ["262","393","382@1"]) assert.equal(paid.carried[k],1+(initial.carried[k]||0));
  await resume();
  assert(!await chest());
  for (const attr of ["money","coins","carried","bestRanks","xp"]) assert.deepEqual((await bag())[attr],paid[attr]);
  assert.deepEqual(b.errors,[]);
  console.log("PASS battle, 180 frames, confirmation, reload before open, after open and after pickup",
    r.rank,r.score,r.coins,paid.money);
} finally {await close();}
