#!/usr/bin/env node
// BYOG: node tools/check_scene_memory.mjs --seed=<complete.json> [--hero=gwen] [--steps=30]
// --inject-leak=blob|canvas|gpu intentionally leaks one resource per return;
// the same checker must exit non-zero. Browser context is always disposable.
import assert from "node:assert/strict";
import {pathToFileURL} from "node:url";
import {openGame} from "./playtest_browser.mjs";
import {readJsonDisk} from "./lib/disk-json.mjs";

const counters = ["textures","geometries","gpuTextures","buffers","programs",
  "canvases","canvasPixels","blobUrls","blobBytes"];
export function validateReturns(samples) {
  assert.ok(samples.length>=3 && samples.length%2===1,"require A → B → A");
  const a=samples[0];
  let frame=-1;
  for (const [i,s] of samples.entries()) {
    assert.ok(s.scene && Number.isInteger(s.step) && s.camera?.length===7 &&
      s.camera.every(Number.isFinite),"missing scene/camera");
    assert.ok(Number.isInteger(s.frame) && s.frame>frame && s.calls>0,"no fresh draw");
    frame=s.frame;
    for (const key of [...counters,"heap"])
      assert.ok(Number.isFinite(s[key]) && s[key]>=0,"missing "+key);
    assert.ok(s.gpuTextures && s.buffers && s.programs && s.canvases,"missing GPU/Canvas probe");
    if (i%2) {
      assert.ok(s.step!==a.step && s.scene!==a.scene,"did not leave A");
      continue;
    }
    assert.equal(s.step,a.step);
    assert.equal(s.scene,a.scene);
    assert.deepEqual(s.camera,a.camera,"camera changed on return to A");
    for (const key of counters)
      assert.ok(s[key]<=a[key],key+" grew on return: "+a[key]+" → "+s[key]);
    assert.ok(s.heap-a.heap<160*1024*1024,"JS heap grew by >=160 MiB");
  }
}

// Instrument from the first document script. Never retain a canvas or a
// native WebGL handle in the measurement itself. Blob strings need explicit
// revocation; count their payload separately from decoded canvas pixels.
function installLedger() {
  const seen=new WeakSet(), canvases=new Set(), urls=new Map();
  const glCounts={gpuTextures:0,buffers:0,programs:0};
  for (const cls of [HTMLCanvasElement,globalThis.OffscreenCanvas]) {
    if (!cls) continue;
    const get=cls.prototype.getContext;
    cls.prototype.getContext=function(...args) {
      const ctx=get.apply(this,args);
      if (ctx && !seen.has(this)) {
        seen.add(this);
        canvases.add(new WeakRef(this));
      }
      return ctx;
    };
  }
  for (const cls of [globalThis.WebGLRenderingContext,globalThis.WebGL2RenderingContext]) {
    if (!cls) continue;
    for (const [type,key] of [["Texture","gpuTextures"],["Buffer","buffers"],["Program","programs"]]) {
      const proto=cls.prototype, live=new WeakSet();
      const make=proto["create"+type], drop=proto["delete"+type];
      proto["create"+type]=function(...args) {
        const obj=make.apply(this,args);
        if (obj) { live.add(obj); glCounts[key]++; }
        return obj;
      };
      proto["delete"+type]=function(obj) {
        const result=drop.call(this,obj);
        if (live.delete(obj)) glCounts[key]--;
        return result;
      };
    }
  }
  const create=URL.createObjectURL.bind(URL), revoke=URL.revokeObjectURL.bind(URL);
  URL.createObjectURL=obj=>{
    const url=create(obj);
    urls.set(url,obj.size||0);
    return url;
  };
  URL.revokeObjectURL=url=>{ revoke(url); urls.delete(String(url)); };
  window.readLedger=()=>{
    let canvasPixels=0;
    for (const ref of canvases) {
      const c=ref.deref();
      if (!c) canvases.delete(ref);
      else canvasPixels+=c.width*c.height;
    }
    return {...glCounts,canvases:canvases.size,canvasPixels,blobUrls:urls.size,
      blobBytes:[...urls.values()].reduce((a,b)=>a+b,0)};
  };
  const held=[];
  window.injectLeak=kind=>{
    if (kind==="canvas") {
      const c=document.createElement("canvas");
      c.getContext("2d");
      held.push(c);
    } else if (kind==="blob") {
      held.push(URL.createObjectURL(new Blob(["negative control"])));
    } else if (kind==="gpu") {
      for (const ref of canvases) {
        const c=ref.deref(), gl=c?.getContext("webgl2")||c?.getContext("webgl");
        if (gl) { held.push(gl.createTexture()); return; }
      }
      throw Error("no GPU for negative control");
    }
  };
}

