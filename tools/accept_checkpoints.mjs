#!/usr/bin/env node
// Real movement, fight, confirmation and persistence in an isolated browser.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {activePoints,nextPoint} from "../src/js/checkpoints.js";
import {openGame} from "./playtest_browser.mjs";
import {activateDoor} from "./playtest_door.mjs";
import {readJsonDisk} from "./lib/disk-json.mjs";
const read=p=>readJsonDisk(new URL("../data/web/"+p+".json",import.meta.url));
const graph=read("scenes/route_graph").chars,table=read("village/checkpoints");
let total=0;
for (const [hero,route] of Object.entries(graph)) {
  const rows=table.entries[hero];
  for (const {chapter,start} of route.chapters) {
    assert.equal(rows[start].index,0);
    const seen=new Set([start]);
    assert.equal(activePoints(rows,route,chapter,seen).size,0);
    for (const [id,slot] of Object.entries(rows)) {
      const n=Number(id);
      if (route.scenes[n].chapter!==chapter) continue;
      total++;
      const p=route.scenes[n].portals.find(e=>e.id===slot.id);
      assert.equal(p.flags,3);
      if (!slot.index) continue;
      const points=activePoints(rows,route,chapter,new Set([n]));
      assert.deepEqual(points,new Set([start,n]));
      assert(["ArrowUp","ArrowDown","ArrowLeft","ArrowRight"].some(key=>nextPoint(points,route,n,key)===start));
    }
  }
}
assert.equal(total,192);
const b=await openGame({freezeAtStart:true}),{ev,go,resize,send,wait,shot}=b;
const route=()=>ev("__test.route()");
const tick=n=>ev("__test.advance("+n+")");
const tap=async(...keys)=>{
  for (const code of keys) for (const type of ["keyDown","keyUp"])
    await send("Input.dispatchKeyEvent",{type,code,key:code});
};
const at=async n=>wait("!__test.route().switching && __test.route().step==="+n,15000);
const check=()=>ev("__test.checkpoints()");
const save=()=>ev('JSON.parse(localStorage.getItem("odin.room.1.gwen"))');
try {
  const base="?campaign=gwen&reading=1";
  await resize(960,540);
  await go(base+"&node=9");
  await tick(60);
  assert.deepEqual((await check()).active,[]);
  for (const n of [2,1,4,0]) {
    const door=(await route()).actions.find(d=>d.target===n);
    assert(door,"missing door to "+n);
    const result=await activateDoor(b,door.id);
    assert(!result.lift);
    await at(n);
  }
  assert.deepEqual((await check()).active,[0,9]);
  const before=await save();
  const target=table.entries.gwen[9].id;
  await tap("KeyM","KeyP");
  assert.equal((await check()).selected,0);
  await tap("KeyF");
  assert((await route()).paused);
  await tap("ArrowLeft");
  assert.equal((await check()).selected,9);
  await shot("checkpoint-picker");
  await tap("KeyK");
  assert.equal((await check()).selected,null);
  assert.deepEqual(await save(),before);
  await tap("KeyP","ArrowLeft","KeyF");
  await at(9);
  const back=await route();
  assert.equal(back.arrival,target);
  const position=await tick(80);
  assert(Math.abs(position.x-929)<1);
  await wait('document.querySelector("#hud.has-signs")');
  await shot("checkpoint-arrival");
  const center=await ev(`(()=>{
    const b=document.querySelector("#actions.at-sign button:only-child");
    if (!b || getComputedStyle(b).opacity!=="0") return null;
    const r=b.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
    return b===document.elementFromPoint(x,y) ? {x,y} : null;
  })()`);
  // The checkpoint sign follows the current camera, including the vertical
  // offset from the floor. Project the authored ORB anchor at the fixed
  // Area04_09 800 × 448 zoom and verify both its hitbox and its white ink.
  const room=graph.gwen.scenes[9], p=room.portals.find(d=>d.id===target);
  const art=read("village/portal-art/manifest"), mark=art.scenes[room.id.toLowerCase()][target];
  assert.equal(mark.type,0);
  const zoom=Math.min(960/800,540/448);
  const px=480+(p.x+mark.checkDX-position.camX)*zoom;
  const py=270+(position.camY+p.y-mark.checkDH-art.params.dy-31)*zoom;
  assert(center && Math.abs(center.x-px)<2 && Math.abs(center.y-py)<2,JSON.stringify({center,px,py}));
  const ink=await ev(`(()=>{
    const ctx=document.getElementById("battleHud").getContext("2d");
    const a=ctx.getImageData(${Math.round(px)-36},${Math.round(py)-14},72,28).data;
    let count=0;
    for (let i=0;i<a.length;i+=4) if (Math.min(a[i],a[i+1],a[i+2],a[i+3])>165) count++;
    return count;
  })()`);
  assert(ink>100,"CP label is absent at its projected position");
  for (const type of ["mousePressed","mouseReleased"]) {
    await send("Input.dispatchMouseEvent",{type,...center,button:"left",clickCount:1});
  }
  assert.equal((await check()).selected,9);
  await tap("KeyK","Escape");
  assert(!(await route()).paused);
  assert.deepEqual((await save()).won,before.won);
  assert.deepEqual((await save()).inventory.gates,before.inventory.gates);
  await go(base+"&resume=1");
  assert.equal((await route()).arrival,target);
  await tick(20);
  await tap("ArrowUp");
  assert.equal((await check()).selected,9);
  await tap("ArrowRight","KeyF");
  await at(0);
  assert.equal((await route()).arrival,table.entries.gwen[0].id);
  assert.deepEqual((await save()).won,before.won);
  console.log("PASS checkpoint 9 -> 0, select, reject same room, cancel, warp, reload, Up, return");
  await go("?campaign=mercedes&reading=1&node=30");
  await tick(10);
  assert((await ev("__test.wave()")) && (await check()).active.includes(30));
  await tap("KeyM");
  assert((await route()).paused);
  assert((await ev("__test.wave()")).field);
  assert(await ev('document.querySelector("[data-travel-point]")!==null'));
  await go("?campaign=mercedes&reading=1&node=12");
  await tick(10);
  assert((await check()).active.includes(12));
  assert(await ev("!!__test.wave() && !__test.wave().field && !__test.wave().done"));
  await tap("KeyM");
  assert((await route()).paused);
  assert(!await ev('document.querySelector("[data-travel-point]")!==null'));
  console.log("PASS all 192 registrations and a live battle lockout");
  assert.deepEqual(b.errors,[]);
} catch(e) {
  console.error(await route(),await check(),b.errors);
  await shot("checkpoint-error");
  throw e;
} finally {await b.close();}
