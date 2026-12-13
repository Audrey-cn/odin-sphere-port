#!/usr/bin/env node
// Standalone mask pixel checks and real door input, in a fresh CDP context.
import assert from "node:assert/strict";
import {mkdirSync,writeFileSync} from "node:fs";
import {openGame} from "./playtest_browser.mjs";

const b=await openGame({freezeAtStart:true});
const {ev,wait,send,go,shot}=b;
const block=urls=>send("Network.setBlockedURLs",{urls});
const arrow=dir=>dir>0?"ArrowRight":"ArrowLeft";
const key=(code,down)=>send("Input.dispatchKeyEvent",{
  type:down?"rawKeyDown":"keyUp",key:code==="KeyF"?"f":code,code
});
const mask='document.getElementById("portal-wipe")';
const save='JSON.parse(localStorage.getItem("odin.room.1.gwen"))?.node';
const state='__test.advance(0,false)';

// Observe actual canvas draws. A slow renderer may skip intermediate logical
// frames, so compare alpha with the frame sampled, not wall-clock latency.
function observe() {
  const tile=document.createElement("canvas");
  tile.width=80;tile.height=44;
  const g=tile.getContext("2d",{willReadFrequently:true});
  window.trace=[];
  addEventListener("keyup",e=>{
    if (["ArrowLeft","ArrowRight"].includes(e.code)) window.release={
      code:e.code,switching:__test.route().switching,covered:!!document.getElementById("portal-wipe")
    };
  });
  new MutationObserver(()=>{
    const c=document.getElementById("portal-wipe");
    if (!c) return;
    const {clip,frame}=c.dataset;
    g.clearRect(0,0,80,44);
    g.drawImage(c,0,0,80,44);
    const rgba=g.getImageData(0,0,80,44).data, strips=[0,0,0,0];
    for (let i=3;i<rgba.length;i+=4) strips[Math.floor(i%320/80)]+=rgba[i];
    const row={clip,frame:+frame,node:__test.route().step,alpha:strips.map(a=>Math.round(a/880))};
    trace.push(row);
    if (window.measureArrival && +frame===20 && clip.includes("OUT")) {
      // These observations have to be simultaneous. The new room can
      // finish loading between any two CDP commands.
      row.hold={black:black(),switching:__test.route().switching,
        saved:JSON.parse(localStorage.getItem("odin.room.1.gwen"))?.node};
    }
    // CDP screenshots can arrive after the wipe has finished. Keep an
    // actual intermediate mask with alpha from the drawing surface.
    if (window.capture && +frame>=9 && +frame<20) {
      window.maskPNG=c.toDataURL().split(",")[1];
      window.capture=false;
    }
  }).observe(document.body,{attributes:true,attributeFilter:["data-frame","data-clip"],subtree:true});
  window.black=()=>{
    const c=document.getElementById("portal-wipe");
    const {x,y,width,height}=c.getBoundingClientRect();
    if (x>0 || y>0 || x+width<innerWidth || y+height<innerHeight || getComputedStyle(c).zIndex!=="52") return false;
    const p=c.getContext("2d").getImageData(0,0,c.width,c.height).data;
    for (let i=0;i<p.length;i+=4) if (p[i] || p[i+1] || p[i+2] || p[i+3]!==255) return false;
    return true;
  };
  // Stop at the first playable tick AFTER the game removes the real IN
  // mask. This keeps the destination movement measurement deterministic.
  new MutationObserver(changes=>{
    if (window.measureArrival && changes.some(r=>[...r.removedNodes].some(n=>n.id==="portal-wipe"))) {
      window.measureArrival=false;
      __test.freeze(true);
    }
  }).observe(document.body,{childList:true});
}

function pixels(rows,type,out) {
  const side=type===1 || type===2;
  const name=type===null?"fade":"FADE_"+(out?"OUT_":"IN_")+(side?"A":"B");
  const samples=rows.filter(r=>r.clip===name);
  const end=type===null?10:20;
  assert.equal(samples[0]?.frame,0,JSON.stringify(rows));
  assert.equal(samples.at(-1).frame,end);
  assert.deepEqual(samples[0].alpha,Array(4).fill(out?0:255));
  assert.deepEqual(samples.at(-1).alpha,Array(4).fill(out?255:0));
  assert.ok(samples.length>=3);
  if (type===null) {
    for (const {frame,alpha} of samples)
      assert.ok(alpha.every(a=>Math.abs(a-255*(out?frame:end-frame)/end)<=1));
  } else if (side) {
    assert.ok(samples.some(({alpha:a})=>(a[3]-a[0])*(type===1?1:-1)>100),JSON.stringify(samples));
  } else {
    assert.ok(samples.some(({alpha:[l,x,y,r]})=>Math.abs(l-r)<5 && Math.abs(x-y)<5 && l-x>12),JSON.stringify(samples));
  }
}

async function sample(type,out,expected=type) {
  const capture=out && expected!=null;
  await ev(`trace=[];window.maskPNG=null;window.capture=${capture};fx.portalWipe(${type},${out})`);
  const rows=await ev("trace");
  pixels(rows,expected,out);
  assert.ok(await ev(out?"black()":"!"+mask));
  if (capture) {
    const dir=process.env.ODIN_OUTPUT||"/tmp/ref/game";
    mkdirSync(dir,{recursive:true});
    writeFileSync(dir+"/wipe-mask-"+type+".png",Buffer.from(await ev("maskPNG"),"base64"));
  }
}

