#!/usr/bin/env node
// Node 22+, isolated, keyboard-only. Start each lesson at its real chapter
// entrance. Leave the chest closed so that normal resume re-enters it.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {openGame} from "./playtest_browser.mjs";
import {readJsonDisk} from "./lib/disk-json.mjs";

const read = path => readJsonDisk(new URL("../data/web/"+path+".json",import.meta.url));
const rooms=read("scenes/route_graph").chars.gwen.scenes;
const lessons=read("loot/manifest").interludes;
// Independent kind 8 lower chains in local coordinates, +Y upwards. Do
// not use campaign.terrain().support() as its own reference.
const psypher=[
  [-1,-987.803],[239.212,-928],[623.212,-1024],[1007.212,-928],
  [1391.212,-1024],[1615.212,-960],
];
const mix=[
  [-1,0],[229,-40.412],[645,-8.412],[805,-40.412],
  [1125,-72.412],[1573,-40.412],[1765,-8.412],[1845,7.388],
];
const left=60.01;
// 812dc5da returns 60 for all five players. 813a4fa6..516a moves
// the circle horizontally at its centre height and adds .01 clearance.
// The PSYPHER wall rises 960 over 64 and faces left.
const slopingLimit=h=>1615.212+(h+60+960)/15-60*Math.sqrt(226)/15-.01;
function floorAt(points,x) {
  const i=points.findIndex(([end])=>x<=end);
  assert(i>0,"outside measured ground at x="+x);
  const [a,b]=points[i-1], [c,d]=points[i];
  return b+(x-a)*(d-b)/(c-a);
}
const b=await openGame({freezeAtStart:true});
const input=(code,down)=>b.send("Input.dispatchKeyEvent",{
  type:down?"keyDown":"keyUp",code,key:code==="Space"?" ":code,
});
async function frames(n) {
  return b.ev(`Array.from({length:${n}},()=>{
    const {state,x,y,grounded,vy}=__test.advance(1,false);
    return {state,x,y,grounded,vy};
  })`);
}
async function capture(name) {
  await b.ev("__test.advance(0,true)");
  await b.shot("wall-"+name);
}

async function check(stage) {
  const node=rooms.findIndex(r=>lessons[r.oeb]?.stage===stage);
  assert(node>=0,"missing interlude "+stage);
  const psy=stage==="PSYPHER", points=psy?psypher:mix;
  const right=psy?1557.98:1783.99;
  let total=0,groundError=0,penetration=0;
  function trace(list,phase,jump=false) {
    for(const [i,p] of list.entries()) {
      total++;
      const msg=stage+" "+phase+" frame "+(i+1)+" "+JSON.stringify(p);
      assert(Number.isFinite(p.x)&&Number.isFinite(p.y),msg);
      const limit=psy?slopingLimit(p.y):right;
      penetration=Math.max(penetration,left-p.x,p.x-limit);
      assert(p.x>=left-.5 && p.x<=limit+.5,msg+" expected x="+left+".."+limit);
      const floor=floorAt(points,p.x);
      if (p.grounded) {
        groundError=Math.max(groundError,Math.abs(p.y-floor));
        assert(Math.abs(p.y-floor)<=.5 && p.vy===0,msg+" expected floor="+floor);
      } else {
        assert(jump && p.y>=floor-.5,msg+" unexpected flight or clipping");
      }
    }
  }
  const stopped=(list,end,phase)=>{
    for(const p of list.slice(-10))
      assert(p.grounded && p.state==="IDLE" && Math.abs(p.x-end)<=.5,
        stage+" "+phase+" expected idle at "+end+" "+JSON.stringify(p));
  };
  async function arrival(resume) {
    await b.go("?campaign=gwen&reading=1&"+(resume?"resume=1":"node="+node));
    const start=await frames(15);
    assert.equal(await b.ev("__test.route().stage"),stage);
    trace(start,"arrival");
    stopped(start,left,"arrival");
  }
  async function cross(sign,withJump) {
    const side=sign>0?"right":"left", end=sign>0?right:left;
    const key=sign>0?"ArrowRight":"ArrowLeft";
    await input(key,true);
    const tap=await frames(2);
    await input(key,false);
    const gap=await frames(2);
    await input(key,true);
    const run=await frames(255);
    trace([...tap,...gap,...run],side);
    assert(run.filter(p=>p.state==="RUN").length>100,stage+" missed double tap "+side);
    stopped(run,end,side);
    if(withJump) {
      await capture(stage+"-"+side);
      await input("Space",true);
      const up=await frames(3);
      await input("Space",false);
      up.push(...await frames(23));
      if(psy && sign>0) {
        await capture(stage+"-jump");
        assert(await b.ev('document.querySelector("#lesson").getBoundingClientRect().top>innerHeight*.7'),
          "the lesson covers the player during a wall jump");
      }
      const jump=[...up,...await frames(72)];
      trace(jump,side+" jump",true);
      const land=jump.findIndex(p=>p.grounded);
      assert(land>25 && jump.slice(land).every(p=>p.grounded),stage+" failed landing "+side);
      assert(jump.some(p=>p.vy>0) && jump.some(p=>p.vy<0),stage+" missing jump arc");
      if(psy && sign>0) {
        assert(Math.max(...up.map(p=>p.x))>right+8,"jump blocked by a vertical cliff");
        assert(up.slice(-5).every(p=>Math.abs(p.x-slopingLimit(p.y))<=.5),
          "jump did not follow the sloped wall");
      }
      stopped(jump,end,side+" landing");
    }
    await input(key,false);
    const release=await frames(16);
    trace(release,side+" release");
    stopped(release,end,side+" release");
    return release.at(-1).x;
  }
  await arrival(false);
  const rightX=await cross(1,true);
  const leftX=await cross(-1,true);
  const before=await b.loader();
  await arrival(true);
  assert.notEqual(await b.loader(),before,"resume must load a new document");
  const resumedRightX=await cross(1,false);
  assert.equal(await b.ev("__test.route().stage"),stage);
  console.log("PASS",stage,{node,total,leftX,rightX,resumedRightX,groundError,penetration});
}
try {
  await b.resize(960,544);
  for(const stage of ["PSYPHER","MAGIC_MIX_01","MAGIC_MIX_02","MAGIC_MIX_03"]) await check(stage);
  assert.deepEqual(b.errors,[]);
} finally {
  await b.close();
}
