#!/usr/bin/env node
// Isolated placement checks. Keep the original drops, keys and collision.
import {openGame} from "./playtest_browser.mjs";
import {readFileSync} from "node:fs";
import {Inventory} from "../src/js/loot.js";
import assert from "node:assert/strict";
import {readJsonDisk} from "./lib/disk-json.mjs";
const read=name=>readJsonDisk(new URL("../data/web/"+name+".json",import.meta.url));
const loot=read("loot/manifest"),routes=read("scenes/route_graph").chars;
let count=0;
for (const {scenes} of Object.values(routes)) for (const room of scenes) {
  for (const spec of loot.rooms[room.oeb]||[]) if (spec.locked) {
    const bag=new Inventory(loot),k="flag"+spec.saveFlag;
    bag.beginRound("elsewhere");
    bag.pickup({id:632,count:1});
    bag.beginRound(room.chapter);
    assert(!bag.unlock(k,spec));
    assert.equal(bag.size,0);
    bag.pickup({id:632,count:1});
    const restored=new Inventory(loot,bag.snapshot());
    assert(restored.unlock(k,spec));
    restored.open(k,spec);
    assert.equal(restored.keys,0);
    assert(!restored.unlock(k,spec));
    restored.beginRound("elsewhere");
    assert.equal(restored.keys,1);
    count++;
  }
}
assert.equal(count,5);
const b=await openGame({freezeAtStart:true});
const {ev,send,go,shot,resize}=b;
const tick=n=>ev("__test.advance("+n+")");
const bag=()=>ev("__test.inventory()");
const place=async(o,d)=>{await ev("__test.place("+(o.x+d)+","+o.y+")");await tick(5);};
const hold=(code,pressed=true)=>ev("__test.setKey('"+code+"',"+pressed+")");
const attack=async()=>{await hold("KeyJ");await tick(18);await hold("KeyJ",false);};
const interact=async()=>{
  await hold("ArrowUp");
  for (const type of ["keyDown","keyUp"]) await send("Input.dispatchKeyEvent",{type,code:"KeyF",key:"f"});
  await hold("ArrowUp",false);await tick(2);
};
try {
  await resize(960,540);
  await go("?campaign=cornelius&node=45&mode=explore");
  const crate=(await bag()).objects.find(c=>c.kind==="crate");
  assert(crate);
  assert.equal(crate.y,960);
  await place(crate,-80);await hold("ArrowRight");await tick(3);await hold("ArrowRight",false);await attack();
  const open=await bag();
  assert.equal(open.debris,4,JSON.stringify(open.objects));
  await shot("crate-box");
  await tick(314);
  assert.equal((await bag()).debris,0);
  const resume="?campaign=cornelius&resume=1";
  await go(resume);
  assert(Object.values((await bag()).opened).flat().some(d=>d.id===2 && d.count===1));
  await place(crate,44);await hold("ArrowDown");await tick(50);await hold("ArrowDown",false);
  assert.equal((await bag()).carried[2],1);
  await go(resume);
  assert(!(await bag()).objects.some(c=>c.kind==="crate"));
  await go("?campaign=gwen&node=90&mode=explore");
  const chest=(await bag()).objects.find(c=>c.locked);
  await place(chest,-66);await attack();await tick(80);
  assert(!(await bag()).opened.flag79);
  await interact();
  assert(!(await bag()).opened.flag79);
  assert.match(await ev("document.getElementById('find').textContent"),/鑰匙/);
  // Model a prior chapter-5 victory in a legacy save missing its key.
  const previous=routes.gwen.scenes[89].oeb;
  await ev(`{
    const key="odin.room.1.gwen",save=JSON.parse(localStorage.getItem(key));
    save.inventory.rewards[${JSON.stringify(previous)}]=true;
    localStorage.setItem(key,JSON.stringify(save));
  }`);
  for (let i=0;i<2;i++){
    await go("?campaign=gwen&resume=1");
    assert.equal((await bag()).keyRing["5_Volkenon"],1);
  }
  await place(chest,-66);await interact();await tick(45);
  assert.equal((await bag()).opened.flag79[0].id,649);
  await shot("unlock-key");
  await go("?campaign=gwen&resume=1");
  assert.deepEqual((await bag()).keyRing,{});
  assert.equal((await bag()).opened.flag79[0].count,1);
  assert.deepEqual(b.errors,[]);
  console.log("PASS crate, fragments, pickup, five chapter locks, recovery and reload");
} finally {await b.close();}
