#!/usr/bin/env node
// Observe actual frames in an isolated browser. No teleport, altered clock
// inside the lesson, fake inventory or forged movement state.
import assert from "node:assert/strict";
import {openGame} from "./playtest_browser.mjs";
const b=await openGame({freezeAtStart:true});
const {ev,send,resize,go,wait,shot}=b;
const tap=async code=>{
  for (const type of ["keyDown","keyUp"]) await send("Input.dispatchKeyEvent",{type,code,key:code});
};
const info=async n=>ev(`(()=>{
  const {x,y}=__test.advance(${n});
  const node=document.querySelector("#lesson");
  const {top,bottom,height}=node.getBoundingClientRect();
  return {id:+node.dataset.lesson,mode:node.dataset.phase,visible:height>0,top,bottom,
    x,y,label:node.textContent,arrows:node.querySelectorAll(".direction-icon").length};
})()`);
try {
  await resize(960,544);
  for (const [i,msg,delay,hint] of [[0,313,50,314],[1,316,120,317],[2,318,30,321],[3,312,90,324]]) {
    await go("?campaign=gwen&tutorial=1&reading=1&node="+i);
    await wait('document.querySelector("#hud.has-signs.has-gauges")');
    const first=await info(delay-1);
    assert.equal(first.visible,false,JSON.stringify(first));
    if (!i) await shot("lesson-entry");
    const start=await info(1);
    assert.equal(start.id,msg);assert.equal(start.mode,"intro");assert(start.visible);
    if (!i) {
      const before=await info(18);
      await tap("Escape");await wait('document.querySelector(".pause-stage.drawn")');
      assert.equal((await info(240)).visible,false);
      await tap("Escape");
      assert.deepEqual(await info(0),before);
    }
    const shown=await info(i===3?90:i===0?32:40);
    assert.equal(shown.id,msg,JSON.stringify(shown));
    assert(!/##|@/.test(shown.label),shown.label);
    await shot("lesson-upper-"+msg);
    let next=shown;
    for (let n=0;n<100 && next.mode!=="hint";n++) next=await info(6);
    assert.equal(next.id,hint,JSON.stringify(next));assert(next.visible);
    assert(!/##|@/.test(next.label),next.label);
    if (!i) {
      assert.equal(next.arrows,2);
      assert.match(next.label,/←→移動/);
    }
    assert(next.top>382 && next.bottom<=544,"lower band "+JSON.stringify(next));
    await shot("lesson-lower-"+hint);
    console.log("PASS",msg,"delay",delay,"y",Math.round(shown.top),"→",hint,next.label.replaceAll("\n"," "));
  }
  assert.deepEqual(b.errors,[]);
} finally {await b.close();}
