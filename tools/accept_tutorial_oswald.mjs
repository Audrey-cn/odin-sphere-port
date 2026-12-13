#!/usr/bin/env node
import assert from "node:assert/strict";
import {openGame} from "./playtest_browser.mjs";
import {practice} from "./playtest_lessons.mjs";
const b=await openGame({freezeAtStart:true});
const {ev,send,go,shot,resize}=b;
const tap=async code=>{
  for (const type of ["keyDown","keyUp"]) await send("Input.dispatchKeyEvent",{type,code,key:code});
};
const step=n=>ev(`(__test.advance(${n}),__test.rage())`);
try {
  await resize(960,544);
  await go("?campaign=oswald&tutorial=1&reading=1");
  assert.equal((await step(0)).value,0);
  const data=await practice(b,()=>{},"rage-299");
  assert(data.seen.some(([s])=>s==="rage-298"));
  const ready=await step(0);
  assert.equal(ready.ratio,1);
  assert(!ready.active);
  await shot("rage-tutorial-full");
  for (let i=0;i<12 && !(await ev("__test.rage().phase"));i++) {
    await tap("KeyR");await step(1);
  }
  assert.equal((await step(0)).phase,"BERSERK_CHARGE");
  assert.equal((await step(12)).active,false);
  const active=await step(1);
  assert.equal(active.active,true);
  assert.equal(active.speed,26);
  assert.equal(active.phase,"BERSERK_START");
  await step(28);
  await shot("rage-tutorial-start");
  const continued=await step(33);
  assert(continued.active && !continued.phase && continued.value>92 && continued.value<94,JSON.stringify(continued));
  await shot("rage-tutorial-active");
  console.log("PASS grounded R, 13 steps to activate, still active after 61",continued);
  assert.deepEqual(b.errors,[]);
} finally {await b.close();}
