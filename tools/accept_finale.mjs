#!/usr/bin/env node
// Start with a simulated five-book clear in disposable storage. All five
// battles use live movement, hit windows, enemies and door interaction.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {openGame} from "./playtest_browser.mjs";
import {activateDoor} from "./playtest_door.mjs";
import {readJsonDisk} from "./lib/disk-json.mjs";
const load=path=>readJsonDisk(new URL("../data/web/"+path,import.meta.url));
const f=load("story-flow.json"),bosses=load("finale/manifest.json"),growth=load("growth/manifest.json");
// B (fixture): the simulated five-book clear represents finished books, so each
// character enters《終焉》grown. The last Ragnarok arena is level 50
// (levels.json Ragnarok_ARRANGE00 level=50) and class 38:1 has 19838 table HP;
// a fresh level-1 hero is clamped to 1 damage and can never finish. Seed the
// level-50 cumulative EXP from the growth manifest instead of weakening the boss.
const LEVEL=50;
const b=await openGame({freezeAtStart:true});
const {ev,send,wait,go,shot,resize}=b;
const tap=async code=>{
  for(const type of ["keyDown","keyUp"]) await send("Input.dispatchKeyEvent",{type,code,key:code});
};
const page=name=>wait('window.__ready && document.querySelector(".game-stage")?.dataset.page==="'+name+'"');
const step=n=>ev('__test.advance('+n+')');
const click=id=>ev('document.getElementById("'+id+'").click()');
const skip=async id=>{
  await wait('document.getElementById("theatre")?.dataset.id==="'+id+'"');
  await tap("Escape");
};
const openBook=async id=>{
  await page("attic");await click("book-"+id);await step(430);
  await tap("ArrowUp");await step(398);await page("ask");
  await tap("Enter");
};
try {
  await resize(960,540);await go("?menu=0&boot=0");
  await ev(`(()=>{
    localStorage.setItem("odin.story.1",'[]');
    for(const [id,v] of Object.entries(${JSON.stringify(Object.fromEntries(Object.entries(load("scenes/route_graph.json").chars).map(([k,r])=>{
      const node=r.chapters.at(-1).goal,{stage,id,chapter}=r.scenes[node];
      return [k,{node,stage,id,chapter,complete:true,won:[node],visited:[node],
        healthVersion:2,hp:growth.heroes[k].hp[LEVEL-1],inventory:{xp:growth.levels[LEVEL-1].exp}}];
    }))) }))
      localStorage.setItem("odin.room.1."+id,JSON.stringify(v));
  })()`);
  const saves=()=>ev('Object.keys(localStorage).filter(k=>k.startsWith("odin.room.")).sort().map(k=>localStorage.getItem(k))');
  const original=await saves();
  assert.equal(original.length,5);
  const choices=[...f.finale.prophecy];
  const wrong=process.argv.includes("--alternate");
  if (wrong) [choices[0],choices[1]]=[choices[1],choices[0]];
  const first=Number(process.argv.find(k=>k.startsWith("--from="))?.split("=")[1]??0);
  if (!first) {
    await go("?menu=0&boot=0");
    await tap("Enter");await tap("ArrowDown");await tap("Enter");await page("load");
    await click("save-ragnarok");await page("attic");await step(20);await shot("six-books");
    await openBook("ragnarok");await skip(f.finale.prologue[0]);
  } else {
    await ev(`localStorage.setItem("odin.ragnarok.1", JSON.stringify({won:${JSON.stringify(choices.slice(0,first))}}))`);
    await go("?menu=0&boot=0&attic=5&select=1");
  }
  for(let i=first;i<5;i++) {
    const id=choices[i],row=f.finale.battles[i],u=row.units[0];
    const kind=bosses.byClass[u.classId+":"+u.variant];
    await page("selection");await step(60);
    assert.equal(await ev("document.querySelectorAll('.choose-hero').length"),5-i);
    await shot("selection-"+i);
    await click("choose-"+id);await skip(row.before[id]);
    await wait('window.__ready && window.__test.route()?.stage==="'+row.stage+'"');
    await wait('__test.wave()?.alive>0');
    const start=await step(2);
    assert.equal(start.enemy.kind,kind);
    // Fixture check: the seeded save must actually reach the boss level.
    const hero=await ev("__test.inventory().stats");
    assert.equal(hero.level,LEVEL);
    console.log("START",row.stage,kind,"hero",id,"level",hero.level,"hp",hero.maxHp,
      "boss",start.enemy.kind,"hp",start.enemy.hp,"at",start.enemy.x,start.enemy.y);
    await shot("battle-"+i);
    const result=await activateDoor(b,"finish");
    assert(result.steps && result.battle);
    await skip(row.after[id]);
    console.log("PASS",row.stage,kind,result);
  }
  const ending=wrong?f.finale.failed:f.finale.ending;
  await skip(ending[0]);await page("attic");await step(12);
  assert.deepEqual(await saves(),original);
  assert.equal(await ev('!!document.querySelector("#book-epilogue")'),!wrong);
  if (!wrong) {
    await shot("seven-books");
    await openBook("epilogue");await skip(f.finale.credits[0]);
    await wait('!document.querySelector("#theatre")');
  }
  assert.deepEqual(b.errors,[]);
  console.log("PASS",ending,"return to attic, no regular saves changed");
} finally {await b.close();}
