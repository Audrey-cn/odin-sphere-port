#!/usr/bin/env node
// Live local menu with a fresh storage partition. Changes in this check never
// affect OS audio, the user's sessions, or any normal playthrough.
import assert from "node:assert/strict";
import {openGame} from "./playtest_browser.mjs";

const b=await openGame({freezeAtStart:true});
const {go,wait,resize,ev,send,shot}=b;
const tap=async (...codes)=>{
  for (const code of codes)
    for (const type of ["keyDown","keyUp"]) await send("Input.dispatchKeyEvent",{type,code,key:code});
};
const query=s=>"document.querySelector("+JSON.stringify(s)+")";
const text=s=>ev(query(s)+".textContent");
const val=k=>text('[data-value="'+k+'"]');
const option=k=>'[data-setting-value="'+k+'"]';
const mode=k=>wait('document.querySelector("#gameOptions")?.dataset.page==="'+k+'"');
const point=s=>ev('(()=>{const b='+query(s)+',r=b.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;return {x,y,hit:b.contains(document.elementFromPoint(x,y))}})()');
async function touch(s){
  const {x,y,hit}=await point(s);
  assert(hit,s+" covered");
  await send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x,y}]});
  await send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
}
const approx=(a,b)=>assert.ok(Math.abs(a-b)<2.1,a+" expected "+b);
const settled=()=>ev("new Promise(ok=>setTimeout(ok,250))");
const open=async()=>{
  await tap("Escape");
  await wait('document.querySelector(".pause-stage.drawn") && !document.getElementById("overlay").hidden');
  await wait('document.querySelectorAll(".status-fields img").length===5 && Array.from(document.querySelectorAll(".status-fields img")).every(i=>i.naturalWidth)');
};
try {
  await resize(960,544);
  await go("?campaign=gwen&tutorial=1&reading=1");
  await ev("__test.advance(4)");
  await open();
  for (const [key,want] of Object.entries({LV:"1",HP:"115/115",PP:"0/15",EXP:"30",STR:"16",CON:"18",
    DEX:"11",LUC:"12",ATK:"12",DEF:"0",PXP:"0",GOLD:"0G",BOOKNAME:"女武神",CHAPTER:"序章 2 幕",PLACENAME:"風暴肆虐的戰場"}))
    assert.equal(await val(key),want,key);
  const time=await val("PLAYTIME");
  assert.match(time,/^\d{3}:\d{2}:\d{2}$/);
  assert.equal(await ev("getComputedStyle(document.getElementById('overlay')).backgroundColor"),"rgba(0, 0, 0, 0)");
  assert.equal(await ev("getComputedStyle(document.getElementById('unpause')).opacity"),"0");
  const ribbons=["#list-0","#list-1","#list-2","#list-3","#list-4",
    "#list-5","#padSettingsBtn","#list-6","#list-7"];
  const pitch=(448-20)/9;
  for (const [i,selector] of ribbons.entries()) {
    const target=await point(selector);
    assert(target.hit,"row "+selector);approx(target.y,(10+(i+.5)*pitch)*544/448);
    assert.equal(await ev(query(selector)+'.getAttribute("aria-disabled")'),
      String(!["#list-6","#padSettingsBtn"].includes(selector)));
  }
  assert.equal(await text(".pause-label"),"確認與強化習得的技能。");
  for (const [i,x] of [732,771.6,718.8,786,856.8].entries()) {
    const p=await ev('(()=>{const r=document.querySelectorAll(".status-fields img")['+i+'].getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()');
    approx(p[0],x);
  }
  await shot("pause-init");
  await tap("Enter","ArrowDown","Enter");await settled();
  assert.equal(await text(".pause-label"),"確認與裝卸裝備。");
  assert(await ev("!document.querySelector('#skills,#equipment')"));
  await shot("pause-down");
  await wait(query('[data-value="PLAYTIME"]')+".textContent!=="+JSON.stringify(time));
  assert.equal((await ev("__test.advance(0,false)")).hp,115);
  await tap("ArrowUp","ArrowUp","ArrowUp","Enter");
  await mode("menu");
  for (const [i,y] of [235,272,308].entries()) {
    const p=await point('[data-setting="'+["game","keys","display"][i]+'"]');
    approx(p.x,480);approx(p.y,y);assert(p.hit);
  }
  await shot("pause-options");await tap("Enter");await mode("game");
  assert.equal(await text(option("difficulty")),"★★(NORMAL)");
  await tap("ArrowRight");
  assert.equal(await text(option("difficulty")),"★★(NORMAL)");
  assert.equal(await ev('document.querySelectorAll("#gameOptions .option-name").length'),7);
  for (const k of ["bgm","se","voice","drama"]) assert.equal(await text(option(k)),"100%");
  await shot("pause-options-game");
  await tap("ArrowDown","ArrowDown","ArrowLeft");
  assert.equal(await text(option("bgm")),"90%");
  await shot("pause-options-volume");
  await tap("ArrowRight","ArrowDown","ArrowDown","ArrowDown","ArrowDown","ArrowDown");
  assert(await ev("!!document.querySelector('[data-setting=category]')"),"scroll");
  await tap("KeyK","ArrowDown","Enter");await mode("keys");
  await shot("pause-options-keys");
  const attack=option("attack"), keyBefore=await text(attack);
  await tap("Enter","Enter"); // impossible key, still capturing
  assert.equal(await text(attack),"…");
  await tap("Escape");
  assert.equal(await text(attack),keyBefore);
  await tap("Enter","KeyU");assert.equal(await text(attack),"U");
  await tap("ArrowUp","Enter","ArrowDown");assert.equal(await text(attack),keyBefore);
  await tap("Escape","ArrowDown","Enter");await mode("display");
  const radar=option("radar"), before=await text(radar);
  await tap("ArrowDown","ArrowLeft");assert.notEqual(await text(radar),before);
  await shot("pause-options-display");
  await tap("ArrowRight","Escape","Escape");await wait('!document.getElementById("gameOptions")');
  await tap("Escape");await wait("!__test.route().paused");
  await resize(844,390,true);
  await open();
  await touch("#list-6");await mode("menu");
  await touch("[data-setting=game]");await mode("game");
  await touch(option("bgm"));
  await wait('document.querySelector(".volume").textContent!=="100%"');
  await shot("pause-options-touch");
  await touch(".option-back");await mode("menu");
  await touch(".option-back");await wait('!document.getElementById("gameOptions")');
  await touch("#unpause");await wait("!__test.route().paused");
  assert.deepEqual(b.errors,[]);
  console.log("PASS tutorial pause · positions, labels, purse, locks, clock, settings, capture, reset, touch");
} finally {await b.close();}
