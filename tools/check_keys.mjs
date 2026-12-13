#!/usr/bin/env node
// Offline tests for gate planning and persistence. Route expectations come
// from the actual portals and loot rows, independently of locks.routes.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {keyRoute} from "../src/js/keys.js";
import {Inventory} from "../src/js/loot.js";
import {readJsonDisk} from "./lib/disk-json.mjs";

const read=k=>readJsonDisk(new URL("../data/web/"+k+".json",import.meta.url));
const graph=read("scenes/route_graph").chars;
const locks=read("village/locks"), loot=read("loot/manifest");
loot.locks=locks;
loot.prices=read("shops/prices");
const copy=x=>JSON.parse(JSON.stringify(x));
const total={rooms:0,empty:0,allOpen:0,spent:0,chapters:0,roomsVisited:0,opened:0,
  unchanged:0,rewards:0,chests:0,flags:0,blockedPortals:0};
assert.equal(locks.schema,"odin-sphere-port/locks@1");
const gate=(hero,i,p)=>locks.doors[hero][i]?.[p.id];
const incoming=(hero,i,p)=>locks.appearOnly[hero][i]?.includes(p.id);
const isKey=d=>d.id>=617 && d.id<=631;
function grants(room) {
  const o=room.oeb;
  const rows=(loot.rewardSlots[o]||[]).slice(0,3).filter(isKey).map(d=>({...d,kind:"reward"}));
  for (const box of loot.rooms[o]||[]) if (box.kind==="chest" && !box.locked) {
    for (const d of box.drops.filter(isKey)) rows.push({...d,kind:"chest",box});
  }
  return rows;
}
// This oracle eagerly takes every free key on arrival and recomputes the
// balance from sets. Exclude optional merchants and hit-triggered hidden drops.
function shortest(hero,route,start,mode) {
  const goal=route.chapters.find(c=>c.chapter===route.scenes[start].chapter).goal;
  const queue=[{i:start,steps:0,claims:new Set(),opened:new Map()}];
  const seen=new Set();
  for (const {i,steps,claims,opened} of queue) {
    if (i===goal) return steps;
    const taken=new Set(claims);
    if (mode==="empty" && grants(route.scenes[i]).length) taken.add(i);
    const key=JSON.stringify([i,[...taken].sort(),[...opened.keys()].sort()]);
    if (seen.has(key)) continue;
    seen.add(key);
    const counts={};
    for (const j of taken) for (const d of grants(route.scenes[j])) counts[d.id]=(counts[d.id]||0)+d.count;
    for (const d of opened.values()) counts[d.id]-=d.count;
    for (const p of route.scenes[i].portals) {
      if (!Number.isInteger(p.target) || incoming(hero,i,p)) continue;
      const d=gate(hero,i,p);
      const next=new Map(opened);
      if (d && !opened.has(d.flag) && mode!=="allOpen") {
        if (!(counts[d.id]>=d.count)) continue;
        next.set(d.flag,d);
      }
      queue.push({i:p.target,steps:steps+1,claims:taken,opened:next});
    }
  }
  return null;
}
function step(hero,route,i,next) {
  const list=route.scenes[i].portals.filter(p=>p.target===next);
  assert.equal(list.length,1,hero+" portal "+i+" -> "+next);
  assert(!incoming(hero,i,list[0]),"arrival-only portal "+hero+" "+i);
  return gate(hero,i,list[0]);
}
function audit(hero,route,plan,bag) {
  const held={...bag.carried}, opened={...bag.gates};
  const take=plan.take.slice();
  const claimed=new Set();
  for (let k=0;k+1<plan.path.length;k++) {
    const i=plan.path[k],room=route.scenes[i];
    while (take[0]?.node===i) {
      const {id,kind}=take.shift();
      const d=grants(room).find(row=>row.id===id && row.kind===kind);
      assert(d && !claimed.has(i),"repeated or unavailable grant "+hero+" "+i);
      claimed.add(i);
      held[id]=(held[id]||0)+d.count;
    }
    const d=step(hero,route,i,plan.path[k+1]);
    if (d && !opened[d.flag]) {
      assert(held[d.id]>=d.count,hero+" unpaid "+i+" #"+d.id);
      held[d.id]-=d.count;
      opened[d.flag]=true;
    }
  }
  assert.deepEqual(take,[]);
  for (const {id} of plan.take) assert.equal(held[id],0,"unnecessary key pickup "+id);
}
function checkRooms(hero,route) {
  const gates={},carried={},rewards={},opened={};
  for (const [i,room] of route.scenes.entries()) {
    for (const p of room.portals) {
      if (incoming(hero,i,p)) total.blockedPortals++;
      const d=gate(hero,i,p);
      if (!d) continue;
      assert.equal(d.target,p.target);
      assert(Number.isInteger(d.flag) && !gates[d.flag]);
      gates[d.flag]=true;
      carried[d.id]=(carried[d.id]||0)+d.count;
      total.flags++;
    }
    rewards[room.oeb]=true;
    for (const d of grants(room)) if (d.box) opened["flag"+d.box.saveFlag]=[];
  }
  const full={carried,rewards,opened};
  const cases={empty:{},allOpen:{gates,rewards,opened},spent:{rewards,opened}};
  const saved=copy({full,cases});
  for (const [i,room] of route.scenes.entries()) {
    const c=route.chapters.find(ch=>ch.chapter===room.chapter);
    for (const [name,bag] of Object.entries(cases)) {
      const want=shortest(hero,route,i,name),plan=keyRoute(route,hero,i,locks,bag);
      assert.equal(plan?plan.path.length-1:null,want,[name,hero,i].join(" "));
      if (name==="allOpen") {
        const held=keyRoute(route,hero,i,locks,full);
        assert.deepEqual(held,plan,"carrying all keys must avoid pickups");
      }
      if (!plan) continue;
      assert.equal(plan.path[0],i);
      assert.equal(plan.path.at(-1),c.goal);
      if (name!=="empty") assert.deepEqual(plan.take,[]);
      audit(hero,route,plan,bag);
      total[name]++;
    }
    total.rooms++;
  }
  assert.deepEqual({full,cases},saved,"planner mutated inventory");
}

