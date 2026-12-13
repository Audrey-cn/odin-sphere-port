#!/usr/bin/env node
// Fresh title, real doors, no forced loot, teleports or kills. Default: Gwen.
// --chapters=3 stops after the fourth chapter's opening and autosave.
// --all-books continues in the same context and writes private test backups.
// Only --all-books --resume-from=<test backup> restores storage at startup.
import assert from "node:assert/strict";
import {readFileSync,mkdirSync,mkdtempSync,writeFileSync,renameSync,appendFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {openGame} from "./playtest_browser.mjs";
import {keyRoute} from "../src/js/keys.js";
import {depart,fieldPath,world,locks} from "./playtest_departure.mjs";
import {activateDoor} from "./playtest_door.mjs";
import {farm} from "./playtest_farm.mjs";
import {selectSlot} from "./playtest_ring.mjs";
import {progressAt} from "../src/js/growth.js";
import {readJsonDisk} from "./lib/disk-json.mjs";

const read=path=>readJsonDisk(new URL("../data/web/"+path+".json",import.meta.url));
const flow=read("story-flow"), graphs=read("scenes/route_graph").chars;
const heroes=["gwen","cornelius","mercedes","oswald","velvet"];
const books=[...heroes,"ragnarok","epilogue"];
const growth=read("growth/manifest");
const {interludes,crates,items}=read("loot/manifest"), {lessons}=read("mix/manifest");
const cooking=read("cooking/manifest");
const cards=read("drama-ui/index").books;
const args=process.argv.slice(2);
const heroArg=args.find(a=>a.startsWith("--hero="))?.slice("--hero=".length);
const seed=args.find(a=>a.startsWith("--seed="))?.slice("--seed=".length);
const rest=args.filter(a=>!a.startsWith("--hero=")&&!a.startsWith("--seed="));
const all=rest.includes("--all-books");
const resume=rest.find(a=>a.startsWith("--resume-from="))?.slice("--resume-from=".length);
const count=!all && rest.length ? Number(rest[0].match(/^--chapters=([1-7])$/)?.[1]) : 7;
if (heroArg && !heroes.includes(heroArg))
  throw Error("unknown hero "+heroArg+"; use one of "+heroes.join(","));
if (heroArg && all)
  throw Error("--hero runs one book; do not combine it with --all-books");
if (seed && !heroArg)
  throw Error("--seed is for a single --hero book (unlock the shelf from a completed run)");
if (all ? rest.length!==(resume?2:1) : rest.length>1 || !Number.isInteger(count))
  throw Error("Usage: node tools/walk_reading.mjs [--hero=NAME [--seed=complete.json]] [--chapters=1..7 | --all-books [--resume-from=backup.json]]");
const selected=heroArg?[heroArg]:heroes;
const base=process.env.ODIN_OUTPUT||tmpdir();
if (all) mkdirSync(base,{recursive:true});
const output=all && mkdtempSync(join(base,"odin-reading-"));
function log(...parts) {
  if (output) appendFileSync(join(output,"events.jsonl"),JSON.stringify([new Date().toISOString(),...parts])+"\n",{mode:0o600});
  console.log(...parts);
}
if (output) log("Test directory",output,resume?"restored from "+resume:"fresh");
const history=[],reports=[];
let hero;
const b=await openGame({freezeAtStart:true,commandTimeout:600000});
const {ev,send,wait,loader}=b;
const tick=n=>ev("__test.advance("+n+")");
const hold=(key,on)=>ev("__test.setKey("+JSON.stringify(key)+","+on+")");
const route=()=>ev("__test.route()");
const bag=()=>ev("__test.inventory()");
const storage=k=>ev("JSON.parse(localStorage.getItem("+JSON.stringify(k)+"))");
const save=()=>storage("odin.room.1."+hero);
const click=id=>ev("document.getElementById("+JSON.stringify(id)+").click()");
const page=p=>wait('document.querySelector(".game-stage")?.dataset.page==='+JSON.stringify(p));
const tap=async code=>{
  for (const type of ["keyDown","keyUp"]) await send("Input.dispatchKeyEvent",{type,code,key:code});
};
async function press(code,n) {
  await hold(code,true);
  try {return await tick(n);} finally {await hold(code,false);}
}
async function walk(x,pickup=false) {
  const dx=x-(await tick(0)).x;
  if (Math.abs(dx)>1) await press(dx>0?"ArrowRight":"ArrowLeft",Math.round(Math.abs(dx)/2.75));
  if (pickup) await press("ArrowDown",18);
  else await tick(18);
}

// Let each actual scene begin before seeking via the theatre's own scrubber.
// Escape skips an entire group and would mask a missing chapter intro.
async function films(ids) {
  assert.ok(ids.length);
  for (const id of ids) {
    const film=await wait(`(()=>{
      const t=document.querySelector("#theatre");
      if (!t?.dataset.id || !(+t.dataset.frame>0) || !window.__test?.audio().drama) return;
      const bar=t.querySelector('input[type="range"]');
      if (!bar || bar.disabled || !t.querySelector("select").hidden) return;
      return {id:t.dataset.id,frame:+t.dataset.frame,end:+bar.max};
    })()`);
    assert.equal(film.id,id);
    assert.ok(film.frame<film.end,id+" never played");
    if (!id.startsWith("StaffRoll") && !history.includes(id)) history.push(id);
    log("film",id,film.frame,"/",film.end);
    if (id.startsWith("StaffRoll")) {
      const voice=id==="StaffRollTrue"?"OS_M111_RE":"OS_M112_RE";
      await wait("__test.audio().playing && __test.audio().voiceId==="+JSON.stringify(voice));
    }
    await ev(`(()=>{
      const bar=document.querySelector('#theatre input[type="range"]');
      bar.value=String(+bar.max-2);
      bar.dispatchEvent(new Event("change"));
    })()`);
    await wait(`document.querySelector("#theatre")?.dataset.id!==${JSON.stringify(id)}`);
  }
  // storyQueue records the entire end+start sequence in one operation.
  await wait(`localStorage.getItem('odin.story.1')===${JSON.stringify(JSON.stringify(history))}`);
  assert.deepEqual(await storage("odin.story.1"),history);
}

async function roomAt(n,room,interlude) {
  await wait(`window.__ready && window.__frozen && window.__test?.route()?.step===${n}
    && __test.route().chapter===${JSON.stringify(room.chapter)} && !__test.route().switching
    && __test.route().stage===${JSON.stringify(room.stage)} && !__test.motion().viewingDrama`);
  const info=await route();
  assert.equal(info.name,hero);assert.equal(info.mode,"campaign");
  assert.equal(info.scene,room.id);
  assert.equal(info.interlude,interlude);
  assert.ok(!info.complete && !info.paused && !info.transit);
  assert.equal(await ev("new URLSearchParams(location.search).get('reading')"),"1");
  return info;
}
const stateKeys=/^odin\.(?:(?:room|tutorial)\.1\.(?:gwen|cornelius|mercedes|oswald|velvet)|(?:story|ragnarok)\.1|difficulty)$/;
async function checkpoint(label,position={}) {
  if (!output) return;
  const data=await ev("Object.fromEntries(Object.entries(localStorage).filter(([k])=>"+stateKeys+".test(k)))");
  assert.deepEqual(JSON.parse(data["odin.story.1"]),history);
  const backup={schema:"odin-reading-test@1",source:resume||null,position,reports,data};
  const tmp=join(output,"snapshot.tmp");
  writeFileSync(tmp,JSON.stringify(backup),{mode:0o600});
  renameSync(tmp,join(output,label+".json"));
}
async function start() {
  await b.resize(960,540);
  await b.go();
  await page("boot");
  if (!seed) assert.deepEqual(await ev("Object.keys(localStorage)"),[]);
  let position;
  if (seed) {
    // Dev single-book run: seed the shelf from a completed run, then remove
    // the target hero's save/tutorial/story so the book starts fresh while
    // the other four books remain unlocked.
    const backup=readJsonDisk(seed,"utf8");
    assert.equal(backup.schema,"odin-reading-test@1");
    const data={...backup.data};
    delete data["odin.room.1."+heroArg];
    delete data["odin.tutorial.1."+heroArg];
    delete data["odin.story.1"];
    const base=heroes.find(h=>h!==heroArg && data["odin.room.1."+h] &&
      JSON.parse(data["odin.room.1."+h]).complete);
    assert.ok(base,"seed has no completed hero to load into the attic");
    assert.ok(Object.entries(data).every(([k,v])=>stateKeys.test(k)&&typeof v==="string"));
    await ev("Object.entries("+JSON.stringify(data)+").forEach(([k,v])=>localStorage.setItem(k,v))");
    await b.go(); await page("boot");
    await tap("Escape"); await page("title");
    await tap("Enter"); await page("menu");
    await tap("ArrowDown"); await tap("Enter"); await page("load");
    await click("save-"+base);
    await page("attic"); await tick(300);
    return null;
  }
  if (resume) {
    // Never touch another tab. openGame created an empty private browser context.
    const backup=readJsonDisk(resume,"utf8");
    assert.equal(backup.schema,"odin-reading-test@1");
    assert.ok(Object.entries(backup.data).every(([k,v])=>stateKeys.test(k)&&typeof v==="string"));
    reports.push(...backup.reports);
    history.push(...JSON.parse(backup.data["odin.story.1"]));
    position=backup.position;
    assert.ok(reports.length<=heroes.length);
    for (const [i,r] of reports.entries()) {
      assert.equal(r.hero,heroes[i]);
      assert.ok(JSON.parse(backup.data["odin.room.1."+r.hero]).complete);
    }
    await ev("Object.entries("+JSON.stringify(backup.data)+").forEach(([k,v])=>localStorage.setItem(k,v))");
    await b.go();await page("boot");
  }
  await tap("Escape");await page("title");
  await tap("Enter");await page("menu");
  assert.ok(await ev("!!document.querySelector('#newGame[aria-current=true]')"));
  if (resume) {
    await tap("ArrowDown");await tap("Enter");await page("load");
    await click("save-"+(position.hero || (reports.length===5?"ragnarok":reports.at(-1).hero)));
  } else await tap("Enter");
  await page("attic");await tick(300);
  return position;
}
async function openBook(id) {
  await page("attic");
  await click("book-"+id);
  await tick(440);await page("carry");
  await tap("ArrowUp");await tick(410);await page("ask");
  assert.equal(await ev("document.querySelector('.question').textContent"),flow.text[872+books.indexOf(id)]);
  await tap("Enter");
}
async function pageTurn(chapter,act) {
  const row=cards[hero][chapter][act];
  if (!row.default) return;
  const data=await wait(`(()=>{
    const c=document.getElementById("drama-card");
    if (!c?.dataset.kind || !(Number(c.dataset.frame)>0)) return;
    return {...c.dataset};
  })()`);
  assert.deepEqual([data.hero,+data.chapter,+data.act,data.location,data.script],
    [hero,chapter,act,row.default.page,row.script]);
  log("card",hero,chapter,act,data.location,data.script);
  await tap("Enter");
}
async function tutorial() {
  const book=flow.books[hero];
  await pageTurn(0,1);
  await films(book.prologue);
  await pageTurn(0,2);
  for (const [n,room] of flow.tutorials[hero].entries()) {
    const info=await roomAt(n,room);
    assert.equal(await save(),null);
    assert.equal((await storage("odin.tutorial.1."+hero)).node,n);
    const hint=await ev("document.getElementById('lesson').textContent");
    assert.ok(hint && !/##|@/.test(hint),hint);
    const door=info.actions.find(a=>a.preferred);
    assert.ok(door,room.stage);
    if (!door.finish) assert.equal(door.target,n+1);
    const result=await activateDoor(b,door.id,{collectRewards:true});
    assert.ok(result.steps>0);
    log("tutorial",n,room.stage,result);
  }
  if (hero==="gwen") {
    await wait("document.querySelector('#difficulty')?.dataset.art==='ready'");
    await tick(30);
    const current=()=>ev("document.querySelector('#difficulty [aria-current=true]').textContent");
    if (await current()==="SWEET") await tap("ArrowDown");
    assert.equal(await current(),"NORMAL");
    await tap("Enter");
    await tick(72);
  }
  await pageTurn(0,3);
  await films(book.afterTutorial);
  await pageTurn(1,1);
  await startChapter(1);
}
async function startChapter(n) {
  await depart(b,hero,n,log);
  await pageTurn(n,2);
  await films(flow.books[hero].chapters[n-1].start);
  await pageTurn(n,3);
}
async function psypher() {
  const chest=(await bag()).objects.find(o=>o.kind==="chest");
  assert.ok(chest);
  await walk(chest.x-90);
  await press("KeyJ",18);await tick(70);
  assert.equal((await bag()).opened.flag255[0].id,421);
  await press("ArrowRight",49);await press("ArrowDown",4);await tick(159);
  assert.equal((await bag()).prisms[6],1);
  assert.equal((await route()).courseStage,"prism");
  await tap("Escape");await wait("document.querySelector('.pause-stage.drawn')");
  if (!await ev('document.querySelector("#list-0")?.getAttribute("aria-current")==="true"')) await tap("ArrowDown");
  await tap("Enter");
  await wait("document.querySelector('.skill-node img')?.naturalWidth");
  assert.equal(await ev("document.querySelector('.skill-name').textContent"),"寒冰彈");
  for (const key of ["Enter","Enter","Escape","Escape"]) await tap(key);
  await tick(3);
  const learned=await bag();
  assert.equal(learned.powers.current,6);assert.equal(learned.prisms[6],undefined);
  await tap("KeyC");await tick(1);
  let count=0;
  for (let i=0;i<9;i++) {
    await tick(10);
    count=Math.max(count,await ev("__test.motion().ice"));
  }
  assert.equal(count,6);assert.equal((await bag()).powers.pp,learned.powers.pp-5);
  assert.equal((await route()).courseStage,"cast");
  await tick(235);
}
async function mix(room) {
  const {oeb}=room,s=lessons[oeb];
  const crate=(await bag()).objects.find(c=>c.kind==="crate");
  assert.ok(crate);
  if (s.variant) {
    const {x,phase}=(await bag()).plant;
    assert.equal(phase,"buried");
    await walk(x-72);await press("KeyJ",26);await tick(21);
    assert.notEqual((await bag()).plant.phase,"buried");
    await press("KeyJ",110);await tick(60);
    const drop=(await bag()).opened[oeb+"#"+s.mandrakeIndex]?.[0];
    assert.equal(drop?.id,245);
    await walk(drop.where[0]+44,true);
    assert.ok((await bag()).carried[245]);
  }
  await walk(crate.x-79);await press("KeyJ",18);await tick(65);
  await walk(crate.x-40,true);await tick(18);await walk(crate.x+48,true);
  const before=await bag(), source=crates[oeb][0];
  assert.equal((await route()).courseStage,"blend",JSON.stringify(before.carried));
  assert.ok(before.opened["flag"+source.saveFlag].every(v=>!v.count));
  if (s.formulaId) assert.equal(before.archive[13],1);
  await tap("KeyI");await wait("document.querySelector('#itemRing[data-ring=ready]')");
  await tap("KeyJ");
  if (s.materials[0].count===2) {
    await tap("KeyJ");await tap("KeyJ");
  }
  await tap("KeyF");await tick(4);
  const expected={...before.carried};
  for (const r of [s.base,...s.materials]) {
    assert.ok(expected[r.id]>=r.count);
    if (!(expected[r.id]-=r.count)) delete expected[r.id];
  }
  const result=s.result,key=result.id+"@"+result.grade+"+"+result.points;
  expected[key]=(expected[key]||0)+1;
  assert.deepEqual((await bag()).carried,expected);
  assert.equal((await route()).courseStage,"mixed");
  log("mix",room.stage,key,"total",expected[key]);
  await tick(180);
}
async function cook() {
  const before=await bag(),k=before.kitchen,box=before.objects.find(o=>o.kind==="crate");
  assert.ok(box && k?.phase==="bell");
  await walk(k.x-79);await press("KeyJ",18);await tick(316);
  assert.equal((await bag()).kitchen.phase,"ready");
  await walk(box.x+76);await press("ArrowLeft",2);
  await press("KeyJ",18);await tick(70);
  await walk(box.x+44,true);await tick(18);await walk(box.x-44,true);
  const stocked=await bag();
  assert.equal(stocked.carried[212],(before.carried[212]||0)+1);
  assert.equal(stocked.archive[130],1);
  await walk(k.x-83);await tick(20);
  assert.equal((await route()).courseStage,"chef");
  await tap("KeyF");
  for (const _ of cooking.first.gwen) await tap("KeyF");
  await wait("document.querySelector('#cookMenu')");
  await tap("KeyF");await tap("KeyF");
  await wait("document.body.classList.contains('dining') && !document.querySelector('#cookMenu')");
  // Hold the ordinary fast-eat input while sampling the three distinct bites.
  const bites=await ev(`(()=>{
    const t=__test, seen=new Set();
    t.setKey("KeyF",true);
    try {
      for (let n=0;n<720 && document.body.classList.contains("dining");n+=5) {
        t.advance(5,false);
        const {kitchen,carried}=t.inventory();
        if (kitchen.phase==="chew" && kitchen.pose==="HT_EAT_A2" && carried[212]) seen.add(kitchen.bite);
      }
    } finally {t.setKey("KeyF",false);}
    return [...seen];
  })()`);
  assert.deepEqual(bites,[0,1,2]);
  // The final standing frame finishes the meal. The next world tick advances the lesson.
  await tick(1);
  const after=await bag();
  assert.equal((await route()).courseStage,"served");
  assert.equal(after.meals[693],1);
  assert.equal(after.carried[212],before.carried[212]);
  assert.equal(after.xp-stocked.xp,630);
  assert.equal(after.foodHP-stocked.foodHP,5);
  log("meal",cooking.recipes[693].name,bites.length,"bites",after.xp-stocked.xp,"XP");
  await tick(330);
}
// Spend only resources acquired in this isolated run. Menu presses perform
// each upgrade. Preserve recipe ingredients for the cooking lessons.
async function provisions(slot) {
  const power=slot.inventory.powers;
  const weapon=growth.heroes[hero].nodes[0];
  const rank=power.ranks[weapon.id];
  if (power.phozons>=weapon.levels[rank]?.cost) {
    await tap("Escape");
    await wait("document.querySelector('.pause-stage.drawn')");
    await click("list-0");
    await wait("document.querySelector('.skill-node img')?.naturalWidth");
    await ev("document.querySelector('.skill-node').click()");
    let count=0;
    while (await ev("!!document.querySelector('.enhance:not(:disabled)')")) {
      assert(++count<=weapon.levels.length);
      await tap("KeyJ");await tap("KeyJ");
    }
    await tap("Escape");await tap("Escape");
    await tick(2);
    const updated=(await bag()).powers;
    assert.equal(updated.ranks[weapon.id],rank+count);
    log("enhance",hero,rank,rank+count,power.phozons-updated.phozons);
  }
  for (const [key,count] of Object.entries(slot.inventory.carried)) {
    const item=items[key];
    if (item?.kind!=="food" || !(item.effect?.xp>0)) continue;
    for (let n=0;n<count;n++) {
      const before=(await bag()).xp;
      await tap("KeyI");
      await wait('document.querySelector("#itemRing[data-ring=ready]")');
      await selectSlot(ev,tap,key);
      await tap("KeyF");
      // The bite commits on the animation's release marker, not on the key
      // press. Step the whole clip, including EAT_END, so the hero is idle
      // again before the next ring opens.
      await tick(1);
      const eat=await ev(`(()=>{const t=__test;let m=t.itemMotion(),applied=false;
        for(let i=0;i<300;i++){
          m=t.itemMotion();
          if(!m)return {applied,active:false};
          applied=applied||!!m.applied;
          t.advance(1,false);
        }
        return {applied,active:!!t.itemMotion()};})()`);
      assert.ok(eat.applied && !eat.active,item.name);
      const now=(await bag()).xp;
      assert(now>before,item.name);
      log("eat",hero,item.name,now-before,progressAt(growth,hero,now).level);
    }
  }
}
async function campaign(position) {
  const book=flow.books[hero],{scenes,chapters}=graphs[hero],planned=chapters.slice(0,count);
  const {courses=[],visited=[],battles=[],bosses=[]}=position||{};
  const targets=position?.targets||planned.flatMap((c,i)=>fieldPath(hero,i));
  const start=targets[visited.length];
  if (!position) log("key route",hero,targets.length);
  if (position) assert.equal(position.hero,hero);
  await roomAt(start,scenes[start]);
  const chapterLoader=await loader();
  assert.equal(await storage("odin.tutorial.1."+hero),null);
  assert.equal(await ev("localStorage.getItem('odin.difficulty')"),"NORMAL");
  const first=await bag();
  if (!position && hero==="gwen") assert.ok(first.archive[32] && first.foodHP>=2 && first.xp>=30);
  const targetSet=new Set(targets.map(n=>scenes[n].oeb));
  const anchors=new Set(scenes.filter(s=>planned.some(c=>c.chapter===s.chapter)).map(s=>s.oeb));
  const relevant=Object.entries(interludes).filter(([anchor])=>anchors.has(anchor));
  const missing=relevant.filter(([anchor])=>!targetSet.has(anchor)).map(([,v])=>v.stage);
  const next=chapters[count] && fieldPath(hero,count)[0];
  let arrival=position?position.arrival:world.spawn[hero][start];
  for (const [index,n] of targets.entries()) {
    if (index<visited.length) continue;
    const restored=position && index===position.visited.length;
    const room=scenes[n],extra=interludes[room.oeb];
    const ch=chapters.findIndex(c=>c.chapter===room.chapter);
    if (extra && !restored && !courses.includes(extra.tutorialIndex)) {
      const inserted=await roomAt(n,extra,extra.tutorialIndex);
      assert.equal(inserted.arrival,arrival);
      assert.equal((await save()).inLesson,extra.tutorialIndex);
      await tick(2);
      log("course",n,extra.stage);
      if (extra.stage==="PSYPHER") await psypher();
      else if (extra.stage==="MAURY_COOKING") await cook();
      else if (extra.stage.startsWith("MAGIC_MIX_")) await mix(extra);
      else assert.fail("Unhandled tutorial "+extra.stage);
      courses.push(extra.tutorialIndex);
    }
    if (room.exit && !restored) {
      await pageTurn(ch+1,4);
      await films(book.chapters[ch].boss);
      await pageTurn(ch+1,5);
    }
    position=null;
    const info=await roomAt(n,room);
    const slot=await save();
    assert.equal(slot.node,n);assert.equal(slot.explore,false);
    assert.equal(slot.inLesson,undefined);assert.deepEqual(slot.courses,courses);
    assert.equal(info.arrival,arrival);
    assert.equal(await loader(),chapterLoader);
    await checkpoint("latest",{hero,courses,visited,battles,bosses,arrival,targets});
    if (!room.exit) {
      const expected=keyRoute(graphs[hero],hero,n,locks,slot.inventory);
      assert(expected,"No funded route at "+hero+"/"+n);
      let end=index+1;
      while (end<targets.length && scenes[targets[end]].chapter===room.chapter) end++;
      targets.splice(index+1,end-index-1,...expected.path.slice(1));
    }
    const target=room.exit?chapters[ch+1]?.start:targets[index+1]??next;
    const goal=info.actions.find(a=>a.preferred && a.target===target);
    assert.ok(goal,JSON.stringify(info));
    assert.equal(!!goal.finish,!!room.exit);
    const portal=room.portals.find(p=>p.id===goal.id && p.target===target);
    if (!room.exit) assert.ok(portal);
    arrival=room.exit ? room.portals.find(p=>p.target===null && p.flags!==1)?.targetPortal
      : portal.targetPortal;
    if (!await ev("__test.flight()")) await provisions(slot);
    const result=await activateDoor(b,goal.id,{collectRewards:true,afterBattle:async()=>{
      for (let round=0;round<3;round++) {
        const harvest=await farm(b,room.oeb,log);
        if (!harvest?.xp || harvest.level>=room.levelRaw) break;
      }
    }});
    visited.push(n);
    if (result.battle) battles.push(n);
    log("room",hero,room.chapter,n,room.id,goal.id,result);
    if (room.exit) {
      assert.ok(result.battle);
      bosses.push(n);
      await pageTurn(ch+1,6);
      await films(book.chapters[ch].end);
      if (chapters[ch+1]) {
        await pageTurn(ch+2,1);
        await startChapter(ch+2);
        arrival=world.spawn[hero][fieldPath(hero,ch+1)[0]];
      }
    }
  }
  const complete=next===undefined;
  if (complete) {
    const unlocked=heroes.indexOf(hero)+1;
    await wait("window.__ready && window.__frozen && new URLSearchParams(location.search).get('attic')==='"+unlocked+"'");
    await page("attic");
    await wait("document.querySelector('#book-"+books[unlocked]+"')");
    assert.notEqual(await loader(),chapterLoader);
    // A seeded dev run intentionally keeps the other four books complete,
    // so the sequential "next book untouched" invariant does not apply.
    if (unlocked<heroes.length && !seed) assert.equal(await storage("odin.room.1."+heroes[unlocked]),null);
  } else {
    await roomAt(next,scenes[next]);
    assert.equal(await loader(),chapterLoader);
  }
  const slot=await save();
  assert.equal(slot.node,next??planned.at(-1).goal);assert.equal(slot.chapter,scenes[slot.node].chapter);
  assert.equal(slot.complete,complete);assert.equal(slot.explore,false);
  assert.deepEqual(slot.courses,courses);
  assert.deepEqual(bosses,planned.map(c=>c.goal));
  if (courses.includes(2)) assert.equal(slot.inventory.meals[693],1);
  assert.ok(battles.every(n=>slot.won.includes(n)));
  assert.ok(visited.every(n=>slot.visited.includes(n)));
  assert.equal(courses.length+missing.length,relevant.length);
  assert.deepEqual(await storage("odin.story.1"),history);
  assert.deepEqual(b.errors,[]);
  const {level}=progressAt(read("growth/manifest"),hero,slot.inventory.xp);
  const filmsPlayed=history.slice(reports.reduce((s,r)=>s+r.films.length,0));
  const expected=[...book.prologue,...book.afterTutorial,...book.chapters.slice(0,count).flatMap(c=>[...c.start,...c.boss,...c.end]),...(book.chapters[count]?.start??[])];
  assert.deepEqual(filmsPlayed,expected);
  const report={hero,stop:complete?"attic":slot.chapter,node:slot.node,complete,rooms:visited.length,
    battles,bosses,courses,offRouteLessons:missing,films:filmsPlayed,level};
  reports.push(report);
  await checkpoint(hero);await checkpoint("latest");
  log("PASS",JSON.stringify(report));
}
try {
  const position=await start();
  for (hero of selected.slice(reports.length,all?selected.length:1)) {
    log("Reading",hero,position?.hero===hero?"restored":"new book");
    await openBook(hero);
    if (position?.hero!==hero) await tutorial();
    await campaign(position?.hero===hero?position:null);
  }
  if (all) {
    const {finishBooks}=await import("./walk_ending.mjs");
    await finishBooks({b,flow,openBook,films,storage,click,tick,tap,page,history,checkpoint,log,position});
    assert.deepEqual(b.errors,[]);
    log("PASS five books and ending",resume?"restored":"continuous",output);
  }
} catch (e) {
  log("reading stopped",e.stack,await ev(`({url:location.href,page:document.querySelector('.game-stage')?.dataset,
    ready:!!window.__ready,frozen:!!window.__frozen,steps:window.__dbg?.steps,
    loading:document.querySelector('#loading:not(.hide)')?.textContent,
    loadingClass:document.getElementById('loading')?.className,
    state:window.__test?.advance?window.__test.advance(0,false)?.state:null,
    switching:window.__test?.route()?.switching,inventory:!!window.__test?.inventory,
    scene:document.querySelector('#theatre')?.dataset.id,route:window.__test?.route(),hint:document.querySelector('#lesson')?.textContent})`).catch(()=>null));
  throw e;
} finally {await b.close();}
