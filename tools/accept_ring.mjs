#!/usr/bin/env node
// Real gameplay UI, with an isolated inventory fixture. No shared saves.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {openGame} from "./playtest_browser.mjs";
import {selectSlot} from "./playtest_ring.mjs";
import {categoryIndex,ringGroups,ringPages,ringPoint,ringSide} from "../src/js/ring-view.js";
import {readJsonDisk} from "./lib/disk-json.mjs";
const read=path=>readJsonDisk(new URL("../data/web/"+path+".json",import.meta.url));
const table=read("seed-pallet/manifest"),art=read("ring/manifest"),items=read("loot/manifest").items;
assert.deepEqual(table.categories,ringGroups);
assert.deepEqual(table.categoryIds.map(id=>table.messages[id]),["食物","魔藥","原質溶液","食材‧其他","裝備","曼陀羅草","種子"]);
for (const keys of Object.values(art.panels)) {
  assert.equal(keys.length,4);
  for (const key of keys) for (const i of [0,1]) assert(art.frames[key+"_"+i]);
}
const all=Object.values(items),pages=ringPages(all),seen=[];
for (const {indices,group} of pages) {
  for (const index of indices) assert.equal(categoryIndex(all[index]),group);
  seen.push(...indices);
}
assert.equal(new Set(seen).size,all.length);
assert.equal(seen.length,all.length);
const foods=Array(11).fill(items[8]),foodPages=list=>ringPages(list).filter(r=>!r.group).map(r=>r.indices.length);
assert.deepEqual(foodPages(foods),[10,1]);
assert.deepEqual(foodPages([items[382],...foods]),[8,3]);
assert.deepEqual(ringPages([]).map(p=>p.group),[5,6]);
assert.deepEqual(ringPages([items[631],items[632]],true),[{group:-1,indices:[0,1]}]);
for (const batch of [true,false]) for(let n=1;n<=(batch?7:10);n++) {
  const pts=Array.from({length:n},(_,i)=>ringPoint(art.params,batch,i,n));
  const side=ringSide(art.params,batch,n);
  assert(side>=56);
  for (const [i,[x,y]] of pts.entries()) {
    assert(x>50 && x<565 && y>=125 && y<=401);
    for (let j=0;j<i;j++)
      assert(Math.max(Math.abs(x-pts[j][0]),Math.abs(y-pts[j][1]))>=side*(j===0?1.1:1));
  }
}
console.log("PASS ring labels, five panels and page coverage",seen.length);
if (process.argv.includes("--unit")) process.exit(0);

