#!/usr/bin/env node
// Isolated CDP viewport checks. Measure the composited scene at x=0, not just
// the layout box. The transparent backing can leak even if its canvas fits.
import assert from "node:assert/strict";
import {openGame} from "./playtest_browser.mjs";

const b=await openGame({freezeAtStart:true});
const {ev,send,go,wait,resize,shot}=b;
const tap=async (...codes)=>{
  for (const code of codes) for (const type of ["keyDown","keyUp"])
    await send("Input.dispatchKeyEvent",{code,key:code,type});
};
const settle=()=>ev("new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))");
const pause=async()=>{
  await tap("Escape");
  await wait('__test.route().paused && document.querySelector(".pause-stage.drawn") && !document.getElementById("overlay").hidden');
  await wait('document.querySelectorAll(".status-fields img").length===5 && [...document.querySelectorAll(".status-fields img")].every(i=>i.naturalWidth)');
  await settle();
};
async function checkEdge(w,h,options=false) {
  const layout=await ev(`(()=>{
    const rect=s=>document.querySelector(s).getBoundingClientRect();
    const row=rect("#list-0"),paper=rect(".pause-stage>canvas"),label=rect(".pause-label");
    return [paper.x,paper.y,paper.width,paper.height,row.x,row.width,
      row.y+row.height/2,document.elementFromPoint(1,row.y+row.height/2)?.id,
      label.x,label.width,label.bottom];
  })()`);
  const scale=Math.min(w/960,h/544),top=(h-544*scale)/2;
  const near=(a,b)=>assert(Math.abs(a-b)<.55,w+"x"+h+" expected "+b+" got "+a);
  const [x,y,width,height,left,rowWidth,rowY,hit,helpX,helpW,helpH]=layout;
  near(x,0);near(y,0);near(width,w);near(height,h);near(left,0);
  near(rowWidth,192*scale);near(rowY,top+(10+(448-20)/18)*544/448*scale);
  if (!options) {
    assert.equal(hit,"list-0");
    near(helpX,0);near(helpW,w);near(helpH,h);
  } else {
    // A rescaled copy of the previous background must not show through
    // transparent pixels immediately to the right of the STATUS border.
    const alpha=await ev(`(()=>{
      const c=document.querySelector("canvas.pause-still");
      return c.getContext("2d").getImageData(
        c.width*(.5+438*${scale/w}),c.height*(.5-172*${scale/h}),1,1).data[3];
    })()`);
    assert.equal(alpha,0,"stale status layer after resizing options");
  }
  const {data}=await send("Page.captureScreenshot",{format:"png",clip:{x:0,y:0,width:2,height:h,scale:1}});
  const scans=[0,1,...[10,71,129,187,245,303,362,420,480].map(y=>Math.round(top+y*scale)),h-2,h-1];
  const values=await ev(`(async()=>{
    const image=new Image();
    image.src="data:image/png;base64,${data}";
    await image.decode();
    const canvas=document.createElement("canvas");
    canvas.width=image.width;canvas.height=image.height;
    const ctx=canvas.getContext("2d");
    ctx.drawImage(image,0,0);
    return ${JSON.stringify(scans)}.map(y=>{
      const p=ctx.getImageData(0,y,2,1).data;
      return Math.max(p[0],p[1],p[2],p[4],p[5],p[6]);
    });
  })()`);
  assert(Math.max(...values)<=3,w+"x"+h+" visible background at left "+JSON.stringify(values));
  console.log("PASS",w+"x"+h,options?"OPTION":"pause","edge peak",Math.max(...values),"row x",left);
}

try {
  await resize(960,544);
  await go("?campaign=gwen&tutorial=1&reading=1&bgm=off");
  await ev("__test.advance(1)");
  for (const [w,h] of [[960,544],[1280,720],[1680,720],[1024,768],[640,360],[844,390]]) {
    await resize(w,h,w<=844);await pause();
    await checkEdge(w,h);
    await shot("pause-edges-after-"+w+"x"+h);
    await tap("Escape");
    await wait('!__test.route().paused && document.getElementById("overlay").hidden');
  }
  await pause();
  await tap("ArrowUp","ArrowUp","Enter");
  await wait('document.querySelector("#gameOptions")?.dataset.page==="menu"');
  for (const [w,h] of [[844,390],[1680,720],[960,544]]) {
    await resize(w,h,w===844);await settle();
    await checkEdge(w,h,true);
    const centre=await ev('(()=>{const r=document.querySelector("[data-setting=game]").getBoundingClientRect();return r.left+r.width/2})()');
    assert(Math.abs(centre-w/2)<1);
    await shot("pause-edges-options-"+w+"x"+h);
  }
  await tap("Escape");await wait('!document.querySelector("#gameOptions")');
  await checkEdge(960,544);
  await tap("Escape");await wait("!__test.route().paused");
  await resize(1680,720);
  await go("?campaign=gwen&mode=explore&bgm=off");
  await ev("__test.advance(1)");await pause();
  await tap("Enter");await wait('document.querySelector("#skills")');
  assert(await ev('(()=>{const r=document.querySelector(".pause-stage canvas").getBoundingClientRect();return Math.abs(r.x+r.width/2-840)<1&&Math.abs(r.width/r.height-16/9)<.001})()'));
  await tap("Escape");await wait('!document.querySelector("#skills")');
  await settle();await checkEdge(1680,720);
  await tap("Escape");await wait("!__test.route().paused");
  assert.deepEqual(b.errors,[]);
} finally {await b.close();}
