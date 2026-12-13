#!/usr/bin/env node
// Verify actual chapter integration separately from the standalone theatre.
import assert from "node:assert/strict";
import {openGame} from "./playtest_browser.mjs";
const b=await openGame({freezeAtStart:true});
const {go,ev,wait,send,loader,resize,shot}=b;
const tap=async code=>{
  for(const type of ["keyDown","keyUp"]) await send("Input.dispatchKeyEvent",{type,key:code,code});
};
const playing=id=>wait(`document.querySelector("#theatre")?.dataset.id==="${id}" && __test.audio().drama`);
const finish=()=>ev(`(()=>{
  const r=document.querySelector("#theatre input[type=range]");
  r.value=r.max;
  r.dispatchEvent(new Event("change"));
  return true;
})()`);
try {
  await resize(1280,720);
  // Enter the last room through its actual portal, then revisit via the same
  // door and resume the saved room. Only the first entry should play the film.
  await go("?campaign=gwen&mode=explore&node=5&cinema=1");
  const travel=async target=>{
    const direction=await ev(`(()=>{
      const door=__test.route().actions.find(a=>a.target===${target});
      return door.x>__test.advance(0,false).x ? "ArrowRight" : "ArrowLeft";
    })()`);
    await tap(direction);
    await send("Input.dispatchKeyEvent",{type:"keyDown",key:direction,code:direction});
    const reached=await ev(`(()=>{
      const door=__test.route().actions.find(a=>a.target===${target});
      for(let i=0;i<1600;i++) if(Math.abs(door.x-__test.advance(1,false).x)<40) return true;
      return false;
    })()`);
    await send("Input.dispatchKeyEvent",{type:"keyUp",key:direction,code:direction});
    if (!reached) console.log("Travel failed",await ev("[__test.route(),__test.advance(0,false).x,__test.motion()]"));
    assert.ok(reached,"walk to "+target);
    await tap("KeyF");
    await ev("__test.advance(200,false)");
    await wait(`__test.route().step===${target} && !__test.route().switching`);
  };
  await travel(3);
  await playing("A1_4_1");
  const held=()=>ev(`(()=>{
    const c=document.querySelector("#portal-wipe"),movie=document.querySelector("#theatre");
    return !!c && !!movie && +getComputedStyle(movie).zIndex>+getComputedStyle(c).zIndex &&
      c.getContext("2d").getImageData(0,0,1,1).data[3]===255;
  })()`);
  assert.ok(await held(),"boss introduction must cover the unrevealed room");
  await wait("__test.audio().playing && __test.audio().voice>.1");
  await tap("Escape");
  await wait("!__test.motion().viewingDrama && !__test.route().switching && !document.querySelector('#portal-wipe')");
  await travel(5);
  await travel(3);
  assert.equal(await ev("__test.motion().viewingDrama"),false);
  await go("?campaign=gwen&resume=1&cinema=1");
  assert.equal(await ev("__test.route().step"),3);
  assert.equal(await ev("__test.motion().viewingDrama"),false);
  console.log("PASS first boss entrance, return and resume");

  // Real exit in chapter 1. Do not overwrite saves or talk to other tabs.
  await go("?campaign=gwen&mode=explore&node=3&cinema=1");
  const page=await loader();
  await tap("ArrowRight");
  await send("Input.dispatchKeyEvent",{type:"keyDown",key:"ArrowRight",code:"ArrowRight"});
  const at=await ev(`(()=>{
    const t=window.__test;
    const end=t.route().actions.find(a=>a.finish);
    for(let i=0;i<900;i++) {
      const r=t.advance(1,false);
      if(Math.abs(end.x-r.x)<5) return r.x;
    }
  })()`);
  assert.ok(Number.isFinite(at));
  await send("Input.dispatchKeyEvent",{type:"keyUp",key:"ArrowRight",code:"ArrowRight"});
  await tap("KeyF");
  await playing("A1_6_1");
  assert.ok(await held());
  assert.equal(await ev("document.getElementById('portal-wipe').dataset.clip"),"fade");
  assert.equal(await ev("__test.advance(90,false).x"),at);
  await finish();
  await playing("A1_6_2");
  await finish();
  await playing("A2_2_1");
  assert.ok(await held(),"black backdrop must survive changes of act");
  await wait("__test.audio().playing && __test.audio().voice>0.25");
  await shot("chapter-change");
  await tap("Escape");
  await wait("__test.route().step===17 && !__test.route().switching");
  assert.equal(await loader(),page);
  assert.ok(await ev("!document.getElementById('portal-wipe')"));
  assert.ok(await ev("!__test.audio().drama && !document.querySelector('#theatre') && !__test.motion().viewingDrama"));
  console.log("PASS finish, two parts in script order, next opening, skip and same-page transfer");

  await tap("Escape");
  await ev("document.querySelector('#overlay [data-drama]').click()");
  await wait("document.getElementById('theatre')?.dataset.id && __test.audio().playing");
  await tap("Escape");
  await wait("!__test.motion().viewingDrama && __test.route().paused");
  await tap("Escape");
  assert.equal(await ev("__test.route().paused"),false);
  assert.equal(await ev("__test.advance(1,false).state"),"IDLE");
  console.log("PASS manual theatre restores the pause map and releases gameplay keys");

  for (const [hero,id] of Object.entries({gwen:"A1_2_1",cornelius:"B1_2_1",mercedes:"C1_2_1",oswald:"D1_2_1",velvet:"E1_2_1"})) {
    await go("?menu=1&char="+hero);
    await ev("window.confirm=()=>true;document.querySelector('#start').click()");
    await playing(id);
    assert.equal(await ev("document.querySelector('#theatre .leave').textContent"),"跳过");
    await tap("Escape");
    await wait(`window.__ready && window.__test?.route()?.name==="${hero}" && location.search.includes("cinema=1")`);
    assert.ok(await ev("!__test.audio().drama && !document.getElementById('theatre')"));
  }
  console.log("PASS five safe first chapters without later title-reel spoilers");
  assert.deepEqual(b.errors,[]);
} finally {await b.close()}
