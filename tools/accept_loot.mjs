#!/usr/bin/env node
// Begin at the actual entrance, approach both tutorial chests, open them by
// hitting the authored hurt boxes, then resume the same save.
import assert from "node:assert/strict";
import {openGame} from "./playtest_browser.mjs";
const b=await openGame({freezeAtStart:true});
const {ev,send,go,shot,resize}=b;
const tap=async code=>{
  for (const type of ["keyDown","keyUp"]) await send("Input.dispatchKeyEvent",{type,code,key:code});
};
const tick=n=>ev("__test.advance("+n+")");
const hold=(code,v=true)=>ev('__test.setKey("'+code+'",'+v+')');
const bag=()=>ev("__test.inventory()");
try {
  await resize(960,540);
  for(const [hero,node,key] of [["gwen",2,"flag256"],["mercedes",0,"flag257"]]) {
    await go("?campaign="+hero+"&tutorial=1&node="+node);
    // Hold at the entrance through the opening message so the lower prompt
    // is already on screen when the treasure receipt appears.
    if (hero==="gwen") await tick(322);
    const chest=(await bag()).objects.find(o=>o.kind==="chest");
    assert(chest && !chest.opened);
    const state=await ev(`(()=>{
      const t=__test,fly="${hero}"==="mercedes", x=${chest.x},y=${chest.y};
      let s=t.advance(0,false);
      const key=(k,v)=>t.setKey(k,v);
      if(fly) {
        // RE's jump hold threshold is 30 frames (docs/81).
        key("Space",true);s=t.advance(32,false);key("Space",false);
        if (!/^FL(Y|IGHT)/.test(t.motion().name)) throw Error("Flight did not start: "+t.motion().name);
      }
      for(let i=0;i<500 && s.x<x-72;i++) {
        key("ArrowRight",true);
        if(fly) key("ArrowUp",s.y<y-18);
        s=t.advance(1,false);
      }
      key("ArrowRight",false);key("ArrowUp",false);
      return t.advance(14);
    })()`);
    console.log("approach",hero,chest.x,chest.y,state.x,state.y);
    await shot("treasure-"+hero);
    assert(Math.abs(chest.x-state.x)<85 && Math.abs(chest.y-state.y)<60);
    await hold("KeyJ");await tick(18);await hold("KeyJ",false);
    await tick(50);
    await shot("open-"+hero);
    const opened=(await bag()).opened[key];
    assert(opened,hero+" attack missed");
    await hold("ArrowRight");await tick(hero==="gwen"?41:9);await hold("ArrowRight",false);
    await hold("ArrowDown");
    // Descend from the chest before collecting on the platform.
    let receipt=await tick(3);
    if (hero==="mercedes") for(let i=0;i<24 && !receipt.grounded;i++) receipt=await tick(1);
    await hold("ArrowDown",false);
    const layout=await ev(`["lesson","find"].map(id=>{
      const rect=document.getElementById(id).getBoundingClientRect();
      return {top:rect.top,bottom:rect.bottom,height:rect.height};
    })`);
    const [lesson,find]=layout;
    assert(lesson.height>0 && find.height>0 && (lesson.bottom<=find.top || find.bottom<=lesson.top),
      hero+" pickup overlaps lesson "+JSON.stringify(layout));
    await shot("take-"+hero);
    const got=await bag();
    if (hero==="mercedes") {
      assert.equal((await ev("__test.itemMotion()?.clip")),"CROUCH");
      await hold("ArrowRight");
      const still=await tick(3);
      assert.equal(still.x,receipt.x);
      assert.equal(await ev("__test.itemMotion()?.clip"),"CROUCH");
      await shot("pickup-moving-"+hero);
      const moving=await tick(6);
      assert(moving.x>still.x,"resume walking after pickup");
      await hold("ArrowRight",false);
    }
    assert.ok((await ev("__test.sfx()"))[hero==="gwen"?"ON_MEMORY_0629":"ON_MEMORY_0857"]);
    if(hero==="gwen") {
      assert.equal(got.money,5);
      await tap("Escape");
      assert(await ev('["lesson","find"].every(id=>!document.getElementById(id).getClientRects().length)'));
      await tap("Escape");
    }
    else {
      assert.equal(got.carried[8],1);
      await tap("KeyI");
      await b.wait('document.querySelector("#itemRing")?.dataset.ring==="ready"');
      assert(await ev('document.querySelector("canvas.ring-art").width>0'));
      await shot("bag-fruit");
      const pos=await tick(1);
      await hold("ArrowRight");assert.equal((await tick(50)).x,pos.x);
      await hold("ArrowRight",false);await tap("Enter");
      assert.equal((await bag()).carried[8],1,"early consumption");
      await tick(31);
      assert.equal((await ev("__test.itemMotion()?.clip")),"EAT_1");
      await tick(23);
      assert.equal((await bag()).carried[8],1);
      await tick(1);
      const used=await bag();
      assert.equal(used.carried[8],undefined);
      assert.equal(used.xp,30);assert.equal(used.foodHP,2);
      assert.equal(used.stats.level,2);assert.equal(used.stats.ap,1);
      assert.equal((await tick(1)).hp,111);
    }
    const snap=await bag();
    await go("?campaign="+hero+"&tutorial=1&resume=1");
    assert.equal((await bag()).objects.find(o=>o.kind==="chest").opened,true);
    assert.deepEqual((await bag()).opened,snap.opened);
    assert.equal((await bag()).opened[key][0].count,0);
    console.log("PASS",hero,key,"no duplicate after resume",snap.money,snap.xp,snap.foodHP);
  }
  assert.deepEqual(b.errors,[]);
} finally {await b.close();}
