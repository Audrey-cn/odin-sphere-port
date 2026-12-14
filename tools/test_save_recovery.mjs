// node --test tools/test_save_recovery.mjs — no game data or browser required.
import {test, beforeEach} from "node:test";
import assert from "node:assert/strict";
import * as campaign from "../src/js/campaign.js";
import {Inventory} from "../src/js/loot.js";
import {Powers} from "../src/js/powers.js";

const scene={chapter:"1_FOREST",stage:"FOREST",id:"01"};
const route={chapters:[{chapter:scene.chapter}],scenes:[scene,{...scene,id:"02"}]};
const key="odin.room.1.gwen";
const old={...scene,node:0,won:[0],visited:[0,1],hp:5,inventory:{money:800}};
const source={items:{1:{id:1,kind:"seed"},2:{id:2,kind:"bag"}}};
const inspect=()=>campaign.inspectSave("gwen",route);
const save=(slot,stats={inventory:{money:800}})=>
  campaign.saveRoom("gwen",route,1,null,new Set([0]),new Set([0,1]),false,false,stats,slot);
let disk;
beforeEach(()=>{
  disk=new Map();
  globalThis.localStorage={
    getItem:k=>disk.get(k)??null,
    setItem:(k,v)=>disk.set(k,String(v)),
    removeItem:k=>disk.delete(k)
  };
});

test("empty, invalid JSON, wrong room and read failure are distinct; no implicit replacement",()=>{
  assert.equal(inspect().status,"missing");
  assert.equal(save(inspect()),true);
  for (const raw of ["","null","{",JSON.stringify({...old,id:"other"})]) {
    disk.set(key,raw);
    assert.equal(inspect().status,"corrupt");
    assert.equal(campaign.readSave("gwen",route),null);
    assert.equal(save(),false);
    assert.equal(disk.get(key),raw);
  }
  const original=localStorage.getItem;
  localStorage.getItem=()=>{throw Error("blocked");};
  const denied=inspect();
  assert.equal(denied.status,"read_error");
  localStorage.getItem=original;
  disk.set(key,JSON.stringify(old));
  assert.equal(save(denied),false,"a transient read failure cannot turn a resume into a new game");
  assert.equal(disk.get(key),JSON.stringify(old));
});

test("salvage fields independently; migration requires an exact, readable backup and a complete inventory",()=>{
  const raw=JSON.stringify({...old,won:[0,-1,null,99],visited:{},complete:"false",explore:1,
    inventory:{...old.inventory,opened:{flag1:null},powers:null,bags:{}}});
  disk.set(key,raw);
  const slot=inspect();
  assert.equal(slot.status,"recovered");
  assert.deepEqual(slot.save.won,[0]);
  assert.deepEqual(slot.save.visited,[]);
  assert.equal(slot.save.inventory.money,800);
  assert.equal(slot.save.complete,false);
  assert.equal(slot.save.explore,false);
  assert.equal(disk.size,1,"read does not migrate");
  assert.equal(save(slot,{}),false);
  const write=localStorage.setItem;
  localStorage.setItem=(k,v)=>{if (k!==key) throw Error("quota");write(k,v);};
  assert.equal(save(slot),false);
  assert.equal(disk.get(key),raw);
  localStorage.setItem=(k,v)=>{if (k===key) throw Error("quota");write(k,v);};
  assert.equal(save(slot),false);
  assert.equal(disk.get(key),raw);
  localStorage.setItem=write;
  const inventory=new Inventory(source,slot.save.inventory).snapshot();
  assert.ok(save(slot,{inventory}));
  assert.equal(disk.get(key+".recovery"),raw);
  assert.equal(inspect().status,"ok");
  assert.equal(inspect().save.inventory.money,800);
  assert.deepEqual(inspect().save.inventory.opened.flag1,[]);
  assert.equal(save(slot),false,"stale migration cannot overwrite a newer save");
});
test("valid legacy saves retain progress without a backup; guard against a concurrent replacement",()=>{
  disk.set(key,JSON.stringify(old));
  const slot=inspect();
  assert.equal(slot.status,"ok");
  assert.deepEqual(campaign.readSave("gwen",route),old);
  assert.equal(save(slot),true);
  assert.equal(disk.size,1);
  assert.equal(inspect().save.node,1);
  assert.equal(save(slot),false);
});
test("nested nulls and damaged opened records never re-roll chests, losing neither good rows nor other items",()=>{
  const bag=new Inventory(source,{money:37,bags:{},opened:{flag1:null,flag2:{},flag3:[null,
    {id:1,count:3,where:"bad"},{id:1,count:0,where:[3,4]},{id:999,count:1}],
    flag4:[{id:1,count:1,where:[5,6]}]}});
  assert.equal(bag.money,37);
  assert.deepEqual(bag.bags,[]);
  assert.deepEqual(bag.opened.flag3,[{id:1,count:3},{id:1,count:0,where:[3,4]}]);
  assert.deepEqual(bag.opened.flag4,[{id:1,count:1,where:[5,6]}]);
  const again=new Inventory(source,bag.snapshot());
  for (const key of ["flag1","flag2"])
    assert.deepEqual(again.open(key,{drops:[{id:1,count:3}]}),[]);
  const empty=new Inventory(source,null);
  const growth={heroes:{gwen:{nodes:[{kind:"psypher",id:1,levels:[{ppBonus:1}]}]}},gauges:{powMax:12}};
  assert.equal(new Powers(growth,"gwen",{},empty,{},null).pow,12);
});

test("battle and field payment tombstones survive missing ledgers and damaged drops",()=>{
  const room="EnemyArrange/01.oeb",field=room+"#3";
  const loot={...source,battlePay:{byOeb:{[room]:1},directOnly:[],directItems:[],ranks:["S"]}};
  const inventory={chests:{[room]:{x:1,y:2,rank:"S",opened:true,drops:[null]}},
    fieldChests:{[field]:{x:3,y:4,opened:true,drops:null}}};
  disk.set(key,JSON.stringify({...old,inventory}));
  const first=inspect();
  assert.equal(first.status,"recovered");
  const bag=new Inventory(loot,first.save.inventory);
  const restored=new Inventory(loot,bag.snapshot());
  assert.equal(restored.rewards[room],true);
  assert.ok(restored.fieldKills.has(field));
  assert.deepEqual(restored.clearRoom(room),[]);
  assert.deepEqual(restored.chests,{});
  assert.deepEqual(restored.fieldChests,{});
});

test("a second damaged slot retains both originals without unbounded backup growth",()=>{
  const raws=[1,2,3].map(n=>JSON.stringify({...old,visited:n}));
  for (let i=0;i<3;i++) {
    disk.set(key,raws[i]);
    assert.equal(save(inspect()),i<2);
  }
  assert.equal(disk.get(key+".recovery"),raws[0]);
  assert.equal(disk.get(key+".recovery.2"),raws[1]);
  assert.equal(disk.get(key),raws[2]);
});
