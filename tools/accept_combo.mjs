#!/usr/bin/env node
// Source windows, contact links, input cancellation and real FMBS hitboxes.
import assert from "node:assert/strict";
import {Combo, WINDOWS} from "../src/js/combo.js";
import {openGame} from "./playtest_browser.mjs";

const ground={
  gwen:[26,33,33,62],cornelius:[32,34,36,55],mercedes:[22,22,38],
  oswald:[23,25,29,56],velvet:[18,27,50,67]
};
let clips=0;
for (const hero of Object.keys(ground)) for (const [name,[move,cancel,end]] of Object.entries(WINDOWS[hero])) {
  const action=new Combo();
  action.begin(hero,name,0);
  assert.equal(action.canCancel(cancel-1),false);
  assert.equal(action.canCancel(cancel),true);
  assert.equal(action.request(cancel-1,false,true),false);
  assert.equal(action.request(cancel,false,true),true);
  assert.ok(cancel<end && (move===null || move<cancel));
  clips++;
}
assert.equal(clips,47);
const c=new Combo();
c.begin("oswald","B_ATTACK",0);
assert.equal(c.end,24);
assert.equal(c.delta(4,1,1),25);
c.begin("velvet","ATTACK3",2);
c.connect(7);
assert.ok(!c.request(41,true,false) && !c.request(46,false,false));
c.begin("velvet","ATTACK3",2);
c.connect(7);
assert.ok(!c.request(42,true,false) && c.request(46,false,false));
c.begin("velvet","AIR_ATTACK",0);
assert.equal(c.delta(2,-1,0),-4.5);
c.connect(3);
assert.ok(!c.request(3,true,false) && c.request(4,false,false));
console.log("PASS",clips,"cancel/stop windows, rage, Velvet contact and reserve");
if (process.argv.includes("--offline")) process.exit(0);

const b=await openGame({freezeAtStart:true,commandTimeout:90000});
const {ev,send,go}=b;
const key=(code,down)=>send("Input.dispatchKeyEvent",{type:down?"keyDown":"keyUp",key:code==="Space"?" ":code,code});
const tap=async code=>{await key(code,true);await key(code,false);};
const tick=(n=1)=>ev(`__test.advance(${n},false)`);
const reset=()=>ev("__test.reset();__test.clearEnemies();__test.clearProps();__test.place(0);true");
try {
  await b.resize(960,544);
  for (const [hero,strokes] of Object.entries(ground)) {
    await go("?practice=1&scene=none&char="+hero);
    await reset();
    const seq=await ev(`(()=>{
      const t=__test, seq=[];
      t.setKey("KeyJ",true);
      for(let n=1;n<250;n++){
        const s=t.advance(1,false).state,m=t.motion();
        if(seq.at(-1)?.[0]!==s)seq.push([s,n,m.name]);
        if(s==="ATTACK${strokes.length}") t.setKey("KeyJ",false);
        if(s==="IDLE")break;
      }
      return seq;
    })()`);
    const expected=[1];
    for(const [i,count] of strokes.entries())expected.push(expected.at(-1)+count-(i===strokes.length-1?1:0));
    assert.deepEqual(seq.map(row=>row[1]),expected,JSON.stringify({hero,seq}));
    assert.equal(seq.at(-1)[0],"IDLE");
    if (hero==="velvet") assert.equal(seq.at(-2)[2],"ATTACK4_B");
    console.log("PASS",hero,"empty swings",expected);
    if (hero==="mercedes") {
      await reset();
      await key("ArrowUp",true); await tap("KeyJ"); await key("ArrowUp",false); await tick();
      assert.equal(await ev("__test.motion().name"),"ATTACK2");
    }
    if (hero==="velvet") {
      await reset();
      await key("KeyJ",true); await tick(46); await key("KeyJ",false);
      await ev("__test.spawnEnemy('elfknight',100)");
      const pulses=await ev(`Array.from({length:29},()=>{
        const s=__test.advance(1,false),m=__test.motion();
        return m.hit?[m.frame,s.enemy.hp]:null;
      }).filter(Boolean)`);
      assert.deepEqual(pulses,[[7,1],[17,0],[27,0]]);
      console.log("PASS Velvet distinct pulses of one stroke",pulses);
    }
    if (hero!=="gwen") continue;
    await reset();
    await tap("KeyJ"); await tick(17); await tap("KeyJ");
    assert.equal((await tick(9)).state,"ATTACK");
    assert.equal((await tick()).state,"ATTACK2","buffered second tap");
    await reset();
    await tap("KeyJ"); await tick(2); await tap("KeyJ");
    assert.equal((await tick(25)).state,"ATTACK","expired tap");
    await reset();
    await tap("KeyJ"); await tick(2); await key("KeyD",true);
    const impulse=await tick();
    assert.equal(impulse.x,10);
    assert.ok(Math.abs((await tick()).x-19.3)<1e-5);
    await key("KeyD",false); await key("KeyK",true);
    assert.equal((await tick(22)).state,"ATTACK");
    assert.equal((await tick()).state,"GUARD");
    await key("KeyK",false);
    await reset();
    await tap("Space"); const rise=await tick(6); await key("KeyJ",true);
    assert.equal((await tick()).vy,rise.vy-30,"rise gravity while swinging");
    assert.equal((await tick(22)).state,"ATTACK");
    assert.equal((await tick()).state,"ATTACK2");
    assert.equal(await ev("__test.motion().name"),"AIR_ATTACK2");
    await key("KeyJ",false);
    await reset();
    await ev("__test.spawnEnemy('elfknight',80)");
    await tap("KeyJ");
    const first=await tick(8);
    assert.equal(first.enemy.hp,1,"overlapping boxes must deal only one hit");
    await tap("KeyJ");
    assert.equal((await tick()).state,"ATTACK2","early contact link");
    assert.equal((await tick(12)).enemy.hp,0,"second stroke inside the old 21 tick lock");
    console.log("PASS quick taps, guard, horizontal impulse, air and hit confirms");
  }
  assert.deepEqual(b.errors,[]);
} finally {await b.close();}
