#!/usr/bin/env node
// Load the affected rooms directly in an isolated exploration session.
// Walk to each switch and open its real conversation. No player placement.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {terrain} from "../src/js/campaign.js";
import {openGame} from "./playtest_browser.mjs";
import {approachSwitch,hearAll,switches} from "./playtest_npc.mjs";
import {readJsonDisk} from "./lib/disk-json.mjs";

const read=p=>readJsonDisk(new URL("../data/web/"+p+".json",import.meta.url));
const graph=read("scenes/route_graph").chars, events=read("text/story_events").chapters;
const {groups,byEvent}=read("npcs/manifest");
const motion=read("scenes/stage_motion").scenes;
// Independently checked on the unflipped first frame of each paired rig.
const leftFacing=new Set(["npc_elfhunter_npc","npc_elfhunter_npc_1","npc_melvin01_npc",
  "npc_warrior_npc","npc_npc01","npc_npc02"]);
const rooms=[];
for (const [hero,route] of Object.entries(graph)) for (const [node,room] of route.scenes.entries()) {
  const book=events[route.code][room.chapter][room.stage];
  if (!book) continue;
  const pairs=book.events.filter(e=>groups[e.id]);
  const singles=book.events.filter(e=>room.units.some(u=>u.npc && u.name===e.trigger &&
    ([7,8,12,14,18,20].includes(u.classId) || (u.classId===10 && u.variant===0))));
  if (pairs.length || singles.length) rooms.push({hero,node,room,book,pairs,singles});
}
assert.deepEqual([rooms.flatMap(r=>r.pairs).length, rooms.flatMap(r=>r.singles).length],[19,30]);

