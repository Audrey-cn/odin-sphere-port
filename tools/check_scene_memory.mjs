#!/usr/bin/env node
// Development check: switch through N route scenes in one page and verify
// renderer.info.memory does not grow monotonically. Needs __test.switchStep
// (test-only hook in game.js). Use a seeded start so the attic is reachable.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {openGame} from "./playtest_browser.mjs";
import {readJsonDisk} from "./lib/disk-json.mjs";

const args=process.argv.slice(2);
const seed=args.find(a=>a.startsWith("--seed="))?.slice(7);
const hero=args.find(a=>a.startsWith("--hero="))?.slice(7)||"gwen";
const count=Number(args.find(a=>a.startsWith("--steps="))?.slice(8)||30);
assert(seed,"Usage: node tools/check_scene_memory.mjs --seed=<complete.json> [--hero=gwen] [--steps=30]");

const graph=readJsonDisk(new URL("../data/web/scenes/route_graph.json",import.meta.url)).chars[hero];
const first=graph.chapters[0].start;
const steps=[];
for (let i=first;i<graph.scenes.length && steps.length<count;i++) steps.push(i);

const b=await openGame({freezeAtStart:true,commandTimeout:120000});
const {ev,go,wait,send}=b;
const page=p=>wait('document.querySelector(".game-stage")?.dataset.page==='+JSON.stringify(p));
try {
  await go(""); await wait("window.__ready");
  const backup=readJsonDisk(seed,"utf8");
  const data={...backup.data};
  const saveKey="odin.room.1."+hero;
  const g=graph.scenes[first];
  const s=JSON.parse(data[saveKey]);
  Object.assign(s,{node:first,chapter:g.chapter,stage:g.stage,id:g.id,arrival:"PORTAL00",complete:false,explore:false});
  data[saveKey]=JSON.stringify(s);
  await ev("Object.entries("+JSON.stringify(data)+").forEach(([k,v])=>localStorage.setItem(k,v))");
  await go("?campaign="+hero+"&resume=1&cinema=1&reading=1");
  await wait("window.__ready && window.__frozen && __test.route()?.step==="+first);

  const samples=[];
  for (const step of steps) {
    await ev("__test.switchStep("+step+")");
    await wait("window.__ready && __test.route()?.step==="+step+" && !__test.route().switching");
    await ev("__test.advance(5,false)");
    if (samples.length%5===4) {
      try {await send("HeapProfiler.collectGarbage");} catch {}
      await new Promise(r=>setTimeout(r,120));
    }
    samples.push(await ev(`(()=>{const r=__test.renderInfo(),m=performance.memory;
      return {step:${step},textures:r.textures,geometries:r.geometries,heap:m?m.usedJSHeapSize:null};})()`));
  }
  const tex=samples.map(s=>s.textures), geo=samples.map(s=>s.geometries);
  const peak5=Math.max(...tex.slice(0,5),...geo.slice(0,5));
  const finalTex=tex.at(-1), finalGeo=geo.at(-1);
  try {await send("HeapProfiler.collectGarbage");} catch {}
  await new Promise(r=>setTimeout(r,150));
  const last=await ev("performance.memory?performance.memory.usedJSHeapSize:null");
  if (last) samples[samples.length-1].heap=last;
  const heap0=samples[0].heap, heapN=samples.at(-1).heap;
  console.log("scene-memory samples",JSON.stringify(samples.slice(0,5)),"...");
  console.log({finalTextures:finalTex,finalGeometries:finalGeo,
    peakFirst5:peak5,heapMB0:heap0&&Math.round(heap0/1048576),heapMBN:heapN&&Math.round(heapN/1048576)});
  // The pool keeps the active room plus one prefetched room. A monotonic
  // climb over 30 different scenes indicates a missing dispose.
  assert.ok(finalTex<=peak5*1.5+8,`textures keep growing: ${tex.join(",")}`);
  assert.ok(finalGeo<=peak5*1.5+8,`geometries keep growing: ${geo.join(",")}`);
  if (heap0 && heapN) assert.ok(heapN-heap0<160*1048576,`JS heap grew ${(heapN-heap0)/1048576} MB`);
  console.log("PASS scene memory bounded");
} finally {await b.close();}
