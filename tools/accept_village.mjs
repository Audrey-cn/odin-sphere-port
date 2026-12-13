#!/usr/bin/env node
// Separate campaigns in one disposable context. Only the failed transaction
// blocks Storage.setItem. No saves, coins, health or room state are injected.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {openGame} from "./playtest_browser.mjs";
import {activateDoor} from "./playtest_door.mjs";
import {readJsonDisk} from "./lib/disk-json.mjs";

const b=await openGame({freezeAtStart:true});
const {ev,send,wait,go,resize}=b;
const equal=assert.deepEqual;
const route=()=>ev("__test.route()");
const bag=()=>ev("__test.inventory()");
const saved=()=>ev('JSON.parse(localStorage.getItem("odin.room.1."+__test.route().name))');
const tick=(n=0)=>ev("__test.advance("+n+",true)");
const shot=name=>b.shot("trip-"+name);
async function tap(...codes) {
  for (const code of codes) for (const type of ["keyDown","keyUp"])
    await send("Input.dispatchKeyEvent",{type,code,key:code});
}
const menu=()=>ev('({...document.querySelector("#cookMenu")?.dataset})');
const board=()=>ev('({...document.querySelector("#worldAtlas section")?.dataset})');
const prompt=()=>ev('document.querySelector("#travelQuestion p")?.textContent');
const atlas=async chapter=>{
  await wait('document.querySelector("#worldAtlas section")?.dataset.chapter==="'+chapter+'"',12000);
  await tick(110);
};
const at=async(step,scene)=>{
  await wait("!__test.route().switching && __test.route().step==="+step+
    (scene?' && __test.route().scene==="'+scene+'"':""),15000);
  await tick(2);
};
const door=async(id,afterBattle)=>{
  const r=await activateDoor(b,id,{collectRewards:!!afterBattle,afterBattle});
  assert(!r.lift,"unexpected assisted door "+id);
  return r;
};
async function world(chapter) {
  await tap("KeyM","KeyM");
  assert.match(await prompt(),/世界地圖/);
  await tap("KeyF");
  await atlas(chapter);
}
async function visit() {
  await tap("KeyJ");
  assert.match(await prompt(),/地下城鎮/);
  await tap("KeyF");
}
async function leave(step) {
  await tap("KeyK");
  equal((await menu()).step,"leave");
  await tap("KeyF");
  await tick(500);
  await at(step,"Area40");
  equal((await bag()).kitchen,null);
}
async function kitchen(phase) {
  const result=await ev(`(()=>{
    for (let i=0;i<2500;i+=4) {
      const k=__test.inventory().kitchen;
      if (k?.phase===${JSON.stringify(phase)}) {__test.advance(0,true);return k;}
      __test.advance(4,false);
    }
  })()`);
  assert(result,"restaurant phase "+phase);
  return result;
}
async function failPayment() {
  const before=await saved(),live=await bag(),{hp}=await tick();
  await ev(`{
    const setItem=Storage.prototype.setItem;
    window.__blocked=0;
    Storage.prototype.setItem=function(key,value) {
      if (key==="odin.room.1.velvet") {
        ++window.__blocked;
        throw new DOMException("test quota","QuotaExceededError");
      }
      return setItem.call(this,key,value);
    };
    window.__unblock=()=>{Storage.prototype.setItem=setItem;};
  }`);
  try {await tap("KeyF");} finally {await ev("__unblock()");}
  equal(await ev("__blocked"),1);
  equal((await menu()).step,"list");
  assert.match(await ev('document.querySelector("#cookMenu").getAttribute("aria-label")'),/存檔失敗/);
  equal(await saved(),before);
  equal(await bag(),live);
  equal((await tick()).hp,hp);
  await shot("save-failure");
}

