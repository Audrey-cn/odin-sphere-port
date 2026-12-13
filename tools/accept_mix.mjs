#!/usr/bin/env node
import {openGame} from "./playtest_browser.mjs";
import {readFileSync} from "node:fs";
import {blend,prepareMix} from "../src/js/mix.js";
import {Inventory} from "../src/js/loot.js";
import assert from "node:assert/strict";
import {readJsonDisk} from "./lib/disk-json.mjs";
const read=name=>readJsonDisk(new URL("../data/web/"+name+".json",import.meta.url));
const loot=read("loot/manifest"),mix=read("mix/manifest"),rooms=read("scenes/route_graph").chars.gwen.scenes;
Object.assign(loot.items,mix.itemOverrides);
for (const s of Object.values(mix.lessons)) {
  const mats=Array(s.materials[0].count).fill(s.materials[0]);
  assert.deepEqual(blend(mix,s.base,mats),s.result);
  assert.deepEqual(blend(mix,s.base,mats,30),s.resultWisdom);
}
const original=new Inventory(loot,{carried:{382:1,8:2}});
const mats=[original.item(8),original.item(8)];
assert(!prepareMix(original,mix,original.item(382),[...mats,...mats],0));
assert.equal(original.size,3);
const ready=prepareMix(original,mix,original.item(382),mats,0);
assert.deepEqual(ready.remaining,{"382@1+2":1});
assert.equal(ready.product.effect.hp,200);
const b=await openGame({freezeAtStart:true});
const {ev,go,wait,send,shot,resize}=b;
const tick=n=>ev("__test.advance("+n+")");
const tap=async code=>{for(const type of ["keyDown","keyUp"]) await send("Input.dispatchKeyEvent",{type,code,key:code})};
const bag=()=>ev("__test.inventory()");
const hold=(code,v=true)=>ev('__test.setKey("'+code+'",'+v+')');
async function walk(x,down=false){
  const start=(await tick(0)).x,dir=x>start?"ArrowRight":"ArrowLeft";
  await hold(dir);await tick(Math.round(Math.abs(x-start)/2.75));await hold(dir,false);
  if(down) await hold("ArrowDown");
  await tick(18);
  if(down) await hold("ArrowDown",false);
}
const swing=async(n=18)=>{await hold("KeyJ");await tick(n);await hold("KeyJ",false);};
try {
  await resize(960,540);
  const resume="?campaign=gwen&reading=1&resume=1";
  for (const [oeb,s] of Object.entries(mix.lessons)) {
    const n=rooms.findIndex(r=>r.oeb===s.anchor);
    await go("?campaign=gwen&reading=1&node="+n);await tick(2);
    assert.equal(await ev("__test.route().stage"),s.stage);
    const crate=(await bag()).objects.find(c=>c.kind==="crate");
    if (s.variant) {
      const {x}= (await bag()).plant;
      await walk(x-72);
      await swing(26);await tick(21);await shot("carrotty");
      console.log("carrot",(await bag()).plant,await ev("__test.advance(0).x"));
      await hold("KeyJ");await tick(110);await hold("KeyJ",false);await tick(60);
      const drop=(await bag()).opened[oeb+"#0"]?.[0];
      assert.equal(drop?.id,245,JSON.stringify((await bag()).plant));
      await walk(drop.where[0]+44,true);
      assert.equal((await bag()).carried[245],1);
    }
    await walk(crate.x-79);await swing();await tick(65);
    console.log(s.stage,(await bag()).objects);
    await walk(crate.x-40,true);await tick(18);await walk(crate.x+48,true);
    assert.equal(await ev("__test.route().courseStage"),"blend",JSON.stringify((await bag()).carried));
    assert(!/[#@]/.test(await ev("document.getElementById('lesson').textContent")));
    await go(resume);await tick(3);
    const before=await bag();
    await tap("KeyI");await wait("document.querySelector('#itemRing[data-ring=ready]')");
    await tap("KeyJ");await tap("KeyK");await tap("Escape");
    assert.deepEqual((await bag()).carried,before.carried);
    await tap("KeyI");await tap("KeyJ");
    if (s.materials[0].count===2) {
      await tap("KeyJ");await tap("KeyF");assert.deepEqual((await bag()).carried,before.carried);
      await tap("KeyJ");
    }
    await wait("document.querySelector('#itemRing[data-ring=ready]')");
    await shot("mix-"+n);
    await tap("KeyF");await tick(4);
    const key="382@"+s.result.grade+"+"+s.result.points;
    const after=await bag();
    assert.equal(after.carried[key],1);
    if(s.variant) assert.equal(after.archive[13],1);
    await tick(180);await wait("!__test.route().switching && !__test.route().interlude");
    await go(resume);
    assert.equal(await ev("__test.route().step"),n);
    assert.equal((await bag()).carried[key],1);
    console.log("PASS",n,s.stage,key);
  }
  assert.deepEqual(b.errors,[]);
} finally {await b.close();}
