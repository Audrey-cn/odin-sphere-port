#!/usr/bin/env node
// All keyboard events in a tap occur before the next fixed tick. Keep the
// test clock stopped even when an actual browser frame occurs in between.
import assert from "node:assert/strict";
import {openGame} from "./playtest_browser.mjs";

const b=await openGame({freezeAtStart:true});
const {go,ev,send}=b;
const key=(code,down=true)=>send("Input.dispatchKeyEvent",{type:down?"keyDown":"keyUp",code,key:code});
const tap=async(...codes)=>{
  for (const c of codes) await key(c);
  for (const c of codes.reverse()) await key(c,false);
};
const reset=()=>ev("(__test.reset(),__test.clearEnemies(),__test.clearProps(),__test.place(-300),__test.advance(1,false),true)");
const tick=(n=1)=>ev(`(()=>{const t=__test,s=t.advance(${n},false),m=t.motion();
  return {name:m.name,frame:m.frame,x:s.x,y:s.y,facing:s.facing,state:s.state,grounded:s.grounded,hit:m.hit}})()`);
const pad=(...indices)=>ev(`new Promise(resolve=>{
  window.pad=${JSON.stringify(indices)};
  requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)));
})`);
try {
  await go("?practice=1&scene=none&char=gwen");
  for (const code of ["KeyJ","KeyZ","KeyX"]) {
    await reset();await tap(code);
    assert.equal((await tick()).name,"ATTACK");
    assert.equal((await tick(90)).state,"IDLE","one short tap must not auto-chain");
  }
  for (const code of ["KeyK","ShiftLeft","ShiftRight"]) {
    await reset();await tap(code);
    assert.equal((await tick()).name,"GUARD_START");
    assert.equal((await tick(40)).state,"IDLE");
  }
  await reset();await tap("KeyL");
  assert.equal((await tick()).name,"DODGE");
  await reset();await key("Space");await tick(6);
  await key("Space",false);await tap("Space");
  assert.equal((await tick()).name,"DOUBLE_JUMP","immediate release and repress");
  await reset();await tap("ArrowLeft","Space");
  const leap=await tick(4);
  assert(!leap.grounded && leap.x < -300 && leap.facing===-1,"short diagonal jump");
  await reset();await ev("__test.setPlatforms([{x1:-340,x2:-260,top:-80}]);__test.place(-300,80)");
  await tap("ArrowDown","Space");
  const fall=await tick(3);
  assert(fall.y<80 && !fall.grounded,JSON.stringify(fall));
  await ev("__test.setPlatforms([])");
  console.log("PASS short taps, release/repress, jump direction, platform drop");
  await reset();await tap("ArrowLeft","ArrowUp","KeyJ");
  const upper=await tick();
  assert.equal(upper.name,"UP_ATTACK");
  assert.equal(upper.facing,-1);
  await reset();await tap("KeyJ","ArrowUp");
  assert.equal((await tick()).name,"UP_ATTACK","modifier arrived after the button");
  await reset();await tap("ArrowDown","KeyJ");
  assert.equal((await tick(2)).name,"SLIDE");
  await reset();await tap("ArrowUp","ArrowDown","KeyJ");
  assert.equal((await tick()).name,"ATTACK","opposite inputs neutralize");
  await reset();await key("KeyJ");await tick(20);await key("KeyK");
  assert.equal((await tick(10)).state,"GUARD","manual guard wins over held auto-combo");
  await key("KeyJ",false);await tap("KeyJ");
  assert.equal((await tick()).state,"ATTACK","a new strike works from guard");
  await key("KeyK",false);
  await reset();await tap("KeyJ");await tick(22);await tap("Space");
  assert.equal((await tick(4)).state,"ATTACK");
  assert.equal((await tick()).state,"JUMP","late jump on the first free tick");
  await reset();await tap("KeyJ");await tick(3);await tap("Space");
  assert.equal((await tick(25)).state,"ATTACK","early jump expired");
  await reset();await tap("KeyJ");await tick(26);await tap("ArrowUp","KeyJ");
  assert.equal((await tick()).name,"UP_ATTACK","uppercut after recovery");
  await reset();await tap("KeyJ");await tap("Escape");await tap("Escape");
  assert.equal((await tick()).state,"IDLE","stale attack across pause");
  await reset();await key("ArrowRight");await key("KeyJ");
  const wind=await tick(12);
  assert.equal(wind.state,"WALK"); assert.equal(wind.hit,0);
  await key("KeyJ",false);
  assert.equal((await tick()).state,"ATTACK","short press did not produce a strike");
  await key("ArrowRight",false);
  await reset();await key("ArrowRight");await key("KeyJ");await tick(12);
  const dash=await tick();
  assert.equal(dash.name,"DASH_ATTACK");
  const recoil=await tick(6),active=await tick(1),brake=await tick(12);
  assert(recoil.x<dash.x && active.x>recoil.x+44 && active.hit,JSON.stringify({dash,recoil,active}));
  assert.equal(brake.name,"DASH_ATTACK_END");
  assert.equal((await tick(60)).state,"WALK","held dash must not leave a queued attack");
  await key("KeyJ",false);await key("ArrowRight",false);
  await reset();await key("KeyJ");await tick(4);await key("ArrowLeft");
  const late=await tick(9);
  assert.equal(late.name,"DASH_ATTACK");assert.equal(late.facing,-1);
  await key("KeyJ",false);await key("ArrowLeft",false);
  console.log("PASS directional chords, pause, dash at tick 13, active and recovery phases");
  await go("?practice=1&scene=none&char=oswald");
  await reset();
  await ev(`Object.defineProperty(navigator,"getGamepads",{value:()=>[{axes:[0,0],buttons:
    Array.from({length:16},(_,i)=>({pressed:!!window.pad?.includes(i)}))}]}) && true`);
  await pad(3,5);await tick();
  await pad(5);const released=await tick();
  assert.notEqual(released.name,"DODGE","releasing triangle is not a second R press");
  await pad();await reset();await pad(5);
  assert.equal((await tick()).name,"DODGE");
  await pad();
  console.log("PASS simulated pad chord, staggered release and next deliberate dodge");
  assert.deepEqual(b.errors,[]);
} finally {await b.close();}
