#!/usr/bin/env node
// Test the source grade rows, then use the actual item/skill rings in a
// disposable profile. Only initial inventories in that profile are seeded.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {openGame} from "./playtest_browser.mjs";
import {selectSlot} from "./playtest_ring.mjs";
import {Inventory} from "../src/js/loot.js";
import {Powers} from "../src/js/powers.js";
import {prepareMix} from "../src/js/mix.js";
import {readJsonDisk} from "./lib/disk-json.mjs";

const read=file=>readJsonDisk(new URL("../data/web/"+file+".json",import.meta.url));
const loot=read("loot/manifest"), mix=read("mix/manifest"), growth=read("growth/manifest");
const powers=read("powers/gwen").powers, maxHp=growth.heroes.gwen.hp[0];
Object.assign(loot.items,mix.itemOverrides);
const slots=new Inventory(loot);
function unit() {
  // Discover each duration column by its source label, independent of the
  // runtime's lookup by column index. Internal grades are zero-based.
  const timed=[379,389,390,391,395,399,400];
  for (const id of [...timed,382,392,398]) {
    const {grades,labels}=loot.items[id];
    assert.equal(grades.length,9);
    for (const [g,row] of grades.entries()) {
      const key=g?id+"@"+g:String(id);
      const bag=new Inventory(loot,{carried:{[key]:1}});
      const e=bag.eat(key);
      assert.ok(e,key);
      assert.equal(bag.size,0);
      assert.equal(bag.eat(key),undefined);
      if ([379,382,399].includes(id)) {
        assert.ok(labels.includes("HP恢復量"),key);
        assert.equal(e.hp,row[labels.indexOf("HP恢復量")],key);
      }
      if (id===392) assert.equal(e.pp,row[0]);
      if (id===398) assert.equal(e.phozons,row[0]);
      if (timed.includes(id)) {
        assert.ok(labels.includes("持續時間"),key);
        const frames=row[labels.indexOf("持續時間")]*60;
        assert.deepEqual(bag.effectsLeft[id],{id,values:row,frames,slot:key});
        for (let n=1;n<frames;n++) bag.tickEffects();
        assert.equal(bag.effectsLeft[id].frames,1);
        assert.equal(bag.effect(id),row[0]);
        bag.tickEffects();
        assert.equal(bag.effect(id),0);
      } else assert.deepEqual(bag.effectsLeft,{});
    }
  }
  const restore=new Inventory(loot,{effectsLeft:{
    391:{slot:"391@1+9",frames:42,values:[9999]}, 395:{slot:"395",frames:999999},
    399:{slot:"399",frames:-1}, 400:{slot:"389",frames:10}, 379:{slot:"379",frames:0}}});
  assert.deepEqual(Object.keys(restore.effectsLeft),["391","395"]);
  assert.equal(restore.effect(391),105);
  assert.equal(restore.effectsLeft[395].frames,600);
  assert.equal(restore.effectsLeft[391].frames,42);

  const bag=new Inventory(loot,{carried:{8:2,244:1,235:1,250:1,391:1,399:1}});
  const mixed=prepareMix(bag,mix,bag.item(244),[bag.item(235)],0);
  assert.equal(mixed.product.id,400);
  assert.equal(mixed.product.effect.status.frames,300);
  assert.equal(bag.eat(244),undefined);
  assert.equal(bag.carried[244],1);
  bag.eat(399);
  assert.equal(bag.eat(8,10).xp,40); // round(30 × 1.2 × 1.1)
  for (let i=0;i<600;i++) bag.tickEffects();
  assert.equal(bag.eat(8,10).xp,33);
  assert.equal(bag.xp,73);
  assert.equal(bag.foodHP,4);
  const p=new Powers(growth,"gwen",powers,bag,{value:()=>0},{ranks:{1:1,6:1},pp:0,pow:0});
  assert.equal(p.cost(1).powRaw,3000);
  assert.equal(p.check(true,6).error,"PP 不足");
  bag.eat(391);
  assert.equal(p.cost(1).powRaw,2700);
  assert.equal(p.powerCost(growth.gauges.mercedes.shot),180);
  assert.ok(bag.equip(0,"250"));
  p.add(100);
  assert.equal(p.pow,240); // +100%, then equipment +20%
  p.add(10000);
  assert.equal(p.pow,10000);
  for (let n=0;n<900;n++) bag.tickEffects();
  assert.equal(p.cost(1).powRaw,3000);
  assert.equal(p.boosted(100),120);
  console.log("PASS 90 grade rows, expiry, restoration checks, mixture, food and equipment bonuses");
}
unit();
if (process.argv.includes("--unit")) process.exit(0);

