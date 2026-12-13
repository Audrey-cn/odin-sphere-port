#!/usr/bin/env node
import {openGame} from "./playtest_browser.mjs";
import {readFileSync} from "node:fs";
import {Inventory} from "../src/js/loot.js";
import assert from "node:assert/strict";
const read=name=>readJsonDisk(new URL("../data/web/"+name+".json",import.meta.url));
import {orderFor,finishMeal} from "../src/js/cooking.js";
import {readJsonDisk} from "./lib/disk-json.mjs";
const loot=read("loot/manifest"),c=loot.cooking=read("cooking/manifest");
Object.assign(loot.items,c.itemOverrides);
for(const r of Object.values(c.recipes)){
  const carried={};
  for (const i of r.ingredients) carried[i]=(carried[i]||0)+4;
  for (const id of r.ingredients) assert(loot.items[id],String(id));
  const stock=new Inventory(loot,{carried,archive:{[r.archiveId]:1}});
  assert(orderFor(stock,r.id),String(r.id));
  for(let i=0;i<4;i++){
    const meal=finishMeal(stock,r.id);
    if(r.takeout) {
      assert(meal.takeout);
      for (const id of r.chain) {
        assert(stock.carried[id]);
        assert(stock.eat(id));
      }
    } else {
      assert.equal(meal.xp,r.exp+(r.bonus[i]||0));
      assert.equal(meal.maxHp,r.maxHp);
      if(i===2 && r.unlock)assert(stock.archive[c.recipes[r.unlock].archiveId]);
    }
  }
  assert(!finishMeal(stock,r.id));
  assert.equal(stock.size,r.leftover?4:0);
}
for (const chain of [[9,10,2],[11,12,233],[13,14,15,234],[33,34,0],[35,36,229],[37,38,230],[213,0],[218,0]]) {
  let stock=new Inventory(loot,{carried:{[chain[0]]:1}});
  for (const [i,id] of chain.slice(0,-1).entries()) {
    assert(stock.eat(id));
    stock=new Inventory(loot,JSON.parse(JSON.stringify(stock.snapshot())));
    const next=chain[i+1];
    assert.deepEqual(stock.carried,next?{[next]:1}:{});
  }
}
console.log("PASS 60 meal rules, unlocks, takeout, fruit, seed and bone persistence");
const b=await openGame({freezeAtStart:true});
const {ev,go,wait,send,shot,resize}=b;
const tick=n=>ev("__test.advance("+n+")");
const tap=async code=>{for(const type of ["keyDown","keyUp"]) await send("Input.dispatchKeyEvent",{type,code,key:code})};
const bag=()=>ev("__test.inventory()");
const hold=(code,v=true)=>ev('__test.setKey("'+code+'",'+v+')');
async function walk(x,down=false){
  const start=(await tick(0)).x,dir=x>start?"ArrowRight":"ArrowLeft";
  await hold(dir);await tick(Math.round(Math.abs(x-start)/2.75));await hold(dir,false);
  if(down) await hold("ArrowDown");
  await tick(18);
  if(down) await hold("ArrowDown",false);
}
const swing=async(n=18)=>{await hold("KeyJ");await tick(n);await hold("KeyJ",false);};
try {
  await resize(960,540);
  const resume="?campaign=gwen&reading=1&resume=1";
  await go("?campaign=gwen&reading=1&node=59");await tick(3);
  const {kitchen:k,objects}=await bag();
  const box=objects.find(c=>c.kind==="crate");
  assert(k && box);
  console.log(k,box,await ev("__test.route().stage"));
  await walk(k.x-79);await shot("cook-bell");
  await swing();await tick(216);await shot("cook-arrive");await tick(100);
  console.log((await bag()).kitchen);
  assert.equal((await bag()).kitchen.phase,"ready");
  await walk(box.x+76);await hold("ArrowLeft");await tick(2);await hold("ArrowLeft",false);
  await swing();await tick(70);
  await walk(box.x+44,true);await tick(18);await walk(box.x-44,true);
  console.log("egg",(await bag()).carried,(await bag()).archive);
  assert.equal((await bag()).carried[212],1);
  assert.equal((await bag()).archive[130],1);
  await go(resume);await tick(3);assert.equal((await bag()).kitchen.phase,"ready");
  await walk(k.x-83);await tick(20);await shot("cook-ready");
  await tap("KeyF");await tick(0);await shot("cook-talk");
  for(let i=0;i<4;i++)await tap("KeyF");
  await wait("document.querySelector('#cookMenu')");
  await shot("cook-menu");await tap("KeyF");await shot("cook-order");
  await tap("KeyK");await tap("Escape");
  assert.equal((await bag()).carried[212],1);
  await tap("KeyF");await tap("KeyF");await tap("KeyF");await tap("KeyF");
  await wait("document.body.classList.contains('dining') && !document.querySelector('#cookMenu')");
  await tick(176);await shot("cook-eat");
  console.log("seat",(await bag()).kitchen);
  for (let i=0;i<3;i++) {
    const state=(await bag()).kitchen;
    assert.equal(state.dish,"OMELET_"+(i+1));
    assert.equal(state.pose,"HT_EAT_A2");
    assert.equal((await bag()).xp,0);
    await tick(24);await shot("cook-bite-"+i);
    await tick(c.firstBite+c.recipes[693].chew[i]+77+20-25);
  }
  await tick(80);
  const after=await bag();
  assert.equal(after.meals[693],1);assert.equal(after.foodHP,5);
  assert.equal(after.xp,630);assert(!after.carried[212]);
  await shot("cook-result");
  await tick(330);await wait("!__test.route().switching && !__test.route().interlude");
  await go(resume);
  assert.equal(await ev("__test.route().step"),59);
  const restored=await bag();
  assert.equal(restored.xp,630);assert.equal(restored.foodHP,5);assert.equal(restored.meals[693],1);
  assert(restored.kitchen);assert(!restored.carried[212]);
  console.log("PASS bell, chef, egg & archive, menu, three bites, XP, chapter return, resume",restored.kitchen);
  assert.deepEqual(b.errors,[]);
} finally {await b.close();}
