// Static content/progression audit. --browser additionally exercises controls
// in a disposable browser context configured by ODIN_CDP and ODIN_ORIGIN.
import assert from "node:assert/strict";
import {readFileSync,existsSync} from "node:fs";
import {archiveLevels,availableBooks,hasArchive} from "../src/js/archive.js";
import {readJsonDisk} from "./lib/disk-json.mjs";
const base=new URL("../data/web/archive/",import.meta.url);
const read=path=>readJsonDisk(new URL(path,base),"utf8");
const {books}=read("index.json");
const rigs=new Map();
function clip(bank,name) {
  if (!rigs.has(bank)) {
    const rig=read(bank+"/rig.json");
    for (const pose of rig.poses) for (const q of pose) {
      const tex=rig.textures[q.tex];
      assert(tex && existsSync(new URL(bank+"/"+tex.file,base)));
      assert(q.dst.flat().every(Number.isFinite));
    }
    for (const {tracks} of Object.values(rig.clips)) for (const t of tracks) {
      assert.equal(t.keys[0][0],0);
      for(const [f,i] of t.keys) assert(f<t.length && rig.poses[i]);
    }
    rigs.set(bank,rig);
  }
  const c=rigs.get(bank).clips[name];
  assert(c,bank+"/"+name);
  return c;
}
assert.equal(books.length,115);
assert.equal(new Set(books.map(b=>b.id)).size,115);
const docs=new Set(),pages=[];
for (const b of books) {
  assert(b.title && b.at.every(Number.isFinite));
  clip("Archive_00",b.clip);
  assert.equal(clip("Archive_00","SLOT_"+b.id).tracks[0].length,2);
  for (const d of b.docs) {
    docs.add(d.name);
    for (const p of d.pages) {
      pages.push(p);
      const c=clip(...p.template);
      assert.equal(p.frameIds.length,p.frames.length);
      for (const f of p.frameIds) assert.equal(c.boxes[f].length,4);
      for (const t of p.frames) assert(!/@(?:[a-zA-Z]|\/)|\.mbs|\.ftx/.test(t));
      for (const [bank,name] of p.art) clip(bank,name);
    }
  }
}
assert.deepEqual([rigs.size,docs.size,pages.length,pages.flatMap(p=>p.frames).length],[11,120,196,283]);
assert(!hasArchive());
assert.deepEqual(archiveLevels(["E0_2_2"]),{2:1});
assert.deepEqual(archiveLevels(["E5_6_2","E0_2_2","D6_6_1","E6_6_2"]),{2:2,3:2,41:1});
assert.deepEqual(archiveLevels(["E7_6_2","A7_6_3"],{999:1,33:2,67:1}),{0:1,1:1,4:1,5:1,33:2});
assert.deepEqual(availableBooks(books,{}),[]);
assert.equal(availableBooks(books,{},true).length,115);
assert.equal(availableBooks(books,archiveLevels([], {34:3}))[0].docs[2].name,"Note02_3");
console.log("PASS 11 banks, 115 titles, 120 editions, 196 pages, 283 text regions, progression and empty state");

if (process.argv.includes("--browser")) {
  const {openGame}=await import("./playtest_browser.mjs");
  const b=await openGame();
  const {ev,wait,go,send,resize,shot}=b;
  const tap=async code=>{
    for (const type of ["keyDown","keyUp"]) await send("Input.dispatchKeyEvent",{type,code,key:code});
  };
  const click=sel=>ev('document.querySelector('+JSON.stringify(sel)+').click()');
  const ready=()=>wait("document.querySelector('#archive .archive-ink:not([hidden])')");
  try {
    await resize(1280,720);
    await go("?menu=1");
    const saved=await ev("JSON.stringify(localStorage)");
    await click("#textLibrary");
    await wait("document.querySelector('#archive [data-slot]')");
    assert.equal(await ev("document.querySelectorAll('.archive-tabs button').length"),5);
    await shot("archive");
    await tap("Enter");await ready();
    await tap("ArrowRight");await ready();
    assert.equal(await ev("document.querySelector('.archive-status').textContent"),"2 / 3");
    await tap("Escape");
    for (const category of ["mix","note","cafe","kitchen"]) {
      await tap("ArrowRight");await tap("Enter");await ready();
      await shot("archive_"+category);
      await tap("Escape");
    }
    await tap("Escape");
    await wait("!document.getElementById('archive')");
    assert.equal(await ev("JSON.stringify(localStorage)"),saved);
    await resize(844,390,true);
    await click("#textLibrary");
    await wait("document.querySelector('#archive [data-slot]')");
    const touch=async sel=>{
      const p=await ev('(()=>{const r=document.querySelector('+JSON.stringify(sel)+').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()');
      await send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[p]});
      await send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
    };
    await touch("#archive [data-slot='2']");await ready();
    await touch(".archive-editions button:first-child");
    await wait("document.querySelector('.archive-status').textContent==='1 / 1'");
    await ready();
    await touch(".archive-back");
    await wait("document.querySelector('.archive-page').hidden");
    await touch(".archive-back");
    await wait("!document.getElementById('archive')");
    assert.equal(await ev("JSON.stringify(localStorage)"),saved);
    const open=()=>ev('import("./js/archive.js").then(m=>{window.archiveDone=m.openArchive({host:document.body});return m.hasArchive()})');
    assert.equal(await open(),false);
    await wait("document.querySelector('.archive-empty')");
    await tap("Escape");
    await ev('localStorage.setItem("odin.story.1",JSON.stringify(["E0_2_2"]))');
    assert.equal(await open(),true);
    await wait("document.querySelector('#archive [data-slot]')");
    assert.deepEqual(await ev("[...document.querySelectorAll('#archive [data-slot]')].map(b=>b.dataset.slot)"),["2"]);
    await tap("Enter");await ready();
    assert.equal(await ev("document.querySelector('.archive-status').textContent"),"1 / 1");
    await tap("Escape");await tap("Escape");
    await wait("!document.getElementById('archive')");
    assert.equal(await ev("localStorage.getItem('odin.story.1')"),'["E0_2_2"]');
    assert.deepEqual(b.errors,[]);
    console.log("PASS debug shelf, 5 categories, page turn, touch edition selection, two-step close, empty and one-book progress, storage isolation");
  } finally {await b.close();}
}