function gateTransactions(hero) {
  for (const records of Object.values(locks.doors[hero])) for (const d of Object.values(records)) {
    const bag=new Inventory(loot);
    const wrong=d.id===617?618:617;
    assert.equal(bag.pickup({id:wrong,count:5}),5);
    if (d.count>1) assert.equal(bag.pickup({id:d.id,count:d.count-1}),d.count-1);
    const short=copy(bag.snapshot());
    assert.equal(bag.openGate(d,d.id,()=>true),false);
    assert.deepEqual(copy(bag.snapshot()),short);
    assert.equal(bag.pickup({id:d.id,count:1}),1);
    const before=copy(bag.snapshot());
    assert.equal(bag.openGate(d,wrong,()=>true),false);
    assert.deepEqual(copy(bag.snapshot()),before);
    let attempts=0;
    assert.equal(bag.openGate(d,d.id,()=>{attempts++;return false;}),false);
    assert.equal(attempts,1);
    assert.deepEqual(copy(bag.snapshot()),before,"gate must roll back both fields");
    assert.equal(bag.openGate(d,d.id,()=>{throw Error("save failed");}),false);
    assert.deepEqual(copy(bag.snapshot()),before,"storage exception");
    let snapshot;
    assert.equal(bag.openGate(d,d.id,()=>{snapshot=copy(bag.snapshot());return true;}),true);
    assert.equal(snapshot.gates[d.flag],true);
    assert(!snapshot.carried[d.id]);
    assert.equal(snapshot.carried[wrong],5);
    const restored=new Inventory(loot,snapshot);
    assert.equal(restored.openGate(d,d.id,()=>assert.fail("paid twice")),true);
    assert.deepEqual(copy(restored.snapshot()),snapshot);
  }
}