async function start() {
  assert.ok(await ev('!!document.querySelector("#actions button")'));
  await ev("trace=[];window.release=null;window.measureArrival=true;__test.freeze(false)");
  await key("KeyF",true);
  await key("KeyF",false);
}
async function arrived(from,to,source,target) {
  await wait(`__frozen && !__test.route().switching && __test.route().step===${to}`);
  const rows=await ev("trace");
  assert.ok(rows.every(r=>r.node===(r.clip.includes("OUT")?from:to)),JSON.stringify(rows));
  pixels(rows,source,true);
  pixels(rows,target,false);
  assert.ok(await ev("!"+mask));
  const held=rows.find(r=>r.hold)?.hold;
  assert.ok(held?.black && held.switching);
  if (from===9) assert.equal(held.saved,9);
}

try {
  await b.resize(960,540);
  const area="/data/web/scenes/k9_area04_11_r/scene.json";
  await block(["*"+area+"*","*/drama-ui/wipe/rig.json*"]);
  await go("?campaign=gwen");
  const loader=await b.loader();
  await ev(`(${observe})();__test.freeze(false);import("./js/portal-wipe.js").then(m=>{window.fx=m})`);
  await sample(1,true,null);
  await sample(1,false,null);
  await block(["*"+area+"*"]);
  for (const type of [1,2,0,null]) {
    await sample(type,true);
    await sample(type,false);
  }
  assert.ok(await ev(`(async()=>{
    __test.freeze(true);
    trace=[];
    await fx.portalWipe(2,true,{instant:true});
    const done=black() && trace.length===1 && trace[0].frame===20;
    await fx.portalWipe(1,false,{instant:true});
    return done && !${mask};
  })()`));
  assert.ok(await ev(`(async()=>{
    __test.freeze(false);
    const p=fx.portalWipe(null,true);fx.clearWipe();await p;
    __test.freeze(true);
    return !${mask};
  })()`));
  console.log("PASS mirrored A, two-sided B, ten-frame fade, missing rig fallback, instant and cancel");

  // Normal first chapter, no pre-seeded save. A failed load must uncover
  // the original room and preserve both the door and the previous save.
  assert.equal(await ev(save),9);
  await key("ArrowRight",true);
  await ev("__test.advance(740)");
  await key("ArrowRight",false);
  await start();
  await arrived(9,9,2,2);
  assert.match(await ev("__test.objective().text"),/切换失败/);
  assert.equal(await ev(save),9);
  await shot("wipe-error");
  await send("Network.emulateNetworkConditionsByRule",{offline:false,matchedNetworkConditions:[{
    urlPattern:await ev("location.origin")+area+"?*",latency:6500,downloadThroughput:-1,uploadThroughput:-1
  }]});
  await ev(`new PerformanceObserver(list=>{
    for (const e of list.getEntries()) if (e.name.includes("${area}")) window.waited=e.duration;
  }).observe({type:"resource"})`);
  await block([]);
  await start();
  await wait("trace.some(r=>r.hold)");
  await shot("wipe-wait");
  assert.ok(await ev("trace.at(-1).hold?.black && __test.route().step===9"),"arrived before the slow-load screenshot");
  await arrived(9,2,2,0);
  const latency=await ev("window.waited");
  assert.ok(latency>6000,"target room fetch should be slow, got "+latency+" ms");
  assert.equal(await ev(save),2);
  assert.equal(await ev("__test.route().arrival"),"PORTAL02");
  assert.equal(await b.loader(),loader);
  await shot("wipe-arrival");
  console.log("PASS Gwen 9 → 2 failure, opaque slow load and retry, save and arrival",Math.round(latency)+" ms");

  await b.resize(900,412,true);
  await go("?campaign=gwen&mode=explore&node=109");
  await ev(`(${observe})()`);
  const sideLoader=await b.loader();
  for (const [dir,release] of [[1,false],[-1,false],[1,true],[-1,true]]) {
    const right=dir>0, code=arrow(dir),from=right?109:99,to=right?99:109;
    await key(code,true);
    await ev("__test.advance(650)");
    await start();
    if (release) {
      await wait("__test.route().switching && trace.length>0");
      await key(code,false);
      assert.deepEqual(await ev("window.release"),{code,switching:true,covered:true});
    }
    await arrived(from,to,right?2:1,right?1:2);
    assert.equal(await ev("__test.route().arrival"),right?"PORTAL02":"PORTAL00");
    assert.equal(await ev("!!__keys."+code),!release);
    const before=await ev(state),after=await ev("__test.advance(9)");
    if (release) assert.equal(before.x,after.x);
    else {
      assert.ok((after.x-before.x)*dir>5);
      await key(code,false);
    }
    assert.equal(await b.loader(),sideLoader);
    console.log("PASS",from,"→",to,code,release?"released":"held",before.x,"→",after.x);
  }
  assert.deepEqual(b.errors,[]);
} finally {await b.close();}
