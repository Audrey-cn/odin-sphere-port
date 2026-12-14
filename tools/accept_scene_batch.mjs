#!/usr/bin/env node
// v2.4 BYOG gate. Compare actual WebGL pixels (not asynchronously animated
// DOM), including postfx. Optional --before=<png> pins a historical reference.
// The old v2.1 screenshot was not seeded; never use it as proof of A/B.
import assert from "node:assert/strict";
import {mkdirSync,readFileSync,writeFileSync} from "node:fs";
import {pathToFileURL} from "node:url";
import {openGame} from "./playtest_browser.mjs";

const OUT="artifacts/screenshots/v2.4-batch";
const ROOMS = [
  {name: "battle", query: "?campaign=gwen&node=4&bgm=off", foes: true},
  {name: "village", query: "?campaign=mercedes&node=0&bgm=off"},
  {name: "swamp", query: "?campaign=velvet&node=1&bgm=off"},
  {name: "oswald", query: "?campaign=oswald&node=0&bgm=off"},
];

const comparePixels = async (a,b) => {
  async function decode(s) {
    const image=await createImageBitmap(await (await fetch(s)).blob());
    const canvas=document.createElement("canvas");
    canvas.width=image.width;
    canvas.height=image.height;
    const ctx=canvas.getContext("2d");
    ctx.drawImage(image,0,0);
    image.close();
    return {w:canvas.width,h:canvas.height,data:ctx.getImageData(0,0,canvas.width,canvas.height).data};
  }
  const A=await decode(a), B=await decode(b);
  if (A.w!==B.w || A.h!==B.h) return {same:false,reason:"size"};
  let diff=0,max=0,variation=false;
  for (let i=0;i<A.data.length;i+=4) {
    let delta=0;
    for (let c=0;c<4;c++) {
      delta=Math.max(delta,Math.abs(A.data[i+c]-B.data[i+c]));
      if (A.data[i+c]!==A.data[c]) variation=true;
    }
    if (delta) { diff++; max=Math.max(max,delta); }
  }
  if (!variation) throw Error("empty/flat WebGL image");
  return {same:diff===0,diff,max,pixels:A.w*A.h};
};

export function validatePair(plain,batch,pixels,battle) {
  for (const s of [plain,batch]) {
    assert.ok(s?.scene && Number.isInteger(s.calls) && s.calls>0,"missing renderer calls");
    assert.ok(Number.isInteger(s.anim?.layers) && Array.isArray(s.anim.idx),"missing animation probe");
    assert.ok(Number.isFinite(s.clock) && s.clock>0,"missing frame clock");
    assert.equal(s.quality,"storybook");
    assert.equal(s.passes,5,"postfx was not fully rendered");
    assert.ok(s.probe?.camera?.length===7 && s.probe.camera.every(Number.isFinite),"missing draw camera");
    for (const key of ["legacy","staticDraws","staticRuns","animatedDraws","animatedRuns"])
      assert.ok(Number.isInteger(s.probe[key]) && s.probe[key]>=0,"missing "+key);
  }
  const a=plain.probe,b=batch.probe;
  assert.ok(a.staticEnabled===false && a.animatedEnabled===false && a.legacy>0 &&
    a.staticDraws===0 && a.animatedDraws===0,"A was not legacy");
  assert.ok(b.staticEnabled===true && b.animatedEnabled===true && b.staticDraws>0 &&
    b.staticRuns>=b.staticDraws,"B submitted no static groups");
  assert.deepEqual(a.camera,b.camera,"different draw cameras");
  for (const key of ["clock","scene","anim","foes"]) assert.deepEqual(plain[key],batch[key],key+" drift");
  assert.ok(pixels?.same===true && pixels.diff===0 && pixels.max===0 && pixels.pixels>0,
    "pixel mismatch: "+JSON.stringify(pixels));
  if (battle) {
    assert.equal(batch.foes,10);
    assert.ok(batch.anim.layers>0 && b.animatedDraws>0 && b.animatedRuns>b.animatedDraws,
      "no real animation merge in battle");
    assert.ok(batch.calls<60,"battle target missed: "+batch.calls+" >= 60");
  }
  assert.ok(batch.calls<plain.calls,"no draw reduction: "+plain.calls+" -> "+batch.calls);
}

function installClock() {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem("odin.quality.1","storybook");
  let seed;
  window.reseedScene=()=>{seed=0x2468ace1;};
  reseedScene();
  Math.random=()=>((seed=(Math.imul(1664525,seed)+1013904223)>>>0)/4294967296);
  window.sceneTick=0;
  Object.defineProperty(performance,"now",{value:()=>sceneTick*1000/60});
  Date.now=()=>1700000000000+Math.floor(sceneTick*1000/60);
  const error=console.error.bind(console);
  console.error=(...args)=>{ window.__pageErrors.push(args.join(" ")); error(...args); };
}