async function run() {
  const option=name=>process.argv.find(a=>a.startsWith("--"+name+"="))?.slice(name.length+3);
  const seed=option("seed"), hero=option("hero")||"gwen";
  const count=Number(option("steps")||30), leak=option("inject-leak");
  assert.ok(seed,"required: --seed=<complete.json>");
  assert.ok(!leak || ["blob","canvas","gpu"].includes(leak),"unknown --inject-leak");
  assert.ok(Number.isInteger(count)&&count>=2,"need at least two route scenes");
  const graph=readJsonDisk(new URL("../data/web/scenes/route_graph.json",import.meta.url)).chars[hero];
  const first=graph.chapters[0].start, base=graph.scenes[first];
  const steps=[];
  for (let i=first+1;i<graph.scenes.length && steps.length<count-1;i++) {
    if (graph.scenes[i].id!==base.id) steps.push(i);
  }
  assert.ok(steps.length,"no distinct B");
  const data={...readJsonDisk(seed).data}, key="odin.room.1."+hero;
  data[key]=JSON.stringify({...JSON.parse(data[key]),node:first,chapter:base.chapter,
    stage:base.stage,id:base.id,arrival:"PORTAL00",complete:false,explore:false});
  const b=await openGame({freezeAtStart:true,commandTimeout:120000});
  const {ev,go,wait,send}=b;
  try {
    await send("Page.addScriptToEvaluateOnNewDocument",{source:"("+installLedger.toString()+")()"});
    await go("");
    await ev("Object.entries("+JSON.stringify(data)+").forEach(([k,v])=>localStorage.setItem(k,v))");
    await go("?campaign="+encodeURIComponent(hero)+"&resume=1&cinema=1&reading=1&quaddbg=1&quads=1&animbatch=1");
    await wait("window.__frozen && __test.route()?.step==="+first);
    await ev("__test.quality('storybook')");

    async function visit(step,inject=false) {
      await ev("__test.switchStep("+step+")");
      await wait("window.__ready && __test.route()?.step==="+step+" && !__test.route().switching");
      const shot=await ev(`(()=>{
        const scene=window.__sceneDebug;
        const before=__test.renderInfo().frame;
        __test.advance(5,false);
        scene.batchProbe.reset();
        __test.advance(0,true); // upload buffers; a logic-only visit hides GPU leaks
        const {frame,calls,textures,geometries}=__test.renderInfo();
        if (frame<=before || !scene.batchProbe.camera || scene.disposed) throw Error("no fresh draw");
        return {scene:scene.id,camera:scene.batchProbe.camera,frame,calls,textures,geometries};
      })()`);
      if (inject && leak) await ev("injectLeak("+JSON.stringify(leak)+")");
      // WeakRef targets survive the current task. GC in a separate CDP turn.
      await send("HeapProfiler.collectGarbage");
      const {usedSize:heap}=await send("Runtime.getHeapUsage");
      const sample={step,...shot,...await ev("readLedger()"),heap};
      console.log(JSON.stringify(sample));
      return sample;
    }

    // Warm both rooms before comparing them. Keep a route sweep for breadth,
    // but never derive A's geometry threshold from another room's textures.
    await visit(steps[0]);
    const samples=[await visit(first)];
    for (let i=0;i<2;i++) {
      samples.push(await visit(steps[0]),await visit(first,true));
      validateReturns(samples);
    }
    for (const step of steps.slice(1)) await visit(step);
    if (steps.length>1) {
      // Broader route may have legitimately warmed more actor caches.
      // Repeat the exact A/B/A control after it, with these caches now hot.
      const again=[await visit(first),await visit(steps[0]),await visit(first)];
      validateReturns(again);
      // Preserve the original cross-route budgets, but per metric and at
      // the same anchor rather than against the last arbitrary room.
      for (const key of ["textures","geometries"]) {
        const peak=Math.max(...samples.slice(0,5).map(s=>s[key]));
        assert.ok(again[0][key]<=peak*1.5+8,key+" grew across route sweep");
      }
      assert.ok(again[0].heap-samples[0].heap<160*1024*1024,"heap grew across route sweep");
    }
    assert.deepEqual(b.errors,[]);
    assert.deepEqual(await ev("window.__pageErrors"),[]);
    if (leak) throw Error("negative control escaped the resource ledger: "+leak);
    console.log("PASS scene memory bounded:",steps.length+1,"route steps");
  } finally { await b.close(); }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) await run();
