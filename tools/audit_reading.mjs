#!/usr/bin/env node
// Audit a fresh, uninterrupted --all-books run independently of the browser.
// Never read or write the player's localStorage.
import {readFileSync} from "node:fs";
import {join} from "node:path";
import assert from "node:assert/strict";
import {readJsonDisk} from "./lib/disk-json.mjs";

const folder=process.argv[2];
assert(folder,"Usage: node tools/audit_reading.mjs PATH_TO_RUN_DIRECTORY");
const read=name=>readFileSync(join(folder,name),"utf8");
const save=name=>JSON.parse(read(name+".json"));
const events=read("events.jsonl").trim().split("\n").map(s=>JSON.parse(s));
const find=type=>events.filter(e=>e[1]===type);
assert.equal(events[0][3],"fresh");
assert.deepEqual(events.at(-1).slice(1,3),["PASS five books and ending","continuous"]);
const {data,reports}=save("complete");
const heroes=["gwen","cornelius","mercedes","oswald","velvet"];
assert.deepEqual(reports.map(r=>r.hero),heroes);
const rooms=find("room"),homes=find("departure"),maps=find("atlas");
const keyed=find("key route").length>0;
const locks=keyed && readJsonDisk(new URL("../data/web/village/locks.json",import.meta.url));
let unlocks=0,boxes=0;

for (const {hero:h,rooms:n,battles,bosses,complete} of reports) {
  const key="odin.room.1."+h;
  const final=JSON.parse(data[key]);
  assert.equal(data[key],save(h).data[key],h+" room data changed during ending");
  assert.ok(complete && final.complete);
  const run=rooms.filter(e=>e[2]===h);
  assert.equal(run.length,n);
  const traversed=events.filter(e=>["room","departure"].includes(e[1]) && e[2]===h).map(e=>e[4]);
  const visited=[];
  for (const id of traversed) {
    // FirstRoundStart is different from the normal entrance in two chapters.
    if (homes.length && h==="gwen" && id===65) visited.push(64);
    if (homes.length && h==="mercedes" && id===75) visited.push(70);
    visited.push(id);
  }
  assert.deepEqual([...new Set(visited)],final.visited);
  if (keyed) {
    const opened=new Set();
    for (let i=0;i<run.length;i++) {
      const [,,hero,,n,,portal,stats]=run[i];
      assert(!locks.appearOnly[hero][n]?.includes(portal));
      const gate=locks.doors[hero][n]?.[portal];
      if (gate) {
        assert.equal(run[i+1][4],gate.target);
        if (!opened.has(gate.flag)) {
          assert.equal(stats.unlocked,gate.flag);
          opened.add(gate.flag);
        } else assert.equal(stats.unlocked,undefined);
      } else assert.equal(stats.unlocked,undefined);
      if (stats.key) {
        const {id,key}=stats.key;
        assert(locks.sources[hero][n].some(s=>s.kind==="chest" && s.id===id));
        assert(final.inventory.opened[key].some(r=>r.id===id && !r.count));
        boxes++;
      }
    }
    assert.deepEqual(new Set(Object.keys(final.inventory.gates).map(Number)),opened);
    unlocks+=opened.size;
  }
  if (homes.length) assert.deepEqual(maps.filter(e=>e[2]===h).map(e=>e[3]),[1,2,3,4,5,6,7]);
  assert.deepEqual(run.filter(e=>e.at(-1).battle).map(e=>e[4]),battles);
  assert.deepEqual(final.won,battles);
  assert.equal(bosses.length,7);
  assert.ok(bosses.every(id=>battles.includes(id)));
  console.log(h,n,battles.length,bosses.length,run.filter(e=>e.at(-1).lift).length);
}
if (homes.length) {
  assert.equal(homes.length,48);
  assert.equal(maps.length,35);
  assert(homes.every(e=>!e.at(-1).lift && !e.at(-1).battle));
}
if (keyed) {
  assert.equal(find("key route").length,5);
  assert.equal(rooms.length,536);
  assert.equal(unlocks,27);
  assert.equal(boxes,6);
} else assert.equal(rooms.length,homes.length?397:399);
assert.equal(find("tutorial").length,9);
assert.equal(find("course").length,5);
const flights=rooms.filter(e=>e.at(-1).flight);
assert.deepEqual(flights.map(e=>[e[2],e[4],e.at(-1).flight.spawned]),[
  ["mercedes",132,41],["mercedes",162,17]
]);
for(const e of flights) {
  const f=e.at(-1).flight;
  assert.equal(f.phase,"out");
  assert.equal(f.at,f.total);
  assert.equal(f.boss.hp,0);
}
const cards=find("card");
if (cards.length) {
  const index=readJsonDisk(new URL("../data/web/drama-ui/index.json",import.meta.url)).books;
  const expected=[];
  for (const hero of heroes) for (let chapter=0;chapter<=7;chapter++) {
    for (let act=1;act<=(chapter?6:3);act++) {
      const row=index[hero][chapter][act];
      if (row.default) expected.push([hero,chapter,act,row.default.page,row.script]);
    }
  }
  assert.equal(expected.length,223);
  assert.deepEqual(cards.map(e=>e.slice(2)),expected);
}
const films=find("film").map(e=>e[2]);
const story=JSON.parse(data["odin.story.1"]);
assert.deepEqual([...new Set(films.filter(s=>!s.startsWith("StaffRoll")))],story);
assert.deepEqual(films.filter(s=>s.startsWith("StaffRoll")),["StaffRollTrue","StaffRollComplete"]);
const finale=find("Ragnarok");
assert.equal(finale.length,25);
assert.equal(new Set(finale.map(e=>e[4]+"/"+e[5])).size,25);
assert.deepEqual(find("PASS story").map(e=>[e[2],e[4]]),[[204,30]]);
const lifts=rooms.filter(e=>e.at(-1).lift).map(e=>[e[2],e[4]]);
console.log({rooms:rooms.length,departures:homes.length,atlas:maps.length,unlocks,boxes,battles:rooms.filter(e=>e.at(-1).battle).length,lifts,
  cards:cards.length,films:films.length,distinct:story.length,finale:finale.length,
  seconds:Math.round((Date.parse(events.at(-1)[0])-Date.parse(events[0][0]))/1000)});
assert.equal(lifts.length,0,"assisted doors on recommended paths");
