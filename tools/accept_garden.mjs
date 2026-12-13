#!/usr/bin/env node
// Isolated saved inventory. The game, not the test, grows each seed, routes
// the lights, uses the hero's hand track and handles its own harvest.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {openGame} from "./playtest_browser.mjs";
import {Inventory} from "../src/js/loot.js";
import {seedOrder} from "../src/js/garden.js";
import {categoryIndex} from "../src/js/ring-view.js";
import {readJsonDisk} from "./lib/disk-json.mjs";
const read=path=>readJsonDisk(new URL("../data/web/"+path+".json",import.meta.url));
const loot=read("loot/manifest"),cfg=loot.garden=read("garden/manifest"),pallet=loot.pallet=read("seed-pallet/manifest");
const rooms=read("scenes/route_graph").chars.gwen.scenes;
const sample=new Inventory(loot,{carried:{1:14,2:2,7:1}});
assert.equal(seedOrder(sample,["1","2","7"],29).need,15);
assert.equal(seedOrder(sample,["1","2","7"],30),undefined);
assert.equal(seedOrder(sample,["2","2","2"],0),undefined);
assert.equal(seedOrder(sample,Array(13).fill("1"),0),undefined);
assert.equal(seedOrder(sample,Array(12).fill("1"),20).need,72);
assert.equal(sample.carried[1],14);
assert.deepEqual(["food","potion","material","ingredient","equipment","mandragora","seed"].map(kind=>categoryIndex({kind})),[0,1,2,3,4,5,6]);
for(const [id,spec] of Object.entries(cfg.seeds)) {
  const r=cfg.rules[id];
  assert.equal(r.stages.reduce((a,b)=>a+b,0),spec.need);
  assert.equal(r.need,pallet.costs[id]||0);
}
const b=await openGame({freezeAtStart:true}),{ev,go,wait,shot,resize,send}=b;
const key="odin.room.1.gwen",resume="?campaign=gwen&resume=1&mode=explore";
const tick=(n,draw=false)=>ev("__test.advance("+n+","+draw+")");
const tap=async code=>{for (const type of ["keyDown","keyUp"]) await send("Input.dispatchKeyEvent",{type,code,key:code});};
const hold=async (code,frames)=>{
  await ev('__test.setKey("'+code+'",true)');
  try {return await tick(frames);} finally {await ev('__test.setKey("'+code+'",false)');}
};
const bag=()=>ev("__test.inventory()");
let oeb;
const field=async()=>((await bag()).gardens[oeb]||[]);
async function setup(node,carried,phozons=0) {
  oeb=rooms[node].oeb;
  await go("?campaign=gwen&mode=explore&node="+node);
  const s=await ev("JSON.parse(localStorage.getItem('"+key+"'))");
  s.inventory.carried=carried;s.inventory.gardens={};
  s.inventory.powers={phozons,pp:2,pow:10000};
  await ev("localStorage.setItem('"+key+"',"+JSON.stringify(JSON.stringify(s))+")");
  await go(resume);
  assert.deepEqual((await bag()).carried,carried);
}
async function open() {
  await tap("KeyI");await wait("document.querySelector('#itemRing[data-ring=ready]')");
}
async function sow() {
  await tap("KeyF");
  assert.equal(await ev("document.querySelector('#itemRing .ring-info')?.textContent??''"),"");
  await tick(85);
}
try {
  await resize(960,540);
  await setup(2,{1:2,2:1,7:1,8:1});
  await open();await tap("KeyE");
  assert.equal(await ev("document.querySelector('.ring-title').textContent"),loot.items[8].name);
  await tap("KeyQ");await tap("KeyJ");await tap("ArrowRight");await tap("KeyJ");
  await wait("document.querySelector('.seed-pallet[data-ready=\"2\"]')");
  assert.match(await ev("document.querySelector('.seed-pallet').ariaLabel"),/15$/);
  await shot("seed-multi");
  await tap("KeyK");await tap("KeyK");await tap("Escape");
  assert.equal((await bag()).carried[1],2);
  assert.equal((await field()).length,0);
  await open();await tap("KeyJ");await tap("ArrowRight");await tap("KeyJ");await sow();
  let rows=await field();
  assert.deepEqual(rows.map(r=>r.seed),[1,2]);
  assert.ok(Math.hypot(rows[0].x-rows[1].x,rows[0].y-rows[1].y)>=49.99);
  assert.deepEqual((await bag()).carried,{1:1,7:1,8:1});
  await go(resume);
  assert.deepEqual((await field()).map(r=>r.seed),[1,2]);
  console.log("PASS categories, mixed preview, undo twice, sow, spacing, load");
  await setup(2,{1:1},9);
  await open();await sow();
  await hold("KeyB",75);await tick(460,true);
  const plant=(await field())[0];
  assert.equal(plant.received,6);
  assert.equal(plant.phase,"fruit");
  assert.equal((await bag()).powers.phozons,3);
  await shot("mulberry");
  console.log("PASS released nine, seed absorbed six, three returned",plant);
  await ev("__test.place("+(plant.x-145)+","+plant.y+")");
  await hold("ArrowRight",2);await tick(2);await hold("KeyJ",20);await tick(85,true);
  rows=await field();
  assert(rows.some(p=>p.drop?.id===8),"first fruit not hit "+JSON.stringify(rows));
  if (rows.some(p=>!p.drop)) {
    await ev("__test.place("+(plant.x-10)+","+plant.y+")");
    await hold("ArrowRight",2);await tick(2);await hold("KeyJ",20);await tick(85,true);
  }
  rows=await field();
  assert.deepEqual(rows.map(p=>p.drop?.id),[8,8]);
  await shot("mulberry-drop");
  await go(resume);await tick(45);
  for(const p of rows) {
    await ev("__test.place("+p.x+","+p.y+")");
    await hold("ArrowDown",2);
  }
  assert.equal((await bag()).carried[8],2);
  await go(resume);
  assert.equal((await bag()).carried[8],2);
  assert.equal((await field()).length,0);
  console.log("PASS attack, save both dropped berries, pick up, reload without duplicates");
  await setup(82,{1:1});
  const rose=(await field()).find(p=>p.wild);
  assert.ok(rose?.remaining>=12);
  await tick(90);assert.equal((await field())[0].remaining,rose.remaining);
  await ev("__test.place("+(rose.x+80)+","+(rose.y+15)+")");await tick(40);
  await open();await sow();await tick(90,true);await shot("wild-rose");
  await tick(680);
  rows=await field();
  assert.equal(rows.find(p=>p.seed===1).phase,"fruit");
  assert.equal((await bag()).powers.phozons,rose.remaining-6);
  console.log("PASS wild rose needs a nearby seed, emits",rose.remaining);
  // Loose food and a used egg exercise different actions. Include a reload
  // after the egg has been placed but before any chick has been fed.
  await setup(2,{1:6,212:1});
  for (let i=0;i<6;i++) {
    await open();await tap("KeyL");
    assert.equal(await ev("__test.motion().name"),"DUMP_B");
    await tick(30);
  }
  assert.equal((await field()).filter(p=>p.drop?.id===1).length,6);
  await open();await sow();
  assert.equal((await field()).find(p=>p.chick).phase,"egg");
  await go(resume);
  await tick(cfg.params.eggWait+read("garden/plants/plants").anims[cfg.objects[72]].endFrame+5,true);
  const bird=(await field()).find(p=>p.chick);
  assert.ok(bird && !bird.adult && !["hatch","egg"].includes(bird.phase),JSON.stringify(bird));
  await shot("garden-chick");
  for(let i=0;i<32 && !(await field()).find(p=>p.chick)?.adult;i++) await tick(40);
  const adult=(await field()).find(p=>p.chick);
  assert.ok(adult?.adult,JSON.stringify(await field()));
  assert.equal((await field()).filter(p=>p.drop?.id===1).length,3);
  await tick(1,true);await shot("garden-hen");
  for(let i=0;i<32 && !(await field()).some(p=>p.drop?.id===212);i++) await tick(40);
  const laid=await field();
  assert.equal(laid.filter(p=>p.drop?.id===212).length,1,JSON.stringify(laid));
  assert.equal(laid.filter(p=>p.drop?.id===1).length,0);
  await go(resume);await tick(130,true);
  assert.equal((await field()).filter(p=>p.drop?.id===212).length,1);
  await shot("garden-egg");
  console.log("PASS discard, egg, reload, chick, six feedings, one egg, reload");
  assert.deepEqual(b.errors,[]);
} finally {await b.close();}
