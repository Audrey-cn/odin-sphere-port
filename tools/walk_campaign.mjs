#!/usr/bin/env node
// Advance the actual simulation with walking/attacking and room actions.
// No place(), no forced kills and no page reloads. Use an isolated CDP profile.
import {activateDoor} from "./playtest_door.mjs";
import {approachSwitch,hearAll,switches} from "./playtest_npc.mjs";
import {openGame} from "./playtest_browser.mjs";
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {readJsonDisk} from "./lib/disk-json.mjs";
const name=process.argv[2] || "gwen", chapter=Number(process.argv[3] || 1);
const count=Number(process.argv[4] || 1), explore=process.argv.includes("--explore");
const route=readJsonDisk("data/web/scenes/route_graph.json").chars[name];
assert.ok(route?.chapters[chapter-1] && count>0 && count+chapter<=8);
// --branches visits every connected room, with round trips through side
// branches and one pause-menu trip to each chapter home. An unpaired
// portal is never used as an implicit connection.
const branches=process.argv.includes("--branches");
const homesOnly=process.argv.includes("--homes");
assert.ok(!(branches && homesOnly),"choose --branches or --homes");
function tour(ch) {
  const seen=new Set(ch.path), steps=[];
  function visit(i) {
    steps.push(i);
    for (const {target} of route.scenes[i].portals) {
      if (!Number.isInteger(target) || seen.has(target)) continue;
      seen.add(target);
      visit(target);
      steps.push(i);
    }
  }
  for (const i of ch.path) visit(i);
  assert.equal(seen.size,ch.reachable);
  assert.equal(steps.at(-1),ch.goal);
  return steps;
}
const chapters=route.chapters.slice(chapter-1,chapter-1+count);
const itinerary=branches ? chapters.flatMap(tour) : [];
const visited=new Set();
const events=(branches || homesOnly) && readJsonDisk("data/web/text/story_events.json").chapters[route.code];
const stores=events && readJsonDisk("data/web/shops/stock.json").rooms;
let homes=0, sideRooms=0, conversations=0, lines=0, shops=0, overheard=0;

const activate=id=>activateDoor(b,id);

async function readEvents(room) {
  const book=events[room.chapter]?.[room.stage];
  if (!book) return;
  for (const event of book.events) {
    const spec=switches[event.id];
    if (spec) {
      await approachSwitch(b,event);
      if (spec.auto) {
        lines+=await hearAll(b,event,event.table??book.table);
        conversations++;
        overheard++;
        continue;
      }
      await b.ev(`document.querySelector('#actions button[data-id="${event.id}"]').click()`);
    } else await activate(event.id);
    await b.wait("__test.story()!==null",5000);
    const story=await b.ev("__test.story()");
    assert.equal(story.table,event.table??book.table);
    assert.equal(story.count,event.lines.length);
    const pages=await b.ev(`(()=>{
      const pages=[];
      while (__test.story() && pages.length <= ${story.count}) {
        pages.push(__test.story().index);
        document.getElementById("story").click();
      }
      return pages;
    })()`);
    assert.deepEqual(pages,event.lines.map((_,i)=>i));
    assert.equal(await b.ev("__test.story()"),null,event.id);
    // Shared G6 dialogue IDs can open different merchants in different rooms.
    const store=stores[room.oeb]?.find(s=>s.event===event.id && s.trigger===event.trigger);
    if (store) {
      await b.wait("document.querySelector('#shop')?.dataset.mode==='main'",10000);
      assert.equal(await b.ev("document.getElementById('shop').dataset.store"),String(store.index),room.oeb);
      for (const type of ["keyDown","keyUp"])
        await b.send("Input.dispatchKeyEvent",{type,key:"Escape",code:"Escape"});
      await b.ev("__test.advance(18,false)");
      assert.ok(await b.ev("!document.getElementById('shop') && !document.body.classList.contains('shopping')"),event.id);
      shops++;
    }
    conversations++;
    lines+=pages.length;
  }
}