const b=await openGame({freezeAtStart:true});
let paired=0,loaded=0,pages=0,passing=0,automatic=0;
const snapshot=()=>b.ev(`__scene.children.filter(g=>g.name.startsWith("npc:")).map(g=>{
  let layers=0;
  g.traverse(m=>{if (m.isMesh && m.visible && m.material.map?.image?.width) layers++});
  return {id:g.name.slice(4),event:g.userData.event,name:g.userData.speaker,
    x:g.position.x,y:g.position.y,visible:g.visible,loaded:layers>0,
    flip:Math.sign(g.scale.x)};
}).sort((a,b)=>a.x-b.x)`);
const select=(rows,id)=>rows.filter(r=>r.event===id);
const tap=async code=>{
  for (const type of ["keyDown","keyUp"]) await b.send("Input.dispatchKeyEvent",{type,code,key:code});
};
const walk=(sign,steps)=>b.ev(`(()=>{
  const t=__test,key=t.advance(0,false).facing*${sign}>0?"ArrowRight":"ArrowLeft";
  t.setKey(key,true);
  try {return t.advance(${steps});} finally {t.setKey(key,false);}
})()`);
try {
  for (const {hero,node,room,book,pairs,singles} of rooms) {
    if (hero==="oswald") await b.resize(854,400,true);
    else await b.resize(1280,720);
    await b.go("?campaign="+hero+"&mode=explore&node="+node);
    assert.equal(await b.ev("__test.route().step"),node);
    const t=terrain(motion[room.id.toLowerCase()],await b.ev("__test.bounds()"),room.portals);
    const start=await snapshot();
    for (const e of singles) {
      const one=select(start,e.id);
      assert.equal(one.length,1,e.id);
      assert.equal(one[0].id,byEvent[e.id],e.id);
      assert.equal(one[0].name,e.trigger,e.id);
      assert.ok(one[0].loaded,e.id);
      loaded++;
    }
    for (const e of pairs) {
      const id=e.id, members=groups[id], initial=select(start,id);
      assert.equal(initial.length,2,id);
      for (const [i,m] of members.entries()) {
        const actor=initial[i], u=room.units.find(v=>v.name===m.name);
        const face=u.mode===1?1:-1;
        assert.equal(face,i===0?1:-1,id+" source side");
        assert.deepEqual([actor.id,actor.name,actor.x,actor.flip],
          [m.id,u.name,u.x,leftFacing.has(m.id)?-face:face],id);
        assert.ok(actor.loaded && Math.abs(actor.y-2-t.support(u.x,100-u.y))<.01,id);
      }
      if (id==="A1_1_1") await tap("ShiftRight"); // unlock audio before walking in
      await approachSwitch(b,e);
      const near=select(await snapshot(),id);
      assert.deepEqual(near,initial.map(a=>({...a,visible:true})),id+" approach");
      if (switches[id].auto) {
        if (id==="D2_1_2") {
          const before=await b.ev("__test.ambient()");
          await b.resize(400,854,true);
          await b.wait("document.body.classList.contains('rotate')");
          await b.ev("__test.advance(120,false)");
          assert.deepEqual(await b.ev("__test.ambient()"),before);
          await b.resize(854,400,true);
          await b.wait("!document.body.classList.contains('rotate')");
        }
        await b.ev("__test.advance(60)");
        assert.deepEqual(select(await snapshot(),id),near,id+" listening");
        if (id==="D3_1_4") assert.equal(await b.ev("__test.audio().voiceId"),null);
        if (process.env.ODIN_OUTPUT && ["A1_1_1","A2_1_5","D2_1_2"].includes(id)) await b.shot("npc-"+id);
        if (id==="A1_1_1") {
          await b.wait("__test.audio().voiceId==='A1_1_1' && __test.audio().playing && __test.audio().voice>0",6000);
          const before=await b.ev("__test.ambient()");
          await tap("KeyP");
          assert.ok(await b.ev("__test.route().paused && !__test.audio().playing"));
          await b.ev("__test.advance(240,false)");
          assert.deepEqual(await b.ev("__test.ambient()"),before);
          await tap("KeyP");
          await b.wait("__test.audio().playing && !__test.route().paused");
          assert.ok(Math.abs((await walk(-1,18)).x-e.x)>180);
          assert.ok(await b.ev("!__test.ambient() && !__test.story() && !__test.audio().voiceId"));
          await approachSwitch(b,e);
        }
        passing+=await hearAll(b,e,e.table??book.table);
        assert.deepEqual(select(await snapshot(),id),near,id+" finished");
        automatic++;
        paired++;
        continue;
      }
      const button=`document.querySelector('#actions button[data-id="${id}"]')`;
      await walk(1,3);
      const away=await walk(-1,1);
      assert.ok(Math.abs(away.x-e.x)<180 && !await b.ev("!!"+button),id+" wrong direction");
      const facing=await walk(-1,1);
      assert.ok((e.x-facing.x)*facing.facing>0 && await b.ev("!!"+button),id+" facing");
      if (id==="D1_1_3") {
        const point=await b.ev(`(()=>{
          const r=${button}.getBoundingClientRect();
          return {x:r.x+r.width/2,y:r.y+r.height/2};
        })()`);
        await b.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[point]});
        await b.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
      } else if (id==="C1_1_1") {
        assert.equal(await b.ev(button+".getAttribute('aria-pressed')"),"true",id);
        await tap("KeyF");
      } else await b.ev(button+".click()");
      const story=await b.wait("__test.story()",5000);
      assert.deepEqual([story.table,story.count,story.index],[e.table??book.table,e.lines.length,0],id);
      // Include sixty fixed ticks and the real animation loop. A single
      // partner would drift toward the hero over successive rendered frames.
      const settled=await b.ev("__test.advance(60)");
      assert.deepEqual([settled.x,settled.facing],[facing.x,facing.facing],id+" hero");
      assert.deepEqual(select(await snapshot(),id),near,id+" after sixty ticks");
      if (hero==="oswald")
        assert.ok(await b.ev("document.getElementById('story').getBoundingClientRect().bottom<innerHeight*.4"),id);
      await b.ev("__test.freeze(false)");
      const frames=await b.ev("__dbg.frames");
      await b.wait("!document.hidden && __dbg.frames>="+(frames+4),10000);
      await b.ev("__test.freeze(true)");
      assert.deepEqual(select(await snapshot(),id),near,id+" dialogue");
      if (process.env.ODIN_OUTPUT && ["C1_1_1","D1_1_3"].includes(id)) await b.shot("npc-"+id);
      for (let i=0;i<story.count;i++) {
        assert.equal(await b.ev("__test.story()?.index"),i,id);
        await b.ev('document.getElementById("story").click()');
        pages++;
      }
      assert.equal(await b.ev("__test.story()"),null,id);
      await b.ev("__test.advance(5,false)");
      assert.deepEqual(select(await snapshot(),id),near,id+" closed");
      paired++;
    }
    console.log(hero,node,"pairs",pairs.length,"singles",singles.length);
  }
  assert.deepEqual(b.errors,[]);
  assert.deepEqual([paired,automatic,pages+passing,loaded],[19,9,86,30]);
  console.log("PASS",rooms.length,"rooms",paired-automatic,"manual",pages,"pages",
    automatic,"ambient",passing,"lines",loaded,"singles");
} finally {
  await b.close();
}
