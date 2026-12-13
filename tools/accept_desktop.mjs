#!/usr/bin/env node
// Foreground, real rAF, pointer and keyboard. No test hooks that modify state.
import {openGame} from "./playtest_browser.mjs";
import assert from "node:assert/strict";
const b=await openGame(),{ev,send,resize,wait,go,shot}=b;
const point=async id=>{
  const p=await ev(`(()=>{
    const r=document.getElementById("${id}").getBoundingClientRect();
    return {x:r.x+r.width/2,y:r.y+r.height/2};
  })()`);
  for (const type of ["mousePressed","mouseReleased"]) {
    await send("Input.dispatchMouseEvent",{...p,type,button:"left",clickCount:1});
  }
};
const key=(code,down)=>send("Input.dispatchKeyEvent",{type:down?"keyDown":"keyUp",code,key:code});
const tap=async code=>{await key(code,true); await key(code,false);};
const campaign="window.__ready && window.__test?.route()";
try {
  await resize(1440,900);
  await go("");
  await send("Page.bringToFront");
  await wait("window.__dbg.frames>6");
  await wait("document.querySelector('.game-stage').dataset.clip==='CommonMsg3' && !document.getElementById('skipBoot').disabled");
  await shot("first-save");
  await point("skipBoot");
  await wait("document.querySelector('.game-stage').dataset.clip==='RE_LOGO'");
  await point("skipBoot");
  await wait("document.querySelector('.game-stage').dataset.clip==='RE_TITLE'");
  await point("skipBoot");
  await wait("document.getElementById('pressStart')",60000);
  await shot("desktop");
  await point("pressStart");
  await wait("document.getElementById('newGame') && document.querySelector('.game-stage canvas').style.opacity!==''");
  await wait("document.querySelector('.game-stage canvas').style.opacity===''");
  await shot("title-menu");
  await point("newGame");
  await wait("document.getElementById('book-gwen')");
  await shot("attic");
  await point("book-gwen");
  await wait("document.querySelector('.game-stage').dataset.phase==='carry' && document.getElementById('readBook').offsetWidth");
  await point("readBook");
  await wait("document.getElementById('answerYes')");
  await point("answerYes");
  await wait('document.querySelector("#drama-card")?.dataset.kind==="drama_a"');await tap("Enter");
  await wait("document.querySelector('#theatre')?.dataset.id==='A0_2_3' && __test.audio().playing");
  await wait("__test.audio().voice>0.4");
  await shot("desktop-opening");
  await tap("Escape");
  await wait('document.querySelector("#drama-card")?.dataset.kind==="battle"');await tap("Enter");
  await wait(campaign+"?.scene==='Area04_09'");
  const first=await b.loader();
  await wait("window.__dbg.steps>=5");
  await tap("ArrowRight");
  await key("ArrowRight",true);
  await wait("__test.motion().name==='RUN'");
  await wait("window.__game_x>1840");
  await key("ArrowRight",false);
  await wait("document.querySelector('#actions [aria-pressed=true]')");
  await tap("KeyF");
  await wait(campaign+"?.scene==='Area54_a_30' && !__test.route().switching");
  assert.equal(await b.loader(),first);
  await wait("window.__dbg.steps>360");
  const info=await ev("({steps:__dbg.steps, frames:__dbg.frames, stream:__test.stream(), draws:__test.renderInfo()})");
  assert.ok(info.stream.hot>=1 && info.stream.reused>0);
  await tap("Escape");
  await wait("__test.route().paused");
  await shot("pause");
  await point("unpause");
  await wait("!__test.route().paused");
  await key("KeyJ",true);
  await wait("document.getElementById('state').textContent.startsWith('ATTACK')");
  await key("KeyJ",false);
  await shot("combo");
  assert.deepEqual(b.errors,[]);
  console.log("PASS desktop launch, walk, interact, hot swap, pause and attack",info);
} finally {await b.close();}
