#!/usr/bin/env node
// Local FMBS fixture. accept_tutorial.mjs covers entering/exiting from the book.
import assert from "node:assert/strict";
import {openGame} from "./playtest_browser.mjs";

const b=await openGame({freezeAtStart:true});
const {ev,resize,go,shot,send}=b;
const read=()=>ev(`(()=>{
  const root=document.querySelector("#difficulty");
  return {phase:root?.dataset.phase,art:root?.dataset.art,
    current:root?.querySelector("[aria-current=true]")?.textContent,
    sound:probe.sound,result:probe.result};
})()`);
async function open(initial,version="") {
  await ev(`(async()=>{
    const {difficultyPanel}=await import("./js/difficulty.js");
    const sound=[],result=[];
    const panel=difficultyPanel({initial:${JSON.stringify(initial)},version:${JSON.stringify(version)},
      sound:k=>sound.push(k),done:v=>result.push(v)});
    window.probe={sound,result,panel};
    await panel.ready;
  })()`);
}
async function tap(code) {
  for(const type of ["keyDown","keyUp"]) await send("Input.dispatchKeyEvent",{type,code,key:code});
}
const step=n=>ev("probe.panel.frame("+n+")");
const colors=()=>ev(`(()=>{
  // WebGL's drawing buffer need only survive the frame in which it was drawn.
  probe.panel.frame(0);
  const board=document.querySelector("#difficulty canvas");
  const c=document.createElement("canvas");
  c.width=960;c.height=544;
  const ctx=c.getContext("2d");
  ctx.drawImage(board,0,0,c.width,c.height);
  return [207,293,377].map(y=>{
    const p=ctx.getImageData(410,y-23,140,46).data;
    const sums=[0,0,0];
    for(let i=0;i<p.length;i+=4) for(let j=0;j<3;j++) sums[j]+=p[i+j];
    return sums.map(v=>Math.round(v/(140*46)));
  });
})()`);
const image=()=>ev(`(()=>{
  const [board,text]=document.querySelectorAll("#difficulty canvas");
  const c=document.createElement("canvas");
  c.width=960;c.height=544;
  const ctx=c.getContext("2d");
  ctx.drawImage(text,0,0,960,544);
  const pixels=(x,y,w,h)=>ctx.getImageData(x,y,w,h).data.filter((v,i)=>i%4===3 && v>128).length;
  return [board.width,pixels(0,5,960,130),pixels(0,480,960,64)];
})()`);
try {
  await resize(960,544);
  await go("?campaign=gwen&tutorial=1&cinema=1&reading=1");
  await ev(`window.addEventListener("keydown",e=>{
    e.stopImmediatePropagation();e.preventDefault();probe.panel.key(e.code);
  },true)`);
  await open("SWEET");
  assert.deepEqual(await read(),{phase:"enter",art:"ready",current:"SWEET",sound:[],result:[]});
  await step(29);await tap("Enter");await tap("ArrowDown");
  assert.deepEqual((await read()).sound,[]);
  await step(1);
  assert.equal((await read()).phase,"select");
  assert.equal(await ev('document.querySelectorAll("#difficulty button").length'),3);
  const [width,header,help]=await image();
  assert(width===1600 && header>450 && help>450,JSON.stringify({width,header,help}));
  const [green,blue,orange]=await colors();
  assert(green[1]>green[0]+35 && blue[2]>blue[0]+25 && orange[0]>orange[1]+25);
  await shot("difficulty-sweet");
  await step(30);
  const [dark,stillBlue,stillOrange]=await colors();
  assert(dark[1]+30<green[1]);
  assert.deepEqual([stillBlue,stillOrange],[blue,orange]);
  await tap("ArrowUp");assert.equal((await read()).current,"EXPERT");
  await step(30);await shot("difficulty-expert");
  await tap("ArrowDown");await tap("ArrowDown");await step(15);
  assert.equal((await read()).current,"NORMAL");
  await shot("difficulty-normal");
  await tap("Enter");await tap("ArrowDown");await tap("Enter");
  const flash=await colors();
  await step(2);
  assert.notDeepEqual((await colors())[1],flash[1]);
  await step(9);
  assert.equal((await read()).phase,"confirm");
  await step(1);assert.equal((await read()).phase,"fade");
  await step(30);await shot("difficulty-fade");
  await step(29);assert.deepEqual((await read()).result,[]);
  await step(1);await step(20);
  assert.deepEqual(await read(),{sound:["select","select","select","confirm"],result:["NORMAL"]});

  await resize(1680,720);
  await open("NORMAL");await step(30);
  const expert=await ev(`(()=>{
    const r=document.querySelector("#difficulty button:last-child").getBoundingClientRect();
    return {x:r.x+r.width/2,y:r.y+r.height/2,width:r.width};
  })()`);
  assert(Math.abs(expert.x-842)<2 && Math.abs(expert.width-405)<1);
  await send("Input.dispatchMouseEvent",{type:"mouseMoved",x:expert.x,y:expert.y});
  assert.equal((await read()).current,"EXPERT");
  await shot("difficulty-wide");
  for (const type of ["mousePressed","mouseReleased"])
    await send("Input.dispatchMouseEvent",{type,x:expert.x,y:expert.y,button:"left",clickCount:1});
  await step(72);
  assert.deepEqual(await read(),{sound:["select","confirm"],result:["EXPERT"]});

  await resize(844,390,true);
  await open("EXPERT");await step(30);
  assert.equal((await read()).current,"EXPERT");
  assert(await ev(`["hud","touch","actions"].every(id=>getComputedStyle(document.getElementById(id)).visibility==="hidden")`));
  await shot("difficulty-touch");
  const point=await ev(`(()=>{
    const r=document.querySelector("#difficulty button").getBoundingClientRect();
    return {x:r.x+r.width/2,y:r.y+r.height/2};
  })()`);
  assert(Math.abs(point.x-423)<2 && Math.abs(point.y-148)<2);
  await resize(390,844,true);
  await b.wait('document.body.classList.contains("rotate")');
  await tap("Enter");await step(72);
  assert.equal((await read()).phase,"select");
  await resize(844,390,true);
  await b.wait('!document.body.classList.contains("rotate")');
  await send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[point]});
  await send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
  await b.wait('document.querySelector("#difficulty")?.dataset.phase==="confirm"');
  await step(72);
  assert.deepEqual(await read(),{sound:["select","confirm"],result:["SWEET"]});
  await open("NORMAL",".absent");
  assert.equal((await read()).art,"missing");
  await step(30);await tap("ArrowDown");await tap("KeyJ");await step(72);
  assert.deepEqual(await read(),{sound:["select","confirm"],result:["EXPERT"]});
  assert.deepEqual(b.errors,[]);
  console.log("PASS difficulty FMBS pixels, header and help, 30/12/60, wrap, wide mouse, rotate, touch and missing art");
} finally {await b.close();}
