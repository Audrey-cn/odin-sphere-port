#!/usr/bin/env node
// Local PCSG00524. Read the original OAB points and native search tables
// independently of the web manifest. Never write them to the repository.
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {openGame} from "./playtest_browser.mjs";
import {skillNeighbor} from "../src/js/growth.js";

const read=path=>readFileSync(new URL("../data/"+path,import.meta.url));
const heroes=JSON.parse(read("web/growth/manifest.json")).heroes;
const exe=read("dump/vpk/eboot.bin");
const files={gwen:"GWENDLYN",cornelius:"CORNELIUS",mercedes:"MERCEDES",oswald:"OSWALD",velvet:"VELBET"};
// 81402970 copies 12 records from the data segment, then loads thresholds
// from the code segment. Resolve a move by searching one cone at a time.
const bands=[0xe390,0xc720,0xaaac,0x5558,0x1c74,0xe390,0xc720,0xaaac,0x8e3c,0x5558,0x5558,0]
  .map((off,i)=>[exe.readFloatLE(0x10e0+0x6ced54+off),exe.readFloatLE(0x800100+0x37624+i*20+4)]);
assert.deepEqual(bands.map(b=>b[1]),[600,600,600,600,600,1000,1000,1000,1000,1000,1200,1200]);
const axes=[[0,-1],[0,1],[-1,0],[1,0],[-1,-1],[-1,1],[1,-1],[1,1]];
let checks=0;
for (const [id,file] of Object.entries(files)) {
  const source=read("dump/cpk/Odin2_RE/ABILITY/OSE_"+file+"_P.OAB");
  const root=source.readInt32LE(source.readUInt32LE(8)+12);
  const points=Array.from({length:38},(_,i)=>{
    const pos=source.readUInt32LE(12)+12+i*64;
    return {id:source.readInt32LE(pos+24),x:source.readFloatLE(pos),y:source.readFloatLE(pos+4)};
  });
  for (const count of [22,38]) {
    const include=n=>count===38 || n.id<110;
    const raw=points.filter(include),nodes=heroes[id].nodes.filter(include);
    assert.equal(nodes.length,count);
    assert.equal(nodes[0].id,root);
    const edges=new Map();
    for (const node of nodes) {
      const at=raw.find(n=>n.id===node.id);
      const moves=axes.map(([x,y])=>{
        const distances=raw.map(n=>{
          const u=n.x-at.x,v=n.y-at.y,d=Math.hypot(u,v);
          return {id:n.id,d,score:(u*x+v*y)/(d*Math.hypot(x,y))};
        }).filter(n=>n.d>=50).sort((a,b)=>a.d-b.d);
        let next;
        for (const [score,max] of bands) {
          next=distances.find(n=>n.score>score && n.d<max);
          if (next) break;
        }
        const result=skillNeighbor(nodes,node,x,y).id;
        assert.equal(result,next?.id??node.id,[id,count,node.id,x,y].join(" "));
        checks++;
        return result;
      });
      edges.set(node.id,moves.slice(0,4));
    }
    for (const n of nodes) {
      const reached=new Set([n.id]);
      for (const cur of reached) for (const next of edges.get(cur)) reached.add(next);
      assert.equal(reached.size,count,"stranded at "+n.id);
    }
  }
}
console.log("PASS",checks,"directions, all five charts traversable with four keys");
if (process.argv.includes("--offline")) process.exit(0);

