#!/usr/bin/env node
// Verify merchant saves and real-time playback inside a disposable context.
// No player data or persistent browser profile is opened.
import {openGame} from "./playtest_browser.mjs";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {readJsonDisk} from "./lib/disk-json.mjs";
const read=id=>readJsonDisk(new URL("../data/web/"+id+".json",import.meta.url));
const {cues}=read("shops/ui");
const routes=read("scenes/route_graph").chars;
const book=read("story-flow").books;
const completed=Object.values(book).map(b=>b.chapters.at(-1).end.at(-1));
const key=h=>"odin.room.1."+h;
const b=await openGame();
const {ev,send,go,wait,shot,resize}=b;
const tap=async(...codes)=>{
  for (const code of codes) for(const type of ["keyDown","keyUp"]) await send("Input.dispatchKeyEvent",{type,code,key:code});
};
const inv=hero=>ev(`JSON.parse(localStorage.getItem("${key(hero)}")).inventory`);
const mode=name=>wait(`document.querySelector("#shop")?.dataset.mode===${JSON.stringify(name)}`);
async function point(x,y){
  const [px,py]=await ev(`(()=>{const r=document.querySelector('#shop canvas').getBoundingClientRect();return [r.left+${x}*r.width/800,r.top+${y}*r.height/450]})()`);
  for(const type of ["mousePressed","mouseReleased"])
    await send("Input.dispatchMouseEvent",{type,x:px,y:py,button:"left",clickCount:1});
}
const fail=on=>ev(on?`window.writeSave=Storage.prototype.setItem;
Storage.prototype.setItem=function(k,v){if(k=== "${key("gwen")}")throw new DOMException("test write","QuotaExceededError");return window.writeSave.call(this,k,v)};true`:
'Storage.prototype.setItem=window.writeSave;true');
const at=async id=>{
  await ev(`(()=>{const a=__test.route().actions.find(m=>m.id==="${id}");__test.place(a.x-30,a.height)})()`);
  await wait(`document.querySelector('#actions [aria-pressed=true]')?.dataset.id==="${id}"`);
};
try{
  await resize(960,540);
  await go("?campaign=gwen&node=0");
  const initial={};
  for(const [id,r] of Object.entries(routes)) {
    const {chapter,stage,id:scene}=r.scenes[0];
    initial[key(id)]={node:0,id:scene,chapter,stage,visited:[0],won:[],inventory:{box:{},carried:{}}};
  }
  Object.assign(initial[key("gwen")].inventory,{money:250,coins:{415:7,417:32,418:999},carried:{8:2}});
  initial[key("cornelius")].inventory.box={11:1};
  await ev(`for(const [k,v] of Object.entries(${JSON.stringify(initial)}))localStorage.setItem(k,JSON.stringify(v));true`);
  await go("?campaign=gwen&resume=1");
  await tap("Escape");
  await wait("document.querySelector('.pause-stage.drawn') && document.querySelectorAll('.coin-count img').length===3");
  await wait("Array.from(document.querySelectorAll('.coin-count img')).every(i=>i.naturalWidth>0)");
  assert.deepEqual(await ev("[...document.querySelectorAll('.coin-count')].map(n=>n.innerText)"),["7","32","999"]);
  await shot("shop-wallet");
  await tap("Escape");
  await at("A1_3_4");await tap("KeyF");
  await wait("__test.story() && __test.audio().playing");
  assert.equal(await ev("__test.audio().voiceId"),"A1_3_4");
  await wait('Math.abs(__test.advance(0,false).x-5185.56)>100');
  for (let n=0;n<8&&await ev("__test.story()");n++)await tap("KeyF");
  await mode("main");
  assert.equal(await ev("__test.shop().boxes.length"),1);
  await wait("__test.audio().musicPlaying");
  const music=await ev("__test.audio()");
  await point(717,114);await mode("buy");
  await point(612,138);
  assert.equal(await ev("document.querySelector('#shop').dataset.total"),"5");
  await tap("KeyF","ArrowRight");
  await mode("confirm");
  await fail(true);
  await point(325,260);await mode("warning");
  assert.equal((await inv("gwen")).money,250);
  assert.deepEqual(await ev("[__test.inventory().money,__test.inventory().maps,__test.inventory().shopFlags,__test.purchases()]"),[250,{},{},[]]);
  await fail(false);
  await tap("KeyF","KeyF");await mode("confirm");
  await point(325,260);
  await wait("!document.querySelector('#shop')");
  const saved=await inv("gwen");
  assert.equal(saved.money,245);assert.equal(saved.maps["1_Valentine"],1);
  assert.deepEqual(saved.purchases,{});
  await wait("__test.audio().music>"+music.music);
  const state=await ev("__test.audio()"),sounds=await ev("__test.sfx()");
  assert.equal(music.musicId,state.musicId);
  for (const k of ["open","move","confirm","error","trade","close"])assert(sounds[cues[k]]>=1,k);
  console.log("PASS real clock, pointer confirm, quota rollback, voice + BGM",state.musicId, "sample count",state.samples);
  await ev(`localStorage.setItem("odin.story.1",JSON.stringify(${JSON.stringify(completed)}))`);
  await at("item-box");await tap("KeyF");await mode("box");
  assert.equal(await ev("__test.shop().boxes.length"),5);
  await tap("KeyT");
  await fail(true);
  await tap("KeyF");await mode("warning");
  assert.deepEqual((await inv("cornelius")).box,{11:1});
  assert.deepEqual((await inv("gwen")).carried,{8:2});
  await fail(false);await tap("KeyF","KeyF");
  assert.deepEqual((await inv("cornelius")).box,{8:1,11:1});
  assert.deepEqual((await inv("gwen")).carried,{8:1});
  await tap("KeyI","ArrowRight","KeyF");
  assert.deepEqual((await inv("cornelius")).box,{8:1});
  assert.deepEqual((await inv("gwen")).carried,{8:1,11:1});
  // Simulate a different tab saving the same book before we try a transfer.
  await ev(`(()=>{const k="${key("cornelius")}",s=JSON.parse(localStorage.getItem(k));s.inventory.box[8]=2;localStorage.setItem(k,JSON.stringify(s))})()`);
  await tap("ArrowLeft","KeyF");await mode("warning");
  assert.deepEqual((await inv("cornelius")).box,{8:2});
  assert.deepEqual((await inv("gwen")).carried,{8:1,11:1});
  await tap("Escape","Escape");await wait("!document.querySelector('#shop')");
  await go("?campaign=cornelius&resume=1");
  assert.deepEqual(await ev("__test.inventory().box"),{8:2});
  console.log("PASS shared box unlock, store, withdraw, rollback and stale-save protection");
  assert.deepEqual(b.errors,[]);
} catch(error) {
  console.log(await ev("[__test.shop(),__test.audio(),{...document.querySelector('#shop')?.dataset}]"),b.errors);
  await shot("shop-storage-failure");
  throw error;
} finally {await b.close();}