function walk(hero,route,chapter) {
  const {goal,start}=chapter;
  let bag=new Inventory(loot),i=start;
  bag.beginRound(chapter.chapter);
  const guide=()=>keyRoute(route,hero,i,locks,bag);
  const initial=guide();
  assert(initial && initial.take.every(s=>s.kind==="reward" || s.kind==="chest"));
  if (chapter.path.length===initial.path.length) {
    assert.deepEqual(initial.path,chapter.path);
    total.unchanged++;
  }
  const live=[i];
  for (let left=initial.path.length-1;left>0;left--) {
    const room=route.scenes[i],plan=guide();
    assert.equal(plan.path.length,left+1,hero+" did not approach goal at "+i);
    // The combat reward is earned before the exit can be opened.
    const won=bag.clearRoom(room.oeb);
    for (const source of plan.take.filter(t=>t.node===i)) {
      if (source.kind==="reward") {
        assert(won.some(d=>d.id===source.id));
        total.rewards++;
      } else {
        assert.equal(source.kind,"chest");
        const {box}=grants(room).find(d=>d.id===source.id && d.box);
        const rows=bag.open("flag"+box.saveFlag,box,()=>0);
        const waiting=new Inventory(loot,copy(bag.snapshot()));
        const again=keyRoute(route,hero,i,locks,waiting);
        assert.deepEqual(again.take[0],source,"opened key still on the ground");
        const row=rows.find(d=>d.id===source.id);
        assert.equal(bag.pickup(row),1);
        assert.equal(bag.pickup(row),0);
        total.chests++;
      }
    }
    const fresh=guide();
    assert.equal(fresh.path.length,left+1);
    assert(!fresh.take.some(t=>t.node===i));
    const next=fresh.path[1], d=step(hero,route,i,next);
    if (d && !bag.gates[d.flag]) {
      assert.equal(bag.openGate(d,d.id,()=>true),true,hero+" "+i+" #"+d.id);
      total.opened++;
    }
    bag=new Inventory(loot,copy(bag.snapshot()));
    live.push(i=next);
  }
  assert.equal(i,goal);
  assert.deepEqual(guide(),{path:[goal],take:[]});
  total.chapters++;
  total.roomsVisited+=live.length;
  return live;
}
for (const [hero,route] of Object.entries(graph)) {
  checkRooms(hero,route);
  gateTransactions(hero);
  for (const chapter of route.chapters) walk(hero,route,chapter);
}
assert.equal(total.rooms,909);
assert.equal(total.chapters,35);
assert.equal(total.flags,46);
assert.equal(total.blockedPortals,21);
assert.equal(total.opened,27);
assert.equal(total.unchanged,18);

// Both blank KeyLabel records are still real gates. Their OSB bindings are
// present in locks.doors and issuing the same reward twice must not work.
for (const [door,source,id] of [[142,151,620],[164,169,629]]) {
  const path=bag=>keyRoute(graph.velvet,"velvet",door,locks,bag);
  assert(path({}).take.some(q=>q.id===id && q.node===source));
  assert(!path({carried:{[id]:1}}).take.some(q=>q.id===id));
}
for (const [hero,door,id,n,flag,target] of [["oswald",167,631,4,209,172],["mercedes",126,631,2,139,132]]) {
  const r=graph[hero], go=bag=>keyRoute(r,hero,door,locks,bag);
  const rewards=Object.fromEntries(r.scenes.map(s=>[s.oeb,true]));
  const opened={flag204:[]};
  assert.equal(go({carried:{[id]:n-1},rewards,opened}),null);
  assert.equal(go({carried:{[id]:n},rewards,opened}).path[1],target);
  assert.equal(go({gates:{[flag]:true},rewards,opened}).path[1],target);
}
assert.equal(keyRoute(graph.oswald,"oswald",164,locks,{}),null,"one-way portal back to 162");
assert(keyRoute(graph.oswald,"oswald",164,locks,{carried:{631:1}}));
for (const [chapter,id,flags,flag] of [[1,629,[157,158],145],[2,625,[171,173],146]]) {
  const route=graph.oswald,c=route.chapters[chapter-1];
  const gates=Object.fromEntries(flags.map(f=>[f,true]));
  const rewards={};
  for (const room of route.scenes) if (grants(room).some(q=>q.id===id)) rewards[room.oeb]=true;
  const go=bag=>keyRoute(route,"oswald",c.start,locks,{gates,rewards,...bag});
  assert.equal(go({money:19}),null);
  assert.equal(go({money:20}).take.filter(q=>q.kind==="shop" && q.id===id).length,1);
  assert.equal(go({money:20,shopFlags:{[flag]:1}}),null);
  assert(!keyRoute(route,"oswald",c.start,locks,{money:999}).take.some(q=>q.kind==="shop"));
}
console.log("keys OK",total);