async function playForMeal() {
  await go("?campaign=velvet&chapter=1");
  const data=file=>readJsonDisk(new URL("../data/web/"+file+".json",import.meta.url));
  const pay=data("village/rewards"),{coins}=data("shops/prices");
  const rooms=data("scenes/route_graph").chars.velvet.scenes;
  const wallet=({money,coins})=>({money,coins});
  const total={money:0,coins:{}},ranks=[];
  equal(wallet(await bag()),total);
  async function checkReward() {
    const {step}=await route(),oeb=rooms[step].oeb;
    const result=await ev("__test.rating()"),live=await bag();
    assert(result?.final && !result.showing);
    const index=pay.thresholds[1].filter(t=>result.score<t).length;
    const rank=pay.ranks[index];
    equal([result.index,result.rank,live.bestRanks[oeb]],[index,rank,index]);
    assert(live.objects.some(o=>o.reward===rank && o.opened),"missing opened chest "+step);
    const awarded=pay.pay[1][pay.byOeb[oeb]][index].flatMap((count,i)=>count?[{id:pay.coins[i],count}]:[]);
    equal(result.coins,awarded);
    for (const {id,count} of awarded) {
      const {gold}=coins.find(c=>c.id===id);
      if (gold) total.money+=gold*count;
      else total.coins[id]=(total.coins[id]||0)+count;
    }
    equal(wallet(live),total,"uncollected reward or wrong currency in room "+step);
    ranks.push([step,rank,result.score,total.money]);
  }
  let battles=0;
  for (const n of [1,2,3,4,6,7,8,12,16]) {
    const edge=(await route()).actions.find(d=>d.target===n);
    assert(edge,"route to "+n);
    const result=await door(edge.id,checkReward);
    if (result.battle) battles++;
    await at(n);
  }
  const earned=await bag(),field=await saved();
  equal([battles,Object.keys(earned.bestRanks).length],[5,5]);
  equal(ranks.map(r=>r[0]),[1,3,6,8,12]);
  equal(wallet(earned),total);
  equal(wallet(field.inventory),total);
  equal(earned.coins,{415:2});
  assert(!Object.values(earned.chests).some(box=>box.drops.some(d=>d.id>=414 && d.id<=418)));
  assert(!field.explore && field.won.length>=5);
  console.log("PASS combat",battles,earned.coins,earned.money,ranks);
  await shot("coins");
  await world(1);
  equal((await board()).round,"7");
  await shot("atlas");
  await visit();
  await at(19,"Area40");
  const home=await saved();
  equal([home.village,home.away.node,home.won],[undefined,16,[]]);
  equal(home.inventory.bestRanks,earned.bestRanks);
  for (const n of field.visited) assert(home.visited.includes(n));
  await shot("home");
  await door("PORTAL02");
  await at(21,"Area36");
  await tick(160);
  await shot("cafe");
  await kitchen("menu");
  equal(await menu(),{step:"list",recipe:"646",count:"2"});
  await tap("KeyF");
  equal((await menu()).step,"list");
  equal((await bag()).coins,earned.coins);
  await tap("ArrowDown","KeyF");
  equal(await menu(),{step:"confirm",recipe:"660",count:"2"});
  await shot("order");
  await failPayment();
  await tap("KeyF","KeyF");
  const paid=await bag(),committed=await saved();
  equal(wallet(committed.inventory),wallet(paid));
  equal([paid.kitchen.phase,paid.coins,paid.money],["accept",{415:1},earned.money]);
  equal([paid.xp,paid.foodHP],[earned.xp+150,earned.foodHP+2]);
  equal([committed.node,committed.inventory.coins,committed.inventory.xp,committed.inventory.foodHP],
    [21,paid.coins,paid.xp,paid.foodHP]);
  equal((await tick()).hp,paid.stats.maxHp);
  assert((await kitchen("serve")).dish);
  await tick(60);await shot("serve");
  assert.match((await kitchen("chew")).pose,/HT_EAT/);
  await shot("eat");
  await kitchen("receipt");
  assert.match(await ev('document.querySelector("#serviceText").textContent'),/EXP \+150.*HP MAX \+2/);
  await shot("receipt");
  await kitchen("menu");
  await go("?campaign=velvet&resume=1");
  await at(21,"Area36");
  const restored=await bag();
  equal([restored.xp,restored.foodHP,restored.money,restored.coins,restored.bestRanks],
    [paid.xp,paid.foodHP,paid.money,paid.coins,earned.bestRanks]);
  await kitchen("menu");
  await leave(19);
  equal((await saved()).inventory.coins,{415:1});
  console.log("PASS cafe rollback, payment, meal and reload",{xp:paid.xp,foodHP:paid.foodHP,coins:paid.coins});
}

async function merchant(index) {
  await door("G6_1_1");
  const story=await wait("__test.story()");
  equal([story.count,story.table],[3,"msgsheet/DramaMsg_GLOBAL"]);
  for (let i=0;i<story.count;i++) {
    const page=await ev("__test.story()");
    equal(page.index,i);
    assert(page.text.trim());
    await tap("KeyF");
  }
  await wait('document.querySelector("#shop")?.dataset.mode==="main"',12000);
  equal(await ev('document.querySelector("#shop").dataset.store'),String(index));
  await tick(28);await shot("town-vendor-"+index);
  await tap("Escape");await tick(18);
  assert(!await ev('__test.shop() || __test.story() || !!document.getElementById("shop")'));
}

