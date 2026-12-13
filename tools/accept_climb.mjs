#!/usr/bin/env node
// Isolated explore probes. Start one room before a large height change,
// enter by the real portal, then exercise the same controls as walk_reading.
// --events=/.../events.jsonl replays just the previously assisted doors.
// --max-lifts=N sets a regression limit without counting lifts as climbs.
// --ringford walks the linked Velvet route without reloading in between.
// --nebulapolis fights through Cornelius's second-chapter key detour.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {openGame} from "./playtest_browser.mjs";
import {activateDoor} from "./playtest_door.mjs";
import {readJsonDisk} from "./lib/disk-json.mjs";

const graph=readJsonDisk("data/web/scenes/route_graph.json").chars;
const option=key=>process.argv.slice(2).find(s=>s.startsWith(key+"="))?.slice(key.length+1);
const events=option("--events"), ringford=process.argv.includes("--ringford");
const nebulapolis=process.argv.includes("--nebulapolis");
const limit=Number(option("--max-lifts")??0);
assert.ok([events,ringford,nebulapolis].filter(Boolean).length<=1,"choose one probe mode");
assert.ok(Number.isInteger(limit) && limit>=0);
const probes=[];
if (nebulapolis) {
  const {routes}=readJsonDisk("data/web/village/locks.json");
  const path=routes.cornelius[2].path, start=path.indexOf(38);
  const segment=path.slice(start,start+4);
  assert.deepEqual(segment,[38,45,26,29],"check the second-chapter key detour");
  for (const [k,n] of segment.slice(0,-1).entries()) {
    const door=graph.cornelius.scenes[n].portals.find(p=>p.target===segment[k+1]);
    probes.push({hero:"cornelius",n,id:door.id,start:n});
  }
} else if (ringford) {
  const route=graph.velvet, path=route.chapters.find(c=>c.chapter.endsWith("_Ringford")).path;
  const segment=path.slice(path.indexOf(45),path.indexOf(41)+1);
  assert.deepEqual(segment,[45,40,51,44,49,27,41],"check the recommended Ringford fork");
  for (const [k,n] of segment.slice(0,-1).entries()) {
    const door=route.scenes[n].portals.find(p=>p.target===segment[k+1]);
    probes.push({hero:"velvet",n,id:door.id,start:n});
  }
} else if (events) {
  let previous;
  for (const line of readFileSync(events,"utf8").trim().split("\n")) {
    const [,type,hero,chapter,n,scene,id,result]=JSON.parse(line);
    if (type!=="room") continue;
    const start=previous?.hero===hero && previous.chapter===chapter ? previous.n : n;
    previous={hero,n,chapter};
    if (!result.lift) continue;
    const room=graph[hero].scenes[n];
    assert.equal(room.id,scene);
    assert.equal(room.chapter,chapter);
    probes.push({hero,n,id,start});
  }
} else {
  for (const [hero,route] of Object.entries(graph)) for (const {path} of route.chapters) {
    for (let k=1;k+1<path.length;k++) {
      const n=path[k], room=route.scenes[n];
      const from=room.portals.find(p=>p.target===path[k-1]);
      const to=room.portals.find(p=>p.target===path[k+1]);
      if (Math.abs(from.y-to.y)>=1000) probes.push({hero,n,id:to.id,start:path[k-1]});
    }
  }
}
assert.ok(probes.length,"no matching doors");

const b=await openGame({freezeAtStart:true});
const moves=["jumps","drops","flights","chains","dodges","falls","spins"];
const totals={rooms:0,...Object.fromEntries(moves.map(k=>[k,0])),approachLifts:[],lifts:[]};
async function cross(hero,n,id) {
  const room=graph[hero].scenes[n], door=room.portals.find(p=>p.id===id);
  assert.ok(Number.isInteger(door?.target),room.id+" "+id);
  const info=await b.ev("__test.route()");
  assert.equal(info.step,n);
  assert.equal(info.scene,room.id);
  const action=info.actions.find(p=>p.id===id);
  assert.equal(action.target,door.target);
  if (ringford) assert.ok(action.preferred,"unexpected turn "+n);
  const result=await activateDoor(b,id);
  assert.equal(result.battle,nebulapolis);
  assert.ok(!result.lift || result.climb,"assisted without attempting the height change");
  if (result.climb) {
    assert.equal(result.lift,Math.abs(result.climb.gap)>100);
    if (!result.lift) assert.ok(result.climb.grounded,"door used in midair");
  }
  await b.wait("__test.route().step==="+door.target+" && !__test.route().switching");
  assert.equal(await b.ev("__test.route().arrival"),door.targetPortal);
  assert.ok(await b.ev("window.__frozen"));
  return result;
}

try {
  let loader;
  for (const {hero,n,id,start} of probes) {
    const route=graph[hero], room=route.scenes[n];
    if (!(ringford || nebulapolis) || !loader) {
      await b.go("?campaign="+hero+(nebulapolis?"":"&mode=explore")+"&node="+start);
      loader=await b.loader();
    }
    if (start!==n) {
      const door=route.scenes[start].portals.find(p=>p.target===n);
      const before=await cross(hero,start,door.id);
      if (before.lift) totals.approachLifts.push([hero,start,door.id]);
    }
    const result=await cross(hero,n,id);
    assert.equal(await b.loader(),loader,"room transition reloaded the page");
    assert.deepEqual(b.errors,[]);
    totals.rooms++;
    if (result.lift) totals.lifts.push([hero,n,id]);
    const c=result.climb;
    console.log(hero,n,room.id,id,JSON.stringify(result));
    if (nebulapolis && n===45) {
      assert.equal(c?.startY,0,"reproduce a landing on the catch floor");
      assert.equal(c.spins,2,"rise via the low ledge and then the door");
      assert.ok(c.grounded && Math.abs(c.gap)<1);
    }
    if (c) {
      assert.ok(c.steps<=result.steps && c.jumps<=24);
      for (const action of moves) totals[action]+=c[action]||0;
    }
  }
  console.log(nebulapolis?"Campaign":"Explore",JSON.stringify(totals));
  assert.ok(totals.lifts.length<=limit,"too many assisted target doors");
  if (!events) for (const action of nebulapolis?["jumps","spins"]:ringford?["jumps","chains","dodges"]:["jumps","drops","flights"])
    assert.ok(totals[action]>0,action);
} finally {await b.close();}
