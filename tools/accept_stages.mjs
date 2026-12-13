#!/usr/bin/env node
// Local fixed-step visual regressions. The WebGL canvas is read synchronously
// after render, before Chromium can discard its non-preserved drawing buffer.
import assert from "node:assert/strict";
import {openGame} from "./playtest_browser.mjs";

// Room, number of primary layers, additional FMBS tracks, first actor boundary.
// Each is a fixed sample from the exported OSB and secondary track inventory.
// The five opening routes deliberately omit node= so navigation also gets tested.
const samples = [
  ["gwen",      null, "Area04_09",     547,   2, 320],
  ["cornelius", null, "Area01_c_03",   143,  24, 120],
  ["mercedes",  null, "Area06_a_12",   397, 100, 290],
  ["oswald",    null, "Area53_17",      40,  15,  38],
  ["velvet",    null, "Area51_a_10",    91, 123,  50],
  ["gwen",         0, "Area54_a_18",   235,  82, 143],
  ["gwen",         3, "Area13_00_R",   198,   3, 184],
  ["gwen",       103, "Area58_07",      72,  21,  68],
  ["cornelius",   27, "Area03_04",     221,  13, 101],
  ["mercedes",    12, "Area56_a_07_R", 359,  62, 183],
  ["mercedes",    36, "Area57_13",     130,  81, 100],
  ["oswald",       6, "Area53_15",      51,  17,  47],
  ["velvet",       1, "Area51_a_04_R",  91, 123,  50],
];

function inspect() {
  const w=960, h=544;
  const field=Array.from(document.querySelectorAll("body>canvas"))
    .find(c=>c.width===w && c.height===h && !c.id);
  if (!field) throw Error("missing 960 × 544 WebGL drawing surface");
  const read=document.createElement("canvas");
  read.width=w;
  read.height=h;
  const g=read.getContext("2d",{willReadFrequently:true});
  function pixels(n=0) {
    __test.advance(n);
    g.drawImage(field,0,0);
    return g.getImageData(0,0,w,h).data;
  }
  const live=pixels(5), info=__test.stageInfo();
  const actor=__scene.getObjectByName("player");
  const stage=__scene.getObjectByName("scene");
  // Isolate actual visible player coverage with a second draw at exactly the
  // same tick. A loaded but occluded/off-camera mesh will fail this check.
  if (!actor?.visible || !stage?.visible) throw Error("missing player or stage");
  const foreground=[];
  let background=0;
  stage.traverseVisible(obj=>{
    if (!obj.isMesh) return;
    if (obj.renderOrder<0) background++;
    else if (obj.renderOrder>=100000) foreground.push(obj);
  });
  let unoccupied,back;
  try {
    actor.visible=false;
    unoccupied=pixels();
    for (const mesh of foreground) mesh.visible=false;
    back=pixels();
  } finally {
    for (const mesh of foreground) mesh.visible=true;
    actor.visible=true;
    __test.advance(0);
  }
  function changes(a,b) {
    let n=0;
    for (let i=0;i<a.length;i+=4) {
      if (Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2])>24) n++;
    }
    return n;
  }
  function sample(x0,y0,x1,y1) {
    const n=(x1-x0)*(y1-y0);
    let r=0,g=0,b=0,black=0,white=0,solid=0;
    for (let y=y0;y<y1;y++) {
      let run=0;
      for (let x=x0;x<x1;x++) {
        const i=4*(w*y+x),red=live[i],green=live[i+1],blue=live[i+2];
        r+=red; g+=green; b+=blue;
        if (Math.max(red,green,blue)<6) {
          black++;
          solid=Math.max(solid,++run);
        } else run=0;
        if (Math.min(red,green,blue)>215) white++;
      }
    }
    return {rgb:[r,g,b].map(a=>Math.round(a/n)),black:black/n,white:white/n,run:solid};
  }
  return {scene:__test.route().scene,steps:__dbg.steps,info,actorY:actor.position.y,
    actor:changes(live,unoccupied),front:changes(unoccupied,back),fg:foreground.length,bg:background,
    sky:sample(240,0,840,150),ground:sample(280,330,720,500),
    center:sample(385,30,570,325),left:sample(40,215,400,380),right:sample(550,215,910,380),
    top:sample(0,0,960,170),screen:sample(0,0,w,h)};
}

function check(m,[hero,node,id,base,extra,order]) {
  assert.equal(m.scene,id,"room");
  assert.equal(m.steps,5,"frame drift");
  assert.equal(m.info.extra,extra,"missing secondary tracks");
  assert.equal(m.info.layers,base+extra,"layer count");
  assert.equal(m.info.actorAt,order,"actor render boundary");
  assert.ok(m.info.mainStart<=m.info.actorAt && m.info.animated>0,"animation order");
  assert.ok(m.bg>0 && m.screen.black<.85 && m.screen.white<.5,"blank stage");
  assert.ok(m.actor>3000,"player invisible or hidden by foreground");
  assert.ok(m.fg>0,"missing foreground meshes");
  // These two rooms had no measurable foreground at the starting camera.
  if (id!=="Area58_07" && id!=="Area53_15") assert.ok(m.front>1000,"missing foreground pixels");
  if (id==="Area53_15") assert.ok(m.actorY>790 && m.actorY<810,"spawn below tower floor");
  if (node!=null) return;
  const [r,g,b]=m.sky.rgb;
  if (hero==="gwen") {
    assert.ok(r>g+6 && b>g+3 && r>25,"purple dusk replaced by green sky");
  } else if (hero==="mercedes") {
    assert.ok(m.top.black<.008 && m.top.run<110 && r>g && g>b,"missing sunlit canopy");
  } else if (hero==="velvet") {
    assert.ok(m.center.white<.01 && m.center.rgb[1]<90,"white column of fog");
    assert.ok(m.left.black<.04 && m.right.black<.04 && m.right.run<130,"black break in the marsh");
    assert.ok(m.ground.rgb[1]>m.ground.rgb[0]+15,"green foreground missing");
  } else if (hero==="oswald") {
    assert.ok(b>r+35 && m.actor>5500,"Oswald or blue castle missing");
  } else if (hero==="cornelius") {
    assert.ok(m.ground.rgb[1]>m.ground.rgb[0]+10 && m.top.white<.04,"underground floor or vignette");
  }
}

const b=await openGame({freezeAtStart:true});
const failed=[];
try {
  await b.resize(960,544);
  for (const row of samples) {
    const [hero,node,id]=row;
    await b.go("?campaign="+hero+(node==null?"":"&node="+node));
    const m=await b.ev("("+inspect.toString()+")()");
    await b.shot("stage-"+hero+"-"+id);
    console.log(id,"extra="+m.info.extra,"player="+m.actor,"foreground="+m.front,"meshes="+m.bg+"/"+m.fg,
      "sky="+m.sky.rgb,"ground="+m.ground.rgb,"black="+m.screen.black.toFixed(3));
    try { check(m,row); }
    catch (e) {
      failed.push(id+" "+e.message);
      console.error(JSON.stringify(m));
    }
  }
  assert.deepEqual(b.errors,[]);
  assert.deepEqual(failed,[]);
  console.log("PASS",samples.length,"stages including five chapter openings at 960 × 544, tick 5");
} finally { await b.close(); }
