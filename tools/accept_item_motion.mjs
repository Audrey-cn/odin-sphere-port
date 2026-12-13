#!/usr/bin/env node
// Isolated clear-room saves. Only item stock and missing HP are seeded.
// All uses are real keyboard events. No artificial damage or effect calls.
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {openGame} from "./playtest_browser.mjs";
import {selectSlot} from "./playtest_ring.mjs";
import {readJsonDisk} from "./lib/disk-json.mjs";

const cases={gwen:17,cornelius:52,mercedes:3,oswald:15,velvet:17};
const b=await openGame({freezeAtStart:true});
const {ev,send,wait,shot,go}=b;
const key=(code,down)=>send("Input.dispatchKeyEvent",{type:down?"keyDown":"keyUp",key:code,code});
const tap=async code=>{await key(code,true);await key(code,false);};
const tick=n=>ev("__test.advance("+n+",false)");
const item=()=>ev("__test.itemMotion()");
const bag=()=>ev("__test.inventory()");
const counts=()=>ev("__test.sfx()");
async function use(id) {
  await tap("KeyI");
  await wait('document.querySelector("#itemRing[data-ring=ready]")');
  await selectSlot(ev,tap,id);
  await tap("KeyF");
  assert(!await ev('!!document.querySelector("#itemRing")'));
  await wait("__test.itemMotion()?.hand");
}
async function visible(hero,expected) {
  const {hand,prop}=await item();
  assert(hand && prop===expected, JSON.stringify({hand,prop,expected}));
  const {meshes,angle}=await ev(`(()=>{
    __test.advance(0);
    const actor=__scene.children.find(o=>o.visible && Math.abs(o.position.x-(${hand[0]}))<.01 &&
        Math.abs(o.position.y-(${hand[1]}))<.01);
    let count=0;
    actor?.traverseVisible(m=>{if (m.isMesh && m.material?.opacity>0 && m.material?.map?.image?.width) count++;});
    return {meshes:count,angle:actor?.rotation.z};
  })()`);
  assert(meshes>0,hero+" "+prop+" not rendered");
  if (hero==="gwen" && expected==="U2") {
    const facing=(await tick(0)).facing;
    assert(Math.abs(angle-facing*2.0067345)<.0001,"hand tilt at drink frame 12");
  }
  if (hero==="gwen") await shot("item-"+(await item()).clip);
}
async function run(hero,node) {
  const m=readJsonDisk(new URL("../data/web/item-actions/"+hero+".json",import.meta.url)).marks;
  const saveKey="odin.room.1."+hero;
  const base="?campaign="+hero+"&mode=explore&bgm=off";
  const save=()=>ev("JSON.parse(localStorage.getItem('"+saveKey+"'))");
  await go(base+"&node="+node);
  const initial=await save();
  initial.inventory.carried={8:1,382:1,"392@8":1};
  initial.hp=1;
  await ev("localStorage.setItem('"+saveKey+"',"+JSON.stringify(JSON.stringify(initial))+")");
  await go(base+"&resume=1");
  await wait("__test.audio().loaded");
  if (hero==="gwen") {
    await tick(2);
    await use("382");
    await tick(26);
    assert.equal((await item()).clip,"I2_IDLE");
    await go(base+"&resume=1");
    await wait("__test.audio().loaded");
    assert.equal(await item(),null);
    assert.equal((await bag()).carried[382],1);
    assert.equal((await save()).hp,initial.hp);
  }
  const start=await tick(2);
  if(start.x-start.camX< -200) {
    await key("KeyD",true);await tick(60);await key("KeyD",false);await tick(30);
  }
  await tap("KeyS");await tick(1);
  assert.equal((await item()).clip,"CROUCH");
  await tick(m.CROUCH.endFrame-1);
  assert.equal((await item()).clip,"CROUCH_END");
  await tick(m.CROUCH_END.endFrame);
  assert.equal(await item(),null);
  await key("KeyS",true);await tick(m.CROUCH.endFrame+1);
  assert.equal((await item()).clip,"C_IDLE");
  const turn=(await tick(0)).facing>0?"KeyA":"KeyD";
  await key(turn,true);await tick(3);
  assert.equal((await item()).clip,"C_TURN");
  await key(turn,false);await tick(m.C_TURN.endFrame-3);
  assert.equal((await item()).clip,"C_IDLE");
  await key("KeyS",false);await tap("KeyI");
  assert.equal(await ev("__test.motion().name"),"ITEM");
  const steps=await ev("__dbg.steps");
  await tick(m.ITEM.endFrame+60);
  assert.equal(await ev("__test.motion().name"),"I_IDLE");
  assert.equal(await ev("__dbg.steps"),steps,"ring must not advance combat");
  if (hero==="gwen") await shot("item-open");
  await tap("KeyK");
  assert.equal((await item()).clip,"ITEM_END");
  await tick(m.ITEM_END.endFrame);
  assert.equal(await item(),null);
  const before=await counts();
  await use("8");
  assert.equal((await item()).clip,"I_IDLE");
  await visible(hero,"ITEM_254");
  await tick(31);
  assert.equal((await item()).clip,"EAT_1");
  const bite=m.EAT_1.release;
  await tick(bite-1);
  assert.equal((await bag()).carried[8],1);
  await visible(hero,"ITEM_254");
  await tick(1);
  assert.equal((await bag()).carried[8],undefined);
  assert.equal((await save()).inventory.xp,initial.inventory.xp+30);
  await tick(75);
  assert.equal((await item()).clip,"EAT_END");
  assert((await counts()).ON_MEMORY_0113>(before.ON_MEMORY_0113||0));
  await tick(m.EAT_END.endFrame);
  assert.equal(await item(),null);
  await use("382");
  await tick(11);
  await visible(hero,"U1");
  assert.equal((await counts()).ON_MEMORY_0625,(before.ON_MEMORY_0625||0)+1);
  await wait('__test.audio().lastCue==="ON_MEMORY_0625"',5000);
  await tap("Escape");const stopped=await item();await tick(200);
  assert.deepEqual(await item(),stopped);
  await tap("Escape");await tick(16);
  assert.equal((await item()).clip,"DRINK_1");
  await tick(12);await visible(hero,"U2");
  const low=(await tick(32)).hp;
  assert.equal((await save()).inventory.carried[382],1);
  assert((await tick(1)).hp>low);
  assert.equal((await item()).clip,"DRINK_END");
  // Only Gwendolyn and Oswald retain a hand anchor on the first
  // recovery frame. The others have already let go of the empty bottle.
  assert.equal((await item()).prop,m.DRINK_END.hold[0]?.frame===0?"UX":null);
  assert.equal((await save()).inventory.carried[382],undefined);
  assert((await counts()).ON_MEMORY_0111>(before.ON_MEMORY_0111||0));
  await use("392@8");
  assert.equal((await item()).clip,"HOIST");
  await tick(m.HOIST.endFrame+15);
  assert.equal((await item()).clip,"H_IDLE");
  await visible(hero,"U1");
  await tick(29);
  assert.equal((await bag()).carried["392@8"],1);
  await tick(1);
  assert.equal((await item()).clip,"HOIST_END");
  assert.deepEqual((await save()).inventory.carried,{});
  await tick(m.HOIST_END.endFrame);
  assert.equal(await item(),null);
  assert.equal((await counts()).ON_MEMORY_0625,(before.ON_MEMORY_0625||0)+2);
  if (hero==="gwen") {
    const restored=await save();
    restored.inventory.carried={217:1,376:1};
    await ev("localStorage.setItem('"+saveKey+"',"+JSON.stringify(JSON.stringify(restored))+")");
    await go(base+"&resume=1");
    await wait("__test.audio().loaded");
    await tick(2);
    await use("217");
    await tick(3);
    assert.equal((await counts()).ON_MEMORY_0625,undefined);
    await tick(1);
    assert.equal((await counts()).ON_MEMORY_0625,1);
    await tick(23+89);
    assert.equal((await item()).clip,"DRINK_1");
    assert.equal((await bag()).carried[217],1);
    await tick(1);
    assert.equal((await save()).inventory.xp,restored.inventory.xp+600);
    await tap("KeyI");
    await wait('document.querySelector("#itemRing[data-ring=ready]")');
    await selectSlot(ev,tap,"376");
    await tap("KeyF");
    assert.ok(await ev('!document.getElementById("itemRing")'));
    // docs/133 §3: THROW commits at the authored release frame (18 for
    // Gwendolyn), not at the ITEM wait. The ring no longer rejects it.
    await tick(17);
    assert.equal((await bag()).carried[376],1,"no early debit");
    await tick(1);
    assert.equal((await item()).clip,"THROW");
    assert.equal((await bag()).carried[376],undefined,"release frame debits one");
    const cast=await ev("__test.potion()");
    assert.equal(cast.stats.casts,1);
    assert.equal(cast.last.id,376);
    assert.equal(cast.last.mode,"THROW");
    assert.equal(cast.last.values[0],50);
    await tick(90);
    assert.equal(await item(),null,"THROW ends at its authored frame");
    assert.equal((await ev("__test.potion()")).stats.landed,1);
    await tap("KeyK");
    await tap("KeyJ");await tick(2);
    const mid=await ev("__test.motion()");
    assert.equal(mid.name,"ATTACK");
    await tap("KeyI");await tick(140);await tap("KeyK");
    assert.deepEqual(await ev("__test.motion()"),mid);
    console.log("PASS milk 27+90, pending potion retained, attack resumes after menu");
  }
  console.log("PASS",hero,"crouch, bite",bite,"drink 27+45, pause, hoist",m.HOIST.endFrame+"+45","hand, cues and save");
}
try {
  await b.resize(960,540);
  for(const [hero,node] of Object.entries(cases)) if(!process.argv[2] || process.argv.slice(2).includes(hero)) await run(hero,node);
  assert.deepEqual(b.errors,[]);
} catch (e) {
  console.error(await item(),await ev("__test.motion()"));
  throw e;
} finally { await b.close(); }
