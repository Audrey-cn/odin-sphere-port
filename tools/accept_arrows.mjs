#!/usr/bin/env node
import assert from "node:assert/strict";
import {openGame} from "./playtest_browser.mjs";

const b=await openGame({freezeAtStart:true});
const {ev,go,resize,shot,send}=b;
const key=(code,pressed)=>send("Input.dispatchKeyEvent",{type:pressed?"keyDown":"keyUp",code,key:code});
const frame=n=>ev("__test.advance("+n+");__test.shots()");
async function prepare() {
  await ev("__test.reset();__test.clearProps();__test.clearEnemies();__test.place(-185);true");
  assert.deepEqual(await ev("__test.shots()"),{charge:0,live:[],effects:[]});
}
async function shoot({wait=1,hold=0,left=false}={}) {
  if (left) await key("ArrowLeft",true);
  await frame(wait);
  if (left) await key("ArrowLeft",false);
  if (hold) await key("ArrowDown",true);
  await key("KeyJ",true);
  if (hold) {
    await frame(hold);
    assert.equal(await ev("__test.motion().name"),"CHARGE_START");
    await key("KeyJ",false);
  }
  const fired=await frame(1);
  await key(hold?"ArrowDown":"KeyJ",false);
  return fired;
}
try {
  await resize(960,544);
  await go("?practice=1&char=mercedes");
  for (const [id,clip,entry,impact,rate,input] of [
    [267,"FLY","OUT","HIT",.78,{}],
    [272,"FLY_L","OUT_L","HIT_L",1.9,{wait:40}],
    [305,"FLY_U","OUT","HIT",2,{hold:27}],
    [269,"HOMING",null,"HIT_HOMING",.9,{hold:72}]
  ]) {
    await prepare();
    const first=await shoot(input);
    console.log("fire",id,first.live.map(s=>[s.clip,s.speed,s.rate]));
    assert.equal(first.live.length,id===269?4:1);
    for (const [i,bolt] of first.live.entries()) {
      assert.equal(bolt.id,id);
      assert.equal(bolt.clip,clip);
      assert.ok(Math.abs(rate-bolt.rate)<1e-5);
      if (id===269) assert.ok(Math.abs(bolt.angle*180/Math.PI-(75-i*5.5))<1e-4);
    }
    assert.deepEqual(first.effects,entry?[entry]:[]);
    const follow=await frame(id===269?3:5);
    const delta=follow.live[0].x-first.live[0].x;
    if (id!==269) assert.ok(Math.abs(delta-({267:170,272:90,305:51.5})[id])<.01,String(delta));
    await shot("arrow-"+id);
    const time={267:30,272:30,305:120,269:210}[id];
    const final=await frame(time-follow.live[0].age);
    assert.equal(final.live.length,0);
    assert.ok(final.effects.includes(impact),JSON.stringify(final));
    assert.deepEqual((await frame(40)).effects,[]);
  }
  await prepare();
  const inverted=await shoot({left:true,wait:5});
  assert.ok((await frame(2)).live[0].x<inverted.live[0].x);
  await prepare();
  await ev("__test.spawnEnemy('elfknight',145)");
  await shoot({wait:40});
  let hit;
  for (let i=0;i<25;i++) {
    hit=await frame(1);
    if (hit.effects.includes("HIT_L")) break;
  }
  assert.deepEqual(hit.live,[]);
  assert.ok(hit.effects.includes("HIT_L"));
  await frame(4);await shot("arrow-contact");
  assert.deepEqual(b.errors,[]);
  console.log("PASS normal, first shot, crawler, homing, mirror, contact, cleanup");
} finally {await b.close();}
