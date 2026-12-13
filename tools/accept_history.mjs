#!/usr/bin/env node
// Use an isolated incognito target. Fixture saves stay in that target and
// are removed by Target.disposeBrowserContext even if an assertion fails.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {openGame} from "./playtest_browser.mjs";
import {readJsonDisk} from "./lib/disk-json.mjs";

const json=path=>readJsonDisk(new URL("../data/web/"+path+".json",import.meta.url));
const messages=json("text/re/msgsheet/SystemMsg").entries;
const graph=json("scenes/route_graph").chars;
const saves=Object.fromEntries(Object.entries(graph).map(([name,route])=>{
  const node=route.chapters.at(-1).goal;
  const {id,chapter,stage}=route.scenes[node];
  return ["odin.room.1."+name,JSON.stringify({id,node,stage,chapter,complete:true,won:[node],visited:[node]})];
}));
// One representative of each of the 29 battle outcomes written by the
// paired F1..F5 scripts. F6_2_1 itself supplies the final flag at +0x520.
const outcomes=(`F1_1_1 F1_1_2 F1_1_3 F1_1_5 F1_2_1 F1_2_2 F1_2_3 F1_2_5
  F2_1_1 F2_1_2 F2_2_1 F2_2_2 F2_2_4
  F3_1_1 F3_1_2 F3_1_3 F3_1_4 F3_2_1 F3_2_2 F3_2_3 F3_2_4
  F4_1_1 F4_1_5 F4_2_1 F4_2_5 F5_1_1 F5_1_2 F5_2_1 F5_2_2`).split(/\s+/);