async function visitHome(room,start) {
  const home=route.scenes.findIndex(s=>s.chapter===room.chapter && s.home);
  const select=async (label,destination)=>{
    await b.ev(`document.getElementById("pause").click();
      [...document.querySelectorAll("#options button")].find(b=>b.textContent===${JSON.stringify(label)}).click()`);
    await b.wait("__test.route().step==="+destination+" && !__test.route().switching");
  };
  await select("前往据点",home);
  assert.equal((await b.ev("__test.route()")).stage,route.scenes[home].stage);
  await readEvents(route.scenes[home]);
  if (homesOnly) for (const door of route.scenes[home].portals) {
    if (!Number.isInteger(door.target)) continue;
    const side = route.scenes[door.target];
    await activate(door.id);
    await b.wait("__test.route().step==="+door.target+" && !__test.route().switching");
    const info = await b.ev("__test.route()");
    assert.equal(info.stage,side.stage);
    assert.equal(info.scene,side.id);
    await readEvents(side);
    if (side.id==="Area36" || side.id==="Area37") {
      await b.ev("__test.advance(550,false)");
      assert.equal(await b.ev("__test.inventory().kitchen.phase"),"menu");
      for (const code of ["KeyK","KeyF"]) for (const type of ["keyDown","keyUp"])
        await b.send("Input.dispatchKeyEvent",{type,code,key:code});
      await b.ev("__test.advance(550,false)");
    } else await activate(door.targetPortal);
    await b.wait("__test.route().step==="+home+" && !__test.route().switching");
    sideRooms++;
  }
  await select("返回原房间",start);
  homes++;
}

async function checkHomes() {
  // The pause action is the Web adaptation. Both directions of every
  // adjacent room use actual ORB portals with their real destination names.
  for (const [i,ch] of chapters.entries()) {
    await b.go("?campaign="+name+"&chapter="+(chapter+i)+"&mode=explore");
    await b.ev("__test.freeze(true)");
    const loader=await b.loader();
    await visitHome(route.scenes[ch.start],ch.start);
    assert.equal(await b.loader(),loader);
    console.log(name,ch.chapter,{homes,sideRooms,conversations,lines,shops});
  }
  assert.deepEqual(b.errors,[]);
  assert.equal(homes,count);
  const size=route.scenes.filter(r=>chapters.some(ch=>ch.chapter===r.chapter)).length;
  assert.equal(homes+sideRooms,size-chapters.reduce((n,ch)=>n+ch.reachable,0));
  console.log("PASS",JSON.stringify({name,homes,sideRooms,conversations,overheard,lines,shops}));
}

