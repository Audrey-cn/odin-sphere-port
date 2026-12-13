#!/usr/bin/env node
// Offline: exercise the real room, inventory, shop and restaurant rules.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {Inventory,capacity} from "../src/js/loot.js";
import {goods} from "../src/js/trade.js";
import {canVisit,townScene,townDoors,townStores,restaurantMenu,quoteMeal,payMeal} from "../src/js/village.js";
import {readJsonDisk} from "./lib/disk-json.mjs";

const read=file=>readJsonDisk(new URL("../data/web/"+file+".json",import.meta.url));
const route=read("village/route"),graph=read("scenes/route_graph").chars,extra=read("shops/stock").extra;
const dishes=read("village/dishes"),cooking=read("cooking/manifest"),loot=read("loot/manifest");
Object.assign(loot,{dishes,cooking,prices:read("shops/prices"),mix:read("mix/manifest")});
Object.assign(loot.items,loot.mix.itemOverrides,cooking.itemOverrides);
const equal=assert.deepEqual,bagOf=save=>new Inventory(loot,save);
const snapshot=bag=>JSON.parse(JSON.stringify(bag.snapshot()));
const seven=Array.from({length:7},(_,i)=>i+1);

const entry={node:route.start,arrival:route.entrance};
equal(entry,{node:2,arrival:"PORTAL01"});
equal(route.unlock,{gwen:[4,5,6,7],cornelius:[5,6,7],mercedes:[3,4,5,6,7],oswald:[1,2,3,6,7],velvet:[1,2,3,4,6,7]});
equal(route.homes,{gwen:[],cornelius:[111,164],mercedes:[],oswald:[],velvet:[19,28,60,86,137,160]});
equal(route.world.first,{gwen:{4:65},cornelius:{},mercedes:{4:75},oswald:{},velvet:{}});
const outside=[];
let world=0,direct=0,homes=0;
for (const [hero,{scenes,chapters}] of Object.entries(graph)) {
  for (const chapter of [0,...seven,8]) {
    const access=route.unlock[hero].includes(chapter);
    equal(canVisit(route,hero,chapter),access);
    equal(!!route.world.chapters[hero][chapter][8],access);
    if (!seven.includes(chapter)) continue;
    const {start}=chapters[chapter-1],base=scenes[start];
    const room=townScene(route,hero,base,entry,start);
    equal(!!room,access);
    if (access) equal([room.id,room.chapter,room.village],["Area40",base.chapter,true]);
    const gates=route.world.gates[hero].filter(g=>g.chapter===chapter);
    equal(gates.length,2);
    equal(gates.filter(g=>!g.home).map(g=>g.node),[start]);
    for (const {node,portal,round} of gates) {
      const p=scenes[node].portals.find(d=>d.id===portal);
      equal([p.flags,p.target,scenes[node].chapter,route.world.chapters[hero][chapter][round-1]],[1,null,base.chapter,2]);
      world++;
    }
  }
  // A battle route may offer a direct gate even when its world-map entry is closed.
  for (const {node,portal,home,chapter} of route.gates[hero]) {
    const base=scenes[node],p=base.portals.find(d=>d.id===portal),side={...entry,gate:portal};
    equal([p.flags,p.portalType,p.target,parseInt(base.chapter)],[2,0,null,chapter]);
    const enter=(trip,origin=node)=>townScene(route,hero,base,trip,origin);
    equal(enter(side).id,"Area40");
    for (const bad of [{gate:"missing"},{node:9},{node:.5},{arrival:"missing"}])
      equal(enter({...side,...bad}),undefined);
    equal(enter(side,-1),undefined);
    if (!home) outside.push([hero,node]);
    if (!canVisit(route,hero,chapter)) {
      equal([hero,node,portal],["oswald",103,"PORTAL05"]);
      equal(enter(entry),undefined);
    }
    for (const door of townDoors(enter(side),route)) {
      equal(door.town,true);
      equal(door.world,door.id===entry.arrival);
      if (door.world) {equal([door.flags,door.target],[1,null]);continue;}
      const room=enter({...side,node:door.target,arrival:door.targetPortal});
      equal(room.service,door.id==="PORTAL00"?"dishes":"cafe");
      const back=townDoors(room,route);
      equal(back.map(d=>[d.world,d.target,d.targetPortal]),[[false,entry.node,door.id]]);
      equal(enter({...side,arrival:back[0].targetPortal}).id,"Area40");
    }
    direct++;
  }
  // The eight chapter homes retain their own residents and their middle corridor.
  for (const node of route.homes[hero]) {
    const room=scenes[node];
    equal([room.id,room.home,room.entry],["Area40",true,false]);
    assert(room.units.length>=2);
    equal(townStores(extra,room.oeb,parseInt(room.chapter)),[]);
    equal(room.portals.map(d=>scenes[d.target].id),["Area37","Area54_19","Area36"]);
    for (const door of room.portals) {
      const next=scenes[door.target],back=next.portals.find(d=>d.id===door.targetPortal);
      equal([next.chapter,back.target,back.targetPortal],[room.chapter,node,door.id]);
      if (next.id==="Area54_19")
        equal(next.portals.filter(d=>d.flags===1).map(d=>[d.id,d.target]),[["PORTAL01",null]]);
    }
    homes++;
  }
}
equal([world,direct,homes],[70,18,8]);
equal(outside,[["gwen",121],["mercedes",149],["oswald",103]]);
const hub=route.scenes[entry.node];
equal(hub.events[0].lines.map(l=>l.id),[7,8,9]);
for (const phase of [0,8]) equal(townStores(extra,hub.oeb,phase),[]);
const stock=seven.map(phase=>{
  const rows=townStores(extra,hub.oeb,phase);
  equal(rows.length,1);
  const [s]=rows;
  equal([s.index,s.unit,s.trigger,s.event],[111+phase,0,hub.units[0].name,"G6_1_1"]);
  const sheet=extra.stock[s.index],lines=goods(bagOf({obtained:{360:1,361:1}}),s);
  equal(sheet.filter(r=>r.requiresOwned).map(r=>r.id),phase===7?[360,361]:[]);
  equal(goods(bagOf(),s).map(r=>r.item.id),sheet.filter(r=>!r.requiresOwned).map(r=>r.id));
  if (phase===7) equal(lines.slice(-2).map(r=>r.price),[5000,9999]);
  equal(lines.map(r=>r.item.id),sheet.map(r=>r.id));
  assert(lines.every(r=>r.price>0));
  return lines.length;
});
equal(stock,[1,2,6,9,12,14,17]);
console.log("PASS village doors and stock",{world,direct,homes,stock});

