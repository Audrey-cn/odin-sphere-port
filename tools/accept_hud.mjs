#!/usr/bin/env node
// Isolated, deterministic HUD regressions. Inspect rendered pixels, not a
// second copy of the renderer or the old hidden DOM heart counter.
import assert from "node:assert/strict";
import {openGame} from "./playtest_browser.mjs";

const b = await openGame({freezeAtStart:true});
const {go,wait,resize,ev,send,shot} = b;
const tick = n=>ev("__test.advance("+n+")");
const open = async query=>{
  await go(query);
  await tick(0);
  await wait('document.querySelector("#hud.has-gauges canvas#battleHud")');
};
async function sample(x,y,w,h) {
  return ev(`(()=>{
    const c=document.querySelector("#battleHud");
    const a=c.getContext("2d").getImageData(${x},${y},${w},${h}).data;
    let solid=0,bright=0,hash=0;
    for(let i=0;i<a.length;i+=4){
      if(a[i+3]>32)solid++;
      if(a[i]>190 && a[i+1]>80 && a[i+3]>120)bright++;
      for(let j=i;j<i+4;j++)hash=(Math.imul(hash,31)+a[j])|0;
    }
    return {solid,bright,hash};
  })()`);
}
// Record one actual canvas draw, including its anchor, in the frozen tab.
// Restore drawImage even on a failed render. The scene camera may move
// independently of the player at a room edge.
async function checkIcon(hero,action) {
  const {motion,state,draws}=await ev(`(()=>{
    const ctx=document.querySelector("#battleHud").getContext("2d"), draws=[];
    const draw=ctx.drawImage;
    ctx.drawImage=function(img,u,v,...args) {
      const m=this.getTransform();
      if (img.src.endsWith("/hud/atlas.webp") || img.src.includes("/hud/atlas.webp?")) draws.push([u,v,m.e,m.f]);
      return draw.call(this,img,u,v,...args);
    };
    try { return {state:__test.advance(0), motion:__test.motion(), draws}; }
    finally { delete ctx.drawImage; }
  })()`);
  assert.equal(motion.name,action);
  const icon=await ev(`(async()=>{
    const data=await (await fetch("../data/web/hud/manifest.json")).json();
    const clip=data.motions["${hero}"]["${motion.object}"];
    let frame=${motion.frame};
    while (frame>=clip.frames && clip.loop>=0 && clip.loop<clip.frames) frame-=clip.frames-clip.loop;
    const id=clip.keys.filter(([start])=>start<=frame).at(-1)[1];
    return data.sprites[id];
  })()`);
  const row=draws.find(([u,v])=>u===icon[0] && v===icon[1]);
  assert.ok(row,hero+" radar icon stuck at "+motion.object+" f"+motion.frame);
  assert.ok(Math.abs(row[2]-(621.6+(state.x-state.camX)*.114))<.05,"icon horizontal projection");
  assert.ok(Math.abs(row[3]-(54+(state.camY+30-state.y)*.095)*544/448)<.05,"icon vertical projection");
  assert.ok((await sample(Math.round(row[2])-13,Math.round(row[3])-27,26,32)).bright>32,"rendered hero icon");
}
const key = (code,down)=>send("Input.dispatchKeyEvent",{type:down?"keyDown":"keyUp",code,key:code});
try {
  await resize(960,544);
  await open("?practice=1&scene=none");
  await ev("__test.reset();__test.place(-235)");
  const first = await tick(0);
  assert.equal(first.hp,3);
  const full = await sample(80,59,144,2), digits = await sample(137,65,36,16);
  assert.ok(full.bright>180 && digits.bright>30,"HP bar or FMBS digits not drawn");
  assert.ok((await sample(506,408,74,18)).bright>40,"enemy foot gauge missing");
  const hurt = await tick(94);
  assert.equal(hurt.hp,2);
  const partial = await sample(80,59,144,2);
  assert.ok(Math.abs(partial.bright/full.bright-2/3)<.09,"damage did not shorten bar by a third");
  assert.notEqual((await sample(137,65,36,16)).hash,digits.hash,"HP digits stuck");
  assert.ok((await sample(445,410,60,18)).bright>30,"hurt character lacks foot gauge");
  await shot("hud-hurt");
  await ev("__test.reset()");
  await tick(0);
  // Chromium can switch to software raster after repeated getImageData.
  // Channel rounding may differ, but the filled span must recover.
  assert.equal((await sample(80,59,144,2)).bright,full.bright,"reset HP");

  // The tutorial has its own ORB. At the left wall the player belongs on
  // the left of the camera frame, while the door is well to its right.
  await open("?campaign=gwen&tutorial=1&reading=1");
  await wait(`(()=>{
    const c=document.querySelector("#battleHud").getContext("2d");
    return c.getImageData(760,90,150,150).data.some((v,i)=>i%4===3 && v>100);
  })()`);
  await tick(2);
  await checkIcon("gwen","IDLE");
  assert.ok((await sample(34,28,42,49)).solid>1100,"level crest");
  assert.ok((await sample(48,82,30,25)).solid>410,"PP crystal");
  assert.ok((await sample(109,65,84,16)).bright>125,"HP digits");
  assert.ok((await sample(883,42,42,23)).solid>280,"PXP");
  assert.ok((await sample(570,38,6,54)).solid>35,"radar frame");
  assert.ok((await sample(781,53,21,32)).bright>120,"gold door");
  // v2.2: the clipped map occupies the top-right corner now (its native slot
  // begins at the plane top), so the room glyphs are no longer at y≈412.
  assert.ok((await sample(760,90,150,150)).solid>1500,"minimap room outlines not painted");
  await shot("hud-first-ready");
  await key("ArrowRight",true);
  await tick(225);
  await checkIcon("gwen","WALK");
  await key("ArrowRight",false);
  await tick(25);
  await checkIcon("gwen","IDLE");
  assert.ok((await sample(781,53,21,32)).bright<30,"door did not scroll");
  await shot("hud-first-right");

  const weapons = new Set();
  for (const hero of ["gwen","cornelius","mercedes","oswald","velvet"]) {
    await open("?campaign="+hero);
    await tick(1);
    const weapon = await sample(38,70,124,38);
    assert.ok((await sample(880,33,68,37)).solid>280,"phozon counter missing");
    assert.ok(weapon.solid>500,hero+" weapon missing");
    weapons.add(weapon.hash);
    const before = await sample(432,16,356,78);
    assert.ok(before.solid>150,hero+" radar empty");
    if (hero==="gwen") {
      await wait('performance.getEntriesByType("resource").some(r=>r.name.includes("/hud/radar/") && r.responseEnd>0)');
      await key("ArrowRight",true);
      await tick(120);
      await key("ArrowRight",false);
      assert.notEqual((await sample(432,16,356,78)).hash,before.hash,"radar frozen");
    }
    await shot("hud-"+hero);
  }
  assert.equal(weapons.size,5,"duplicate weapon art");
  await open("?campaign=gwen&node=3");
  await tick(1);
  await wait('__test.advance(0,false).enemies.some(e=>e.kind==="boss_belial")');
  await tick(1);
  assert.ok((await sample(200,468,560,5)).bright>1700,"boss HP missing");
  await shot("hud-boss");

  await resize(844,390,true);
  await open("?campaign=gwen");
  await tick(1);
  assert.ok((await sample(14,8,160,84)).bright>200,"landscape HP missing");
  // v2.2: the top-right minimap must own that corner. The old debug #pause
  // block is gone, the two 物/術 cameos moved to the bottom edge, and the map
  // is clamped fully on screen — assert placement and zero overlap with any
  // touch control instead of the old ring-anchor geometry.
  const mapCheck = await ev(`JSON.stringify((()=>{
    const m=document.querySelector("#minimapButton");
    const r=m.getBoundingClientRect();
    const touch=[...document.querySelectorAll("#touch .tbtn")].filter(b=>b.getClientRects().length)
      .map(b=>b.getBoundingClientRect());
    const hits=[...document.querySelectorAll("#hud .hud-tap,#pauseClasp")]
      .filter(b=>b.getClientRects().length).map(b=>b.getBoundingClientRect());
    const overlaps=(a,c)=>!(a.right<=c.left||a.left>=c.right||a.bottom<=c.top||a.top>=c.bottom);
    return {box:[Math.round(r.x),Math.round(r.y),Math.round(r.width),Math.round(r.height)],
      visible:!m.hidden && r.width>40 && r.height>40,
      inView:r.left>=0 && r.top>=0 && r.right<=innerWidth+1 && r.bottom<=innerHeight+1,
      pauseHidden:getComputedStyle(document.querySelector("#pause")).display==="none",
      touchOverlap:touch.filter(t=>overlaps(r,t)).length,
      hudOverlap:hits.filter(t=>overlaps(r,t)).length};
  })())`);
  const mapState = JSON.parse(mapCheck);
  assert.ok(mapState.visible && mapState.inView, "minimap not fully on screen: " + mapCheck);
  assert.ok(mapState.pauseHidden, "legacy #pause block is still visible");
  assert.equal(mapState.touchOverlap, 0, "touch controls cover the minimap: " + mapCheck);
  assert.equal(mapState.hudOverlap, 0, "HUD taps cover the minimap: " + mapCheck);
  const point = await ev(`(()=>{
    const p=document.querySelector("#pauseClasp"),r=p.getBoundingClientRect();
    const x=Math.floor(r.x+r.width/2),y=Math.floor(r.y+r.height/2);
    return p.contains(document.elementFromPoint(x,y)) ? {x,y}:null;
  })()`);
  assert.ok(point,"LV settings clasp blocked by HUD");
  await shot("hud-landscape");
  await send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[point]});
  await send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
  await wait("__test.route().paused");
  assert.equal(await ev('getComputedStyle(document.querySelector("#battleHud")).visibility'),"hidden");
  await key("Escape",true);
  await key("Escape",false);
  await wait("!__test.route().paused");
  assert.equal(await ev('getComputedStyle(document.querySelector("#battleHud")).visibility'),"visible");
  // v1.5: portrait is a dismissible hint, not a wall. The HUD keeps running.
  await resize(390,844,true);
  await wait("document.body.classList.contains('rotate')");
  assert.notEqual(await ev('getComputedStyle(document.getElementById("rotation")).display'),"none");
  assert.deepEqual(b.errors,[]);
  console.log("PASS HUD · HP 3→2→3, digits, foot gauges, tutorial radar, door, adjacent rooms, five weapons, boss, touch map, pause, portrait");
} finally { await b.close(); }
