#!/usr/bin/env node
// Wait for all AppearCamR markers, even when an earlier kill is possible.
// Test a new isolated save. Only movement and attack keys drive the battles.
import {openGame} from "./playtest_browser.mjs";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {FlightTimeline} from "../src/js/flight-stage.js";
import {activateDoor} from "./playtest_door.mjs";
import {readJsonDisk} from "./lib/disk-json.mjs";
const file=name=>readJsonDisk(new URL("../data/web/"+name+".json",import.meta.url));
const data=file("flight-stages"),reg=file("shooters/manifest");
const growth=file("growth/manifest"),levels=file("levels");
for(const [id,s] of Object.entries(data.stages)) {
  const time=new FlightTimeline(data,s);
  for(let i=0;i<60;i++) assert.deepEqual(time.next(),[]);
  const seen=[],changes=[];
  while(time.index<s.order.length || time.pending.length) {
    const start=time.index;
    const emitted=time.next();
    if (start!==time.index) {
      for(const i of s.order.slice(start,time.index)){
        assert(s.units[i].at<time.right);
        if(s.units[i].name==="SCROLLSPD")changes.push([time.goal,time.ramp]);
      }
    }
    for (const {unit:u,copy} of emitted) if (u.rig) {
      assert.equal(u.rig,reg.byClass[u.classId+":"+u.variant]);
      seen.push([u.sourceIndex,copy]);
    }
    assert(time.tick<6000);
  }
  assert.deepEqual(changes,s.scroll.map(c=>[c.speed,c.frames]));
  assert.equal(new Set(seen.map(String)).size,reg.rooms[id].expanded);
  time.clear();
  for(let n=0;n<180;n++) time.coast();
  assert.equal(time.phase,"clear");
  for(let n=0;n<1600 && time.phase==="clear";n++) time.coast();
  assert.equal(time.phase,"out");
  assert.equal(time.speed,0);
  console.log("PASS source timeline",id,time.emitted,"actors",changes);
}
const b=await openGame({freezeAtStart:true});
const {ev,go,shot}=b;
const tick=n=>ev("__test.advance("+n+")");
try {
  await b.resize(960,540);
  for(const [i,s] of Object.entries(data.stages)){
    await go("?campaign=mercedes&node="+i+"&story=0");
    assert.equal((await ev("__test.flight()")).phase,"in");
    const old=await ev("JSON.parse(localStorage.getItem('odin.room.1.mercedes'))");
    assert(!old.won.includes(+i));
    // The isolated direct entry starts at level 1. Test the complete
    // timeline at the actual OEB level, with the starting weapon and no
    // equipment. The full walk separately earns all XP through play.
    const level=levels.rooms[s.oeb].level;
    old.inventory.xp=growth.levels[level-1].exp;
    old.hp=growth.heroes.mercedes.hp[level-1];
    await ev("localStorage.setItem('odin.room.1.mercedes',"+JSON.stringify(JSON.stringify(old))+")");
    await go("?campaign=mercedes&resume=1&story=0");
    assert.equal(await ev("__test.inventory().stats.level"),level);
    assert.equal(await ev("__test.route().step"),+i);
    console.log("flight fixture",i,"level",level,"XP",old.inventory.xp);
    await tick(60);
    assert.equal((await ev("__test.flight()")).at,0);
    const start=await tick(20);
    const key=(name,down)=>ev('__test.setKey("'+name+'",'+down+')');
    await key("KeyW",true);await key("ArrowRight",true);
    const moved=await tick(10);
    assert(Math.abs(moved.y-start.y-10*9.8/Math.SQRT2)<.01);
    await key("KeyW",false);await key("ArrowRight",false);
    await key("KeyL",true);await key("KeyS",true);
    const dash=await tick(5);
    assert(Math.abs(moved.y-dash.y-5*12.8)<.01);
    await key("KeyL",false);await key("KeyS",false);
    const seen=new Set();
    let last,dead=false,exit=false;
    for(let n=0;n<4500;n++){
      const info=await ev(`(()=>{
        const t=__test;
        for(let n=0;n<${last?.at===s.units.length && last?.phase==="play"?48:8};n++){
          const f=t.flight();
          if (!f) return null;
          const b=f.boss,r=t.advance(0,false);
          const attack=b && b.hp>0 && f.at===${s.units.length};
          const y=attack?(b.y1+b.y2)/2-87:425;
          t.setKey("KeyW",y-r.y>16);
          t.setKey("KeyS",y-r.y< -16);
          t.setKey("KeyJ",!!attack);
          t.advance(1,false);
        }
        return t.flight();
      })()`);
      if(!info)break;
      last=info;
      assert(await ev("!__test.wave().done && document.getElementById('actions').hidden"));
      if (info.boss && info.boss.hp>0 && info.boss.active) {
        const phase=info.boss.phase||101;
        if (!seen.has(phase) && info.boss.y1<720 && info.boss.y2>300 &&
            info.boss.x1<info.camera+360 && info.boss.x2>info.camera-200) {
          await tick(0);await shot("flight-"+i+"-"+phase);
          seen.add(phase);
        }
      }
      if(info.phase==="clear") {
        assert.equal(info.boss.hp,0);
        dead=true;
      }
      if(info.phase==="out"){
        assert(info.after>180 && info.speed===0);
        exit=true;
      }
    }
    for (const k of ["KeyS","KeyW","KeyJ"]) await key(k,false);
    console.log(i,[...seen],JSON.stringify(last));
    assert(dead && exit);
    assert.equal(last.at,s.units.length);
    assert.equal(last.spawned,reg.rooms[i].expanded);
    assert.equal(await ev("__test.flight()"),null);
    assert((await ev("__test.wave()")).done);
    await tick(180);await tick(131);
    await ev("document.getElementById('stageReward').click()");
    await b.wait("!document.getElementById('stageReward')");
    const end=await tick(5);
    assert(end.grounded && end.x<s.exit.x-460);
    await shot("flight-"+i+"-clear");
    const chest=await ev("__test.inventory().objects.find(o=>o.reward)");
    assert(chest && !chest.opened && Math.abs(chest.x-s.exit.x-data.clear.chest[0])<.1);
    assert(Math.abs(chest.x-end.x-185)<.1 && Math.abs(chest.y-end.y)<100);
    await key("ArrowRight",true);
    let walk=end;
    for (let t=0;t<70 && chest.x-walk.x>70;t++) walk=await tick(1);
    await key("ArrowRight",false);await tick(12);
    const opened=()=>ev("__test.inventory().objects.some(o=>o.reward && o.opened)");
    // A flat shot can pass over a low box on the descending ramp.
    await key("KeyS",true);await key("KeyJ",true);await tick(3);
    await key("KeyJ",false);await tick(5);
    assert.equal((await ev("__test.motion()")).name,"SLIDE");
    await key("KeyS",false);await tick(50);
    assert(await opened(),"reward box must open on an ordinary hit");
    await shot("flight-"+i+"-opened");
    const save=await ev("JSON.parse(localStorage.getItem('odin.room.1.mercedes'))");
    assert(save.won.includes(+i));
    await go("?campaign=mercedes&resume=1&reading=1&story=0");
    assert.equal(await ev("__test.flight()"),null);
    assert.equal((await ev("__test.route()")).step,+i);
    assert(await opened(),"opened reward must survive reload");
    const door=await activateDoor(b,s.exit.id);
    assert(!door.lift && !door.battle);
    await b.wait("!__test.route().switching && __test.route().step==="+s.exit.target);
    if (s.exit.target===133) {
      const at=await tick(0);
      const air=file("village/arrivals").entries.mercedes[133].PORTAL01;
      assert(!at.grounded && at.state==="JUMP" && Math.abs(at.y+air.y)<.01);
      const landing=await ev(`(()=>{let r=__test.advance(0,false);for(let n=0;n<200 && !r.grounded;n++)r=__test.advance(1,false);return r})()`);
      assert(landing.grounded && Math.abs(landing.y-air.floor)<1);
      console.log("PASS airborne arrival from PORTAL_CLEAR",at.y,landing.y);
    }
    console.log("PASS clear, local reward, save, reload, next room",s.exit.target);
  }
  assert.deepEqual(b.errors,[]);
} finally { await b.close(); }
