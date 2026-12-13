#!/usr/bin/env node
// Offline graph and SVG checks. Run from any directory with Node >= 22.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {chapterMap, renderMap} from "../src/js/map.js";
import {readJsonDisk} from "./lib/disk-json.mjs";

const path = new URL("../data/web/scenes/route_graph.json",import.meta.url);
const {chars} = readJsonDisk(path,"utf8");
const branch=chars.velvet.scenes[51].portals;
assert.equal(branch.find(p=>p.target===52).portalType,4);
assert.equal(branch.find(p=>p.target===44).portalType,2);
assert.deepEqual(chars.velvet.chapters[1].path.slice(8,12),[51,44,49,27]);
const pair = (a,b) => a<b ? a+"-"+b : b+"-"+a;
const orientation = (a,b,p) => (b.x-a.x)*(p.y-a.y)-(b.y-a.y)*(p.x-a.x);
const distance = (a,b) => Math.hypot(a.x-b.x,a.y-b.y);
let chapters=0, nodes=0, links=0, homes=0, branches=0, detached=0;
let closest=Infinity, clearance=Infinity;

function checkGeometry(map) {
  for (const p of map.points) {
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
    for (const width of [400,480,640]) {
      const scale=width/map.width;
      // Largest symbol radius is 14, including the outline. Keep 3 px air.
      const margin=Math.min(p.x,map.width-p.x,p.y,map.height-p.y);
      assert.ok((margin-14)*scale >= 3,"marker outside the safe area");
      assert.ok(map.height*scale < 225,"panel too tall");
    }
    for (const q of map.points) {
      if (p.id>=q.id) continue;
      const gap=distance(p,q);
      assert.ok(gap>29,"overlapping markers "+pair(p.id,q.id));
      closest=Math.min(closest,gap);
    }
    for (const {a,b} of map.edges) {
      if (p===a || p===b) continue;
      const length=distance(a,b);
      const dot=((b.x-a.x)*(p.x-a.x)+(b.y-a.y)*(p.y-a.y))/length;
      if (dot<=0 || dot>=length) continue;
      const gap=Math.abs(orientation(a,b,p))/length;
      assert.ok(gap>17,"line touches unrelated marker "+p.id);
      clearance=Math.min(clearance,gap);
    }
  }
  for (const {a,b} of map.edges) for (const {a:c,b:d} of map.edges) {
    if (new Set([a,b,c,d]).size<4) continue;
    const crosses=orientation(a,b,c)*orientation(a,b,d)<0 &&
      orientation(c,d,a)*orientation(c,d,b)<0;
    assert.ok(!crosses,"ambiguous crossing "+pair(a.id,b.id)+" / "+pair(c.id,d.id));
  }
}

for (const [hero,route] of Object.entries(chars)) {
  const before=JSON.stringify(route);
  for (const ch of route.chapters) {
    const ids = route.scenes.flatMap((s,i)=>s.chapter===ch.chapter ? [i] : []);
    const doors = new Map(), pairs = new Set();
    for (const i of ids) {
      const room=route.scenes[i];
      assert.ok(room.anchor?.length===2 && room.anchor.every(Number.isFinite),hero+" missing anchor");
      const active=room.portals.filter(p=>p.target!==null);
      for (const p of active) {
        assert.ok(ids.includes(p.target) && p.target!==i);
        const back = route.scenes[p.target].portals.filter(
          q=>q.id===p.targetPortal && q.target===i && q.targetPortal===p.id);
        assert.equal(back.length,1,"unpaired portal");
        if (i<p.target) {
          const key=pair(i,p.target);
          assert.ok(!pairs.has(key),"parallel doors need distinct map edges");
          pairs.add(key);
        }
      }
      doors.set(i,active.map(p=>p.target));
    }

    // Independent relaxation on the undirected portal graph. Both the chosen
    // step and the count in the map heading must agree with shortest distances.
    const dist=new Map([[ch.goal,0]]);
    for (let pass=0; pass<ids.length; pass++) {
      for (const [i,targets] of doors) for (const j of targets)
        if ((dist.get(j)??Infinity)>(dist.get(i)??Infinity)+1) dist.set(j,dist.get(i)+1);
    }
    assert.equal(dist.size,ch.reachable);
    const seen=new Set([ch.start]), won=new Set();
    let positions;
    for (const i of ids) {
      const room=route.scenes[i];
      seen.add(i);
      if (i%3===1) won.add(i);
      const map=chapterMap(route,i,seen,won);
      assert.deepEqual(map.points.map(p=>p.id),ids);
      assert.equal(map.seen,seen.size);
      assert.equal(map.remaining,dist.get(i));
      assert.equal(map.exits,doors.get(i).length);
      // Compute shortest candidates independently. On ties prefer a
      // threshold that does not lead back through a vertical opening.
      const candidates=route.scenes[i].portals.filter(p=>Number.isInteger(p.target) &&
        dist.get(p.target)===dist.get(i)-1);
      const next=(candidates.find(p=>p.portalType!==4)??candidates[0])?.target;
      assert.equal(map.next,next);
      for (const p of map.points) {
        assert.equal(p.current,p.id===i);
        assert.equal(p.goal,p.id===ch.goal);
        assert.equal(p.next,p.id===next);
        assert.equal(p.home,route.scenes[p.id].home);
        assert.equal(p.visited,seen.has(p.id));
        assert.equal(p.won,won.has(p.id));
      }
      assert.equal(map.edges.length,pairs.size);
      assert.deepEqual(new Set(map.edges.map(({a,b})=>pair(a.id,b.id))),pairs);
      assert.deepEqual(map.edges.filter(e=>e.preferred).map(e=>pair(e.a.id,e.b.id)),
        next===undefined ? [] : [pair(i,next)]);
      const now=map.points.map(({x,y})=>[x,y]);
      if (positions) assert.deepEqual(now,positions,"map moved between rooms");
      else { positions=now; checkGeometry(map); }
      const host={};
      renderMap(host,route,i,seen,won);
      assert.ok(host.innerHTML.includes('role="img"'));
      assert.doesNotMatch(host.innerHTML,/NaN|Infinity|undefined|<a\b|onclick|tabindex|<button/);
      assert.equal(host.innerHTML.match(/<line /g)?.length,pairs.size);
      assert.equal(host.innerHTML.match(/<g transform=/g)?.length,ids.length);
      if (i===ch.goal) assert.match(host.innerHTML,/已抵达章末/);
      if (room.home) {
        homes++;
        assert.match(host.innerHTML,/返回章首/);
      }
      if (map.exits>2 && dist.get(i)>0) {
        branches++;
        assert.match(host.innerHTML,/岔路/);
      }
      if (!dist.has(i)) {
        detached++;
        assert.match(host.innerHTML,/据点/);
        if (!room.home) {
          const neighbors = doors.get(i);
          assert.equal(neighbors.length,1);
          assert.equal(route.scenes[neighbors[0]].home,true);
          renderMap(host,route,i,seen,won,true);
          assert.match(host.innerHTML,/据点支路.*返回原房间/);
        }
      }
    }
    chapters++;
    nodes+=ids.length;
    links+=pairs.size;
  }
  assert.equal(JSON.stringify(route),before,"map mutated "+hero);
}
assert.deepEqual([chapters,nodes,links,homes,detached],[35,909,902,35,64]);
console.log("PASS chapter map",JSON.stringify({chapters,nodes,links,homes,branches,detached,
  minSpacing:+closest.toFixed(3),minClearance:+clearance.toFixed(3)}));
