// Real touch/key events via CDP and a simulated standard Gamepad.
// Local storage is isolated by openGame. No scene state changes via test hooks.
import {openGame} from "./playtest_browser.mjs";
import assert from "node:assert/strict";
const b=await openGame(), {go,resize,send,ev,wait,shot}=b;
const base=process.env.ODIN_ORIGIN || "http://127.0.0.1:8765";
const key=async (code,down)=>send("Input.dispatchKeyEvent",{type:down?"keyDown":"keyUp",code,key:code});
const tap=async code=>{await key(code,true);await key(code,false);};
const pad=async (...buttons)=>ev(`new Promise(resolve=>{
  window.buttons=${JSON.stringify(buttons)};
  requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)));
})`);
const mock=()=>ev(`Object.defineProperty(navigator,"getGamepads",{configurable:true,value:()=>[
  null,{buttons:Array.from({length:16},(_,i)=>({pressed:window.buttons?.includes(i)})),axes:[0,0]}]}) && true`);
const frozen=()=>ev("__test.freeze(true)");
const tick=n=>ev("__test.advance("+n+")");
try {
  await resize(390,844,true);
  await send("Page.navigate",{url:base+"/src/?campaign=gwen"});
  await wait("document.body?.classList.contains('rotate') && !!window.__test");
  // v1.5: a portrait phone sees a dismissible hint instead of a wall, and the
  // loader/audio keep warming behind it.
  assert.notEqual(await ev("getComputedStyle(document.getElementById('rotation')).display"),"none");
  assert.equal(await ev("localStorage.getItem('odin.room.1.gwen')"),null);
  await ev("document.getElementById('rotateContinue').click()");
  await wait("!document.body.classList.contains('rotate')");
  await resize(844,390,true);
  await wait("window.__ready");
  await frozen();
  // v1.6: the left thumb owns an invisible floating stick, the right thumb
  // still has the 跳 button. One two-finger gesture must walk and jump.
  const jump=await ev(`(()=>{const r=document.querySelector('[data-key="Space"]').getBoundingClientRect();
    return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  const points=[{x:140,y:244,id:2,radiusX:5,radiusY:5,force:1},
    {x:jump.x,y:jump.y,id:1,radiusX:5,radiusY:5,force:1}];
  const a=await tick(0);
  await send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:points});
  await send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[
    {x:230,y:244,id:2,radiusX:5,radiusY:5,force:1},
    {x:jump.x,y:jump.y,id:1,radiusX:5,radiusY:5,force:1}]});
  await new Promise(r=>setTimeout(r,60));
  const j=await tick(8);
  assert.ok(j.x>a.x && j.y>a.y+20 && !j.grounded);
  await send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
  const drift=await tick(40);
  assert.ok(drift.x-j.x>300,"native airborne velocity persists after release");
  const landed=await tick(12);
  assert(landed.grounded);
  assert.equal((await tick(20)).x,landed.x,"no held touch on landing");
  console.log("PASS portrait hint dismissed, landscape two-finger movement and jump");
  await resize(1100,620);
  await go("?campaign=gwen&node=0&bgm=BGM02");
  await frozen();
  await wait("__test.audio().loaded");
  assert.ok((await ev("__test.route()")).residents.includes("npc:npc_warrior_npc"));
  await key("ArrowLeft",true); await tick(84); await key("ArrowLeft",false);
  await tap("KeyF");
  await wait("__test.story()?.count===3");
  await wait("__test.audio().playing && __test.audio().music>0 && __test.audio().voice>0");
  await wait("__test.story()?.index===1",8000);
  await shot("audio");
  await tap("KeyF");
  assert.equal((await ev("__test.story()")).index,2);
  await tap("Escape");
  assert.equal((await ev("__test.audio()")).playing,false);
  console.log("PASS NPC dialogue, voice playback, timed subtitle, music, advance and close");
  await go("?menu=1"); await mock(); await ev("window.buttons=[0]");
  await wait("window.__ready && window.__test?.route()?.step===0");
  await frozen();
  console.log("PASS default controller confirmation resumes the saved room");
  await go("?campaign=gwen&mode=explore");
  await frozen(); await mock();
  await pad(15); await pad(); await pad(15); await tick(580); await pad();
  await pad(3);
  await wait("__test.route()?.scene==='Area04_11_R' && !__test.route()?.switching");
  await pad(3); await tick(60); await pad(3);
  assert.ok(await ev("__test.route().scene==='Area04_11_R' && !__test.route().switching"));
  await pad(); await pad(9); await pad();
  assert.ok(await ev("__test.route().paused"));
  await wait('document.querySelector("#list-0[aria-current=true]")');
  await pad(0); await pad();
  await wait('document.querySelector("#skills") && __test.route().paused');
  await pad(1); await pad();
  await wait('!document.querySelector("#skills") && __test.route().paused');
  await pad(9); await pad();
  assert.ok(await ev("!__test.route().paused"));
  console.log("PASS held Y crosses only once, A opens skills, B returns and Start resumes");
  await go("?campaign=gwen&node=49&mode=explore");
  await frozen();
  await tap("ArrowRight"); await key("ArrowRight",true); await tick(640); await key("ArrowRight",false);
  const doors=()=>ev("Array.from(document.querySelectorAll('#actions button'),b=>b.dataset.id)");
  assert.equal((await doors()).length,2);
  await tap("ArrowDown");
  const selected=await ev("document.querySelector('#actions [aria-pressed=true]').dataset.id");
  assert.equal(selected,(await doors())[1]);
  const destination=(await ev("__test.route()")).actions.find(d=>d.id===selected).target;
  await tap("KeyF");
  assert.ok(await ev("__test.route().transit"));
  const initially=(await tick(0)).y;
  assert.ok((await tick(40)).y>initially);
  await tick(170);
  await wait("__test.route().step==="+destination+" && !__test.route().switching");
  console.log("PASS keyboard selection between stacked exits");
  assert.deepEqual(b.errors,[]);
} finally {await b.close();}
