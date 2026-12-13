#!/usr/bin/env node
// Isolated cold start. Gamepad and touch are emulated on the desktop.
import assert from "node:assert/strict";
import {setTimeout as delay} from "node:timers/promises";
import {openGame} from "./playtest_browser.mjs";

const browser=await openGame({freezeAtStart:true});
const {go,ev,wait,send,resize,shot}=browser;
const phase=name=>wait(`document.querySelector(".game-stage")?.dataset.page==="${name}"`);
const theatre='document.querySelector("#theatre")';
const menu='document.querySelector("#theatre .drama-pause")';
const card='document.querySelector("#drama-card")';
const scene=id=>wait(`${theatre}?.dataset.id==='${id}' && __test.audio().playing`);
const choose=i=>wait(`${menu}?.dataset.index==='${i}' && ${menu}.classList.contains("loaded")`);
const frame=n=>ev(`__test.advance(${n})`);
async function key(code,held) {
  for (const type of held===undefined?["keyDown","keyUp"]:[held?"keyDown":"keyUp"])
    await send("Input.dispatchKeyEvent",{type,code,key:code});
}
async function pad(i) {
  for (const pressed of [true,false])
    await ev(`new Promise(resolve=>{
      window.pad.buttons[${i}].pressed=${pressed};
      requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)));
    })`);
}
async function tap(selector) {
  const point=await ev(`(()=>{
    const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
    return {x:r.x+r.width/2,y:r.y+r.height/2};
  })()`);
  await send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[point]});
  await send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
}
async function pixels(x,y,w,h) {
  // Read the composite after the browser has presented the WebGL canvas.
  const {data}=await send("Page.captureScreenshot",{format:"png",clip:{x,y,width:w,height:h,scale:1}});
  return ev(`(async()=>{
    const img=new Image();img.src="data:image/png;base64,${data}";await img.decode();
    const c=document.createElement('canvas');c.width=img.width;c.height=img.height;
    const ctx=c.getContext('2d');ctx.drawImage(img,0,0);
    const d=ctx.getImageData(0,0,c.width,c.height).data;
    let blue=0,brown=0,paper=0,purple=0,black=0;
    for(let i=0;i<d.length;i+=4){
      const [r,g,b]=d.subarray(i,i+3);
      if(b>190 && b>r+75 && g>105)blue++;
      if(r>80 && r>g*1.4 && g>b*1.3)brown++;
      if(r>185 && g>148 && r>b+28)paper++;
      if(b>190 && b>g+19 && r>130)purple++;
      if(Math.max(r,g,b)<12)black++;
    }
    return {blue,brown,paper,purple,black};
  })()`);
}
try {
  await send("Page.addScriptToEvaluateOnNewDocument",{source:`{
    window.pad={axes:[0,0,0,0],buttons:Array.from({length:16},()=>({pressed:false}))};
    Object.defineProperty(navigator,"getGamepads",{value:()=>[window.pad]});
  }`});
  await resize(960,544,true);
  await go("");
  await phase("boot");
  await key("Escape");await phase("title");await key("Enter");await phase("menu");
  // Only Attic captures this RNG. The roaming cat must stay clear of the book.
  await ev("window.restoreRandom=Math.random;Math.random=()=>.99");
  await key("Enter");await phase("attic");
  await ev("Math.random=window.restoreRandom;delete window.restoreRandom");await frame(300);
  await key("ArrowRight",true);await frame(135);await key("ArrowRight",false);await frame(12);
  await key("ArrowDown");await frame(95);await phase("carry");
  await key("ArrowUp");await frame(335);await phase("ask");
  assert.match(await ev('document.querySelector(".question").textContent'),/女武神/);await key("Enter");
  await wait(`${card}?.dataset.kind==="drama_a" && +${card}.dataset.frame>=40`);
  assert.equal(await ev(`${card}.dataset.location`),"04_3");
  const title=await pixels(365,216,225,128);
  assert.ok(title.blue>120 && title.purple>120,JSON.stringify(title));
  if (process.env.ODIN_OUTPUT) await shot("drama-card-valkyrie");
  await resize(390,844,true);
  await wait("document.body.classList.contains('rotate')");
  const t=await ev(`${card}.dataset.frame`);
  await key("Escape");await pad(9);await delay(100);
  assert.equal(await ev(`${card}.dataset.frame`),t);
  await resize(960,544,true);
  await wait("!document.body.classList.contains('rotate')");
  await pad(9);
  await scene("A0_2_3");
  assert.equal(await ev(`!!${card}`),false);
  console.log("PASS first book, VALKYRIE and act title, portrait freeze, gamepad card skip",title);

  await key("Enter");await choose(0);await delay(550);
  assert.deepEqual(await ev(`[...${menu}.querySelectorAll("button")].map(b=>b.textContent)`),["CANCEL","SKIP","SKIP ALL"]);
  const y=await ev(`[...${menu}.querySelectorAll("button")].map(b=>{const r=b.getBoundingClientRect();return Math.round(r.y+r.height/2);})`);
  assert.deepEqual(y,[236,272,308]);
  const help=()=>ev(`${menu}.querySelector(".help").getAttribute("aria-label")`);
  assert.equal(await help(),"ドラマに戻ります");
  const stopped=await ev(`${theatre}.dataset.frame`);
  assert(!await ev("__test.audio().playing"));
  if (process.env.ODIN_OUTPUT) await shot("drama-cancel");
  await key("ArrowUp");await choose(2);await key("ArrowDown");await choose(0);
  assert.equal(await ev(`${theatre}.dataset.frame`),stopped);
  await key("Enter");
  await wait(`!${menu} && __test.audio().playing && +${theatre}.dataset.frame>${stopped}`);
  await pad(9);await choose(0);
  await pad(13);await choose(1);
  assert.equal(await help(),"ドラマをスキップします");
  await pad(0);
  await scene("A0_2_2");
  assert.equal(await ev(`!!${menu}`),false);
  console.log("PASS Enter, CANCEL, wraparound, paused soundtrack and gamepad SKIP advances one scene");

  await tap("#theatre .film");await choose(0);await delay(550);
  await key("Escape");
  await wait(`!${menu} && __test.audio().playing`);
  await key("Enter");await choose(0);await delay(550);
  await key("ArrowDown");await key("ArrowDown");await choose(2);
  assert.equal(await help(),"キャラクターが操作できるところまでスキップします");
  if (process.env.ODIN_OUTPUT) await shot("drama-skip-all");
  await key("Enter");
  await wait(`${card}?.dataset.kind==="battle" && +${card}.dataset.frame>=210`);
  assert.equal(await ev(`${card}.dataset.location`),"04_3");
  const field=await pixels(200,120,560,300);
  assert.ok(field.paper>25000 && field.brown>1000,JSON.stringify(field));
  assert(!await ev("__test.audio().playing"));
  if (process.env.ODIN_OUTPUT) await shot("drama-card-battle");
  // Allow the last part of the authored transition to finish naturally.
  await wait(`location.search.includes('campaign=gwen') && window.__ready &&
    !${card} && !${theatre} && __test.route()?.scene==='Area04_09'`,45000);
  assert.deepEqual(browser.errors,[]);
  console.log("PASS touch pause, Esc cancel, SKIP ALL, Storming Battlefields and first tutorial",field);
  // Test the three flows independently of game.js scheduling. Use authored
  // slots from different books and two alternate boss portraits.
  await go("?menu=1");
  await ev(`import("./js/drama.js").then(m=>{window.cardClip=m.showDramaCard;return true;})`);
  for (const options of [
    {hero:"mercedes",chapter:6,act:6,id:"G0_3_1"},
    {hero:"oswald",chapter:3,act:6,id:"D3_6_1"},
    {hero:"gwen",chapter:1,act:6,id:"A1_6_2"},
    {hero:"cornelius",chapter:0,act:1,id:"B0_2_4"},
  ]) {
    assert.equal(await ev(`cardClip(${JSON.stringify(options)})`),"unavailable");
    assert(!await ev(`!!${card}`));
  }
  for (const [hero,chapter,act,id,kind,page] of [
    ["cornelius",3,1,null,"home","05"],
    ["mercedes",2,3,null,"battle","07"],
    ["oswald",3,2,"D3_2_1","drama_a","44"],
    ["gwen",2,5,null,"battle","53"],
    ["velvet",6,5,null,"battle","67"],
    ["gwen",7,6,"A7_6_1","drama_a","10"],
  ]) {
    const args={hero,chapter,act,id};
    await ev(`window.cardDone=cardClip(${JSON.stringify(args)});true`);
    await wait(`${card}?.dataset.kind==="${kind}" && +${card}.dataset.frame>=${kind==="home"?168:48}`);
    assert.equal(await ev(`${card}.dataset.location`),page);
    if (kind==="home") {
      const ink=await pixels(100,88,760,370);
      assert(ink.paper>40000 && ink.black<900,JSON.stringify(ink));
    }
    if (process.env.ODIN_OUTPUT) await shot("drama-"+hero+"-"+chapter+"-"+act);
    await tap("#drama-card canvas");
    assert.equal(await ev("cardDone"),"skip",JSON.stringify(args));
    assert(!await ev(`!!${card}`));
  }
  assert.deepEqual(browser.errors,[]);
  console.log("PASS five books, omitted pages, no repeated title within an act, two boss variants, home and touch skip");
} finally { await browser.close(); }