const b=await openGame({freezeAtStart:true});
const {go,ev,wait,resize,send,shot}=b;
const press=(code,down)=>send("Input.dispatchKeyEvent",{type:down?"keyDown":"keyUp",code,key:code});
const tap=async code=>{await press(code,true);await press(code,false);};
const current='Number(document.querySelector(".skill-node[aria-current=true]")?.dataset.id)';
const move=async (code,id)=>{await tap(code);assert.equal(await ev(current),id,code);};
async function click(selector) {
  const p=await ev('(()=>{const r=document.querySelector('+JSON.stringify(selector)+').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()');
  for (const type of ["mousePressed","mouseReleased"]) await send("Input.dispatchMouseEvent",{type,button:"left",clickCount:1,...p});
}
// A resize can cancel the previous transition. Poll the live ones only.
const settle=()=>wait('!document.querySelector(".skill-plane").getAnimations({subtree:true}).some(a=>a.effect.getTiming().iterations!==Infinity && a.playState==="running")');
async function layout(expected) {
  await settle();
  const info=await ev(`(()=>{
    const host=document.querySelector("#skills"),stage=host.getBoundingClientRect();
    const inBox=(b,r)=>b.left>=r.left-1&&b.right<=r.right+1&&b.top>=r.top-1&&b.bottom<=r.bottom+1;
    const tree={...stage.toJSON(),right:stage.left+stage.width*(host.classList.contains("expanded")?1:.547),bottom:stage.top+.9*stage.height};
    const nodes=[...host.querySelectorAll(".skill-node:not([hidden])")];
    const bad=[];
    const pointer=host.querySelector(".skill-pointer").getBoundingClientRect();
    const current=host.querySelector(".skill-node[aria-current=true]").getBoundingClientRect();
    if(!inBox(pointer,tree)||Math.abs(pointer.x+pointer.width/2-current.x-current.width/2)>1)
      bad.push(["cursor",pointer.x,pointer.y,current.x,current.y]);
    for(const el of [...host.children,...nodes]){
      const r=el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      if(!inBox(r,el.classList.contains("skill-node")?tree:stage)) bad.push([el.className,el.dataset.id,r.x,r.y,r.width,r.height]);
    }
    return {count:nodes.length,bad,visible:stage.left>=-1&&stage.right<=innerWidth+1&&stage.top>=-1&&stage.bottom<=innerHeight+1,
      focus:host.querySelector(".skill-node[aria-current=true]")?.hidden,scroll:document.scrollingElement.scrollTop};
  })()`);
  assert(info.visible && !info.focus && !info.scroll,JSON.stringify(info));
  assert.deepEqual(info.bad,[]);
  if (expected) assert.equal(info.count,expected);
}
try {
  await resize(960,544);
  await go("?campaign=gwen&reading=1&node=7");
  await ev("__test.advance(1)");
  assert.equal(await ev("__test.route().interlude"),7);
  await tap("Escape");await wait('document.querySelector(".pause-stage.drawn")');
  await click("#list-0");await wait('document.querySelector(".skill-node img")?.naturalWidth');
  await layout(22);
  assert.equal(await ev(current),0);
  for (const [code,id] of [["ArrowUp",12],["ArrowRight",19],["ArrowDown",6],["ArrowLeft",0],
    ["KeyW",12],["KeyD",19],["KeyS",6],["KeyA",0]]) await move(code,id);
  await press("ArrowUp",true);
  await wait(current+"===16");
  await press("ArrowUp",false);
  await move("ArrowUp",16);
  await move("ArrowDown",10);
  await ev('Object.defineProperty(navigator,"getGamepads",{configurable:true,value:()=>[{buttons:Array.from({length:16},(_,i)=>({pressed:i===window.padKey})),axes:[0,0]}]}) && true');
  await ev("window.padKey=13");await wait(current+"===12");await ev("window.padKey=null");
  await wait("document.querySelectorAll('.skill-node img:not([src])').length===0");
  await click('.skill-node[data-id="6"]');
  assert.equal(await ev(current),6);
  for(const [w,h] of [[960,544],[1280,720],[1680,720],[844,390],[1024,768],[640,360]]){
    await resize(w,h);await layout(22);
    if(w===960 || w===844) await shot("skills-fit-"+w);
    await tap("KeyV");await layout(22);
    await tap("KeyV");await layout(22);
    console.log("PASS",w,h,"whole branch and full chart");
  }
  for (let i=0;i<7;i++) await tap("Equal");
  assert.equal(await ev("document.querySelector('#skills').dataset.zoom"),"1.6");
  await layout();
  await move("ArrowUp",19);
  await layout();
  for(let i=0;i<11;i++) await tap("Minus");
  await layout(22);
  await tap("Escape");await tap("Escape");
  assert(!await ev("__test.route().paused"));
  await go("?campaign=gwen&mode=explore");await tap("Escape");
  await wait('document.querySelector(".pause-stage.drawn")');
  await tap("Enter");await wait('document.querySelector(".skill-node img")?.naturalWidth');
  await move("KeyF",110);await layout(16);
  await tap("KeyV");await layout(38);
  await shot("skills-complete");
  await press("ArrowDown",true);await tap("Escape");await press("ArrowDown",false);
  await wait('!document.querySelector("#skills") && __test.route().paused');
  await tap("Escape");
  assert.deepEqual(b.errors,[]);
  console.log("PASS mouse, arrows, WASD, hold/release, gamepad, zoom, return");
} finally {await b.close();}