const b=await openGame({freezeAtStart:true});
const {ev,send,go,shot,wait,resize}=b;
const stage='document.querySelector("#library .game-stage")';
const theatre='document.getElementById("theatre")';
const screen=name=>wait(stage+'.dataset.page==="'+name+'"');
const phase=name=>wait(stage+'.dataset.phase==="'+name+'"');
const film=id=>wait(theatre+'?.dataset.id==="'+id+'"');
const advance=n=>ev(`__test.advance(${n})`);
const click=id=>ev(`document.getElementById("${id}").click()`);
const seen=()=>ev('JSON.parse(localStorage.getItem("odin.story.1"))');
const titles=()=>ev('[...document.querySelectorAll(".history-list button")].map(b=>b.id.slice(6))');
const seed=ids=>ev(`localStorage.setItem("odin.story.1",JSON.stringify(${JSON.stringify(ids)}))`);
const question=()=>ev('document.querySelector(".menu-input .question").textContent');
async function tap(code) {
  const keyCode=({Enter:13,Escape:27,ArrowUp:38,ArrowDown:40,ArrowRight:39})[code];
  for (const type of ["keyDown","keyUp"]) await send("Input.dispatchKeyEvent",{
    type,code,key:code,windowsVirtualKeyCode:keyCode,text:type==="keyDown" && code==="Enter"?"\r":""
  });
}
async function checkSaves() {
  const remain=await ev(`Object.fromEntries(Object.entries(localStorage).filter(([k])=>k.startsWith("odin.room.")))`);
  assert.deepEqual(remain,saves);
}
async function speakWith(object) {
  await screen("attic");
  await click(object);
  await advance(440);
  await screen("carry");
  await tap("ArrowUp");
  await advance(405);
  await screen("ask");
  assert.equal(await question(),messages[object==="cat"?879:878].text);
  await tap("Enter");
}
// Use the same progress slider as a player. Let requestAnimationFrame cross
// the final frame naturally, so the tested result is "end", never "skip".
async function finish(id) {
  await film(id);
  await ev(`(()=>{
    const s=document.querySelector("#theatre input");
    s.value=String(Number(s.max)-10);
    s.dispatchEvent(new Event("change"));
  })()`);
  await wait(theatre+'?.dataset.id!=="'+id+'"');
}
async function gallery() {
  await speakWith("cat");
  await screen("history");
  await advance(1);
}
async function backToChair() {
  await wait('!'+theatre+' && !document.getElementById("library").inert && !__test.audio().drama');
  await phase("seated");
  await advance(1);
  await checkSaves();
}
async function ending(full,skip,ask) {
  const initial=["F6_1_2",...(ask?outcomes:outcomes.slice(1))];
  await seed(initial);
  await go("?menu=0&boot=0&attic=6");
  await speakWith("book-epilogue");
  if (ask) {
    await screen("ending");
    assert.equal(await question(),messages[1778].text);
    if (!full) await tap("ArrowRight");
    assert.equal(await ev('document.querySelector(".menu-input [aria-current=true]").id'),full?"answerYes":"answerNo");
    await tap("Enter");
  }
  const parts=full?["F6_2_1","F6_2_2_B","F6_2_3"]:["F6_2_1","F6_2_2_A"];
  for (const id of parts) await finish(id);
  const roll=full?"StaffRollComplete":"StaffRollTrue";
  await film(roll);
  const voice=full?"OS_M112_RE":"OS_M111_RE";
  await wait(`__test.audio().playing && __test.audio().voiceId==="${voice}"`);
  assert.equal(await ev('__test.audio().voice>=94'),!full);
  await ev(`(()=>{
    const s=document.querySelector("#theatre input");
    s.value="1500";s.dispatchEvent(new Event("change"));
  })()`);
  await wait(theatre+'.dataset.cast.includes("ANIME_00")');
  await shot("history-"+roll);
  if (skip) await tap("Escape");
  else {
    await finish(roll);
    await film("F6_2_4");
    await wait('__test.audio().playing && __test.audio().voiceId==="F6_2_4_0"');
    await shot("curtain-"+roll);
    await finish("F6_2_4");
  }
  await backToChair();
  const expected=[...initial,...parts,...(skip?[]:["F6_2_4"])];
  assert.deepEqual(await seen(),expected);
  // Reload and open the cat's library again. A skipped roll must not award
  // a curtain-call chapter; neither non-ODB cue may appear in the archive.
  await go("?menu=0&boot=0&attic=6");
  await gallery();
  const rows=await titles();
  assert.equal(rows.includes("F6_2_4"),!skip);
  assert(!rows.some(k=>k.startsWith("StaffRoll")));
  assert(rows.includes(parts[1]));
  assert.equal(rows.includes("F6_2_3"),full);
  await checkSaves();
  console.log("PASS",roll,skip?"skipped, no curtain":"natural end to curtain",ask?"with choice":"one outcome missing");
}
try {
  await resize(960,540);
  await go("?menu=0&boot=0");
  assert.equal(await ev('localStorage.getItem("odin.story.1")'),null);
  await ev(`Object.entries(${JSON.stringify(saves)}).forEach(([k,v])=>localStorage.setItem(k,v))`);
  const initial=["A2_2_1","B0_2_2","A1_6_1","A1_6_2","A0_2_3","F6_1_1"];
  await seed(initial);
  await go("?menu=0&boot=0&attic=5");
  await screen("attic");
  assert.equal(await ev('!!document.getElementById("book-epilogue")'),false);
  await gallery();
  assert.deepEqual(await titles(),["A0_2_3","A1_6_1","A2_2_1","B0_2_2","F6_1_1"]);
  await tap("ArrowDown");
  assert.equal(await ev('document.querySelector(".history-detail strong").textContent'),messages[1139].text.split("\n")[2]);
  assert.equal(await ev('document.querySelector(".history-detail p").textContent'),messages[1349].text);
  await shot("attic-history");
  await tap("Enter");
  for (const id of ["A1_6_1","A1_6_2"]) await finish(id);
  await wait("!"+theatre+" && !__test.audio().drama");
  await screen("history");
  await tap("ArrowRight");
  assert.equal(await ev('document.getElementById("playToEnd").getAttribute("aria-current")'),"true");
  assert.equal(await ev("document.activeElement.id"),"playToEnd",
    "arrow selection left keyboard focus on the prior SCENE button");
  await tap("Enter");
  for (const id of ["A1_6_1","A1_6_2","A2_2_1"]) await finish(id);
  await wait("!"+theatre+" && !__test.audio().drama");
  await screen("history");
  assert.deepEqual(await seen(),initial);
  await tap("Escape");
  await backToChair();
  console.log("PASS attic history, shared title, synopsis, single and same-book continuous playback, failed ending stays locked");
  await ending(false,false,false);
  await ending(true,false,true);
  await resize(844,390,true);
  await ending(false,true,true);
  await ending(true,true,true);
  assert.deepEqual(b.errors,[]);
} finally {await b.close();}
