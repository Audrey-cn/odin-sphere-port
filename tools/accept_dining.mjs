#!/usr/bin/env node
// Five ordinary REST rooms in one disposable context. Only the inventory in
// its own fresh saves is seeded. Drive the bell, dialogue, orders and speed
// control through real keyboard events. Pause simulation while checking poses.
import assert from "node:assert/strict";
import {mkdtempSync,readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {openGame} from "./playtest_browser.mjs";
import {readJsonDisk} from "./lib/disk-json.mjs";

const read=name=>readJsonDisk(new URL("../data/web/"+name+".json",import.meta.url));
const routes=read("scenes/route_graph").chars;
const c=read("cooking/manifest"),audio=read("action-audio").heroes;
const dine=c.recipes[693],pack=c.recipes[670];
// Slopes are covered independently by accept_dining_slope.mjs.
const rooms={gwen:82,cornelius:5,mercedes:1,oswald:3,velvet:4};
assert.deepEqual(c.order.filter(k=>k===pack.id || k===dine.id),[pack.id,dine.id]);
assert.deepEqual([dine.ingredients,pack.ingredients],[[212],[33,212]]);
process.env.ODIN_CDP||="http://127.0.0.1:19327";
process.env.ODIN_OUTPUT=mkdtempSync(join(tmpdir(),"odin-dining-"));
console.log("Screenshots",process.env.ODIN_OUTPUT);
const b=await openGame({freezeAtStart:true});
const {send,go,wait,ev,shot}=b;
const key=(code,down)=>send("Input.dispatchKeyEvent",{type:down?"keyDown":"keyUp",code,key:code});
const tap=async(code="KeyF")=>{await key(code,true);await key(code,false);};
const tick=(n,draw=false)=>ev(`__test.advance(${n},${draw})`);
const bag=()=>ev("__test.inventory()");
const sounds=()=>ev("__test.sfx()");
const selected=()=>ev("document.getElementById('cookMenu')?.getAttribute('aria-label')");
const menuStep=()=>ev("document.getElementById('cookMenu')?.dataset.step");
const snapshot=async name=>{await tick(0,true);await shot(name);};

// Bound every animation wait, even if the pose never appears. The in-page
// loop also catches short actions such as Oswald's 14-frame eating clips.
async function until(phase,max,pose) {
  const result=await ev(`(()=>{
    for(let n=0;n<=${max};n++){
      const k=__test.inventory().kitchen;
      if(k.phase===${JSON.stringify(phase)} && ${pose?"k.pose==="+JSON.stringify(pose):"true"})
        return {n,k};
      if(n<${max})__test.advance(1,false);
    }
    return {k:__test.inventory().kitchen};
  })()`);
  assert.notEqual(result.n,undefined,`expected ${phase} ${pose||""} within ${max}, got ${JSON.stringify(result.k)}`);
  return result;
}

async function talk(lines) {
  assert.equal(await ev("document.querySelector('#actions [aria-pressed=true]')?.dataset.id"),"maury");
  await tap();
  for (const [i,id] of lines.entries()) {
    const story=await ev("__test.story()");
    assert.equal(story?.index,i);
    assert.equal(story.count,lines.length);
    assert.equal(story.text,c.dialogue[id].text);
    assert.equal(await ev("__test.audio().voiceId"),c.dialogue[id].voice);
    await tap();
  }
  assert.equal(await menuStep(),"menu");
  assert.equal(await selected(),pack.name);
}

async function order(recipe) {
  assert.equal(await selected(),recipe.name);
  await tap();
  assert.equal(await menuStep(),"ingredient");
  await tap();
  await wait("document.body.classList.contains('dining') && !document.getElementById('cookMenu')",12000);
  assert.equal((await bag()).kitchen.phase,"sit");
}

async function run(hero,node) {
  const room=routes[hero].scenes[node];
  const bells=room.units.filter(u=>!u.npc && u.classId===16 && u.variant===0);
  assert.match(room.oeb,/_REST\d+_/);
  assert.equal(bells.length,1);
  assert.equal(room.spawns.length,0);
  const url=`?campaign=${hero}&mode=explore&node=${node}&bgm=off`;
  const resume=`?campaign=${hero}&resume=1&bgm=off`;
  const slot="odin.room.1."+hero;
  await go(url);
  const initial=await ev(`JSON.parse(localStorage.getItem("${slot}"))`);
  assert.equal(initial.node,node);
  assert(initial.explore && !initial.inventory.metMaury && initial.inLesson==null);
  const archive={[pack.archiveId]:1,[dine.archiveId]:1};
  const ingredients={33:1,212:2};
  Object.assign(initial.inventory,{archive,carried:ingredients});
  await ev(`localStorage.setItem("${slot}",JSON.stringify(${JSON.stringify(initial)}))`);
  await go(resume);
  await wait("__test.audio().loaded");
  const route=await ev("__test.route()");
  assert.equal(route.step,node);
  assert.equal(route.chapter,room.chapter);
  assert.equal(route.interlude,undefined);
  const inventory=await bag(),k=inventory.kitchen;
  assert.deepEqual(inventory.carried,ingredients);
  assert.deepEqual(inventory.archive,archive);
  assert.equal(k.phase,"bell");
  assert.equal(k.x,bells[0].x);
  await ev(`__test.place(${k.x-80},${k.y+8})`);
  await key("ArrowRight",true);await tick(2);await key("ArrowRight",false);
  const standing=await tick(16,true);
  assert(standing.grounded && standing.facing===1 && !standing.enemies.length);
  // On the flat Elrit floor the horizontal bolt passes under the bell.
  if (hero==="mercedes") {
    await key("Space",true);await tick(5);await key("Space",false);
  }
  await key("KeyJ",true);
  await until("arrival",25);
  await key("KeyJ",false);
  const soundNames=["RE_Cook3_bell","RE_Cook3_nabe","RE_Cook3_desk","RE_Cook3_chair"];
  for (const [i,frames] of [0,235,20,20].entries()) {
    await tick(frames);
    const counts=await sounds();
    for (const [j,name] of soundNames.entries()) assert.equal(counts[name]||0,Number(j<=i),name);
  }
  await until("ready",50);
  await tick(3,true);
  await talk(c.first[hero]);
  // Cancel once. A back action must not submit a dish or spend ingredients.
  await tap();await tap("KeyK");
  assert.equal(await menuStep(),"menu");
  assert.deepEqual((await bag()).carried,ingredients);
  await order(pack);
  const packed=await until("pack",160);
  assert.equal(packed.k.dish,pack.bites[0]);
  assert.equal(packed.k.pose,undefined);
  assert.deepEqual((await bag()).carried,ingredients);
  await snapshot(hero+"-takeout");
  await until("ready",80);
  await tick(3);
  const after=await bag();
  const stock={[pack.item]:1,212:1};
  assert.deepEqual(after.carried,stock);
  assert.equal(after.xp,0);
  assert.equal(after.foodHP,0);
  assert(!after.meals[pack.id]);
  await talk([1018]);
  await tap("ArrowDown");
  await order(dine);
  await until("sit",100,"_HT_SIT");
  await tick(45);
  assert.equal((await bag()).kitchen.pose,"_HT_SIT");
  await snapshot(hero+"-sit");
  const before=await sounds();
  const expected={ON_MEMORY_0114:0,COOK01_0908:0};
  const events=audio[hero].HT_EAT_A2.filter(row=>!row[4] && row[2] in expected);
  assert(events.some(row=>row[2]==="ON_MEMORY_0114"));
  for(let i=0;i<3;i++){
    const bite=await until("bite",170,"HT_EAT_A1");
    assert.equal(bite.k.bite,i);
    assert.equal(bite.k.dish,dine.bites[i]);
    const chew=await until("chew",40,"HT_EAT_A2");
    assert.equal(chew.k.dish,dine.bites[i]);
    if (!i) {
      await tick(24);
      await snapshot(hero+"-eating");
      // Let the first bite reach the actor's own OTM chew cues. Hold F
      // through the remaining bites and forbid cues past the early exit.
      await tick(Math.max(c.firstBite,...events.map(row=>row[0]))-24);
      await key("KeyF",true);
    }
    const end=await until("finish",35,"HT_EAT_A3");
    if (i) assert.equal(end.n,Math.ceil(dine.chew[i]/c.params.UPDATE_SPEED));
    for(const [at,,name] of events) if (!i || at<=end.n) expected[name]++;
    const partial=await bag();
    assert.deepEqual(partial.carried,stock);
    assert.equal(partial.xp,0);
    assert(!partial.meals[dine.id]);
    if (i<2) assert.equal(end.k.dish,dine.bites[i+1]);
  }
  const standingUp=await until("stand",165,"HT_SIT_");
  assert.equal(standingUp.k.bite,3);
  await until("ready",160);
  await key("KeyF",false);
  await tick(5,true);
  const counts=await sounds();
  for (const [name,n] of Object.entries(expected))
    assert.equal((counts[name]||0)-(before[name]||0),n,hero+" "+name);
  for (const name of soundNames) assert.equal(counts[name],1,name);
  assert.equal(await ev("__test.story()"),null);
  assert.equal(await ev("!!document.querySelector('body.dining,#cookMenu')"),false);
  function settled(stock) {
    assert.equal(stock.xp,dine.exp+dine.bonus[0]);
    assert.equal(stock.foodHP,dine.maxHp);
    assert.deepEqual(stock.carried,{[pack.item]:1});
    assert.equal(stock.meals[dine.id],1);
    assert.equal(stock.metMaury,true);
    assert.deepEqual(stock.archive,archive);
  }
  settled(await bag());
  await go(resume);
  assert.equal(await ev("__test.route().step"),node);
  settled(await bag());
  assert.deepEqual(b.errors,[]);
  console.log("PASS",hero,node,room.id,"bell, chair, takeout, three bites, held F, resume",expected);
}

try {
  await b.resize(960,540);
  await send("Page.addScriptToEvaluateOnNewDocument",{source:`{
    const connect=AudioNode.prototype.connect;
    AudioNode.prototype.connect=function(target,...args) {
      if(target!==this.context.destination)return connect.call(this,target,...args);
      const silent=this.context.createGain();silent.gain.value=0;
      connect.call(this,silent);connect.call(silent,target);return target;
    };
    const play=HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play=function(...args){this.muted=true;return play.apply(this,args);};
  }`});
  for(const [hero,node] of Object.entries(rooms)) {
    try {await run(hero,node);}
    catch(error) {
      console.error(hero,node,await ev("[__test.inventory()?.kitchen,__test.story(),__test.sfx()]"));
      await snapshot(hero+"-failure");
      throw error;
    }
  }
} finally {await b.close();}
