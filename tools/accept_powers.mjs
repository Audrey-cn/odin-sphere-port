#!/usr/bin/env node
import {openGame} from "./playtest_browser.mjs";
import {activateDoor} from "./playtest_door.mjs";
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {readJsonDisk} from "./lib/disk-json.mjs";
const b=await openGame({freezeAtStart:true});
const {ev,send,go,wait,shot,resize}=b;
const tap=async code=>{for(let type of ["keyDown","keyUp"])await send("Input.dispatchKeyEvent",{type,code,key:code})};
const tick=n=>ev("__test.advance("+n+")");
const hold=(code,pressed=true)=>ev("__test.setKey('"+code+"',"+pressed+")");
const bag=()=>ev("__test.inventory()");
const route=()=>ev("__test.route()");
try{
  await resize(960,540);
  // Use the mapped door from the neighbouring battlefield. Keep the
  // original main-story node and entrance across the tutorial and reload.
  await go("?campaign=gwen&reading=1&node=0");
  await activateDoor(b,"PORTAL02");
  await wait('__test.route().interlude===7 && !__test.route().switching');
  assert.equal((await route()).arrival,"PORTAL01");
  assert.equal((await route()).scene,"Area54_a_44");
  await tick(2);await shot("psypher-start");
  const chest=(await bag()).objects.find(o=>o.kind==="chest");
  await hold("ArrowRight");
  const start=await tick(0);
  await tick(Math.round((chest.x-start.x-90)/2.75));
  await hold("ArrowRight",false);await tick(16);await shot("psypher-approach");
  await hold("KeyJ");await tick(18);await hold("KeyJ",false);await tick(70);
  assert.equal((await bag()).opened.flag255[0].id,421);await shot("psypher-open");
  await hold("ArrowRight");await tick(49);await hold("ArrowRight",false);
  await hold("ArrowDown");await tick(4);await hold("ArrowDown",false);await tick(159);
  assert.equal((await bag()).prisms[6],1);await shot("psypher-prism");
  const resume="?campaign=gwen&reading=1&resume=1";
  await go(resume);await tick(2);
  assert.equal((await route()).interlude,7);
  assert.equal((await bag()).opened.flag255[0].count,0);
  await tap("Escape");await wait("document.querySelector('.pause-stage.drawn')");
  await tap("Enter");await wait("document.querySelector('.skill-node img')?.naturalWidth");
  assert.equal(await ev('document.querySelector(".skill-name").textContent'),"寒冰彈");
  await shot("psypher-select");
  await tap("Enter");await tap("Enter");await tap("Escape");await tap("Escape");await tick(3);
  assert.equal((await bag()).powers.current,6);assert.equal((await bag()).prisms[6],undefined);
  assert.equal((await bag()).powers.pp,17);await shot("psypher-cast");
  // Queue the newly learned shortcut just before the ordinary strike's
  // recovery. The teaching spell must start once, on the first free tick.
  await tap("KeyJ");await tick(22);
  await tap("KeyC");
  assert.equal((await tick(4)).state,"ATTACK");
  assert.equal((await tick(1)).state,"POWER_6");
  const samples=[];
  for(let i=0;i<9;i++){
    await tick(10);
    samples.push(await ev("__test.motion().ice"));
    if(i===5)await shot("psypher-ice");
  }
  assert.equal(Math.max(...samples),6);
  assert.equal((await bag()).powers.pp,12);
  await tick(235);
  await wait('!__test.route().switching && __test.route().scene==="Area04_13_R"');
  assert.equal((await route()).arrival,"PORTAL01");
  assert.equal((await route()).step,7);
  await go(resume);
  assert.equal((await route()).scene,"Area04_13_R");
  assert.equal((await bag()).powers.pp,12);
  console.log("PASS original portal, interlude, chest, reload, learn, shot, return",samples);
  // Exercise the remaining exported skills in a separate synthetic save.
  for(const hero of ["gwen","cornelius","mercedes","oswald","velvet"]) {
    const sheet=readJsonDisk("data/web/powers/"+hero+".json");
    await go("?campaign="+hero+"&mode=explore");
    for (const [id,entry] of Object.entries(sheet.powers)) {
      await ev(`{
        const key="odin.room.1.${hero}",save=JSON.parse(localStorage.getItem(key));
        save.inventory.powers={current:${id},ranks:{"${id}":1},pp:99,pow:10000};
        localStorage.setItem(key,JSON.stringify(save));
      }`);
      await go("?campaign="+hero+"&resume=1");
      const before=(await bag()).powers;
      await tap("KeyC");
      const active=entry.windows[entry.ground][0][0];
      await tick(active+1);
      const motion=await ev("__test.motion()");
      assert.equal(motion.name,entry.ground);
      assert(motion.hit && motion.layers>0 && !motion.hidden);
      const after=(await bag()).powers;
      assert.equal(after.pp,before.pp-entry.pp);
      assert.equal(after.pow,before.pow-entry.powRaw);
      await shot("power-"+id);
      if(entry.rapid){
        assert.equal(motion.rapid,1);
        assert.equal(motion.bolts,0);
        await tick(32);
        assert.equal(await ev("__test.motion().rapid"),9);
        await shot("psypher-rapid");
      }
      await tick(sheet.anims[entry.ground].frames+(entry.rapid?.life||120));
      assert.equal(await ev("__test.motion().rapid"),0);
      assert.equal(await ev("__test.motion().ice"),0);
      assert(!String(await ev("__test.motion().name")).startsWith("POWER"));
      console.log("PASS",hero,id,"contact at",active,"PP",after.pp,"POW",after.pow);
    }
  }
  assert.deepEqual(b.errors,[]);
} finally {await b.close();}
