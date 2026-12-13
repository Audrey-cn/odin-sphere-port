#!/usr/bin/env node
// Exercise hit testing through the actual screen plane, including letterboxing.
// A scripted button.click() would skip the overlapping chair hit target.
import assert from "node:assert/strict";
import {openGame} from "./playtest_browser.mjs";

const b=await openGame({freezeAtStart:true});
const {ev,go,send,wait,resize}=b;
const screen=page=>wait(`document.querySelector(".game-stage")?.dataset.page==="${page}"`);
const step=n=>ev(`__test.advance(${n})`);
const photo=name=>process.env.ODIN_OUTPUT && b.shot(name);
async function tap(code) {
  for (const type of ["keyDown","keyUp"]) await send("Input.dispatchKeyEvent",{type,code,key:code});
}
async function pose(name) {
  assert.equal(await ev('document.querySelector(".game-stage").dataset.pose'),name);
}
async function point(x,y,expected,input) {
  const {hit,...p}=await ev(`(()=>{
    const r=document.querySelector(".game-stage").getBoundingClientRect();
    const x=r.x+r.width*${x}/800,y=r.y+r.height*${y}/450;
    return {x,y,hit:document.elementFromPoint(x,y)?.id};
  })()`);
  assert.equal(hit,expected,`hit at stage (${x},${y})`);
  if (input==="mouse") {
    for (const type of ["mousePressed","mouseReleased"])
      await send("Input.dispatchMouseEvent",{type,...p,button:"left",clickCount:1});
  } else if (input==="touch") {
    await send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[p]});
    await send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
  }
}
// Read back the visible head/body in the same task as the WebGL draw.
// The chair painted over the cat in every SIT clip, leaving only feet and tail.
const catPixels=(frames)=>ev(`(()=>{
  __test.advance(${frames});
  const c=document.createElement("canvas");
  c.width=800;c.height=450;
  const ctx=c.getContext("2d");
  ctx.drawImage(document.querySelector(".game-stage canvas"),0,0,800,450);
  const stage=document.querySelector(".game-stage");
  const x=400+1.1*(Number(stage.dataset.cat)-Number(stage.dataset.camera));
  const rgba=ctx.getImageData(x-39,300,78,65).data;
  let count=0;
  for (let i=0;i<rgba.length;i+=4)
    if (rgba[i]<24 && rgba[i+1]<24 && rgba[i+2]<38 && rgba[i+3]>220) count++;
  return count;
})()`);
try {
  // Hold the cat at its spawn while validating precise hit regions.
  // check_attic_cat covers autonomous movement with several fixed draws.
  await send("Page.addScriptToEvaluateOnNewDocument",{source:"Math.random=()=>.99"});
  await resize(800,450);
  await go("");
  await screen("boot");await tap("Escape");await step(2);
  await screen("title");await tap("Enter");
  await screen("menu");await tap("Enter");
  await screen("attic");await step(300);
  await pose("ALICE_IDLE");
  await point(335,394,"book-gwen");
  await point(426,293,"cat"); // tail
  await point(446,309,"cat"); // ear
  await point(431,348,"cat"); // body
  await point(482,327,"cat","mouse");
  await step(280);await pose("AC_IDLE");
  // Sample more often than AC_IDLE_B (188 frames), then interrupt it
  // through the chair hotspot with the cat still in Alice's arms.
  const waited=await ev(`(()=>{
    const stage=document.querySelector(".game-stage");
    __test.advance(1000);
    for (let t=1000;t<=2400;t+=40) {
      if (stage.dataset.pose==="AC_IDLE_B") return t;
      __test.advance(40);
    }
    return null;
  })()`);
  assert.ok(waited>=1000 && waited<=2400,"cat idle variation not reached");
  await step(100);await pose("AC_IDLE_B");
  await photo("attic-cat-idle");
  await point(585,254,"chair","mouse");
  await step(385);await pose("AC_SIT_IDLE_A");
  assert.match(await ev('document.querySelector(".question").textContent'),/故事資料庫/);
  await photo("attic-cat-archive");
  await tap("Enter");await screen("history");await tap("Escape");await step(2);
  await tap("ArrowDown");
  const returned=await catPixels(83);
  await pose("ALICE_SIT_IDLE_A");
  assert.ok(returned>1000,`cat under chair after return: ${returned}`);
  console.log("PASS mouse pickup, sit, history, release",returned);

  // Emulated landscape, with side bars. Keep the real tap coordinates.
  await resize(844,390,true);
  await go("?menu=0&boot=0&attic=0");
  await screen("attic");
  const before=await catPixels(4);
  assert.ok(before>1000,`initial cat: ${before}`);
  await point(482,327,"cat","touch");
  await step(150);await pose("AC_IDLE");
  await go("?menu=0&boot=0&attic=0");
  await screen("attic");await step(4);
  await point(335,394,"book-gwen","touch");
  await step(88);await pose("AB_IDLE");
  await tap("ArrowUp");
  const readings=[];
  for (const [n,name] of [[131,"AB_SIT_1B"],[59,"AB_SIT_2"],[235,"AB_SIT_IDLE_A"]]) {
    const count=await catPixels(n);
    await pose(name);
    // The centred parchment now covers the floor cat's head in the
    // unanswered prompt. Check the exposed body below its lower edge.
    if (name==="AB_SIT_IDLE_A") {
      assert.equal(await ev("document.querySelector('.game-stage').dataset.page"),"ask");
      assert.ok(count>before*.15 && count<before*.65,"parchment must be in front of the cat");
    } else assert.ok(count>before*.7,`cat occluded in ${name}: ${count} of ${before}`);
    readings.push(count);
  }
  assert.match(await ev('document.querySelector(".question").textContent'),/女武神/);
  assert.deepEqual(await ev("[...document.querySelectorAll('.book-fields span')].map(b=>b.textContent)"),["1","000000G","000:00:00"]);
  await photo("attic-read-book");
  assert.equal(await ev("localStorage.getItem('odin.room.1.gwen')"),null);
  console.log("PASS landscape taps, floor cat through sit and reading",before,readings);

  // Fixture progress is scoped to this disposable browser context. The cat
  // starts across covers 5/6 and eventually stands beside the seventh book.
  await ev(`(async()=>{
    const flow=await fetch("/data/web/story-flow.json").then(r=>r.json());
    const seen=Object.values(flow.books).map(b=>b.chapters.at(-1).end.at(-1));
    localStorage.setItem("odin.story.1",JSON.stringify([...seen,...flow.finale.ending]));
  })()`);
  await go("?menu=0&boot=0&attic=0");await screen("attic");
  const books=["gwen","cornelius","mercedes","oswald","velvet","ragnarok","epilogue"];
  for (const n of [1,320]) {
    await step(n);
    for (const [i,name] of books.entries()) await point(101+80.3*i,394,"book-"+name);
  }
  await point(583,394,"book-epilogue","touch");
  await step(340);await pose("AB_IDLE");
  assert.deepEqual(b.errors,[]);
  console.log("PASS seven covers accessible before and after cat crosses them");
} finally {await b.close();}
