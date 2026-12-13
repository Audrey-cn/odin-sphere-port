#!/usr/bin/env node
// Isolated cold start, measured on the canvas rendered by the real menu.
import assert from "node:assert/strict";
import {openGame} from "./playtest_browser.mjs";

function sample(frames) {
  const w=640,h=360;
  const stage=document.querySelector(".game-stage");
  const surface=stage.querySelector("canvas");
  const canvas=document.createElement("canvas");
  canvas.width=w;
  canvas.height=h;
  const ctx=canvas.getContext("2d");
  __test.advance(frames);
  ctx.drawImage(surface,0,0,w,h);
  const data=ctx.getImageData(0,0,w,h).data;
  let red=0,blue=0,white=0,black=0,wood=0,bar=0,hash=0,prompt=0,sky=0,reelHint=0;
  for (let i=0;i<w*h;i++) {
    const r=data[4*i],g=data[4*i+1],b=data[4*i+2];
    hash=(Math.imul(hash,31)^(r*65536+g*256+b))|0;
    if (r>180 && g<55 && b<60) red++;
    if (b>120 && g<120 && r<60) blue++;
    if (i<55*w && b>g+20 && b>r+20 && g<96) sky++;
    if (r>70 && r>g+20 && g>b+15) wood++;
    if (Math.min(r,g,b)>210) white++;
    if (i>=289*w && i<303*w && i%w>=214 && i%w<426 && Math.min(r,g,b)>180) prompt++;
    if (i>=328*w && i<346*w && i%w>=452 && i%w<628 && Math.min(r,g,b)>175) reelHint++;
    if (Math.max(r,g,b)<8) {
      black++;
      const x=i%w,y=Math.floor(i/w);
      if (x>=220 && x<460 && y>=190 && y<280) bar++;
    }
  }
  return {...stage.dataset,red,blue,white,black,wood,bar,hash,prompt,sky,reelHint};
}