async function sample(b,spec,enabled) {
  const mode=enabled?"batch":"legacy";
  await b.go(spec.query+"&quaddbg=1&array=0&quads="+Number(enabled)+"&animbatch="+Number(enabled));
  const {ev}=b;
  if (spec.foes) await ev(`(async()=>{
    __test.clearEnemies();
    await __test.spawnEnemy("salamander",100,0);
    await __test.spawnEnemy("elfknight",40,0);
    for(let i=0;i<8;i++) await __test.spawnEnemy("elfknight",-560+i*150,0);
  })()`);
  // Object allocation itself consumes random numbers in Three. Re-seed
  // before BOTH the atmosphere reset and stepping the simulation.
  await ev(`(()=>{
    __test.quality("eco");
    reseedScene();
    __test.quality("storybook");
    reseedScene();
    sceneTick=20;
    __test.advance(20,false);
  })()`);
  const out=[];
  for (const x of spec.foes?[null,-600,0,600]:[null]) {
    const frame=await ev(`(()=>{
      if (!window.__frozen) throw Error("simulation not frozen");
      const s=window.__sceneDebug;
      s.batchProbe.reset();
      const x=${JSON.stringify(x)};
      // place() alone updates state.camX but not the actual camera.
      if (x!==null) { __test.place(x); sceneTick++; }
      reseedScene();
      const state=__test.advance(x===null?0:1,true);
      const canvas=s.batchProbe.getCanvas();
      if (!canvas || !canvas.width || !canvas.height) throw Error("missing WebGL buffer");
      const url=canvas.toDataURL("image/png");
      if (window.__pageErrors.length) throw Error(window.__pageErrors.join("; "));
      return {url,clock:__dbg.steps,scene:s.id,probe:{...s.batchProbe,reset:undefined},
        foes:state.enemies.length,quality:__test.quality().name,anim:__test.sceneAnim(),
        calls:__test.renderInfo().calls,passes:__test.postfxInfo().passes};
    })()`);
    assert.match(frame.url,/^data:image\/png;base64,/);
    writeFileSync(OUT+"/"+spec.name+"-"+mode+"-"+out.length+".png",Buffer.from(frame.url.split(",")[1],"base64"));
    out.push(frame);
  }
  return out;
}

async function run() {
  mkdirSync(OUT,{recursive:true});
  mkdirSync("artifacts/logs",{recursive:true});
  const result={ok:false,checks:[]};
  let browser;
  try {
    browser=await openGame({freezeAtStart:true,commandTimeout:120000});
    const {resizeMobile,send,ev}=browser;
    await resizeMobile(873,393,2.75,true);
    await send("Page.addScriptToEvaluateOnNewDocument",{source:"("+installClock.toString()+")()"});
    const compare=(a,b)=>ev("("+comparePixels.toString()+")("+JSON.stringify(a)+","+JSON.stringify(b)+")");
    for (const room of ROOMS) {
      const plain=await sample(browser,room,false), batch=await sample(browser,room,true);
      for (const [i,{url,...B}] of batch.entries()) {
        const {url:baseline,...A}=plain[i];
        const pixels=await compare(baseline,url);
        const entry={room:room.name,i,A,B,pixels,pass:false};
        result.checks.push(entry);
        try {
          validatePair(A,B,pixels,room.foes);
          entry.pass=true;
        } catch(e) {entry.error=e.message;}
        console.log(room.name,i,A.calls+" -> "+B.calls,pixels,entry.error||"OK");
      }
      if (room.foes) {
        assert.ok(new Set(batch.map(f=>f.probe.camera[0])).size>=3,"fewer than three actual camera positions");
        const before=process.argv.find(a=>a.startsWith("--before="));
        if (before) {
          const url="data:image/png;base64,"+readFileSync(before.slice(9)).toString("base64");
          result.before=await compare(url,batch[0].url);
          assert.ok(result.before.same,"historical reference differs");
        }
      }
    }
    assert.deepEqual(browser.errors,[]);
    result.ok=result.checks.length===7 && result.checks.every(c=>c.pass);
  } catch(error) {
    result.error=error.stack;
    console.error(error);
  } finally {
    await browser?.close();
    writeFileSync("artifacts/logs/accept_scene_batch.json",JSON.stringify(result,null,2));
    console.log(result.ok?"PASS":"FAIL","scene batch");
    if (!result.ok) process.exitCode=1;
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) await run();
