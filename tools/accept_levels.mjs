#!/usr/bin/env node
// Enter through an adjacent room's real portal. Check both sides of the
// merchant's platform and the box on the same sloping tier.
// Only keyboard input changes the player. Fixed simulation ticks remove timing jitter.
import assert from "node:assert/strict";
import {openGame} from "./playtest_browser.mjs";

const cases = [
  {hero:"oswald", start:110, gate:"PORTAL02", gateX:13071.5, room:103, scene:"Area52_b_08",
    x:535.265, event:"D5_3_1", resident:"npc_pooka_vender02", sheet:"OSW_REST5", base:-29,
    above:[2229,1628], vendorY:1026.147, boxX:378.194, boxY:1056},
  {hero:"velvet", start:107, gate:"PORTAL00", gateX:6518, room:109, scene:"Area52_b_19",
    x:605.468, event:"E4_3_2", resident:"npc_npc01", sheet:"VEL_REST4", base:0,
    above:[1075], vendorY:464.187, boxX:429.841, boxY:508.8},
];

const b=await openGame({freezeAtStart:true});
const {ev,send,wait,go,shot}=b;
const key=(code,down)=>send("Input.dispatchKeyEvent",{
  type:down?"keyDown":"keyUp",code,key:code.startsWith("Key")?code.slice(3).toLowerCase():code,
});
const tap=async code=>{ await key(code,true); await key(code,false); };
const tick=n=>ev("__test.advance("+n+")");
const buttons=()=>ev("Array.from(document.querySelectorAll('#actions button'),b=>b.dataset.id)");
const markers=()=>ev("Array.from(document.querySelectorAll('#markers span:not([hidden])'),s=>s.textContent)");

async function walk(x) {
  const code=(await tick(0)).x<x?"ArrowRight":"ArrowLeft";
  await tap(code); await key(code,true);
  try {
    // Stop at the first tick within one running stride, without teleporting.
    const at=await ev(`(()=>{
      let state=__test.advance(0,false);
      for(let n=0;n<2400 && Math.abs(state.x-${x})>7;n++) state=__test.advance(1,false);
      return state.x;
    })()`);
    assert(Math.abs(at-x)<=7,"could not reach "+x+" from "+code+", stopped at "+at);
  } finally { await key(code,false); }
  return tick(48);
}

async function drop(from,hold=4) {
  // A short press releases before contact with the next one-way shelf.
  // Down alone must allow picking up loot on an upper shelf.
  await key("KeyS",true);
  const crouch=await tick(30);
  assert(crouch.grounded && Math.abs(crouch.y-from.y)<1,"crouching fell through platform");
  assert.equal((await ev("__test.itemMotion()")).clip,"C_IDLE");
  await key("Space",true);
  let at;
  try { at=await tick(hold); } finally { await key("Space",false);await key("KeyS",false); }
  if (!at.grounded) at=await tick(100);
  assert.equal(at.x,from.x,"dropping must not change horizontal position");
  assert(at.grounded && at.y<from.y,"did not land on a lower floor "+JSON.stringify(at));
  return at;
}

async function outOfReach(c) {
  assert.deepEqual(await buttons(),[],c.event+" offered through a platform");
  assert(!(await markers()).some(x=>["交谈","商人","道具箱"].includes(x)),"wrong-level marker");
  await tap("KeyF");
  await tick(1);
  assert.equal(await ev("__test.story()"),null);
  assert.equal(await ev("__test.shop()"),null);
  assert.equal(await ev("__test.route().step"),c.room);
}

async function check(c) {
  await go("?campaign="+c.hero+"&mode=explore&node="+c.start);
  assert.equal((await ev("__test.route()")).step,c.start);
  await walk(c.gateX);
  assert.deepEqual(await buttons(),[c.gate]);
  await tap("KeyF");
  if (await ev("__test.route().transit")) await tick(185);
  await wait("__test.route().step==="+c.room+" && !__test.route().switching",60000);
  const room=await ev("__test.route()");
  assert.equal(room.scene,c.scene);
  assert(room.residents.includes("npc:"+c.resident),"merchant rig not loaded");
  let at=await walk(c.x);
  for (const [i,y] of c.above.entries()) {
    assert(at.grounded && Math.abs(at.y-y)<12,"missing upper platform "+JSON.stringify(at));
    assert.match(await ev("document.getElementById('objective').textContent"),/交谈对象在下层/);
    await outOfReach(c);
    if (!i) await shot(c.hero+"-upper");
    at=await drop(at);
  }
  assert(Math.abs(at.y-c.vendorY)<5,"wrong merchant platform "+JSON.stringify(at));
  const position=await ev(`__scene.getObjectByName("npc:${c.resident}").position.toArray()`);
  assert(Math.abs(position[0]-c.x)<.01 && Math.abs(position[1]-2-c.vendorY)<.01,
    "merchant rig differs from OEB support "+position);
  assert.deepEqual(await buttons(),[c.event]);
  assert((await markers()).includes("商人"));
  await tap("KeyF");
  const story=await wait("__test.story()");
  assert.equal(story.table,"msgsheet/DramaMsg_"+c.sheet);
  assert.equal(story.count,2);
  await tick(12);
  assert.equal(await ev("__test.motion().name"),"WALK_BACK");
  const apart=await tick(45);
  assert(Math.abs(apart.x-c.x)>95 && Math.abs(apart.y-at.y)<100,"overlapping merchant or left the platform "+JSON.stringify(apart));
  await shot(c.hero+"-dialogue");
  await tap("Escape");
  assert.equal(await ev("__test.story()"),null);
  assert.equal(await ev("__test.shop()"),null,"cancel opened a shop");

  const box=await walk(c.boxX);
  assert(box.grounded && Math.abs(box.y-c.boxY)<5,"wrong item box platform "+JSON.stringify(box));
  assert((await markers()).includes("道具箱"));
  assert.equal(await ev("document.querySelector('#actions [aria-pressed=true]')?.dataset.id"),"item-box");
  await tap("KeyF");
  await wait("__test.shop()?.mode==='opening'");
  await tick(36);
  assert.equal(await ev("__test.shop()?.mode"),"box");
  await shot(c.hero+"-level-box");
  await tap("Escape");
  await tick(20);
  assert.equal(await ev("__test.shop()"),null);

  const back=await walk(c.x);
  assert(back.grounded && Math.abs(back.y-c.vendorY)<5);
  assert.deepEqual(await buttons(),[c.event]);
  const lower=await drop(back,120);
  assert(Math.abs(lower.y-c.base)<12,"not on bottom floor "+JSON.stringify(lower));
  await outOfReach(c);
  await shot(c.hero+"-lower");

  // Both interaction radii overlap here, so only the height check can
  // prevent F from selecting a vendor or a chest through the floor.
  const below=await walk((c.x+c.boxX)/2);
  assert(below.grounded && Math.abs(below.x-c.x)<115 && Math.abs(below.x-c.boxX)<115);
  assert(below.y+100<Math.min(c.vendorY,c.boxY));
  await outOfReach(c);
  console.log(c.hero,c.event,"merchant",at.x,at.y,"box",box.x,box.y,"bottom",lower.y);
}

try {
  await b.resize(960,540);
  const issues=[];
  for (const c of cases) {
    try { await check(c); console.log("PASS",c.hero,"drop through and speak"); }
    catch (error) { console.error(c.hero,error.message); issues.push(error); }
  }
  if (issues.length) throw new AggregateError(issues,"platform checks failed");
  assert.deepEqual(b.errors,[]);
} finally { await b.close(); }
