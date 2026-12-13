#!/usr/bin/env node
// Offline checks by default. --browser uses a fresh, disposable profile.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {Group} from "../src/vendor/three.module.js";
import {encounter} from "../src/js/campaign.js";
import {Inventory,LootRoom} from "../src/js/loot.js";
import {rollFieldDrop} from "../src/js/field-drops.js";
import {openGame} from "./playtest_browser.mjs";
import {readJsonDisk} from "./lib/disk-json.mjs";

const read=k=>readJsonDisk(new URL("../data/web/"+k+".json",import.meta.url));
const graph=read("scenes/route_graph").chars,locks=read("village/battle-locks").rooms;
const levels=read("levels").rooms,foes=read("foes/manifest").byClass,extra=read("extra/manifest").byClass;
const loot=read("loot/manifest"),spec=loot.fieldDrops;
loot.prices=read("shops/prices");
Object.assign(loot.items,read("mix/manifest").itemOverrides,read("cooking/manifest").itemOverrides);
const fixed=graph.gwen.scenes[8], key=fixed.oeb+"#0";
const cure=[{id:382,grade:0,count:1}];
const foe=(classKey,ordinal=key)=>({ordinal,stats:{classKey},x:600,y:35});
const noRoll=()=>assert.fail("unexpected random roll");
const clone=bag=>JSON.parse(JSON.stringify(bag.snapshot()));
const clean=new Inventory(loot);
const total={rooms:0,open:0,trigger:0,authored:0,rolls:0,missing:0};
for (const route of Object.values(graph)) for (const room of route.scenes) {
  const {oeb}=room, mode=locks[oeb].mode;
  if (mode==="battle") continue;
  const actors=encounter(room,0,800,()=>0,{x1:0,x2:1200},foes,extra,levels[oeb]).filter(x=>!x.optional);
  if (actors.length) total.rooms++;
  total[mode]+=actors.length;
  for (const source of loot.sources[oeb]||[]) if (source.classId>=24)
    assert.deepEqual([oeb,source.unitIndex,source.classId,source.variant,source.drops],[fixed.oeb,0,65,0,cure]);
  for (const [i,{classKey}] of actors.entries()) {
    const e=foe(classKey,oeb+"#"+i), chapter=parseInt(room.chapter);
    if (e.ordinal===key) {
      assert.deepEqual(rollFieldDrop(clean,oeb,e,chapter,noRoll),cure);
      total.authored++;
    } else if (!spec.byClass[classKey]) {
      assert.ok(["48:0","92:0"].includes(classKey));
      assert.deepEqual(rollFieldDrop(clean,oeb,e,chapter,noRoll),[]);
      total.missing++;
    } else {
      assert.ok(rollFieldDrop(clean,oeb,e,chapter,()=>0).length);
      assert.deepEqual(rollFieldDrop(clean,oeb,e,chapter,()=>.999999),[]);
      total.rolls++;
    }
  }
}
assert.deepEqual(total,{rooms:153,open:702,trigger:102,authored:1,rolls:787,missing:16});
const mer=graph.mercedes.scenes[131];
const nest=encounter(mer,0,1300,()=>0,{x1:0,x2:2100},foes,extra,levels[mer.oeb]);
assert.ok(nest.every(e=>e.fixedFloor));
assert.deepEqual(nest.map(e=>e.classKey),[...Array(4).fill("77:0"),"77:1",...Array(9).fill("92:0")]);

