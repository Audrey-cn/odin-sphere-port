#!/usr/bin/env node
// Join the actual room graph, enemy flags, drops and skills by source IDs.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {Inventory} from "../src/js/loot.js";
import {encounter} from "../src/js/campaign.js";
import {readJsonDisk} from "./lib/disk-json.mjs";
const read=name=>readJsonDisk(new URL("../data/web/"+name+".json",import.meta.url));
const loot=read("loot/manifest"),growth=read("growth/manifest"),levels=read("levels").rooms;
const bosses=read("foes/manifest").byClass,extra=read("extra/manifest").byClass;
const routes=read("scenes/route_graph").chars;
let leads=0,actorCount=0,recordCount=0;
const unlocked=new Set();
for (const [id,route] of Object.entries(routes)) {
  const skills=growth.heroes[id].nodes;
  let bag=new Inventory(loot);
  const all=new Set();
  for (const room of route.scenes) {
    const t=levels[room.oeb];
    assert(t && t.units.length===room.units.length);
    const actors=encounter(room,0,1000,()=>0,{x1:0,x2:1000},bosses,extra,t);
    if (room.exit) {
      const n=actors.filter(a=>a.kind.startsWith("boss_")).length;
      assert.equal(n,t.flags.filter(f=>f&4).length,room.oeb);
      leads+=n;
    }
    for(const a of actors) if(!a.optional) {
      assert(growth.foes.byClass[a.classKey] && a.level>=1 && a.level<=99,room.oeb);
      actorCount++;
    }
    const slots=(loot.rewardSlots[room.oeb]||[]).filter(s=>s.slot<3 && s.id);
    for (const row of slots) {
      assert(loot.items[row.id] && row.count>0);
      recordCount++;
    }
    const items=bag.clearRoom(room.oeb);
    for (const row of slots) assert(items.some(i=>i.id===row.id));
    const snap=JSON.stringify(bag.snapshot());
    assert.deepEqual(bag.clearRoom(room.oeb),[]);
    assert.equal(JSON.stringify(bag.snapshot()),snap);
    for (const c of loot.rooms[room.oeb]||[]) {
      if (c.locked) continue;
      for (const d of c.drops) if(loot.items[d.id]?.skillId!=null) bag.pickup({...d});
    }
    for (const key of Object.keys(bag.prisms)) {
      assert(skills.some(n=>n.id===Number(key)),id+" "+key);
      all.add(key);unlocked.add(key);
    }
  }
  const copy=new Inventory(loot,JSON.parse(JSON.stringify(bag.snapshot())));
  assert.deepEqual(copy.snapshot(),bag.snapshot());
  assert.equal(all.size,id==="gwen"?20:21);
  console.log("PASS",id,all.size,"prisms",Object.keys(bag.archive).length,"archive slots",bag.capacity,"capacity");
}
assert.equal(leads,37);
assert.equal(unlocked.size,104);
const lesson=Object.values(loot.interludes).find(room=>room.stage==="PSYPHER");
assert.equal(lesson.tutorialIndex,7);
const chest=loot.rooms[lesson.oeb].find(c=>c.saveFlag===255);
assert.equal(chest.drops[0].id,421);
assert.equal(loot.items[421].skillId,6);
unlocked.add("6");
assert.equal(unlocked.size,105);
const full=new Inventory(loot,{carried:{8:32}});
const room=Object.keys(loot.rewardSlots).find(k=>loot.rewardSlots[k][0].id===8);
full.clearRoom(room);
assert(full.pending.length);
const before=full.pending.reduce((n,i)=>n+i.count,0);
full.eat(8);
assert.equal(full.size,full.capacity);
assert.equal(full.pending.reduce((n,i)=>n+i.count,0),before-1);
console.log("PASS",{leads,actorCount,recordCount});
