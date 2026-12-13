#!/usr/bin/env node
// Offline state checks. --browser additionally tests clicks in an isolated context.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {battleMap,chapterMap} from "../src/js/map.js";
import {openGame} from "./playtest_browser.mjs";
import {readJsonDisk} from "./lib/disk-json.mjs";

const load=name=>readJsonDisk(new URL("../data/web/"+name+".json",import.meta.url));
const {chars}=load("scenes/route_graph"), art=load("battle-map/manifest"), source=load("loot/manifest");
assert.equal(art.schema,"odin-sphere-port/map-icons@1");
let total=0,edges=0,rest=0,mid=0,boss=0,points=0,chests=0,items=0,maxError=0;
const tiers=[0,0,0,0,0,0],textures=new Set();
for (const route of Object.values(chars)) {
  const seen=new Set(route.scenes.keys());
  for (const {start} of route.chapters) {
    const graph=chapterMap(route,start,seen,new Set());
    const before=battleMap(route,graph.points,graph.edges,art,{inventory:{source}});
    assert.equal(before.shown.length,graph.points.length);
    assert.equal(before.links.length,graph.edges.length);
    edges+=before.links.length;
    const inventory={source,bestRanks:{},opened:{},rewards:{}};
    for (const p of before.shown) {
      const room=route.scenes[p.id],key=room.oeb;
      const cp=room.portals.find(d=>d.flags===3);
      textures.add(p.info.texture);
      total++;tiers[p.stars]++;
      if (p.extra===22) rest++;
      if (p.extra===21) mid++;
      if (p.base===19) boss++;
      assert.equal(p.rank,"");
      assert.equal(p.stars>0,!!p.icon);
      if (p.icon) {
        assert.equal(p.award,source.rewardSlots[key][0].id);
        inventory.bestRanks[key]=p.id%5;
        inventory.rewards[key]=true;
        items++;
      }
      if (p.chests) {
        chests++;
        for (const flag of p.info.flags) inventory.opened["flag"+flag]=[];
      }
      if (cp) {
        points++;
        // A player at the OSB checkpoint must line up with the ORB C.
        const player={x:cp.rawX??cp.x,y:cp.y};
        const at=battleMap(route,[{id:p.id,current:true}],[],art,
          {player,checkpoints:[p.id],selected:p.id}).focus;
        assert(at.open && at.selected);
        assert.deepEqual(at.focus,p.checkpoint);
        maxError=Math.max(maxError,Math.hypot(at.here[0]-at.focus[0],at.here[1]-at.focus[1]));
      }
    }
    const cleared=battleMap(route,graph.points,graph.edges,art,{inventory});
    for (const p of cleared.shown) {
      assert.equal(p.chests+p.award,0);
      assert.equal(p.rank,p.stars?"SABCD"[p.id%5]:"");
    }
  }
}
assert.deepEqual([total,edges,rest,mid,boss,points,chests,items,textures.size],[909,902,70,95,35,192,179,317,8]);
assert.deepEqual(tiers,[592,65,78,83,67,24]);
assert(maxError<.001);
console.log("PASS battle map",{total,edges,rest,mid,boss,points,chests,items,tiers,maxError});

async function play(width,height,touch) {
  const b=await openGame({freezeAtStart:true}), {go,ev,wait,send,shot}=b;
  const svg='document.querySelector("#map [data-battle-map]")';
  const tap=async(...codes)=>{
    for (const code of codes) for (const type of ["keyDown","keyUp"])
      await send("Input.dispatchKeyEvent",{type,code,key:code});
  };
  async function pick() {
    const {x,y,target}=await ev(`(()=>{
      const icon=document.querySelector('#map [data-checkpoint="9"] [data-icon="52"]');
      const box=icon.getBoundingClientRect();
      const x=box.left+box.width/2,y=box.top+box.height/2;
      return {x,y,target:document.elementFromPoint(x,y)?.closest('[data-checkpoint]')?.dataset.checkpoint};
    })()`);
    assert.equal(target,"9","checkpoint blocked");
    if (touch) {
      await send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x,y}]});
      await send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
    } else {
      for (const type of ["mousePressed","mouseReleased"])
        await send("Input.dispatchMouseEvent",{type,x,y,button:"left",clickCount:1});
    }
  }
  try {
    await b.resize(width,height,touch);
    await go("?campaign=gwen&node=0&mode=explore");
    await ev("__test.advance(30)");
    await tap("KeyM");
    await wait(svg+'?.clientHeight>='+ (height-1));
    await ev(`Promise.all([...${svg}.querySelectorAll("image")].map(e=>{
      const image=new Image();image.src=e.href.baseVal;return image.decode();
    }))`);
    assert.equal(await ev('getComputedStyle(document.querySelector(".field-map > canvas")).display'),"none");
    assert.equal(await ev(svg+".viewBox.baseVal.width"),960);
    const readX=()=>ev(svg+".viewBox.baseVal.x");
    const before=await readX();
    const pan=dx=>ev(`${svg}.dispatchEvent(new CustomEvent("map-pan",{detail:{dx:${dx},dy:0}}))`);
    await pan(-8);
    assert(Math.abs(await readX()-before+8)<.1);
    await pan(8);
    if (touch) {
      await tap("KeyP","ArrowLeft");
      assert.equal(await ev("__test.checkpoints().selected"),9);
    } else {
      // The start point lies beyond the initial left edge. Pan to it at
      // the same per-frame speed as the right stick before clicking.
      for (let i=0;i<25;i++) await pan(-8);
      await pick();
      await wait("__test.checkpoints().selected===9");
    }
    await shot("map-icons-"+width);
    await pick();
    await wait("__test.route().step===9 && !__test.route().switching",20000);
    assert.equal(await ev("__test.route().arrival"),"PORTAL02");
    console.log("PASS map-pan, select, confirm, warp",width,height,touch?"touch":"mouse");
  } finally { await b.close(); }
}
if (process.argv.includes("--browser")) {
  await play(960,540,false);
  await play(844,390,true);
}
