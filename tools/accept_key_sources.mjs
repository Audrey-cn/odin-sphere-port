#!/usr/bin/env node
// Start in an ordinary room with empty stock. Every key, including prerequisite
// ones, must be collected in play. No storage patches, placement or forced hits.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {openGame} from "./playtest_browser.mjs";
import {heightScript} from "./playtest_height.mjs";
import {activateDoor} from "./playtest_door.mjs";
import {readJsonDisk} from "./lib/disk-json.mjs";
const routes=[
  ["gwen",80,627,78,60.01,0,[76,75,73,74,77,78,80,81,82,83]],
  ["cornelius",184,620,52,1830,6,[184,180,183,182,183,180,179,178,171,185,186,187,188,189,190,191,190,189,188,187,197,198,199]],
  ["velvet",11,618,215,1080,0,[11,10,9,23]],
  ["velvet",141,621,244,1465,15,[141,142,144,157]]
];
const b=await openGame({freezeAtStart:true,commandTimeout:120000}),{ev,go,resize,shot,wait}=b;
const bag=()=>ev("__test.inventory()");
const route=()=>ev("__test.route()");
const pos=()=>ev("__test.advance(0,false)");
const obj=async()=>(await bag()).objects.find(o=>o.kind==="other");
const press=(code,n)=>ev(`(()=>{const t=__test;t.setKey("${code}",true);t.advance(${n},false);t.setKey("${code}",false)})()`);
async function walk(x) {
  const stop=await ev(`(()=>{
    const t=__test;
    let r=t.advance(2,false);
    const s=Math.sign(${x}-r.x),key=s>0?"ArrowRight":"ArrowLeft";
    t.setKey(key,true);
    for(let i=0;i<2200 && (${x}-r.x)*s>2;i++) r=t.advance(1,false);
    t.setKey(key,false);
    return t.advance(20).x;
  })()`);
  assert(Math.abs(x-stop)<6,`walk to ${x} stopped at ${stop}`);
}
async function cross(node,options) {
  const prior=await route(),door=prior.actions.find(d=>d.target===node);
  assert(door,JSON.stringify(prior));
  const result=await activateDoor(b,door.id,options);
  assert(!result.lift,"assisted crossing "+prior.step+" to "+node+" "+JSON.stringify(result));
  await wait("!__test.route().switching && __test.route().step==="+node,15000);
  return result;
}
async function collect(h,n,id,x,air) {
  const prefix="branch-"+h+"-"+n;
  if(n===80) {
    await ev(`(async()=>{${heightScript}
      return approachHeight(__test,{x:105,height:576},__test.route(),false);
    })()`);
  }
  await walk(x);
  const start=await obj();
  assert(start && !start.opened);
  assert.equal(!!start.clip,!air);
  if (!air) assert(Math.abs(start.y-(n===80?576:13.692))<.01);
  await shot(prefix+"-start");
  if(air) {
    await press("Space",1);
    await ev("__test.advance(25,false)");
    await press("Space",air);
  }
  const face=n===184?"ArrowLeft":"ArrowRight";
  // A short directional strike. Holding the button would enter the dash
  // decision window and only swing after release.
  await ev(`__test.setKey("${face}",true);__test.setKey("KeyJ",true);
    __test.setKey("KeyJ",false);__test.advance(11,false);
    __test.setKey("${face}",false);__test.advance(0)`);
  const hit=await obj();
  assert(hit?.opened,"miss "+JSON.stringify({hit,pos:await pos()}));
  assert.equal(hit.clip,air?undefined:"DIE");
  const drops=()=>ev("__test.groundItems().filter(d=>d.id==="+id+")");
  if (n===11) {
    assert(hit.wait>0 && hit.wait<86);
    assert.equal(hit.wait+hit.candle,86);
    assert.deepEqual(await drops(),[]);
    await shot(prefix+"-candle");
    await ev("__test.advance("+(hit.wait-1)+")");
    assert.deepEqual(await drops(),[]);
    await ev("__test.advance(1)");
    assert.equal((await obj()).fading,60);
    await ev("__test.advance(60)");
    assert.equal((await obj()).fading,0);
    assert.equal((await obj()).candle,146);
  }
  assert.equal((await drops()).length,1);
  await shot(prefix+"-hit");
  await wait("__test.groundItems().some(d=>d.id==="+id+" && d.visible)");
  await ev("__test.advance(152)");
  assert.equal((await obj()).candle,undefined);
  await shot(prefix+"-drop");
  const [item]=await drops();
  assert(!(await bag()).carried[id]);
  const reload=()=>go("?campaign="+h+"&reading=1&resume=1");
  await reload();
  assert.equal((await route()).step,n);
  assert((await obj()).opened);
  assert.deepEqual((await drops()).map(({id,x,y})=>[id,x,y]),[[id,item.x,item.y]]);
  if(n===80) await ev(`(async()=>{${heightScript}
    return approachHeight(__test,{x:105,height:576},__test.route(),false);
  })()`);
  await walk(item.x);
  await press("ArrowDown",42);
  assert.equal((await bag()).carried[id],1);
  assert.deepEqual(await drops(),[]);
  await reload();
  assert.equal((await bag()).carried[id],1);
  assert.equal(await obj(),undefined);
  assert.deepEqual(await drops(),[]);
  console.log("PASS hit, drop, reload, collect once",h,n,id,start.x,start.y);
}
// --routes takes the local manifest from tools/branch_paths.py. Each chapter
// starts independently and stops upon reaching its last room.
async function traverse({hero,chapter,path,take,flags}) {
  const label=hero+"-"+chapter;
  await go("?campaign="+hero+"&reading=1&node="+path[0]);
  const claims=new Set(),opened=[];
  assert.deepEqual((await bag()).gates,{});
  for (let i=0;i<path.length-1;i++) {
    const n=path[i];
    assert.equal((await route()).step,n);
    const row=take.find(r=>r.node===n && r.kind!=="reward" && !claims.has(n));
    if (row) {
      claims.add(n);
      if (row.kind==="other") {
        const [,,,,x,air]=routes.find(([h,j])=>h===hero && j===n);
        await collect(hero,n,row.id,x,air);
      } else if (row.kind==="shop") {
        console.log("shop",label,n,row.id,(await bag()).money);
        // The first shop in chapter 2 may be reached below the 20 G price,
        // even after selling every spare seed. Clear the adjacent room first.
        if (row.merchant===71 && (await bag()).money<row.buy) {
          await cross(37);
          await cross(n,{collectRewards:true});
          console.log("return",label,"37 ->",n,(await bag()).money);
        }
        const paid=await (await import("./playtest_keyshop.mjs")).buyKey(b,row,{sell:true});
        console.log("purchase",JSON.stringify(paid));
      }
    }
    const r=await cross(path[i+1],{chestId:row?.kind==="chest"?row.id:0,
      collectRewards:take.some(t=>t.kind==="shop" && !claims.has(t.node))});
    if (r.unlocked!=null) opened.push(r.unlocked);
    console.log("step",label,n,path[i+1],r.unlocked??"-");
  }
  assert.deepEqual(opened,flags);
  assert.deepEqual(new Set(Object.keys((await bag()).gates).map(Number)),new Set(flags));
  console.log("PASS locks",label,path.length,flags.join(","));
}
try {
  await resize(960,540);
  if (process.argv[2]==="--routes") {
    const rows=readJsonDisk(process.argv[3],"utf8");
    const chosen=rows.filter(r=>process.argv.length===4 || process.argv.slice(4).includes(r.hero+"-"+r.chapter));
    assert(chosen.length);
    for(const row of chosen) await traverse(row);
  } else for (const [hero,node,id,flag,x,air,path] of routes) {
    if(process.argv[2] && +process.argv[2]!==node) continue;
    await go("?campaign="+hero+"&reading=1&node="+path[0]);
    assert(!(await bag()).carried[id]);
    let r;
    for (const [i,n] of path.entries()) {
      if (i) r=await cross(n);
      if (n===node) await collect(hero,n,id,x,air);
    }
    assert.equal(r.unlocked,flag);
    const current=await bag();
    assert.equal(current.gates[flag],true);
    assert(!current.carried[id]);
    console.log("PASS branch",hero,path.length,"rooms, through gate",flag,"to",path.at(-1));
  }
  assert.deepEqual(b.errors,[]);
} catch(e) {
  console.error(await route(),await pos(),b.errors);
  await shot("branch-error");
  throw e;
} finally {await b.close();}
