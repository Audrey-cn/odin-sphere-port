#!/usr/bin/env node
import {openGame} from "./playtest_browser.mjs";
import {depart,fieldPath} from "./playtest_departure.mjs";
import {activateDoor} from "./playtest_door.mjs";
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {readJsonDisk} from "./lib/disk-json.mjs";
const flow=readJsonDisk(new URL("../data/web/story-flow.json",import.meta.url));
const b=await openGame({freezeAtStart:true});
const {ev,send,wait,resize,go,shot}=b;
const tap=async code=>{
  for (const type of ["keyDown","keyUp"]) await send("Input.dispatchKeyEvent",{type,code,key:code});
};
const click=id=>ev(`document.getElementById("${id}").click()`);
const step=n=>ev(`__test.advance(${n})`);
const page=id=>wait(`document.querySelector(".game-stage")?.dataset.page==="${id}"`);
const card=async(chapter,act)=>{
  await wait(`document.querySelector('#drama-card[data-chapter="${chapter}"][data-act="${act}"]')?.dataset.location`);
  await tap("Enter");
};
const scene=id=>wait(`document.querySelector("#theatre")?.dataset.id==="${id}"`);
const route=()=>ev("__test.route()");
try {
  await resize(960,544);
  for (const [id,rooms] of Object.entries(flow.tutorials)) {
    if (process.argv[2] && id!==process.argv[2]) continue;
    if (id==="gwen") {
      await go("?menu=0&boot=0");
      // Only Attic captures this RNG. The roaming cat must stay clear of the book.
      await ev("window.restoreRandom=Math.random;Math.random=()=>.99");
      await tap("Enter");await tap("Enter");await page("attic");
      await ev("Math.random=window.restoreRandom;delete window.restoreRandom");
      await step(300);await click("book-gwen");await step(232);
      await tap("ArrowUp");await step(310);await page("ask");
      assert.match(await ev('document.querySelector(".question").textContent'),/女武神/);
      await tap("Enter");
      await wait('document.querySelector("#drama-card")?.dataset.kind==="drama_a"');await tap("Enter");
      await scene("A0_2_3");
      await wait("__test.audio().playing");
      await tap("Escape");
      await wait('document.querySelector("#drama-card")?.dataset.kind==="battle"');await tap("Enter");
      await wait("window.__ready && window.__test?.route()?.stage==='FIRST_STAGE'");
      assert.deepEqual(await ev("JSON.parse(localStorage.getItem('odin.story.1'))"),flow.books.gwen.prologue);
    } else await go("?campaign="+id+"&tutorial=1&cinema=1&reading=1");
    for (const [i,room] of rooms.entries()) {
      await wait(`window.__ready && window.__test.route()?.stage==="${room.stage}" && !__test.route().switching`);
      const data=await route();
      assert.equal(data.step,i);assert.equal(data.scene,room.id);
      assert.equal(data.chapter,"Tutorial");
      assert.equal(data.actions.filter(a=>Number.isInteger(a.target)||a.finish).length,1,"AppearOnly entrance became a door");
      const hint=await ev("document.getElementById('lesson').textContent");
      assert(hint && !hint.includes("##") && !hint.includes("@"),hint);
      assert.equal(await ev("localStorage.getItem('odin.room.1."+id+"')"),null);
      assert.equal(await ev("JSON.parse(localStorage.getItem('odin.tutorial.1."+id+"')).node"),i);
      await step(id==="gwen"?[146,193,156,185][i]:135);await shot("tutorial-"+id+"-"+i);
      const door=data.actions.find(d=>d.preferred);
      assert(door,room.stage);
      const result=await activateDoor(b,door.id,{collectRewards:true});
      assert(result.steps>0,"spawned on exit "+room.stage);
      if (room.stage==="FIRST_STAGE_04") {
        for (const clip of ["ATTACK4","SLIDE","GUARD","DODGE","CHARGE2","DASH_ATTACK","UP_ATTACK","DOWN_ATTACK","GLIDE_ATTACK_START"])
          assert(result.training.includes(clip),clip);
        for (const task of ["seed:plant","seed:grow","fruit:harvest","fruit:pickup","fruit:eat","message-211"])
          assert(result.harvest.includes(task),task);
      }
      console.log("PASS",id,room.stage,result);
    }
    if (id==="gwen") {
      await wait("document.querySelector('#difficulty')?.dataset.art==='ready'");
      await step(30);
      assert.equal(await ev("document.querySelector('#difficulty [aria-current=true]').textContent"),"SWEET");
      await shot("lesson-difficulty");
      await tap("ArrowDown");
      await tap("ArrowDown");
      assert.equal(await ev("document.querySelector('#difficulty [aria-current=true]').textContent"),"EXPERT");
      await tap("ArrowUp");await tap("Enter");await step(72);
      assert.equal(await ev("localStorage.getItem('odin.difficulty')"),"NORMAL");
    }
    await card(0,3);await scene(flow.books[id].afterTutorial[0]);await tap("Escape");await card(1,1);
    await depart(b,id,1);
    await card(1,2);await scene(flow.books[id].chapters[0].start[0]);await tap("Escape");await card(1,3);
    await wait(`window.__ready && window.__test?.route()?.name==="${id}" && __test.route().chapter?.startsWith("1_")`);
    await wait("__test.route().step==="+fieldPath(id,0)[0]+" && !__test.route().switching");
    assert.equal(await ev("localStorage.getItem('odin.tutorial.1."+id+"')"),null);
    if (id==="gwen") {
      const bag=await ev("__test.inventory()");
      assert.equal(bag.archive[32],1);
      assert(!bag.carried[1] && bag.foodHP>=2 && bag.xp>=30 && bag.powers?.pow>0,JSON.stringify(bag));
    }
    console.log("PASS",id,"from prologue into chapter", (await route()).chapter);
  }
  assert.deepEqual(b.errors,[]);
} finally {await b.close();}
