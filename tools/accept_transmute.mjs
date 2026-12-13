#!/usr/bin/env node
// Validate every table link, then use the item ring in an isolated profile.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {openGame} from "./playtest_browser.mjs";
import {Inventory,LootRoom} from "../src/js/loot.js";
import {readJsonDisk} from "./lib/disk-json.mjs";
const read=file=>readJsonDisk(new URL("../data/web/"+file+".json",import.meta.url));
const loot=read("loot/manifest"), spec=loot.transmute=read("transmute");
Object.assign(loot.items,read("mix/manifest").itemOverrides,read("cooking/manifest").itemOverrides);
const inventory=new Inventory(loot),room=new LootRoom(inventory);
room.paintDrop=()=>{};
let combinations=0;
for(const [id,slots] of Object.entries(spec.byItem)) {
  for(const [grade,entry] of slots.entries()) {
    const effect=inventory.item("384@"+grade).effect;
    assert.equal(effect.transform,grade+1);
    let start=0;
    for(const {id:dest,grade:g,count,chance} of spec.tables[entry]) {
      const drop={id:+id,grade:0,count:2,points:1};
      room.drops=[{drop}];
      let draws=0;
      assert.equal(room.transform(effect.transform-1,()=>{draws++;return (start+.5*chance)/100;}),1);
      assert.deepEqual(drop,{id:dest,grade:g,count});
      assert.equal(draws,1);
      start+=chance;
    }
    assert.equal(start,100);
    combinations++;
  }
}
assert.equal(combinations,1836);
assert.equal(inventory.item("384@9"),undefined);
room.drops=[{drop:{id:414,count:5}},{drop:{id:13,count:0}}];
assert.equal(room.transform(8),0);
room.drops.push({drop:{id:384,count:1}},{drop:{id:13,count:1}});
assert.equal(room.transform(8,()=>.39),2);
assert.equal(room.drops[3].drop.id,18);
assert.equal(room.drops[0].drop.count,5);
room.drops=[{drop:{id:7,grade:0,count:1}}];
assert.equal(room.transform(8,()=>32767/32768),1);
assert.equal(room.drops[0].drop.count,0);
console.log("PASS",combinations,"slots, every outcome, same item ID, mixed drops");
const b=await openGame({freezeAtStart:true});
const {ev,send,go,wait,shot,resize}=b;
const tick=n=>ev("__test.advance("+n+")");
const bag=()=>ev("__test.inventory()");
const saved=()=>ev("JSON.parse(localStorage.getItem('odin.room.1.gwen'))");
const hold=(code,v=true)=>ev('__test.setKey("'+code+'",'+v+')');
const tap=async code=>{
  for(const type of ["keyDown","keyUp"]) await send("Input.dispatchKeyEvent",{type,code,key:code});
};
async function ring() {
  await tap("KeyI");await wait("document.querySelector('#itemRing[data-ring=ready]')");
  assert.ok(await ev("!!document.querySelector('#itemRing .ring-use')"));
  await tap("KeyF");
}
try {
  await resize(960,540);
  const resume="?campaign=gwen&mode=explore&resume=1";
  await go("?campaign=gwen&node=22&mode=explore");
  const s=await saved();
  assert.equal(s.node,22);
  s.inventory.carried={"384@8":1};
  await ev("localStorage.setItem('odin.room.1.gwen',"+JSON.stringify(JSON.stringify(s))+")");
  await go(resume);
  await ring();
  assert.match(await ev("document.querySelector('#itemRing .ring-info').textContent"),/變換/);
  assert.equal((await bag()).carried["384@8"],1);
  await tap("Escape");
  const chest=(await bag()).objects.find(c=>c.kind==="chest");
  await ev("__test.place("+(chest.x-78)+","+chest.y+")");
  await hold("ArrowRight");await tick(2);await hold("ArrowRight",false);
  await hold("KeyJ");await tick(18);await hold("KeyJ",false);await tick(70);
  const old=(await bag()).opened.flag57;
  assert.equal(old[0].id,7);
  await ring();
  assert.equal((await ev("__test.itemMotion()")).clip,"HOIST");
  await tick(54);
  const after=await bag(),changed=after.opened.flag57[0];
  assert.equal(after.carried["384@8"],undefined);
  assert.ok(changed.count===0 || spec.tables[spec.byItem[7][8]].some(({id,grade,count})=>
    changed.id===id && changed.grade===grade && changed.count===count));
  assert.deepEqual(after.opened.flag57.slice(1),old.slice(1));
  assert.deepEqual((await saved()).inventory.opened,after.opened);
  await go(resume);
  assert.deepEqual((await bag()).opened,after.opened);
  await tick(44);await shot("transmute-9");
  await ev("__test.place("+(chest.x+44)+","+chest.y+")");
  await hold("ArrowDown");await tick(4);await hold("ArrowDown",false);
  assert.equal((await bag()).opened.flag57[0].count,0);
  await go(resume);
  assert.equal((await bag()).opened.flag57[0].count,0);
  assert.equal((await bag()).carried["384@8"],undefined);
  assert.deepEqual(b.errors,[]);
  console.log("PASS empty room, chest, use, resume, pickup, resume",changed);
} finally {await b.close();}