const b=await openGame({freezeAtStart:true}),{ev,wait,go,resize,shot,send}=b;
const tap=async code=>{for(const type of ["keyDown","keyUp"]) await send("Input.dispatchKeyEvent",{type,key:code,code});};
const ready=()=>wait("document.querySelector('#itemRing[data-ring=ready]') && document.querySelector('#itemRing :is(.ring-slot img,.ring-result)') && [...document.querySelectorAll('#itemRing img')].every(i=>i.naturalWidth)");
const touch=async selector=>{
  const point=await ev(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`);
  await send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[point]});
  await send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
  await ready();
};
const key="odin.room.1.gwen";
const bag=()=>ev("__test.inventory()");
const resume="?campaign=gwen&mode=explore&resume=1";
const snapshot=async name=>{
  await ready();
  await ev("Promise.all(document.getElementById('itemRing').getAnimations({subtree:true}).map(a=>a.finished.catch(()=>{})))");
  const issues=await ev(`(()=>{
    const nodes=[...document.querySelectorAll("#itemRing button,#itemRing .ring-title,#itemRing p")];
    const warnings=[];
    for(const a of nodes) {
      const p=a.getBoundingClientRect();
      // The name plaque has ornamental ends outside the title's text box.
      const ink=document.createRange();
      if(a.matches(".ring-title")) ink.selectNodeContents(a.lastChild);
      const clipped=a.matches(".ring-title") ? ink.getBoundingClientRect().width>p.width+1 : a.scrollWidth>a.clientWidth+2;
      if(p.x<0 || p.y<0 || p.right>innerWidth+.01 || p.bottom>innerHeight+.01 || clipped)
        warnings.push([a.className,a.textContent,p.toJSON(),a.scrollWidth]);
      if(/@#?\\(|@\\/?[cZs]|##\\(|%[sdg]/.test(a.textContent)) warnings.push(a.textContent);
      if(a.tagName!=="BUTTON" || a.disabled) continue;
      if (!a.contains(document.elementFromPoint(p.x+p.width/2,p.y+p.height/2))) warnings.push(["hidden target",a.className]);
      for(const b of nodes) {
        if (b===a) continue;
        const q=b.getBoundingClientRect();
        if(Math.min(p.right,q.right)-Math.max(p.left,q.left)>2 && Math.min(p.bottom,q.bottom)-Math.max(p.top,q.top)>2)
          warnings.push(["overlap",a.className,b.className]);
      }
    }
    return warnings;
  })()`);
  await shot("ring-"+name);
  assert.deepEqual(issues,[],name+" controls");
};
try {
  await resize(960,540);
  await go("?campaign=gwen&mode=explore&node=2");
  const carried=Object.fromEntries([1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,212,244,245,
    250,251,252,256,375,376,377,378,379,380,381,382,"382@1+5"].map(k=>[k,1]));
  await ev(`(()=>{const s=JSON.parse(localStorage.getItem("${key}"));s.inventory.carried=${JSON.stringify(carried)};
    localStorage.setItem("${key}",JSON.stringify(s))})()`);
  await go(resume);
  assert.deepEqual((await bag()).carried,carried);
  await tap("KeyI");await snapshot("seed");
  assert.deepEqual(await ev(`Array.from(document.querySelectorAll("#itemRing [data-key]"),b=>[b.dataset.key,b.textContent])`),
    [["B","以背包式顯示"],["F",table.messages[832]],["J",table.messages[833]],["L","丟棄在腳邊"],["K","取消"]]);
  assert.equal(await ev("document.querySelectorAll('.ring-category').length"),9);
  assert.deepEqual(await ev('Array.from(document.querySelectorAll(".ring-prev,.ring-next"),b=>b.textContent)'),["‹ Q","E ›"]);
  await tap("KeyC");
  assert.equal(await ev("document.querySelector('#itemRing').dataset.category"),"6");
  await tap("KeyE");await snapshot("food");
  assert.equal(await ev("document.querySelectorAll('.ring-slot').length"),10);
  await tap("KeyD");await tap("KeyE");
  assert.equal(await ev("document.querySelector('#itemRing').dataset.slot"),"18");
  await tap("KeyQ");
  assert.equal(await ev("document.querySelector('#itemRing').dataset.slot"),"9");
  await resize(640,360,true);
  await tap("KeyI");await tap("KeyI");
  assert.equal(await ev("document.querySelector('#itemRing').dataset.category"),"0");
  await tap("KeyB");await snapshot("grid-small");
  assert.equal(await selectSlot(ev,tap,"382@1+5"),items[382].name+" 2");
  await touch(".ring-view");
  assert.equal(await ev("document.querySelector('#itemRing').dataset.slot"),"382@1+5");
  await touch(".ring-category[data-group='1']");
  await snapshot("potion-small");
  assert.equal(await selectSlot(ev,tap,"382@1+5"),items[382].name+" 2");
  await tap("KeyJ");await snapshot("mix-small");
  assert.deepEqual(await ev(`Array.from(document.querySelectorAll("#itemRing [data-key]"),b=>[b.dataset.key,b.textContent])`),
    [["B","顯示能力值"],["J",table.messages[830]],["V",table.messages[831]],["F",table.messages[829]],["K","取消"]]);
  await tap("KeyV");
  await wait("document.querySelector('#itemRing[data-search=answers][data-ring=ready]')");
  assert.equal(await ev("document.querySelectorAll('.ring-result[data-known=true]').length"),0);
  assert.ok(await ev("document.querySelector('#itemRing').textContent.includes('未持有配方')"));
  await tap("KeyK");await ready();
  await tap("KeyK");await ready();
  await touch(".ring-category[data-group='4']");
  assert.equal(await ev("document.querySelector('#itemRing').dataset.category"),"4");
  await selectSlot(ev,tap,"250");
  for (const slot of ["250","251","252"]) {
    assert.equal(await ev("document.querySelector('#itemRing').dataset.slot"),slot);
    await tap("KeyF");await tap("ArrowRight");
  }
  assert.deepEqual((await bag()).equipped,["250","251","252"]);
  await tap("KeyF");await snapshot("equipment-small");
  await tap("ArrowRight");await tap("KeyF");
  assert.deepEqual((await bag()).equipped,["250","256","252"]);
  await tap("KeyF");
  assert.deepEqual((await bag()).equipped,["250",null,"252"]);
  await touch(".ring-category[data-group='6']");
  await touch(".ring-combine");
  await wait("document.querySelector('.seed-pallet[data-ready]')");
  await snapshot("batch-small");
  await tap("KeyK");await tap("KeyI");await go(resume);
  assert.deepEqual((await bag()).equipped,["250",null,"252"]);
  assert.deepEqual((await bag()).carried,carried);
  const carried2={8:3,9:1,244:1,245:2,246:1};
  await ev(`(()=>{const s=JSON.parse(localStorage.getItem("${key}"));s.inventory.carried=${JSON.stringify(carried2)};
    s.inventory.archive={13:1};localStorage.setItem("${key}",JSON.stringify(s))})()`);
  await go(resume);
  const before=await bag();
  await tap("KeyI");await ready();await selectSlot(ev,tap,"8");
  await tap("KeyJ");await tap("KeyJ");await snapshot("food-batch-small");
  assert.deepEqual((await bag()).carried,carried2);
  await tap("KeyK");await tap("KeyK");await tap("KeyK");
  assert.deepEqual((await bag()).carried,carried2);
  await tap("KeyI");await ready();await selectSlot(ev,tap,"8");
  await tap("KeyJ");await tap("KeyJ");await tap("KeyF");
  assert.equal(await ev("__test.itemMotion().clip"),"I2_IDLE");
  await ev("__test.advance(38,false)");
  assert.equal((await bag()).xp,before.xp+30);
  assert.equal((await bag()).carried[8],2);
  await ev("__test.advance(75,false)");
  assert.equal(await ev("__test.itemMotion().clip"),"I2_IDLE");
  await ev("__test.advance(287,false)");
  assert.equal((await bag()).xp,before.xp+60);
  assert.equal((await bag()).foodHP,before.foodHP+4);
  assert.deepEqual((await bag()).carried,{...carried2,8:1});
  await tap("KeyI");await ready();await selectSlot(ev,tap,"244");
  await tap("KeyJ");await tap("KeyV");
  const findReady=stage=>wait(`document.querySelector('#itemRing[data-search=${stage}][data-ring=ready]')`);
  await findReady("answers");
  assert.equal(await ev("document.querySelector('#itemRing').dataset.result"),"382");
  await snapshot("answers-small");
  await tap("KeyF");await findReady("recipes");await snapshot("recipes-small");
  await tap("KeyS");
  assert.ok(await ev("document.querySelector('#itemRing').textContent.includes('材料不足')"));
  await tap("KeyF");await findReady("recipes");
  await tap("KeyW");await tap("KeyF");await findReady("confirm");await snapshot("confirm-small");
  await tap("KeyK");await findReady("recipes");
  assert.deepEqual((await bag()).carried,{...carried2,8:1});
  await tap("KeyF");await tap("KeyF");
  await wait("!document.querySelector('#itemRing')");
  const finalStock={8:1,9:1,245:1,246:1,"382@0+30":1};
  assert.deepEqual((await bag()).carried,finalStock);
  await go(resume);
  assert.deepEqual((await bag()).carried,finalStock);
  assert.equal((await bag()).xp,before.xp+60);
  console.log("PASS view toggle, remembered category, batch eating and undo, locked / missing / confirmed recipes and reload");
  // Stand-alone UI fixture without game save callbacks. Exercise empty bags,
  // and an older resource set with no new labels and a missing atlas.
  await ev(`(async()=>{
    const {Inventory,itemRing}=await import("./js/loot.js");
    const src=await fetch("../data/web/loot/manifest.json").then(r=>r.json());
    window.ringFixture=(carried,tag)=>itemRing(new Inventory(src,{carried}),"?test-fixture="+tag,
      it=>{window.used=it.id;return true},()=>{});
    window.testRing=ringFixture({},"empty");
  })()`);
  await wait("document.querySelector('#itemRing[data-ring=ready]')");
  assert.equal(await ev('document.querySelector("#itemRing .ring-title").textContent'),table.messages[711]);
  assert.equal(await ev('document.querySelectorAll("#itemRing .ring-category:disabled").length'),2);
  await ev("testRing.key('KeyK')");
  await send("Network.enable");
  await send("Network.setBlockedURLs",{urls:["*/data/web/ring/atlas.webp*"]});
  await ev("window.testRing=ringFixture({8:1},'missing');true");
  await wait("document.querySelector('#itemRing[data-ring=fallback]')");
  assert.equal(await ev('document.querySelector("#itemRing .ring-use").textContent'),table.messages[839]);
  assert.equal(await ev("testRing.key('Enter');window.used"),8);
  assert.deepEqual((await bag()).carried,finalStock);
  assert.deepEqual(b.errors,[]);
  console.log("PASS badges, category touch, pages, grade selection, mixing, equip/replace/remove, reload, seed undo, empty/fallback");
} finally {await b.close();}
