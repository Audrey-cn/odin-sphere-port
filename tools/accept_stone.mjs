#!/usr/bin/env node
// Compare the same in-game poses in two render modes in an isolated context.
// __test.place targets the known overlap and a nearby clear spot, not traversal.
import assert from "node:assert/strict";
import {openGame} from "./playtest_browser.mjs";

const cases=[
  ["gwen",14, "Area54_a_33", [null,[50,-4.925],[125,-12],[290,-28],[600,-58]]],
  ["oswald",15, "Area03_03", [null,[12288,192],[12444,192]]],
  ["velvet",null, "Area51_a_10", [null]],
  ["velvet",1, "Area51_a_04_R", [null]],
  ["gwen",100, "Area08_05", [null,[5433,652]]],
];

async function inspect(point,stone) {
  if (point) __test.place(...point);
  const canvas=document.querySelector("canvas[data-engine]");
  const w=canvas.width,h=canvas.height;
  const ctx=document.createElement("canvas").getContext("2d",{willReadFrequently:true});
  ctx.canvas.width=w;
  ctx.canvas.height=h;
  function draw(n=0) {
    const state=__test.advance(n);
    ctx.drawImage(canvas,0,0);
    return [state,ctx.getImageData(0,0,w,h).data];
  }
  const [state,live]=draw(5);
  const {x,y,camX,camY,grounded}=state;
  const {calls,triangles,textures,geometries}=__test.renderInfo();
  const actor=__scene.getObjectByName("player"),mats=new Set();
  __scene.getObjectByName("scene").traverse(o=>{if(o.isMesh)mats.add(o.material);});
  if(!actor.visible || !grounded) throw Error("invalid actor sample");
  let back;
  try {
    actor.visible=false;
    [,back]=draw();
  } finally {
    actor.visible=true;
    draw();
  }
  let visible=0;
  for (let i=0;i<live.length;i+=4)
    if (Math.abs(live[i]-back[i])+Math.abs(live[i+1]-back[i+1])+Math.abs(live[i+2]-back[i+2])>24) ++visible;
  // These two stages use the standard 480-unit-high viewport at 960 × 544.
  // Compare all other pixels exactly, with a two-unit rasterisation margin.
  if (stone) {
    const zoom=Math.min(h/480,w/800);
    for(let u=0;u<w*h;u++){
      const dx=camX+(u%w+.5-w/2)/zoom-x;
      const dy=camY-(Math.floor(u/w)+.5-h/2)/zoom-y-90;
      if ((dx/112)**2+(dy/162)**2<1) live.fill(0,4*u,4*u+4);
    }
  }
  const digest=async a=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",a))].join(",");
  let sign=null;
  if (__test.route().scene==="Area54_a_33" && x<130) {
    // The exit overlaps the player here, but is on the independent HUD.
    ctx.clearRect(0,0,w,h);
    ctx.drawImage(document.getElementById("battleHud"),0,0,w,h);
    const pixels=ctx.getImageData(60,295,135,100).data;
    if (!pixels.some(v=>v)) throw Error("missing entrance sign");
    sign=await digest(pixels);
  }
  return {position:[x,y,camX,camY],cost:{calls,triangles,textures,geometries},
    mats:mats.size,visible,hash:await digest(live),sign};
}

const b=await openGame({freezeAtStart:true});
try {
  await b.resize(960,544);
  for (const [hero,node,scene,points] of cases) {
    const before=[];
    const stone=["Area54_a_33","Area03_03"].includes(scene);
    for (const control of [true,false]) {
      await b.go("?campaign="+hero+"&mode=explore"+(node==null?"":"&node="+node)+(control?"&occlusion=original":""));
      assert.equal(await b.ev("__test.route().scene"),scene);
      if (scene==="Area54_a_33") await b.wait('document.querySelector("#hud.has-signs #battleHud")');
      for (const [i,point] of points.entries()) {
        const data=await b.ev("("+inspect+")(..."+JSON.stringify([point,stone])+")");
        if (stone && i===1) await b.shot("stone-"+hero+(control?"-original":"-adapted"));
        if (control) {before.push(data);continue;}
        const a=before[i];
        console.log(scene,data.position[0],a.visible,"→",data.visible,data.cost,"materials",a.mats,"→",data.mats);
        assert.deepEqual(data.position,a.position,"different camera or player");
        assert.deepEqual(data.cost,a.cost,"extra draws or resources");
        assert.equal(data.hash,a.hash,"difference outside the player ellipse");
        assert.equal(data.sign,a.sign,"exit sign changed");
        assert.ok(data.visible>5000,"actor obstructed");
        if (!stone) assert.equal(data.mats,a.mats,"unrelated materials changed");
        if (stone && i===1) assert.ok(a.visible<2000 && data.visible>9000,"missed overlap");
      }
    }
  }
  assert.deepEqual(b.errors,[]);
} finally {await b.close();}
