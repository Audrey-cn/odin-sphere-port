#!/usr/bin/env node
// Complete the drills, collect the seed and continue the same tutorial through
// four real save reloads. No inventory edits, synthetic awards or unlock hooks.
import assert from "node:assert/strict";
import {openGame} from "./playtest_browser.mjs";
import {activateDoor} from "./playtest_door.mjs";
const b=await openGame({freezeAtStart:true});
const {ev,go,resize,shot,wait}=b;
const save=()=>ev('JSON.parse(localStorage.getItem("odin.tutorial.1.gwen"))');
const resume="?campaign=gwen&reading=1&tutorial=1&resume=1";
const frames=new Set(),reloads=new Set();
const wanted=["seed:plant","seed:grow","fruit:pickup","fruit:eat"];
async function visitHarvest(s,bag) {
  const task=s.waiting;
  if ((task.startsWith("message-") && s.age>=76 || task.includes(":") && !task.endsWith(":wait")) && !frames.has(task)) {
    frames.add(task);
    await ev("__test.advance(0)");
    await shot("farm-"+task.replace(":","-"));
  }
  if (wanted.includes(task) && !reloads.has(task)) {
    const old=await save();
    assert(old.won.includes(3));
    reloads.add(task);
    await go(resume);
    await wait("__test.route()?.step===3");
    const after=await save();
    assert.equal(after.inventory.xp,old.inventory.xp);
    assert.deepEqual(after.inventory.carried,old.inventory.carried);
    assert.deepEqual(after.inventory.rewards,old.inventory.rewards);
    assert.equal(await ev("__test.wave()"),null);
    assert.equal(await ev("__test.lesson()?.locked"),true);
    console.log("PASS resume",task,bag.items,"stored",bag.stored,"plants",bag.plants.length);
    return true;
  }
}
try {
  await resize(960,544);
  await go("?campaign=gwen&tutorial=1&reading=1&node=3");
  const id=await ev("__test.route().actions.find(a=>a.preferred).id");
  const result=await activateDoor(b,id,{approachOnly:true,collectRewards:true,visitHarvest});
  assert.deepEqual([...reloads],wanted);
  assert(result.training.includes("ATTACK4") && result.training.includes("GLIDE_ATTACK_START"));
  const end=await save();
  assert(end.lesson.complete && end.lesson.ate && end.inventory.foodHP>=2);
  await go(resume);
  assert.equal(await ev("__test.lesson()"),null);
  assert.equal(await ev("__test.wave()"),null);
  assert.equal((await save()).inventory.xp,end.inventory.xp);
  assert.deepEqual(b.errors,[]);
  console.log("PASS unlocked on resume, earned EXP once",end.inventory.xp);
} finally { await b.close(); }
