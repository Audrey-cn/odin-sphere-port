#!/usr/bin/env node
// This script prepares currency/gear only inside openGame's disposable
// context. The first vendor and box are reached with directional input.
import {openGame} from "./playtest_browser.mjs";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {readJsonDisk} from "./lib/disk-json.mjs";
const stock=readJsonDisk(new URL("../data/web/shops/stock.json",import.meta.url));
const sellers=Object.values(stock.rooms).flat().sort((a,b)=>a.index-b.index);
const first="odin.room.1.gwen",resume="?campaign=gwen&resume=1";
const b=await openGame({freezeAtStart:true});
const {ev,wait,send,go,resize,shot}=b;
async function tap(...keys){
  for (const code of keys) for (const type of ["keyDown","keyUp"])
    await send("Input.dispatchKeyEvent",{type,code,key:code.startsWith("Key")?code.slice(3).toLowerCase():code});
}
const tick=n=>ev("__test.advance("+n+")");
const bag=()=>ev("__test.inventory()");
const save=()=>ev("JSON.parse(localStorage.getItem('"+first+"')).inventory");
const ui=()=>ev("({...document.querySelector('#shop')?.dataset})");
const store=()=>ev("__test.shop()");
const action=id=>ev("__test.route().actions.find(v=>v.id==="+JSON.stringify(id)+")");
const active=()=>ev("document.querySelector('#actions [aria-pressed=true]')?.dataset.id");
const mode=async value=>assert.equal((await ui()).mode,value,JSON.stringify(await ui()));
const idle=async()=>{
  await mode(undefined);
  assert(await ev("!document.body.classList.contains('shopping') && !__test.story() && !__test.route().paused"));
};
const prepare=async inv=>{
  await ev(`(()=>{const k="${first}",a=JSON.parse(localStorage.getItem(k));Object.assign(a.inventory,${JSON.stringify(inv)});localStorage.setItem(k,JSON.stringify(a));})()`);
  await go(resume);
};
const walk=async x=>{
  const r=await ev(`(()=>{
    const t=__test;let r=t.advance(0,false),n=0;
    const dx=${x}-r.x,key=dx>0?"ArrowRight":"ArrowLeft";
    if(Math.abs(dx)>4){
      t.setKey(key,true);
      while((${x}-r.x)*Math.sign(dx)>4 && ++n<2000)r=t.advance(1,false);
      t.setKey(key,false);
    }
    return t.advance(20);
  })()`);
  assert(r.grounded && Math.abs(r.x-x)<24,JSON.stringify({x,r}));
};
const open=async index=>{
  const v=sellers[index];
  assert.equal(await active(),v.event);
  await tap("KeyF");
  const story=await wait("__test.story()");
  if(v.event.startsWith("G6_1_"))assert.equal(story.table,"msgsheet/DramaMsg_GLOBAL");
  for(let i=0;i<story.count && await ev("__test.story()");i++)await tap("KeyF");
  await wait("document.getElementById('shop')?.dataset.mode==='main'");
  await tick(30);
  assert.equal((await ui()).store,String(index));
};
const here=async index=>{
  const v=sellers[index];
  await go("?campaign="+v.hero+"&node="+v.node+"&mode=explore");
  const m=await action(v.event);
  await ev(`__test.place(${m.x},${m.height})`);
  await tick(30);
  await open(index);
};
const back=async()=>{await tap("Escape");await tick(18);await idle();};
const mapCount=async()=>{
  await tap("KeyM");
  const n=await ev("document.querySelectorAll('#map svg[role=img] > g').length");
  await tap("Escape");
  await idle();
  return n;
};
try{
  await resize(960,540);
  await go("?campaign=gwen&node=0");
  const merchant=await action("A1_3_4"),crate=await action("item-box");
  const before=await mapCount();
  await walk(merchant.x-106);
  await open(1);
  await tap("KeyF","KeyF");
  await mode("warning");
  assert.equal((await bag()).money,0);
  await tap("Escape","Escape","Escape");
  await back();
  await prepare({money:300,carried:{1:3,8:2,11:1,250:1,382:1},equipped:["250"]});
  await walk(merchant.x-122);
  await shot("shop-outside");
  await tap("KeyF");await wait("__test.story()");await tap("Escape");await idle();
  await open(1);
  await shot("shop-main");
  await tap("KeyF");await tick(24);
  assert.deepEqual((await store()).rows,[[615,5],[1,4],[382,16]]);
  await tap("ArrowRight","ArrowDown","ArrowRight","ArrowDown","ArrowRight");
  await tick(40);await shot("shop-buy");
  await tap("KeyF");await mode("confirm");
  assert.equal((await ui()).total,"25");
  await shot("shop-prompt");
  await tap("ArrowRight","KeyF");
  await mode("buy");assert.equal((await save()).money,300);
  await tap("KeyF","KeyF");
  await mode("closing");
  const paid=await save();
  assert.equal(paid.money,275);
  assert.equal(paid.maps["1_Valentine"],1);
  assert.equal(paid.shopFlags[110],1);
  const bought=Object.values(paid.purchases).flat();
  assert.deepEqual(bought.map(r=>r.id),[1,382]);
  await tick(34);
  assert.equal((await store()).pose,"PAYMENT_A");
  assert.deepEqual(await ev("__test.purchases()"),[]);
  await tick(31);await idle();
  await wait("__test.purchases().length===2 && __test.purchases().every(v=>v.position)");
  await tick(10);await shot("shop-throw");
  const thrown=await ev("__test.purchases()");
  assert(thrown.every(r=>r.position[1]>r.y+40 && r.age<r.contact));
  await tick(85);
  await shot("shop-pickup");
  assert.equal((await bag()).carried[1],3);
  const after=await mapCount();
  assert(before>0 && after>before,JSON.stringify({before,after}));
  await go(resume);
  assert.deepEqual((await bag()).purchases,paid.purchases);
  for(const {where} of bought){
    await walk(where[0]);
    await ev('__test.setKey("ArrowDown",true);__test.advance(3);__test.setKey("ArrowDown",false)');
  }
  const afterPickup=await save();
  assert.deepEqual(afterPickup.purchases,{});
  assert.equal(afterPickup.carried[1],4);
  assert.equal(afterPickup.carried[382],2);
  await go(resume);
  assert.deepEqual((await bag()).purchases,{});
  assert.equal((await bag()).money,275);
  console.log("PASS walk, cancel, insufficient funds, buy, delivery, map",before,"->",after,"and reload before/after pickup");
  await walk((merchant.x+crate.x)/2-12);
  assert.equal(await active(),merchant.id);
  await tap("ArrowDown");assert.equal(await active(),crate.id);
  await tap("KeyF");await wait("__test.shop()?.mode==='opening'");
  await tick(45);await mode("box");
  assert.equal((await store()).box,"OPENED_3");
  await tap("KeyF");assert.equal((await save()).box[8],1);
  await tap("KeyI");await tick(15);await shot("shop-box");
  await tap("KeyE");assert.equal((await ui()).item,"");
  await tap("KeyQ","KeyF");assert.deepEqual((await save()).box,{});
  await tap("KeyI","KeyF");
  await back();
  await walk(merchant.x-105);
  await open(1);
  await tap("KeyF");assert.deepEqual((await store()).rows,[[1,4],[382,16]]);
  await tap("Escape","ArrowDown","KeyF");await tick(35);await mode("sell");
  await tap("KeyJ","ArrowRight","KeyJ");await shot("shop-sell");
  await tap("KeyC");
  assert.equal((await ui()).display,"ring");
  assert.equal((await ui()).item,"11");
  assert.equal((await ui()).total,"12");
  await tap("ArrowLeft","KeyJ","ArrowRight");
  assert.equal((await ui()).total,"10");
  await tick(22);await shot("shop-ring");
  await tap("KeyC");
  assert.equal((await ui()).selected,"1");
  await tap("Escape");
  for(let i=0;i<3;i++)await tap("ArrowRight");
  assert((await store()).worn,JSON.stringify(await ui()));
  await tap("KeyF");await mode("sell");
  await tap("KeyI");await mode("sellBox");
  await tap("KeyF","KeyF");await mode("main");
  assert.deepEqual((await save()).box,{});
  assert.equal((await save()).money,277);
  await tap("KeyF","KeyF","KeyF");await mode("main");
  assert.equal((await save()).money,279);
  assert.equal((await save()).equipped[0],"250");
  await tap("ArrowDown","KeyF");await mode("box");
  await backToMain();
  await back();
  console.log("PASS overlap selection, box transfer both ways, paging, equipped item, box and bag sale");
  await prepare({xp:999999,learned:[110,120,123,124]});
  await walk(merchant.x-105);await open(1);await tap("KeyF");
  assert.equal((await store()).discount,20);
  assert.deepEqual((await store()).rows,[[1,3],[382,12]]);
  await backToMain();await back();
  for (const index of [26,109]) {
    await here(index);
    assert.equal(await action("item-box"),undefined);
    await tap("ArrowDown","ArrowDown","KeyF");await mode("main");
    await back();
  }
  for (const index of [35,99]) {
    await here(index);await tap("KeyF");await tick(24);
    assert((await store()).rows.length>5);
    await tap("KeyE");assert.equal((await ui()).selected,"5");
    if (index===35) await shot("shop-pooka");
    await backToMain();await back();
  }
  console.log("PASS learned CHARM, both locked boxes, both shared Pooka dialogues, long list");
  assert.deepEqual(b.errors,[]);
} catch(e){
  console.error("shop failure",await ui(),await store(),await ev("__test.route()"),b.errors);
  await shot("shop-failure");
  throw e;
} finally {await b.close();}
async function backToMain(){await tap("Escape");await mode("main");}