// Optional full route with automatic films. Check order, then scrub to each
// ending rather than bypassing watchDrama or waiting for hours of dialogue.
const cinema=process.argv.includes("--cinema");
assert.ok(!cinema || !homesOnly,"--cinema needs a chapter route");
const book={gwen:"A",cornelius:"B",mercedes:"C",oswald:"D",velvet:"E"}[name];
const films=cinema && readJsonDisk("data/web/drama/manifest.json").chapters;
const seenFilms=[];
const b=await openGame({freezeAtStart:cinema});
async function playGroup(number,kind) {
  const parts=films[book+number][kind];
  assert.ok(parts.length,book+number+" "+kind);
  for(const id of parts) {
    await b.wait(`document.getElementById("theatre")?.dataset.id===${JSON.stringify(id)} && __test.audio().drama`);
    const ended=await b.ev(`(()=>{
      const t=document.getElementById("theatre");
      if (!t.querySelector("select").hidden || !t.dataset.cast && !t.dataset.frame) return false;
      const bar=t.querySelector("input");
      bar.value=bar.max;
      bar.dispatchEvent(new Event("change"));
      return true;
    })()`);
    assert.ok(ended,id);
    seenFilms.push(id);
  }
}
let rooms=0, battles=0, lifts=0, chapterBattles=0;
async function checkCampaign() {
  if (cinema) {
    await b.go("?menu=1&char="+name);
    await b.ev(`document.getElementById("chapter").value="${chapter}";
      document.getElementById("mode").value="${explore?"explore":"battle"}";
      document.getElementById("start").click()`);
    await playGroup(chapter,"start");
    await b.wait(`window.__ready && window.__frozen && window.__test?.route()?.name==="${name}" && location.search.includes("cinema=1")`);
  } else await b.go("?campaign="+name+"&chapter="+chapter+(explore?"&mode=explore":""));
  await b.ev("__test.freeze(true)");
  const loader = await b.loader();
  let expected=route.chapters[chapter-1].start;
  while (true) {
    const room=route.scenes[expected], chapterIndex=route.chapters.findIndex(c=>c.chapter===room.chapter);
    const info=await b.ev("__test.route()");
    assert.equal(info.step,expected);
    assert.equal(info.stage,room.stage);
    assert.equal(info.scene,room.id);
    if (cinema && room.exit && !visited.has(expected)) {
      await playGroup(chapterIndex+1,"boss");
      await b.wait("!__test.motion().viewingDrama");
    }
    if (branches) {
      assert.equal(expected,itinerary[rooms]);
      if (!visited.has(expected)) {
        if (room.entry) await visitHome(room,expected);
        await readEvents(room);
      }
    }
    visited.add(expected);
    const goal=info.actions.find(m=>branches && !room.exit ?
      m.target===itinerary[rooms+1] : m.preferred);
    assert.ok(goal);
    if (!goal.finish) assert.ok(room.portals.some(p=>p.id===goal.id && p.target===goal.target));
    else assert.equal(expected,route.chapters[chapterIndex].goal);
    const result=await activate(goal.id);
    rooms++;
    if (result.battle) battles++;
    if (result.lift) lifts++;
    if (room.exit && result.battle) chapterBattles++;
    if (room.exit) assert.equal(result.battle,!explore,"chapter encounter "+room.id);
    console.log(name,room.chapter,expected,room.id,JSON.stringify(result));
    if (cinema && goal.finish) {
      await playGroup(chapterIndex+1,"end");
      if (goal.target!=null) await playGroup(chapterIndex+2,"start");
      await b.wait("!__test.motion().viewingDrama");
    }
    if (goal.target == null) {
      assert.equal(await b.ev("__test.route().complete && !document.getElementById('overlay').hidden"),true);
      break;
    }
    expected=goal.target;
    await b.wait("__test.route().step==="+expected+" && !__test.route().switching");
    assert.ok(await b.ev("window.__frozen"));
    if (goal.finish && chapterIndex+1===chapter+count-1) {
      assert.equal(expected,route.chapters[chapterIndex+1].start);
      break;
    }
  }
  assert.deepEqual(b.errors,[]);
  assert.equal(await b.loader(),loader,"chapter navigation reloaded the page");
  assert.equal(chapterBattles,explore ? 0 : count);
  if (branches) {
    assert.equal(homes,count);
    assert.equal(rooms,itinerary.length);
    assert.equal(visited.size,chapters.reduce((n,ch)=>n+ch.reachable,0));
  }
  const inventory=await b.ev("__test.inventory()");
  console.log("PASS",JSON.stringify({name,chapter,count,rooms,battles,chapterBattles,lifts,explore,
    level:inventory.stats.level,xp:inventory.xp,rewarded:Object.keys(inventory.rewards).length,
    branches,unique:visited.size,homes,conversations,overheard,lines,shops,films:seenFilms.length}));
}
try {
  await (process.argv.includes("--desktop") ? b.resize(1280,720) : b.resize(854,400,true));
  await (homesOnly ? checkHomes() : checkCampaign());
} catch (error) {
  console.log(await b.ev("__test.route()"));
  await b.shot("walk-failed-"+name);
  throw error;
} finally {await b.close();}
