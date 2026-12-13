#!/usr/bin/env node
// Keep the expectations independent of the Web sign/atlas renderer. Each
// fixture is a distinct GWE MAPSTAGE. No user tab or save is touched.
import assert from "node:assert/strict";
import {openGame} from "./playtest_browser.mjs";

const b=await openGame({freezeAtStart:true});
const {ev,wait,go,resize,send,shot}=b;
const tick=n=>ev("__test.advance("+n+")");
const open=async (node,extra="")=>{
  await go("?campaign=gwen&"+(node===null?"resume=1":"node="+node)+extra);
  await tick(0);
  await wait('document.querySelector("#hud.has-signs.has-gauges canvas#battleHud")');
};
async function near(id,offset=0) {
  const a=await ev('__test.route().actions.find(m=>m.id==='+JSON.stringify(id)+')');
  assert.ok(a && Number.isFinite(a.height),"missing interaction "+id);
  await ev("__test.place("+(a.x+offset)+","+a.height+")");
}
async function tap(code) {
  for (const type of ["keyDown","keyUp"]) await send("Input.dispatchKeyEvent",{type,code,key:code});
}
// The 960 × 544 observations are authored against reference rectangles,
// independent of the zoom/door transforms, sprite indices, or label text.
function colors(data) {
  const n={white:0,red:0,orange:0,green:0,yellow:0,pink:0,blue:0,solid:0};
  for (let i=0;i<data.length;i+=4) {
    const r=data[i],g=data[i+1],b=data[i+2],a=data[i+3];
    if (a<140) continue;
    n.solid++;
    if (Math.min(r,g,b)>170) n.white++;
    if (r>170 && g<70 && b<80) n.red++;
    if (r>200 && g>100 && g<195 && b<80) n.orange++;
    if (g>150 && r<145 && b<145) n.green++;
    if (g>190 && r>190 && b<120) n.yellow++;
    if (r>180 && g<200 && b<195 && b>55 && r-g>40) n.pink++;
    if (b>150 && b-r>65) n.blue++;
  }
  return n;
}
const sample=(x,y,w,h)=>ev(`(${colors})(document.querySelector('#battleHud').getContext('2d')
    .getImageData(${x},${y},${w},${h}).data)`);
