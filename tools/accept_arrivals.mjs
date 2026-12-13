#!/usr/bin/env node
// The player actually crosses each shaft. Read back its named portal and
// the first platform reached under gravity. No position/loadout injection.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {entryPose,reachesFall,terrain} from "../src/js/campaign.js";
import {openGame} from "./playtest_browser.mjs";
import {activateDoor} from "./playtest_door.mjs";
import {readJsonDisk} from "./lib/disk-json.mjs";
const read=p=>readJsonDisk(new URL("../data/web/"+p+".json",import.meta.url));
const graph=read("scenes/route_graph").chars;
const tables=read("village/arrivals").entries;
const stages=new Map(read("scenes/stage_manifest").scenes.map(r=>[r.id,r.bounds]));
const motion=read("scenes/stage_motion").scenes;
const cases=[];
let count=0,air=0;
for (const [hero,r] of Object.entries(graph)) {
  for (const [i,room] of r.scenes.entries()) {
    const rows=tables[hero][i];
    const t=terrain(motion[room.id.toLowerCase()],stages.get(room.id),room.portals,rows);
    for (const p of room.portals) {
      const d=rows[p.id];
      assert.equal(d.type,p.portalType);
      const pose=entryPose(d,x=>x);
      const projected=t.support(pose.x,-d.y+(d.type<3?100:0));
      assert(Math.abs(projected-d.floor)<1,[hero,i,p.id,projected,d.floor]);
      assert(pose.x>=t.bounds.x1-1 && pose.x<=t.bounds.x2+1,[hero,i,p.id,pose.x]);
      if (d.type===4 && d.only) air++;
      if (d.type===3) {
        assert(!reachesFall(d,d.x,-d.y+.01));
        assert(reachesFall(d,d.x,-d.y));
        assert(!reachesFall(d,d.x+d.param+1,-d.y));
        assert(reachesFall(d,d.x+5000,-d.y,5000));
        const incoming=tables[hero][p.target][p.targetPortal];
        assert(incoming.type===4 && incoming.only);
        cases.push({hero,i,p,incoming});
      }
      count++;
    }
  }
}
assert.deepEqual([count,air,cases.length],[2379,20,19]);
console.log("PASS 2379 projections, 20 airborne arrivals, 19 drop triggers");
if (process.argv.includes("--offline")) process.exit(0);
const b=await openGame({freezeAtStart:true});
const {ev,go,wait,shot}=b;
const step=n=>ev("__test.advance("+n+")");
const route=()=>ev("__test.route()");
const filter=process.argv.slice(2);
let failed=0,patrols=0;
try {
  await b.resize(960,540);
  for(const {hero,i,p,incoming:d} of cases) {
    const label=hero+"-"+i;
    if (filter.length && !filter.includes(label)) continue;
    try {
      const base="?campaign="+hero+"&reading=1";
      await go(base+"&node="+i);
      const before=await route();
      assert.equal(before.step,i);
      const w=await ev("__test.wave()");
      if (w) {
        assert(w.field && !w.locked && !w.done && w.alive+w.pending>0,label);
        assert.equal(await ev("__test.rating()"),null);
        patrols++;
      }
      const result=await activateDoor(b,p.id);
      assert(result.fall && !result.lift && !result.battle);
      await wait("!__test.route().switching && __test.route().step==="+p.target,15000);
      const r=await route();
      assert.equal(r.arrival,p.targetPortal);
      const won=await ev('JSON.parse(localStorage["odin.room.1.'+hero+'"]).won');
      assert(!won.includes(i),label+" field kill must not award a clear");
      const at=await step(0);
      assert(!at.grounded && at.state==="JUMP" && Math.abs(at.y+d.y)<1 && Math.abs(at.x-d.x)<1,JSON.stringify(at));
      if (label==="velvet-39") {
        await go(base+"&resume=1");
        const again=await step(0);
        assert(!again.grounded && Math.abs(again.y-at.y)<.01);
        await step(17);
        await shot("arrival-descent");
      }
      const end=await ev(`(()=>{let r=__test.advance(0,false);for(let i=0;i<240 && !r.grounded;i++) r=__test.advance(1,false);return __test.advance(0)})()`);
      assert(end.grounded && Math.abs(end.y-d.floor)<1,[end.x,end.y,d.floor,end.state]);
      if (label==="velvet-39") await shot("arrival-supported");
      console.log("PASS",label,"->",p.target,p.targetPortal,at.y,"->",end.y.toFixed(2),result.steps);
    } catch (e) {
      failed++;
      console.error("FAIL",label,e.message.slice(0,700));
      await shot("arrival-fail-"+label);
    }
  }
  console.log('Unsealed shafts with active enemies',patrols);
  assert.equal(failed,0);
  assert.deepEqual(b.errors,[]);
} finally {await b.close();}