async function historyAndTown() {
  await go("?campaign=gwen&chapter=4");
  await at(64,"Area03_04");
  await door("PORTAL03");
  assert.match(await prompt(),/世界地圖/);
  await tap("KeyF");
  await atlas(4);
  equal((await board()).round,"4");
  await tap("KeyQ");
  equal(await board(),{chapter:"3",round:"3"});
  await tap("KeyJ");
  assert(!await prompt(),"town locked in chapter 3");
  await shot("history");
  await tap("KeyF");
  await at(41,"Area02_a_09-M254");
  const old=await saved();
  equal([old.revisit.node,old.revisit.selected],[64,3]);
  await go("?campaign=gwen&resume=1");
  await at(41,"Area02_a_09-M254");
  equal((await route()).revisit,old.revisit);
  await world(3);
  await tap("KeyE");
  equal(await board(),{chapter:"4",round:"4"});
  await tap("KeyF");
  await at(64,"Area03_04");
  equal((await saved()).revisit,undefined);
  console.log("PASS chapter 4 to 3, reload and return");

  await world(4);
  const before=await saved();
  await visit();
  await at(64,"Area40");
  const town=await saved();
  equal(town.village,{node:2,arrival:"PORTAL01"});
  equal([town.node,town.id,town.visited],[before.node,before.id,before.visited]);
  await shot("town");
  await merchant(115);
  await door("PORTAL00");
  await at(64,"Area37");
  equal((await saved()).village,{node:1,arrival:"PORTAL00"});
  await kitchen("menu");
  equal(await menu(),{step:"list",recipe:"670",count:"16"});
  await tap("KeyE");
  equal((await menu()).recipe,"684"); // 671 is still locked in chapter 4.
  await shot("town-dishes");
  await leave(64);
  await door("PORTAL01");
  await atlas(4);
  await tap("KeyK");
  assert.match(await prompt(),/根據地/);
  await tap("KeyF");await at(62,"Area31");
  assert(!(await saved()).village);
  console.log("PASS independent village, merchant 115, restaurant, world exit");

  await door("PORTAL00");await at(84,"Area42_00");
  await door("PORTAL02");await at(84,"Area40");
  assert(!await prompt());
  const direct=await saved();
  equal(direct.village,{node:2,arrival:"PORTAL01",gate:"PORTAL02"});
  await go("?campaign=gwen&resume=1");
  await at(84,"Area40");
  equal((await route()).village,direct.village);
  await shot("direct");
  await door("PORTAL01");await at(84,"Area42_00");
  const back=await saved();
  equal([back.arrival,back.village],["PORTAL02",undefined]);
  assert(!await prompt() && !(await board()).round);
  console.log("PASS direct home gate, reload and return to the source door");
}

async function changedProgress() {
  // A past battlefield (round 5 here) is selectable from chapter 6.
  // Changing the atlas chapter to 5 in that same room must update its stock.
  await go("?campaign=gwen&chapter=6");
  await world(6);
  await tap("ArrowRight");
  equal(await board(),{chapter:"6",round:"5"});
  await tap("KeyF");await at(86,"Area08_08");
  equal((await saved()).revisit.selected,6);
  await world(6);
  await tap("KeyQ");
  equal(await board(),{chapter:"5",round:"5"});
  await visit();await at(86,"Area40");
  equal((await saved()).revisit.selected,5);
  await go("?campaign=gwen&resume=1");await at(86,"Area40");
  equal((await route()).revisit.selected,5);
  await merchant(116);
  await door("PORTAL01");await atlas(5);
  await tap("KeyE","KeyF");await at(112);
  equal((await saved()).revisit,undefined);
  console.log("PASS chapter selection in a past battlefield persists with stock 116");
}

async function fieldGate() {
  await go("?campaign=oswald&chapter=5");
  await world(5);
  await tap("KeyJ");
  assert(!await prompt(),"no world-map village in chapter 5");
  await tap("KeyM");
  for (const n of [107,109,103]) {
    const edge=(await route()).actions.find(d=>d.target===n);
    assert(edge,"route to "+n);
    await door(edge.id);
    await at(n);
  }
  const before=await saved();
  assert(before.won.includes(109));
  await door("PORTAL05");
  assert.match(await prompt(),/進度將會重置/);
  await shot("reset-prompt");
  await tap("KeyK");
  assert(!await prompt());
  equal(await saved(),before);
  await tick(4);
  await send("Network.setBlockedURLs",{urls:["*/scenes/k9_area40/scene.json*"]});
  try {
    await door("PORTAL05");
    await tap("KeyF");
    await wait("__test.route().switching");
    await wait("!__test.route().switching",15000);
    equal((await route()).scene,"Area52_b_08");
    equal(await ev("__test.wins()"),before.won);
    equal(await saved(),before);
  } finally {
    await send("Network.setBlockedURLs",{urls:[]});
  }
  console.log("PASS failed town download preserves victories and save");
  await tick(4);
  await door("PORTAL05");
  assert.match(await prompt(),/進度將會重置/);
  await tap("KeyF");
  await at(103,"Area40");
  const town=await saved();
  equal(town.village,{node:2,arrival:"PORTAL01",gate:"PORTAL05"});
  equal(town.won,[]);
  equal(town.visited,before.visited);
  equal(town.inventory.bestRanks,before.inventory.bestRanks);
  await go("?campaign=oswald&resume=1");
  await at(103,"Area40");
  await door("PORTAL01");
  await at(103,"Area52_b_08");
  equal((await saved()).arrival,"PORTAL05");
  await shot("field-return");
  console.log("PASS direct battle gate while atlas locked, cancel, reset, reload and return");
}

try {
  await resize(960,540);
  await playForMeal();
  await historyAndTown();
  await fieldGate();
  await changedProgress();
  assert.deepEqual(b.errors,[]);
} catch (error) {
  console.error(error,b.errors);
  console.error(await ev('({route:window.__test?.route(),kitchen:window.__test?.inventory()?.kitchen,text:document.body.innerText.slice(-400)})').catch(()=>null));
  await shot("error").catch(()=>{});
  process.exitCode=1;
} finally {await b.close();}