// Effects go behind the hero, so inspect the final composite as well. The
// reference crop lies below the EXIT lettering, away from the hero.
async function beam() {
  const clip={x:537,y:298,width:112,height:88,scale:1};
  const {data}=await send("Page.captureScreenshot",{format:"png",clip});
  return ev(`(async()=>{
    const im=new Image();
    im.src="data:image/png;base64,${data}";
    await im.decode();
    const ctx=new OffscreenCanvas(im.width,im.height).getContext("2d");
    ctx.drawImage(im,0,0);
    return (${colors})(ctx.getImageData(0,0,im.width,im.height).data);
  })()`);
}
async function stars(y,color,count) {
  const lit=[];
  for(let i=0;i<5;i++) {
    const cell=await sample(788+i*16,y,12,14);
    if (cell[color]>45) lit.push(i);
    else assert.ok(cell.green+cell.yellow+cell.pink<15,"unexpected star "+JSON.stringify(cell));
  }
  assert.deepEqual(lit,Array.from({length:count},(_,i)=>i),color+" stars");
}
async function labels(guide) {
  const result=await ev(`(()=>{
    const tag=[...document.querySelectorAll("#markers [data-sign]")].find(el=>!el.hidden);
    const task=document.querySelector("#objective");
    const shown=el=>el.getClientRects().length>0 && el.checkVisibility({opacityProperty:true,visibilityProperty:true})
                    && getComputedStyle(el).clipPath!=="inset(50%)";
    return {caption:tag?.textContent,task:task.textContent,door:tag && shown(tag),objective:shown(task)};
  })()`);
  assert.ok(result.caption && result.task,"empty screen-reader guidance");
  assert.equal(result.door,guide,"legacy door label");
  assert.equal(result.objective,guide,"legacy objective");
}
const pauseButton=()=>ev(`(()=>{
  const el=document.querySelector("#pause"),r=el.getBoundingClientRect(),c=getComputedStyle(el);
  const point={x:Math.floor(r.x+r.width/2),y:Math.floor(r.y+r.height/2)};
  return {point,visible:c.visibility==="visible" && Number(c.opacity)>0 && r.width>0,
    active:el.contains(document.elementFromPoint(point.x,point.y))};
})()`);
try {
  await resize(960,544);
  await open(9);
  await near("PORTAL00");
  await tick(30);
  await labels(false);
  const desktop=await pauseButton();
  assert.ok(!desktop.visible && !desktop.active,"desktop pause overlay");
  assert.ok((await sample(96,316,79,44)).white>300,"missing EXIT");
  assert.ok((await sample(48,314,44,47)).orange>180,"missing left arrow");
  await shot("portal-exit");
  await tap("Escape");
  await wait("__test.route().paused");
  await tap("Escape");
  await wait("!__test.route().paused");

  // Compare equal and higher player levels at the same door and flash phase.
  await open(9);
  await near("PORTAL01");
  await tick(30);
  assert.equal(await ev("__test.inventory().stats.level"),1);
  const text=()=>sample(806,284,42,37);
  const low=await text();
  assert.ok(low.red>170 && low.white<20,"equal level IN must flash red");
  assert.ok((await sample(863,277,52,46)).orange>180,"missing right arrow");
  assert.ok((await sample(849,212,18,25)).white>10,"missing level unit");
  assert.equal((await sample(835,212,13,25)).white,0,"unexpected level tens");
  await stars(192,"green",1);
  await shot("portal-level-red");
  // Stay inside the camera clamp. The door remains in view while crossing
  // the 300-unit proximity boundary, which isolates the visibility timer.
  await near("PORTAL01",-350);
  await tick(6);
  assert.ok((await text()).solid>200,"IN disappeared immediately");
  await tick(24);
  assert.equal((await text()).solid,0,"IN did not fade after 30 ticks");
  await ev(`{
    const k="odin.room.1.gwen",s=JSON.parse(localStorage.getItem(k));
    s.inventory.xp=30;
    localStorage.setItem(k,JSON.stringify(s));
  }`);
  await open(null);
  await near("PORTAL01");
  await tick(30);
  assert.equal(await ev("__test.inventory().stats.level"),2);
  const high=await text();
  assert.ok(high.white>170 && high.red<20,"higher level IN must stay white");
  await shot("portal-level-white");

  await open(0);
  await near("PORTAL02");
  await tick(30);
  await stars(245,"yellow",3);
  await shot("portal-mid");
  // Five stars have priority over the mid-boss swords (115 -> 133, Lv38).
  await open(115);
  await near("PORTAL01");
  await tick(30);
  await stars(222,"pink",5);
  assert.ok((await sample(807,120,41,64)).red>150,"missing heart sword");
  for (const x of [835,849]) assert.ok((await sample(x,243,13,22)).white>15,"missing level digit");
  await shot("portal-five");

  await open(9,"&guide=1");
  await near("PORTAL00");
  await tick(30);
  await labels(true);
  await shot("portal-guide");
  await open(84);
  await near("A4_1_3",100);
  await tick(30);
  const talk=await sample(299,60,130,90),box=await sample(133,60,140,90);
  assert.ok(talk.white>300 && talk.orange>200,"merchant TALK or arrow missing");
  assert.ok(box.white>450 && box.orange>200,"box CHECK or arrow missing");
  await shot("portal-talk");
  await open(84);
  await near("PORTAL02",-100);
  await tick(2);
  const before=await beam();
  await tick(78);
  const after=await beam();
  await shot("portal-warp");
  assert.ok(after.blue>before.blue+1400 && after.white<1500,
    "missing or overexposed warp "+JSON.stringify({before,after}));

  await resize(844,390,true);
  await open(9);
  await tick(30);
  const touch=await pauseButton();
  assert.ok(touch.active && touch.visible,"touch pause target covered or hidden");
  await shot("portal-touch");
  await send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[touch.point]});
  await send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
  await wait("__test.route().paused");
  await wait('getComputedStyle(document.querySelector("#battleHud")).visibility==="hidden"');
  await tap("Escape");
  await wait("!__test.route().paused");
  assert.deepEqual(b.errors,[]);
  console.log("PASS portals · EXIT, IN red/white, fade, 1/3/5 stars, Lv38, TALK/CHECK, blue warp, guide, Esc/touch", {before,after});
} finally {
  await b.close();
}
