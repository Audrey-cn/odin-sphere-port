#!/usr/bin/env node
// Keyboard rebinding and menu input. Only the private test profile contains
// a prepared inventory. All controls go through the live page's listeners.
import assert from "node:assert/strict";
import {openGame} from "./playtest_browser.mjs";

const eq=assert.deepEqual;
const storage=new Map();
Object.defineProperty(globalThis,"localStorage",{value:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}});
const {keySettings:keys,panelCode,controlCode}=await import("../src/js/settings.js");
const page=()=>keys.keys.slice(-2).map(row=>row.code);
eq(page(),["KeyQ","KeyE"]);
eq(["KeyW","KeyA","KeyS","KeyD"].map(k=>panelCode(k,true,true)),
  ["ArrowUp","ArrowLeft","ArrowDown","ArrowRight"]);
eq(["KeyS","KeyQ","KeyC"].map(controlCode),["KeyS","KeyQ","KeyC"]);
for (const k of ["Space","KeyA","KeyC","KeyK","KeyI","KeyX","KeyJ","KeyM"])
  assert(!keys.bind("pageRight",k));
assert(keys.bind("pageRight","KeyQ"));
eq(page(),["KeyE","KeyQ"]);
assert(keys.bind("attack","KeyE"));
eq(panelCode("KeyE",true,true),"KeyJ");
eq(panelCode(page()[0],true,true),"KeyQ");
const old=JSON.parse(storage.get("odin.settings.1"));
delete old.pages;
storage.set("odin.settings.1",JSON.stringify(old));
const legacy=await import("../src/js/settings.js?legacy");
eq(legacy.controlCode("KeyE"),"KeyJ");
assert.notEqual(legacy.actionKey("pageRight"),"E");
assert(legacy.keySettings.bind("pageRight","Digit2"));
eq(legacy.panelCode("Digit2",true,true),"KeyE");
eq(legacy.panelCode("KeyE",true,true),"KeyJ");
eq(legacy.panelCode("KeyE",true,false),null);
console.log("PASS direction aliases, page swap, protected commands, legacy E attack");
if (process.argv.includes("--unit")) process.exit(0);