// Exercise every nonzero weight with an interior sample, including grades
// and the independent, second slot. For chapter 0 use RIL's prologue column.
const tables=read("loot/catalog").tables,seen=new Set();
let sampled=0;
for (const [classKey,ids] of Object.entries(spec.byClass)) for (const [column,id] of ids.entries()) {
  if (seen.has(id)) continue;
  seen.add(id);
  const oeb="EnemyArrange/GWE/"+(column||1)+"_test.oeb";
  const used=[0,0];
  for (const {group,id:item,count,grade,chance} of tables[id]) if (chance>0) {
    let call=0;
    const rng=()=>call++===group?(used[group]+chance/2)/100:.999999;
    assert.deepEqual(rollFieldDrop(clean,oeb,foe(classKey,oeb+"#1"),column,rng),[{id:item,count,grade}]);
    assert.ok(clean.item(grade?item+"@"+grade:item)?.idle);
    used[group]+=chance;
    sampled++;
  }
}
assert.deepEqual([seen.size,sampled],[49,322]);
const hunter=foe("64:0",fixed.oeb+"#1");
const roll=(p,progress=1,bag=clean)=>rollFieldDrop(bag,fixed.oeb,hunter,progress,()=>p);
assert.equal(roll(.105)[0].id,1);
assert.deepEqual(roll(.135),[]);
assert.equal(roll(.135,3)[0].id,414); // GWE 1 revisited from progress 3 uses column 2
const lucky=new Inventory(loot,{carried:{262:2},equipped:["262","262"]});
assert.equal(roll(.155,1,lucky)[0].id,414);
assert.deepEqual(roll(.165,1,lucky),[]);
assert.deepEqual(rollFieldDrop(clean,fixed.oeb,foe("80:0",fixed.oeb+"#1"),1,()=>0)
  .map(d=>d.id),[414,235]);

const load=async dir=>{
  const data=read(dir+"/"+dir.split("/").at(-1));
  const textures=data.textures.map(t=>t && {image:{width:t.w,height:t.h},dispose(){}});
  return {data,textures,hitbox:read(dir+"/hitbox")};
};
async function stage(snapshot={}) {
  const bag=new Inventory(loot,snapshot);
  const room=new LootRoom(bag,load,new Group(),()=>room.saved=clone(bag),()=>{},()=>10);
  await room.enter({oeb:fixed.oeb,chapter:fixed.chapter,units:[]},{x1:0,x2:1000});
  return room;
}
const e=foe("65:0"),old=await stage({fieldKills:[key]});
await old.fieldDrop(e,1,noRoll);
assert.equal(old.objects.length,0,"never reroll an old save");
const r=await stage({carried:{8:32}});
r.bag.fieldKills.add(key);
const showing=r.fieldDrop(e,1,noRoll);
const killed=clone(r.bag); // before textures arrive
assert.deepEqual(killed.fieldChests[key].drops,cure);
await showing;
await r.fieldDrop(e,1,noRoll);
assert.equal(r.objects.length,1);
const closed=await stage(killed);
assert.equal(closed.objects[0].actor.animName,"IDLE_SMALL");
const hit={x1:599,x2:601,y1:14,y2:17};
assert.equal(closed.hit(hit,500),true);
assert.equal(closed.hit(hit,500),false);
assert.equal(closed.saved.fieldChests[key].opened,true);
const step=(room,count,down=false)=>{for(let i=0;i<count;i++) room.step({x:644,y:10},down);};
step(closed,25);
assert.equal(closed.drops.length,0);
step(closed,1);
assert.equal(closed.drops.length,1);
step(closed,60,true);
assert.equal(closed.objects[0].actor.group.visible,false);
assert.equal(closed.bag.size,32);
assert.deepEqual(clone(closed.bag).fieldChests[key].drops,cure);
const scattered=await stage(clone(closed.bag));
assert.equal(scattered.objects.length,0);
assert.equal(scattered.drops.length,1);
scattered.bag.eat("8");
step(scattered,40);
assert.equal(scattered.bag.carried[382],undefined,"need down to pick up");
step(scattered,1,true);
assert.equal(scattered.saved.carried[382],1);
assert.deepEqual(scattered.saved.fieldChests,{});
const taken=await stage(scattered.saved);
assert.equal(taken.drops.length+taken.objects.length,0);
assert.deepEqual(rollFieldDrop(clean,fixed.oeb,e,1,noRoll),cure,"no source mutation");
const coins=await stage({carried:{8:32}});
for(const [k,p,money] of [["64:0",0,1],["65:1",.105,11]]) {
  const ordinal=fixed.oeb+"#"+money;
  coins.bag.fieldKills.add(ordinal);
  await coins.fieldDrop(foe(k,ordinal),3,()=>p);
  assert.ok(coins.hit(hit,500));
  step(coins,70);
  assert.equal(coins.bag.money,money);
  assert.deepEqual(coins.saved.fieldChests,{});
}
for(const room of [old,r,closed,scattered,taken,coins]) room.dispose();
console.log("PASS",total,"table rows",sampled,"restore, capacity, one-time pickup, 1G and 10G");