const b=await openGame({freezeAtStart:true});
const {ev,send,go,wait}=b;
const resume="?campaign=gwen&resume=1";
const bag=()=>ev("__test.inventory()");
const tick=n=>ev("__test.advance("+n+",false)");
const checkpoint=()=>ev("JSON.parse(localStorage.getItem('odin.room.1.gwen'))");
const key=(code,pressed)=>send("Input.dispatchKeyEvent",{type:pressed?"keyDown":"keyUp",code,key:code});
async function tap(code) {
  await key(code,true);await key(code,false);
}
async function hold(code,frames) {
  await key(code,true);
  try {return await tick(frames);} finally {await key(code,false);}
}
async function start(carried,{node=9,hp=maxHp,pow=10000}={}) {
  await go("?campaign=gwen&node="+node);
  const s=await checkpoint();
  assert.equal(s.node,node);assert.ok(!s.explore);
  s.hp=hp;
  s.inventory.carried=carried;
  s.inventory.powers={current:6,ranks:{1:1,6:1},pp:0,pow};
  await ev("localStorage.setItem('odin.room.1.gwen',"+JSON.stringify(JSON.stringify(s))+")");
  await go(resume);
  const loaded=await bag();
  assert.deepEqual(loaded.carried,carried);
  assert.deepEqual(loaded.effectsLeft,{});
  assert.equal((await tick(0)).hp,hp);
}
async function ring() {
  await tap("KeyI");await wait("document.querySelector('#itemRing[data-ring=ready]')");
}
async function use(slot) {
  const before=await bag(),keys=Object.keys(before.carried),index=keys.indexOf(String(slot));
  assert.ok(index>=0,"missing "+slot);
  await ring();
  await selectSlot(ev,tap,slot);
  const item=slots.item(slot);
  const title=item.name+(item.kind==="potion"?" "+(item.grade+1):"");
  assert.equal(await ev("document.querySelector('#itemRing .ring-title').textContent"),title);
  assert.ok(await ev("!!document.querySelector('#itemRing .ring-use')"));
  await tap("KeyF");
  assert.ok(await ev("!document.getElementById('itemRing')"));
  // Gwendolyn holds the food for 31 ticks then uses the bite marker (7), 27 opening ticks then
  // 45 for drinking, or 9 to lift the bottle then a 45-tick hold.
  const elapsed=item.id===8?31+7:[392,398,400].includes(item.id)?54:72;
  await tick(elapsed-1);
  assert.equal((await bag()).carried[slot],before.carried[slot],"no early debit");
  await tick(1);
  const after=await bag();
  assert.equal(after.carried[slot]||0,before.carried[slot]-1);
  assert.deepEqual((await checkpoint()).inventory.carried,after.carried);
  return after;
}
async function skillRing() {
  await tap("KeyQ");await wait("document.querySelector('#skillRing[data-ring=ready]')");
  return ev(`Object.fromEntries([...document.querySelectorAll('.skill-slot')].map(b=>
    [b.dataset.id,[b.getAttribute('aria-label'),b.dataset.low]]))`);
}
async function restore() {
  const old=await bag(),hp=(await tick(0)).hp;
  await go(resume);
  const now=await bag();
  for (const k of ["carried","effectsLeft","powers","foodHP","xp"])
    assert.deepEqual(now[k],old[k],"restored "+k);
  assert.equal((await tick(0)).hp,hp);
}
async function healing() {
  await start({8:1,382:1,392:1,"392@8":1,399:1},{hp:1,pow:0});
  await use(399);
  assert.equal((await tick(0)).hp,51);
  const food=await use(8);
  assert.equal(food.xp,36);assert.equal(food.foodHP,2);
  // Natural recovery also runs while opening and eating.
  const passive=new Powers(growth,"gwen",powers,slots,{value:()=>0},{pow:0});
  for(let i=0;i<72+31+7;i++) passive.recover(1,"NORMAL");
  passive.add(5000);
  assert.equal(food.powers.pow,passive.pow);
  await tick(75);
  await use(382);
  assert.equal((await tick(0)).hp,food.stats.maxHp);
  assert.equal((await use(392)).powers.pp,10);
  assert.equal((await use("392@8")).powers.pp,19);
  await restore();
  console.log("PASS HP, yoghurt food EXP, POW on eating, PP cap and save");
}
async function timers() {
  await start({389:1,"389@8":1,391:1,395:2,400:1});
  await use(389);await tick(25);
  assert.equal((await bag()).effectsLeft[389].frames,875);
  const replaced=await use("389@8");
  assert.deepEqual(replaced.effectsLeft[389],{id:389,slot:"389@8",frames:3000,values:[60,50]});
  await tick(21);await use(391);await use(395);
  const combined=await use(400);
  assert.deepEqual(Object.values(combined.effectsLeft).map(v=>v.frames),[2979-72-72-54,900-72-54,600-54,300]);
  await ring();await tick(70);await tap("Escape");
  await tap("Escape");await wait("document.querySelector('.pause-stage.drawn')");
  await tick(80);await tap("Escape");
  assert.deepEqual((await bag()).effectsLeft,combined.effectsLeft);
  await restore();
  const prices=await skillRing();
  assert.match(prices[1][0],/POW 27%$/);
  assert.match(prices[6][0],/PP 0$/);
  assert.equal(prices[6][1],"false");
  await tap("Escape");await tap("KeyC");await tick(1);
  assert.equal(await ev("__test.motion().name"),"POWER_6");
  assert.equal((await bag()).powers.pp,0);
  assert.equal((await bag()).effectsLeft[395],undefined);
  await restore();
  await tick(20);await use(395);await hold("KeyK",1);
  assert.equal((await bag()).effectsLeft[395],undefined);
  await restore();
  const left=(await bag()).effectsLeft[400].frames;
  assert.equal(left,278-72);
  await tick(left-1);await tap("KeyC");await tick(1);
  assert.equal(await ev("__test.motion().name"),"POWER_6","last PP-free frame");
  const expired=await bag();
  assert.equal(expired.effectsLeft[400],undefined);
  assert.equal(expired.effectsLeft[391].frames,600-72-54);
  assert.equal(expired.effectsLeft[389].frames,2679-72-72-54);
  await restore();
  await tap("KeyC");await tick(1);
  assert.notEqual(await ev("__test.motion().name"),"POWER_6");
  const regular=await skillRing();
  assert.match(regular[6][0],/PP 5$/);
  assert.equal(regular[6][1],"true");
  await tap("ArrowDown");
  assert.equal(await ev("document.querySelector('.skill-slot[aria-current=true]').dataset.id"),"1");
  await tap("KeyF");await tick(1);
  assert.equal(await ev("__test.motion().name"),"POWER_1");
  assert.equal((await bag()).powers.pow,7300);
  await tick(growth.gauges.powWait);
  assert.equal((await bag()).powers.pow,7300);
  await tick(1);
  const recovered=(await bag()).powers.pow;
  assert.ok(recovered>7312 && recovered<7313,recovered);
  await tick((await bag()).effectsLeft[391].frames);
  assert.equal((await bag()).effectsLeft[391],undefined);
  const full=await skillRing();
  assert.match(full[1][0],/POW 30%$/);
  await tap("Escape");
  console.log("PASS timed stacking, pause, guard/skill cancellation, last free cast, cost and POW recovery");
}
async function phozons() {
  await start({398:1},{hp:1});
  assert.equal(await ev("__test.wave()"),null);
  const initial=await use(398);
  assert.equal(initial.floating,6);
  assert.equal(initial.powers.pp,0);
  await hold("KeyV",180);await tick(25);
  const final=await bag();
  assert.equal(final.floating,0);
  assert.equal(final.powers.pp,6);
  assert.equal(final.powers.phozons,6);
  assert.deepEqual(final.powers.claimed,{});
  assert.equal((await tick(0)).hp,7);
  await restore();
  console.log("PASS all six potion lights persist after collection in a room without enemies");
}
async function combat() {
  const results={};
  for (const id of [0,379,389,390,395]) {
    await start(id?{[id]:1}:{},{node:2,hp:id===379?15:maxHp});
    // Match the source damage spread between all five isolated fights.
    await ev("Math.random=()=>.5;true");
    if (id) await use(id);
    assert.equal((await tick(0)).hp,maxHp);
    // Approach the actual first knight via double tap. Sample its opening
    // hit before attacking, then compare exactly one return swing.
    for (let i=0;i<30 && !(await tick(1)).enemy;i++) await new Promise(r=>setTimeout(r,40));
    assert.equal((await tick(0)).enemy?.kind,"extra_elfknight");
    await tap("ArrowLeft");await key("ArrowLeft",true);
    try {
      for (let i=0;i<100;i++) {
        const r=await tick(5);
        if (r.x-r.enemy.x<100) break;
      }
    } finally {await key("ArrowLeft",false);}
    let hit=await tick(4);
    for (let w=0;w<60 && hit.enemy?.state!=="ATTACK";w++) hit=await tick(5);
    assert.equal(hit.enemy.state,"ATTACK");
    const out=await hold("KeyJ",34);
    results[id]={hp:hit.hp,hurt:hit.state==="HURT",remaining:out.enemy.hp,score:out.score};
  }
  const base=results[0];
  assert.ok(base.hurt && base.hp<maxHp && base.score===1);
  assert.deepEqual(results[379],{...base,hp:maxHp,hurt:false});
  assert.equal(results[389].hp,base.hp);
  // The result is truncated after multiplying, never before.
  // The fixture owns two +1 attacks from skills 1 and 6.
  const raw=(200*16+250*(12+2)-150*12-100*8)/255;
  assert.equal(base.remaining,128-Math.trunc(raw));
  assert.equal(results[389].remaining,128-Math.trunc(raw*1.2));
  assert.ok(results[390].hp>base.hp && results[390].hp<maxHp && !results[390].hurt);
  assert.deepEqual(results[395],{hp:maxHp,hurt:false,remaining:128,score:0});
  console.log("PASS live combat, incoming and outgoing effects",results);
}
try {
  await b.resize(960,540);
  await healing();
  await timers();
  await phozons();
  await combat();
  assert.deepEqual(b.errors,[]);
} finally {await b.close();}