const b=await openGame({freezeAtStart:true});
const {ev,go,send,wait,shot,resize}=b;
const tap=async(...codes)=>{
  for (const code of codes) for (const type of ["keyDown","keyUp"])
    await send("Input.dispatchKeyEvent",{type,code,key:code});
};
const arrows=()=>ev('Array.from(document.querySelectorAll(".ring-prev,.ring-next"),b=>b.textContent)');
const slot=()=>ev('document.querySelector("#itemRing").dataset.slot');
const field='?campaign=gwen&mode=explore&resume=1';
const key='odin.room.1.gwen';
const pause=async()=>{
  await tap("Escape");
  await wait('__test.route().paused && document.querySelector(".pause-stage.drawn")');
};
const pad=async id=>ev(`(async()=>{
  const frame=()=>new Promise(r=>requestAnimationFrame(r));
  window.btn=${id};await frame();await frame();window.btn=null;await frame();await frame();
})()`);
try {
  await resize(960,544);
  await go("?campaign=gwen&mode=explore&node=2");
  await ev(`{const s=JSON.parse(localStorage.getItem("${key}"));
    s.inventory.carried={1:1,2:1,8:1,9:1,250:1,251:1};
    localStorage.setItem("${key}",JSON.stringify(s));}`);
  await go(field);
  await pause();
  await tap("KeyS","Enter");
  await wait("document.querySelector('#equipment .carried[aria-current=true]')");
  await tap("KeyA","KeyS");
  assert(await ev("document.querySelectorAll('#equipment .worn')[1].ariaCurrent==='true'"));
  await tap("KeyW","KeyD","KeyS");
  assert(await ev("document.querySelectorAll('#equipment .carried')[1].ariaCurrent==='true'"));
  await tap("Escape","Escape");
  await pause();
  await tap("KeyW","KeyW","Enter");
  await wait("document.querySelector('#gameOptions[data-page=menu]')");
  await tap("Enter","KeyS","KeyS","KeyA");
  eq(await ev('document.querySelector("[data-setting-value=bgm]").textContent'),"90%");
  await tap("KeyD","Escape","KeyS","Enter","KeyW","KeyW","Enter","KeyJ");
  assert.match(await ev('document.querySelector("#gameOptions .pause-label").textContent'),/無法指派/);
  await tap("KeyH","KeyW","Enter","KeyG");
  eq(await ev('JSON.parse(localStorage.getItem("odin.settings.1")).pages'),{pageLeft:"KeyG",pageRight:"KeyH"});
  await shot("keys-rebind");
  await tap("Escape","Escape","Escape");
  await wait("!__test.route().paused");
  eq(await ev('document.querySelector("#help [data-binding=pageRight]").textContent'),"H");
  console.log("PASS pause, equipment, BGM volume and page settings via WASD");

  await resize(640,360,true);
  await go(field);
  await tap("KeyI");
  await wait("document.querySelector('#itemRing[data-ring=ready]')");
  eq(await arrows(),["‹ G","H ›"]);
  const initial=await slot();
  await tap("KeyE","KeyQ","KeyC");
  eq(await slot(),initial);
  await tap("KeyH");
  const food=await slot();
  assert.notEqual(food,initial);
  await tap("KeyS");assert.notEqual(await slot(),food);
  await tap("KeyW");eq(await slot(),food);
  await tap("KeyG");eq(await slot(),initial);
  await shot("keys-ring");
  await ev(`Object.defineProperty(navigator,"getGamepads",{configurable:true,value:()=>[{
    axes:[0,0,0,0],buttons:Array.from({length:16},(_,i)=>({pressed:window.btn===i}))
  }]});true`);
  await pad(7);eq(await slot(),food);
  await pad(6);eq(await slot(),initial);
  await pad(4);
  assert(await ev("!document.getElementById('itemRing')"));
  await tap("KeyQ");
  await wait('document.querySelector("#skillRing")');
  await tap("KeyQ");
  assert(await ev("!document.getElementById('skillRing')"));
  console.log("PASS reloaded G/H hints, Q skill list, mock gamepad LT/RT/LB");

  await go("?campaign=gwen&chapter=6");
  await ev("__test.advance(1)");
  await tap("KeyM","KeyM","KeyA");
  const yes=()=>ev('document.querySelector("#travelQuestion button").ariaPressed');
  eq(await yes(),"false");
  await tap("KeyD");eq(await yes(),"true");
  await tap("KeyF");
  await wait("document.querySelector('#worldAtlas section')?.dataset.chapter==='6'");
  const chapter=()=>ev('document.querySelector("#worldAtlas section").dataset.chapter');
  const round=()=>ev('document.querySelector("#worldAtlas section").dataset.round');
  eq(await ev('document.querySelector("#worldAtlas nav button").textContent'),"G ‹");
  await tap("KeyD");eq(await round(),"5");
  await tap("KeyQ");eq(await chapter(),"6");
  await tap("KeyG");eq(await chapter(),"5");
  await tap("KeyH");eq(await chapter(),"6");
  await shot("keys-world");
  await go("?menu=1");
  await ev("document.getElementById('textLibrary').click()");
  await wait("document.querySelector('.archive-tabs [aria-current=true]')");
  const active=()=>ev('document.querySelector(".archive-tabs [aria-current=true]").textContent');
  const start=await active();
  await tap("KeyH");assert.notEqual(await active(),start);
  await tap("KeyA");eq(await active(),start);
  await tap("KeyD","KeyG");eq(await active(),start);
  await tap("Escape");
  console.log("PASS world travel, chapter selection and archive categories");
  eq(b.errors,[]);
} finally {await b.close();}