if (process.argv.includes("--browser")) {
  const b=await openGame({freezeAtStart:true});
  const {go,ev,shot,wait}=b,base="?campaign=gwen&reading=1&";
  const checkpoint=()=>ev("JSON.parse(localStorage.getItem('odin.room.1.gwen')).inventory");
  const tick=n=>ev("__test.advance("+n+")");
  const tap=async(code,n)=>{
    await ev("__test.setKey('"+code+"',true)");
    try {await tick(n);} finally {await ev("__test.setKey('"+code+"',false)");}
  };
  const walk=x=>ev(`(()=>{
    const t=__test,x=${x};
    let s=t.advance(0,false);
    for(let n=0;n<600 && Math.abs(s.x-x)>4;n++) {
      const key=s.x<x?"ArrowRight":"ArrowLeft";
      t.setKey(key,true);s=t.advance(1,false);t.setKey(key,false);
    }
    return t.advance(10);
  })()`);
  const box="__test.inventory().objects.find(o=>o.key==="+JSON.stringify("field:"+key)+")";
  try {
    await b.resize(960,540);
    await go(base+"node=8");
    await wait("__test.wave()?.field && !__test.wave().pending");
    const initial=await checkpoint(),wins=await ev("__test.wins()");
    assert.deepEqual(initial.fieldKills,[]);
    assert.equal(initial.xp,0);
    const frames=await ev(`(()=>{
      const t=__test;
      let s=t.advance(0,false),i=0;
      for(;i<2400 && s.hp>0;i++){
        const e=s.enemies.filter(e=>e.hp>0).sort((a,b)=>Math.abs(a.x-s.x)-Math.abs(b.x-s.x))[0];
        if(!e)break;
        const dx=e.x-s.x;
        t.setKey("ArrowRight",dx>60 || dx>0 && s.facing<0);
        t.setKey("ArrowLeft",dx< -60 || dx<0 && s.facing>0);
        t.setKey("KeyJ",Math.abs(dx)<140);
        s=t.advance(1,false);
      }
      for(const k of ['ArrowRight','ArrowLeft','KeyJ'])t.setKey(k,false);
      return i;
    })()`);
    assert.ok(frames<2400);
    const last=await checkpoint(),chest=last.fieldChests[key];
    assert.deepEqual(last.fieldKills.slice().sort(),[0,1,2].map(i=>fixed.oeb+"#"+i));
    assert.equal(last.xp,3);
    assert.deepEqual(await ev("__test.wins()"),wins);
    assert.equal(await ev("__test.rating()"),null);
    assert.deepEqual(chest.drops,cure);
    assert.equal(chest.opened,false);
    assert.equal(last.carried[382],undefined);
    await wait(box);
    await go(base+"resume=1");
    assert.equal(await ev("__test.wave()"),null);
    assert.deepEqual((await checkpoint()).fieldChests,last.fieldChests);
    assert.equal((await ev(box)).clip,"IDLE_SMALL");
    await walk(chest.x-66);
    await shot("field-chest");
    await tap("KeyJ",20);
    assert.equal((await ev(box)).clip,"OPEN_SMALL");
    assert.ok((await checkpoint()).fieldChests[key].opened);
    await tick(75);
    if (await ev("__test.audio().loaded")) assert.equal(await ev("__test.sfx().ON_MEMORY_0634"),1);
    await shot("field-open");
    await go(base+"resume=1");
    assert.ok(!await ev(box));
    await walk(chest.x+44);
    await tap("ArrowDown",4);
    await tick(2);
    await shot("field-heal");
    assert.equal((await checkpoint()).carried[382],1);
    await go(base+"resume=1");
    assert.equal(await ev("__test.inventory().carried[382]"),1);
    assert.deepEqual(await ev("__test.wins()"),wins);
    assert.deepEqual((await checkpoint()).fieldKills,last.fieldKills);
    assert.equal((await checkpoint()).xp,last.xp);
    assert.ok(!(await checkpoint()).fieldChests[key]);
    assert.equal(await ev("__test.wave()"),null);
    assert.deepEqual(b.errors,[]);
    console.log("PASS GWE 8",frames,"combat frames, real hit, pickup, three reloads");
  } finally {await b.close();}
}