const b=await openGame({freezeAtStart:true});
const {go,send,wait,resize,ev,shot}=b;
const page=name=>wait(`document.querySelector('.game-stage')?.dataset.page==='${name}'`);
const key=async code=>{
  for (const type of ["keyDown","keyUp"]) await send("Input.dispatchKeyEvent",{type,code,key:code});
};
const touch=async()=>{
  const point=await ev(`(()=>{const rect=document.getElementById("skipBoot").getBoundingClientRect();
    return {x:rect.left+rect.width/2,y:rect.top+rect.height/2};})()`);
  await send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[point]});
  await send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
};
try {
  await resize(960,544);
  await go("");
  await page("boot");
  const clip=async n=>ev(`(__test.advance(${n}),document.querySelector(".game-stage").dataset.clip)`);
  assert.equal(await clip(45),"CommonMsg1");
  if (process.env.ODIN_OUTPUT) await shot("boot-check");
  assert.equal(await clip(52),"CommonMsg3");
  await key("Enter");
  assert.equal(await clip(63),"CommonMsg3");
  assert.equal(await ev("localStorage.getItem('odin.boot.1')"),null);
  if (process.env.ODIN_OUTPUT) await shot("boot-missing");
  await key("Enter");
  assert.equal(await clip(18+40),"CommonMsg2");
  assert.equal(await ev("localStorage.getItem('odin.boot.1')"),"1");
  assert.equal(await ev("localStorage.getItem('odin.room.1.gwen')"),null);
  await wait("__test.audio().musicRole==='boot' && !__test.audio().musicId");
  if (process.env.ODIN_OUTPUT) await shot("boot-creating");
  assert.equal(await clip(57),"RE_LOGO");
  assert.equal(await ev("document.querySelector('.game-stage').dataset.bootFrame"),"0");
  let previous=0;
  const hashes=new Set();
  const still=async(frame,name,expect)=>{
    const info=await ev(`(${sample})(${frame-previous})`);
    previous=frame;
    const clip=frame<202?"RE_LOGO":frame<923?"RE_TITLE":"RE_TITLE_2";
    assert.equal(info.clip,clip,name);
    assert.equal(+info.bootFrame,frame,name);
    assert.ok(expect(info),name+" "+JSON.stringify(info));
    hashes.add(info.hash);
    if (process.env.ODIN_OUTPUT) await shot("boot-"+name);
  };
  await still(89,"vanillaware",v=>v.black>140000 && v.black<210000 && v.white>800);
  assert.equal(await ev("__test.audio().musicRole"),"boot");
  await still(262,"book",v=>v.wood>50000);
  await wait("__test.audio().musicId==='BGM40'");
  await still(452,"atlus",v=>v.red>2000 && v.blue>12000);
  await still(522,"page",v=>v.wood>50000 && v.blue<3000);
  await still(612,"criware",v=>v.white>13000 && v.blue>1500);
  await still(787,"basiscape",v=>v.white>16000 && v.blue<300);
  await wait("__test.audio().loaded");
  await ev("__test.advance(970-"+previous+")");previous=970;
  assert(!await ev("__test.sfx().ON_MEMORY_0732"));
  await ev("__test.advance(1)");previous++;
  assert.equal(await ev("__test.sfx().ON_MEMORY_0732"),1);
  await still(1060,"heart",v=>v.blue>9000 && v.black<5000);
  await still(1245,"wings",v=>v.blue>18000);
  await still(1400,"ribbon",v=>v.bar<400);
  await still(1520,"crown",v=>v.bar<400);
  await still(1862,"prompt",v=>v.white>1500 && v.wood>12000 && v.sky>16000);
  assert.equal(await ev("__test.sfx().ON_MEMORY_0732"),1);
  assert.equal(hashes.size,11,"animation repeated a frozen frame");
  const pulse=[],wordmark=[];
  for (const n of [1,15,15,10,10,10,10,30]) {
    const v=await ev(`(${sample})(${n})`);
    assert.equal(v.page,"title");
    assert.ok(v.sky>16000,"sky must survive handoff "+JSON.stringify(v));
    wordmark.push(v.white);
    pulse.push(v.prompt);
  }
  assert.ok(wordmark[0]>3000 && wordmark[0]>wordmark[1] && wordmark[1]>wordmark[2] &&
    wordmark.at(-1)<400,"title must shrink and fade while the sky and prompt remain "+wordmark);
  if (process.env.ODIN_OUTPUT) await shot("boot-sky");
  assert.ok(pulse[0]>pulse[1] && pulse[1]===pulse[2] && pulse[2]===pulse[3] &&
    pulse[3]<pulse[4] && pulse[4]<pulse[5] && pulse[5]<pulse[6] && pulse[6]>500 &&
    Math.abs(pulse[0]-pulse[7])<12,"press prompt pulse after handoff "+pulse);
  assert.ok(await ev("!!document.getElementById('pressStart') && !document.getElementById('skipBoot')"));
  await ev("__test.advance(1)");
  await key("Enter");await page("menu");
  assert.equal(await ev("__test.sfx().TITLE_0701"),1);
  assert.equal(await ev("__test.audio().musicId"),"BGM40");
  const fade=n=>ev(`(__test.advance(${n}), document.querySelector(".game-stage canvas").style.opacity)`);
  assert.equal(await fade(15),"0.5");
  assert.equal(await fade(15),"0");
  const first=await ev(`(${sample})(10)`);
  assert.equal(await fade(5),"0.5");
  const partial=await ev(`(${sample})(5)`);
  const menu=await ev(`(${sample})(10)`);
  assert.equal(await fade(0),"");
  const full=await ev(`(${sample})(6)`);
  assert.ok(first.white<80 && first.blue>partial.blue && partial.blue>menu.blue &&
    menu.white>1200 && menu.white<full.white && full.white>3500 && full.wood>12000 && full.sky>16000,
    "menu logo should fade over the sky "+JSON.stringify({first,partial,menu,full}));
  if (process.env.ODIN_OUTPUT) await shot("boot-main-menu");
  console.log("PASS first save, 48-track startup, 11 rendered samples, live title at 1863 frames");
  await key("Enter");await page("menu-end");
  assert.equal(await ev("__test.sfx().confirm"),1);
  const middle=await ev(`(${sample})(43)`);
  assert.ok(middle.white<60 && middle.wood>3500 && middle.wood<full.wood*.6);
  if (process.env.ODIN_OUTPUT) await shot("boot-new-game");
  await key("Enter");await key("Escape");
  const black=await ev(`(${sample})(16)`);
  assert.equal(black.page,"menu-end");
  assert.equal(black.black,640*360);
  // Only Attic captures this RNG. The roaming cat must stay clear of the book.
  await ev("window.restoreRandom=Math.random;Math.random=()=>.99");
  await ev("__test.advance(1)");await page("attic");
  await ev("Math.random=window.restoreRandom;delete window.restoreRandom");
  assert.equal(await ev("__test.sfx().confirm"),1);
  await wait("__test.audio().musicId==='BGM03'");
  await ev("__test.advance(300)");
  assert.equal(await ev("document.querySelector('.game-stage').dataset.x"),"85");
  await send("Input.dispatchKeyEvent",{type:"keyDown",code:"ArrowRight",key:"ArrowRight"});
  await ev("__test.advance(135)");
  await send("Input.dispatchKeyEvent",{type:"keyUp",code:"ArrowRight",key:"ArrowRight"});
  await ev("__test.advance(12)");await key("ArrowDown");await ev("__test.advance(95)");
  await page("carry");
  await key("ArrowUp");await ev("__test.advance(335)");await page("ask");
  assert.match(await ev('document.querySelector(".question").textContent'),/女武神/);
  if (process.env.ODIN_OUTPUT) await shot("boot-first-book");
  await key("Enter");
  await wait('document.querySelector("#drama-card")?.dataset.kind==="drama_a"');await key("Enter");
  await wait("document.querySelector('#theatre')?.dataset.id==='A0_2_3' && __test.audio().playing");
  console.log("PASS NEW GAME fade and confirm, first book on foot through A0_2_3");

  await go("");
  await ev("__test.freeze(false)");
  await wait("+document.querySelector('.game-stage').dataset.bootFrame>4");
  await key("Escape");await page("title");
  await wait("__test.audio().musicId==='BGM63'");
  await key("Enter");await page("menu");
  console.log("PASS real clock, save recognized and explicit Esc shortcut");
  await go("");
  await ev("__test.advance(97+923)");
  await key("Enter");await page("boot");
  await ev("__test.advance(1)");
  await key("Enter");await page("menu");
  assert.ok(Math.abs(Number(await fade(20))-1/3)<.00001);
  await key("Enter");await page("menu-end");await ev("__test.advance(60)");await page("attic");
  assert.equal(await fade(0),"");
  console.log("PASS input active before press prompt, second confirmation interrupts fade");
  await go("");
  await ev("__test.advance(97+1760)");
  await key("Enter");await page("menu");
  await clip(66);
  await key("ArrowDown");await key("Enter");
  const loadEnd=await ev(`(${sample})(59)`);
  assert.equal(loadEnd.page,"menu-end");
  assert.ok(loadEnd.black<640*360*.5 && loadEnd.wood>3500 && loadEnd.white===0,
    "LOAD ends at half black "+JSON.stringify(loadEnd));
  await clip(1);await page("load");
  assert.equal(await ev("__test.sfx().confirm"),1);
  await key("Escape");await page("menu");
  await key("ArrowDown");await key("Enter");
  assert.equal((await ev(`(${sample})(59)`)).black,640*360);
  await clip(1);await page("classic");
  assert.equal(await ev("__test.sfx().confirm"),2);
  console.log("PASS single prompt key, LOAD partial shade, CLASSIC full shade");

  await resize(844,390,true);
  await go("");
  await ev("__test.advance(97+89)");
  await resize(390,844,true);
  await wait("document.body.classList.contains('rotate')");
  await ev("__test.advance(50)");
  assert.equal(await ev("document.querySelector('.game-stage').dataset.bootFrame"),"89");
  await resize(844,390,true);
  await wait("!document.body.classList.contains('rotate')");
  await touch();await clip(10);await touch();
  assert.equal(await clip(18),"RE_LOGO");
  assert.equal(await ev("document.querySelector('.game-stage').dataset.bootFrame"),"201");
  assert.equal(await clip(1),"RE_TITLE");
  assert.equal(await clip(1),"RE_TITLE");
  assert.equal(await ev("document.querySelector('.game-stage').dataset.bootFrame"),"203");
  await touch();assert.equal(await clip(0),"RE_TITLE_2");
  await wait("__test.audio().musicId==='BGM63'");
  await touch();await page("boot");
  await clip(1);await touch();await page("menu");
  console.log("PASS portrait pause, 4x logo only, publisher skip and touch confirm");
  await go("?menu=0&boot=0");
  await page("title");
  assert.equal(await ev("performance.getEntriesByType('resource').some(r=>r.name.includes('/boot/logo/'))"),false);
  assert.deepEqual(b.errors,[]);
  console.log("PASS direct title without boot assets, no runtime exceptions");
  await key("ShiftLeft");
  const movie=()=>ev("document.querySelector('.game-stage').dataset.reel");
  assert.equal(await ev("__test.advance(2233).state"),"title");
  assert.equal(await fade(1),"1");
  assert.equal(await fade(30),"0.5");
  assert.equal(await ev("__test.advance(29).state"),"title");
  await ev("__test.advance(1)");
  await page("reel");
  assert.equal(await movie(),"OP_0_0");
  await wait("__test.audio().musicId==='BGM38' && __test.audio().musicPlaying");
  assert.ok((await ev(`(${sample})(1444)`)).reelHint>120,"missing bottom-right OP prompt");
  await shot("opening-reel");
  assert.equal(await ev("document.querySelector('.game-stage').dataset.reelFrame"),"1444");
  await ev("__test.advance(4946)");
  await page("title");
  for (const [hero,cue,frames] of [["A",168,4560],["B",400,6720],["C",168,5497],["D",400,7380],["E",284,6612]]) {
    await ev("__test.advance(2294)");
    await page("reel");
    assert.equal(await movie(),hero+"0_0_0");
    await wait(`__test.audio().eventMix && __test.audio().voiceId==="${hero}0_0_0_0" && !__test.audio().musicPlaying`);
    const sampleCue=await ev(`(${sample})(${cue})`);
    assert.ok(sampleCue.black<640*360*.95,"empty reel "+hero);
    assert.ok(sampleCue.reelHint>120,"missing bottom-right prompt "+hero+" "+sampleCue.reelHint);
    assert.match(await ev("document.querySelector('.reel-captions').getAttribute('aria-label')"),/[\u4e00-\u9fa5]/);
    if (process.env.ODIN_OUTPUT) await shot("opening-reel-"+hero);
    await ev(`__test.advance(${frames-cue})`);
    await page("title");
    assert(await ev("!__test.audio().drama && !__test.audio().voiceId && !document.querySelector('.reel-captions')"));
  }
  await ev("__test.advance(2294)");
  await page("reel");
  assert.equal(await movie(),"OP_0_0");
  await key("Enter");await page("title");
  assert.equal(await ev("document.querySelector('.game-stage canvas').style.opacity"),"");
  const count=await ev("__test.sfx().ON_MEMORY_0732||0");
  const heart=await ev(`(${sample})(137)`);
  assert.ok(heart.blue>9000 && heart.black<5000,"reel -> heart "+JSON.stringify(heart));
  assert.equal(await ev("__test.sfx().ON_MEMORY_0732"),count+1);
  await key("Enter");await page("menu");
  await ev("__test.advance(779)");
  await page("menu");
  await key("ArrowDown");
  assert.equal(await ev("__test.advance(719).state"),"menu");
  await ev("__test.advance(61)");
  await page("reel");
  assert.equal(await movie(),"A0_0_0");
  await wait("__test.audio().eventMix");
  await send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x:440,y:204}]});
  await send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
  await page("title");
  assert(await ev("!__test.audio().drama && !__test.audio().voiceId && !document.querySelector('.reel-captions')"));
  await ev("__test.advance(1)");
  await key("Enter");await page("menu");
  assert.equal(await fade(810),"0.5");
  await key("ArrowDown");
  assert.equal(await fade(65),"","selection cancelled a pending reel");
  await page("menu");
  assert.deepEqual(b.errors,[]);
  console.log("PASS 60-frame fade, six title reels, voiced captions, rotation, interruption and cleanup");
  // Simulate unavailable writes in this disposable context only. The
  // game must not report a successful creation or leave a disabled prompt.
  await ev("localStorage.removeItem('odin.boot.1')");
  await go("");
  assert.equal(await clip(97+49),"CommonMsg3");
  await ev(`{
    const set=Storage.prototype.setItem;
    Storage.prototype.setItem=function(k,v){
      if (k==="odin.boot.1") throw new DOMException("test","QuotaExceededError");
      return set.call(this,k,v);
    };
  }`);
  await touch();
  assert.equal(await clip(18+49),"CommonMsg13");
  assert.equal(await ev("localStorage.getItem('odin.boot.1')"),null);
  await touch();
  assert.equal(await clip(18),"RE_LOGO");
  assert.deepEqual(b.errors,[]);
  console.log("PASS first-save write refusal, touch acknowledgement and safe continuation");
} finally {
  await b.close();
}