const coins=[415,417,418];
equal([...dishes.coins].sort(),coins);
equal(loot.prices.coins.filter(c=>!c.gold).map(c=>c.id),coins);
const mix=[0,0,0],takeouts=[];
let shortages=0;
const yes=()=>true;
function reject(bag,service,chapter,id,error) {
  const before=snapshot(bag);
  equal(quoteMeal(bag,service,chapter,id),{error});
  equal(payMeal(bag,service,chapter,id,0,()=>assert.fail("invalid save")),{error});
  equal(snapshot(bag),before);
}
for (const [service,ids] of Object.entries(dishes.menus)) {
  equal(seven.map(n=>restaurantMenu(dishes,service,n).length),
    service==="cafe"?[2,3,5,11,16,21,26]:[1,2,6,16,24,29,34]);
  for (const id of ids) {
    const recipe=cooking.recipes[id],row=dishes.recipes[id],chapter=row.gate;
    const {coinBytes,exp,maxHp}=recipe.restaurant;
    const cost=Object.fromEntries(coins.map((coin,i)=>[coin,coinBytes[i]]).filter(([,n])=>n));
    equal([row.cost,row.exp,row.maxHp,row.heal,recipe.group],[cost,exp,maxHp,recipe.heal,service]);
    equal(recipe.menuFlags,Array(5).fill(chapter));
    mix[Object.keys(cost).length-1]++;
    const initial={coins:cost,money:10000,xp:50,foodHP:100,carried:{8:1}};
    const bag=bagOf(initial);
    reject(bag,service,chapter-1,id,992);
    reject(bag,service==="cafe"?"dishes":"cafe",chapter,id,992);
    for (const [coin,n] of Object.entries(cost)) {
      reject(bagOf({...initial,coins:{415:999,417:999,418:999,[coin]:n-1}}),service,chapter,id,991);
      shortages++;
    }
    const before=snapshot(bag),pay=write=>payMeal(bag,service,chapter,id,0,write);
    equal(quoteMeal(bag,service,chapter,id),{row,recipe});
    equal(pay(()=>false),{error:"save"});
    equal(snapshot(bag),before);
    assert.throws(()=>pay(()=>{throw Error("disk full");}),/disk full/);
    equal(snapshot(bag),before);
    let saved;
    const result=pay(()=>{saved=snapshot(bag);return true;});
    equal([result.id,result.takeout,result.name],[id,recipe.takeout,recipe.name]);
    equal(saved,snapshot(bag));
    equal(snapshot(bagOf(saved)),saved);
    equal([bag.coins,bag.money],[{},initial.money]);
    reject(bag,service,chapter,id,991);
    const full={...initial,carried:{8:capacity}};
    if (recipe.takeout) {
      takeouts.push(id);
      const gift=service==="cafe"?20:undefined;
      equal(result.gift,gift);
      equal(bag.carried,{8:1,[recipe.item]:1,...(gift?{20:1}:{})});
      equal([bag.xp,bag.foodHP],[50,100]);
      reject(bagOf(full),service,chapter,id,743);
      const last=bagOf({...initial,carried:{8:capacity-1}});
      const order=payMeal(last,service,chapter,id,0,yes);
      equal([order.id,order.gift,last.size,last.carried[recipe.item],last.carried[20]],[id,undefined,capacity,1,undefined]);
    } else {
      equal([result.xp,result.maxHp,result.heal],[exp,maxHp,recipe.heal]);
      equal([bag.xp,bag.foodHP,bag.carried],[50+exp,100+maxHp,{8:1}]);
      const boosted=bagOf({...full,foodHP:9998,effectsLeft:{399:{slot:"399@8",frames:120}}});
      const order=payMeal(boosted,service,chapter,id,25,yes);
      equal([order.xp,order.maxHp,boosted.foodHP,boosted.size],[Math.round(exp*2.5),1,9999,capacity]);
    }
  }
}
equal(Object.values(dishes.menus).flat().sort((a,b)=>a-b),Array.from({length:60},(_,i)=>644+i));
equal(takeouts.sort(),[644,645,646,647,670,671]);
equal(mix,[23,31,6]);
equal(shortages,103);
console.log("PASS village meals",{dineIn:54,takeouts:takeouts.length,mix,shortages,rollback:60});
