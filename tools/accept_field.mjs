#!/usr/bin/env node
// Test a chest ambush, an AcrossPosX group and a nest. Start at the specified
// room in reading mode. No save edits, forced spawns, kills or movement.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {openGame} from "./playtest_browser.mjs";
import {readJsonDisk} from "./lib/disk-json.mjs";

const read=k=>readJsonDisk(new URL("../data/web/"+k+".json",import.meta.url));
const graph=read("scenes/route_graph").chars,locks=read("village/battle-locks").rooms;
const cases=process.argv.slice(2);
for(const arg of cases) assert.ok(["--gwen","--cornelius","--nest"].includes(arg),"Unknown case "+arg);
const b=await openGame({freezeAtStart:true,commandTimeout:90000});
const {go,ev,wait,shot,send}=b;
const tick=n=>ev("__test.advance("+n+")");
const wave=()=>ev("__test.wave()");
const atGate=()=>ev('!!document.querySelector(\'#actions button[data-id="PORTAL00"]\')');
const press=async(code,n)=>{
  await ev("__test.setKey('"+code+"',true)");
  try {return await tick(n);} finally {await ev("__test.setKey('"+code+"',false)");}
};
async function approach(x,dash=false) {
  const pos=await ev(`(()=>{
    const t=__test,x=${x};
    let s=t.advance(0,false);
    const d=s.x<x?1:-1,key=d>0?"ArrowRight":"ArrowLeft";
    if (${dash}) {t.setKey(key,true);t.setKey(key,false);}
    // Cross back through the ambush without walking through a standing
    // foe. Stop chaining dodges one backstep before reaching the gate.
    function dodge(){t.setKey("KeyL",true); t.setKey("KeyL",false);}
    t.setKey(key,true);
    if (${dash} && s.x>x+520){
      dodge();
      for(let z=0;z<300;z++){
        s=t.advance(1,false);
        if(s.x<x+465)break;
        if(z%8===7)dodge();
      }
      dodge();
      s=t.advance(42,false);
    }
    for(let i=0;i<700 && (x-s.x)*d>${dash?6:4} && s.hp>0;i++) s=t.advance(1,false);
    t.setKey(key,false);
    return t.advance(${dash?4:10});
  })()`);
  assert.ok(pos.hp>0 && Math.abs(pos.x-x)<19,JSON.stringify({target:x,pos}));
  return pos;
}
// Stop after the first lethal swing or when the whole wave is gone. A
// single swing can hit several targets. Let due textures finish loading.
async function fight(first,hero,expected) {
  // A fresh Cornelius starts at Lv.1 in a Lv.29 room. Ordinary strikes deal
  // minimum damage here. Allow a minute per 60 HP but reject stalled fights.
  const corn=hero==="cornelius";
  // After a reload the first living unit may have a positive spawn delay.
  // Step the scene to release it before scaling the budget.
  let budget=4500;
  let result={frames:0,lastHit:0};
  do {
    result=await ev(`(async()=>{
      const t=__test,corn=${corn};
      let s=t.advance(0,false),n=${result.frames},lastHit=${result.lastHit},waits=0;
      const end=Math.min(n+1800,${budget});
      while(n<end && n-lastHit<1500 && s.hp>0 && !t.wave().done) {
        if (t.wave().failed || waits>1000) throw Error("field actor load");
        if (t.wave().pending>t.objective().pending) {
          await new Promise(r=>setTimeout(r,10));
          s=t.advance(0,false);waits++;continue;
        }
        const e=s.enemies.filter(e=>e.hp>0).sort((a,b)=>Math.abs(a.x-s.x)-Math.abs(b.x-s.x))[0];
        const dx=e?e.x-s.x:0,dir=Math.sign(dx),near=e&&Math.abs(dx)<(corn?180:166);
        // Approach to weapon reach, then release horizontal input. Holding
        // forward+J against solid bodies repeatedly starts a dash attack.
        const strike=s.state.startsWith("ATTACK");
        const dodge=!corn && s.state==="ATTACK4" && t.motion().frame>=20;
        const move=(corn&&strike)||dodge||s.state==="DODGE" ? 0 :
          near ? (!strike&&s.facing!==dir?dir:0) : dir;
        t.setKey("ArrowRight",move>0);t.setKey("ArrowLeft",move<0);
        t.setKey("KeyK",n<10);
        // Defend the first swing after reload, then tap J through the
        // combo. Gwen backsteps out of the bear's counter during recovery.
        if(dodge){t.setKey("KeyL",true);t.setKey("KeyL",false);}
        else if((near||corn&&strike) && n%4===0 && n>=10){
          t.setKey("KeyJ",true);t.setKey("KeyJ",false);
        }
        const score=s.score;
        s=t.advance(1,false);n++;
        if (score!==s.score) {
          lastHit=n;
          if (${first} && t.inventory().fieldKills.length) break;
        }
      }
      const maxHp=Math.max(0,...s.enemies.map(e=>e.maxHp));
      return {hp:s.hp,frames:n,lastHit,maxHp,kills:t.inventory().fieldKills.length,wave:t.wave()};
    })()`);
    if (corn) budget=Math.max(budget,4500+60*result.maxHp*(first?1:expected));
    if (result.frames%18000===0) console.log(hero, result.frames,"frames",result.kills,"kills",result.hp,"HP");
  } while(result.hp>0 && result.frames<budget && result.frames-result.lastHit<1500 &&
          !result.wave.done && !(first && result.kills));
  await ev('for (const key of ["ArrowRight","ArrowLeft","KeyJ","KeyK","KeyL"]) __test.setKey(key,false)');
  assert.ok(result.hp>0 && result.frames<budget && result.frames-result.lastHit<1500,JSON.stringify(result));
  assert.equal(result.wave.done,!first);
  assert.equal(result.wave.locked,first);
  return result;
}
async function test(hero,node,expected) {
  const room=graph[hero].scenes[node],spec=locks[room.oeb];
  const group=spec.waves.findIndex(w=>w.startLock),trigger=spec.waves[group];
  assert.equal(spec.mode,"trigger");
  const chest=trigger.classId===7;
  const base="?campaign="+hero+"&reading=1&story=0&",resume=()=>go(base+"resume=1");
  const save=()=>ev("JSON.parse(localStorage.getItem('odin.room.1."+hero+"'))");
  const verify=async k=>{
    const stored=await save(),bag=await ev("__test.inventory()");
    assert.equal(stored.node,node);
    assert.deepEqual(stored.won,[]);
    assert.deepEqual(await ev("__test.wins()"),[]);
    assert.equal(await ev("__test.rating()"),null);
    assert.ok(!await ev("!!document.getElementById('stageReward')"));
    for (const prop of ["xp","fieldKills","fieldChests","rewards","bestRanks","chests"])
      assert.deepEqual(stored.inventory[prop],bag[prop],prop);
    assert.deepEqual(bag.rewards,{});
    assert.deepEqual(bag.chests,{});
    assert.deepEqual(bag.bestRanks,{});
    assert.equal(new Set(bag.fieldKills).size,k);
    assert.equal(bag.fieldKills.length,k);
    assert.equal(bag.xp,k);
    return bag;
  };
  const active=async k=>{
    const w=await wave();
    assert.ok(w.field && w.locked && !w.done && !w.failed);
    assert.equal(w.index,group);
    assert.equal(w.alive+w.pending,expected-k);
    assert.equal(await ev("__test.rating()"),null);
  };
  const cross=async()=>{
    assert.equal(trigger.crossX,1337.546);
    const before=await approach(trigger.crossX-10);
    assert.ok(before.x<trigger.crossX);
    assert.equal((await wave()).locked,false);
    assert.equal((await wave()).index,-1);
    assert.ok((await press("ArrowRight",15)).x>trigger.crossX);
  };
  await go(base+"node="+node);
  await verify(0);
  const gate=(await ev("__test.route()")).actions.find(a=>a.id==="PORTAL00");
  const near=gate.x+90;
  await approach(near);
  assert.equal(await atGate(),true);
  assert.equal((await wave()).locked,false);
  await shot("field-"+hero+"-free");
  if (chest) {
    const obj=await ev("__test.inventory().objects.find(o=>o.key==='flag58')");
    assert.equal(trigger.saveFlag,58);
    assert.equal(obj.opened,false);
    await approach(obj.x-65);
    assert.equal((await wave()).index,-1);
    await press("KeyJ",20);
    assert.ok((await save()).inventory.opened.flag58);
  } else await cross();
  await active(0);
  await wait("__test.wave().alive>0");
  const blocked=await approach(near,true);
  assert.ok(Math.abs(blocked.x-gate.x)<115 && Math.abs(blocked.y-gate.height)<100);
  assert.equal(await atGate(),false);
  for (const type of ["keyDown","keyUp"]) await send("Input.dispatchKeyEvent",{type,code:"KeyF",key:"f"});
  assert.equal(await ev("__test.route().switching"),false);
  assert.equal(await ev("__test.route().step"),node);
  await active(0);
  await shot("field-"+hero+"-locked");
  // Opened flags survive a reload. Crossing is relative to the current
  // entry position and must occur again after loading outside the line.
  for (const first of [true,false]) {
    const before=(await save()).inventory;
    await resume();
    const restored=await verify(before.fieldKills.length);
    assert.deepEqual(restored.fieldKills,before.fieldKills);
    assert.deepEqual(restored.fieldChests,before.fieldChests);
    if (chest) assert.ok(restored.opened.flag58);
    else await cross();
    await active(before.fieldKills.length);
    const result=await fight(first,hero,expected);
    if (first) assert.ok(result.kills>0 && result.kills<expected);
    else assert.equal(result.kills,expected);
    await verify(result.kills);
    console.log(hero,node,result.frames,"combat frames",result.kills,"kills",result.hp,"HP");
  }
  await tick(190);
  await approach(near);
  assert.equal(await atGate(),true);
  await shot("field-"+hero+"-clear");
  const final=await verify(expected);
  assert.deepEqual(final.fieldKills.slice().sort(),Array.from({length:expected},(_,i)=>room.oeb+"#"+i).sort());
  await resume();
  assert.equal(await ev("__test.wave()"),null);
  await verify(expected);
  await approach(near);
  assert.equal(await atGate(),true);
  for (const type of ["keyDown","keyUp"]) await send("Input.dispatchKeyEvent",{type,code:"KeyF",key:"f"});
  await wait("__test.route().step==="+gate.target+" && !__test.route().switching");
  console.log("PASS",hero,node,"→",gate.target,"trigger, blocked exit, resume, XP, no rank, real exit");
}
async function nest() {
  const base="?campaign=mercedes&story=0&reading=1&";
  await go(base+"node=131");
  await wait("__test.wave()?.alive===3");
  const members=graph.mercedes.scenes[131].units.slice(0,3);
  const initial=(await tick(0)).enemies;
  assert.equal(initial.length,3);
  for (const u of members) {
    const e=initial.find(e=>e.x===u.x && e.y===-u.y);
    assert.equal(e?.kind,"extra_salamander");
    assert.equal(e.level,35);
    assert.equal(e.hp,144);
  }
  const egg=await ev("__test.inventory().objects.find(o=>o.kind==='egg')");
  assert.equal(egg.key,"flag348");
  assert.equal(egg.opened,false);
  const near=await approach(egg.x-62);
  assert.ok(near.enemies.every(e=>e.y>=1200));
  assert.equal((await wave()).index,0);
  await shot("field-egg");
  await press("KeyJ",30);
  await tick(10);
  await wait("__test.wave().alive===14 && !__test.wave().pending");
  const w=await wave();
  assert.equal(w.index,1);
  assert.equal(w.locked,false);
  assert.equal((await tick(0)).enemies.filter(e=>e.maxHp===144).length,9);
  const saved=await ev("JSON.parse(localStorage.getItem('odin.room.1.mercedes')).inventory");
  const drops=saved.opened.flag348;
  assert.deepEqual(drops[0],{id:414,count:8,grade:0});
  assert.ok(drops.length<=2 && (drops.length===1 || drops[1].id===415));
  await wait("__test.groundItems().some(d=>d.id===414 && d.visible)");
  if (await ev("__test.audio().loaded")) assert.equal(await ev("__test.sfx().RE_OBJ_break_su"),1);
  await tick(1);
  await shot("field-egg-open");
  await go(base+"resume=1");
  await tick(16);
  await wait("__test.wave().alive===14");
  assert.equal((await wave()).locked,false);
  assert.ok(!await ev("__test.inventory().objects.some(o=>o.kind==='egg' && !o.opened)"));
  assert.equal(await ev("__test.groundItems().filter(o=>o.id===414).length"),1);
  assert.deepEqual(await ev("__test.inventory().opened.flag348"),drops);
  assert.equal(await ev("__test.rating()"),null);
  console.log("PASS mercedes 131, 3+11, 9 SH actors, egg hit, 8G drop, open exits, reload");
}
try {
  await b.resize(960,540);
  const failures=[];
  for(const [name,run] of Object.entries({
    "--gwen":()=>test("gwen",31,5),
    "--cornelius":()=>test("cornelius",129,10),
    "--nest":nest,
  })) {
    if (cases.length && !cases.includes(name)) continue;
    try {await run();}
    catch(e) {console.error(name,e);failures.push(e);}
  }
  if (failures.length) throw new AggregateError(failures,"field checks failed");
  assert.deepEqual(b.errors,[]);
} finally {await b.close();}
