#!/usr/bin/env node
import {openGame} from "./playtest_browser.mjs";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {Inventory} from "../src/js/loot.js";
import {Abilities,progressAt,killExperience,enemyStats} from "../src/js/growth.js";
import {readJsonDisk} from "./lib/disk-json.mjs";
const load=name=>readJsonDisk(new URL("../data/web/"+name+"/manifest.json",import.meta.url));
const g=load("growth"),loot=load("loot");
const bag=new Inventory(loot);
for(const grade of [0,1,3]) bag.pickup({id:382,count:1,grade});
assert.equal(bag.item("382@1").effect.hp,200);
assert.equal(bag.eat("382@1").hp,200);
assert.equal(bag.size,2);
assert.equal(new Inventory(loot,bag.snapshot()).eat("382@3").hp,750);
bag.pickup({id:316,count:1});
assert(bag.equip(0,"316"));assert(!bag.equip(1,"316"));
assert(new Inventory(loot,bag.snapshot()).has(316));
for (const id in g.heroes) {
  assert.equal(progressAt(g,id,29).level,1);
  assert.equal(progressAt(g,id,30).level,2);
  assert.equal(progressAt(g,id,2500000).level,99);
  assert.equal(progressAt(g,id,2500000).ap,64);
}
const spirit=enemyStats(g,"88:0",1,"NORMAL");
assert.equal(spirit.maxHp,64);
assert.equal(enemyStats(g,"88:0",1,"SWEET").maxHp,42);
assert.equal(enemyStats(g,"88:0",1,"EXPERT").maxHp,128);
assert.equal(killExperience(g,1,spirit),1);
assert.equal(killExperience(g,1,enemyStats(g,"30:0",3,"NORMAL")),33);
assert.equal(killExperience(g,99,spirit),0);
for (const hero of Object.values(g.heroes)) {
  const ap=new Abilities(hero,()=>3);
  const [root,heal]=ap.nodes;
  assert(!ap.learn(heal.id));assert(ap.learn(root.id));assert(ap.learn(heal.id));
  assert.equal(ap.value("CURE"),20);
  assert.equal(ap.points,0);assert(!ap.learn(root.id));
}
const b=await openGame({freezeAtStart:true});
const {ev,send,go,wait,shot,resize}=b;
const tap=async code=>{
  for(const type of ["keyDown","keyUp"]) await send("Input.dispatchKeyEvent",{type,code,key:code});
};
try {
  await resize(960,540);
  for (const [id,hero] of Object.entries(g.heroes)) {
    const url="?campaign="+id+"&mode=explore";
    await go(url);
    assert.equal(await ev("__test.advance(1).hp"),hero.hp[0]);
    await tap("Escape");await wait('document.querySelector(".pause-stage.drawn")');
    if (id==="gwen") await shot("pause-growth");
    await tap("Enter");
    await wait('document.querySelectorAll("#skills img").length>0 && Array.from(document.querySelectorAll("#skills img")).every(i=>i.naturalWidth)');
    assert.equal(await ev('document.querySelectorAll(".skill-node").length'),hero.nodes.length);
    assert.equal(await ev('document.querySelectorAll(".skill-window polyline").length'),hero.lines.length);
    await tap("Enter");assert.match(await ev('document.querySelector(".skill-cost").textContent'),/Lv. 2/);
    await shot("skills-"+id);
    await tap("KeyF");assert.match(await ev('document.querySelector(".skill-cost").textContent'),/AP/);
    if (id==="gwen") await shot("abilities");
    await tap("Escape");assert(await ev('__test.route().paused && !document.querySelector("#skills")'));
    await ev('document.getElementById("list-1").click()');
    assert.equal(await ev('document.querySelectorAll("#equipment .worn").length'),3);
    await tap("KeyK");await tap("Escape");assert(!await ev('__test.route().paused'));
    console.log("PASS",id,hero.hp[0],hero.nodes.length,hero.lines.length);
  }
  // An old save kept two of three hit points. Test the upgrade with an
  // accessory in the same disposable browser profile.
  await ev(`{
    const key="odin.room.1.gwen",save=JSON.parse(localStorage.getItem(key));
    delete save.healthVersion;save.hp=2;
    save.inventory.carried={316:1,318:1};
    localStorage.setItem(key,JSON.stringify(save));
  }`);
  await go("?campaign=gwen&resume=1");
  assert.equal(await ev("__test.advance(1).hp"),77);
  await tap("Escape");await wait('document.querySelector(".pause-stage.drawn")');
  await ev('document.getElementById("list-1").click()');await tap("Enter");
  await wait('document.querySelector("#equipment img").naturalWidth>0');await shot("equipment");
  const current=await ev("__test.inventory()");
  assert.equal(current.equipped[0],"316");
  assert.equal(current.stats.maxHp,Math.floor(115*1.1));
  await go("?campaign=gwen&resume=1");
  assert.equal(await ev("__test.advance(1).hp"),77);
  assert.deepEqual(await ev("__test.inventory().equipped"),current.equipped);
  await ev(`{
    const key="odin.room.1.gwen",save=JSON.parse(localStorage.getItem(key));
    save.inventory.xp=30;
    localStorage.setItem(key,JSON.stringify(save));
  }`);
  await go("?campaign=gwen&resume=1");await tap("Escape");
  await wait('document.querySelector(".pause-stage.drawn")');
  await tap("Enter");await tap("KeyF");
  const status=()=>ev('document.querySelector(".skill-learn").textContent');
  assert.equal(await status(),"習得");await tap("Enter");
  assert.equal(await status(),"確定習得？");await tap("Escape");
  assert.equal(await status(),"習得");await tap("Enter");await tap("Enter");
  assert.equal(await status(),"已習得");await shot("learned");
  await go("?campaign=gwen&resume=1");
  assert.equal(await ev("__test.inventory().stats.ap"),0);
  assert.deepEqual(await ev("__test.inventory().learned"),[110]);
  assert.deepEqual(b.errors,[]);
  console.log("PASS legacy HP, versioned save, equipment and potion grades");
} finally {await b.close();}
