#!/usr/bin/env node
// Run with node tools/check_reward_chest.mjs. Drive the real room, animation,
// collision and inventory code without starting WebGL, audio or persistent saves.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {Group} from "../src/vendor/three.module.js";
import {BattleRating} from "../src/js/rating.js";
import {Inventory,LootRoom} from "../src/js/loot.js";
import {readJsonDisk} from "./lib/disk-json.mjs";

const read=file=>readJsonDisk(new URL("../data/web/"+file+".json",import.meta.url));
const loot=read("loot/manifest"), pay=loot.battlePay=read("village/rewards");
loot.prices=read("shops/prices");
loot.mix=read("mix/manifest");
loot.cooking=read("cooking/manifest");
Object.assign(loot.items,loot.mix.itemOverrides,loot.cooking.itemOverrides);
const direct=new Set(pay.directItems);
assert.equal(direct.size,421);
assert.deepEqual([...direct],Object.entries(loot.prices.byItem).filter(([,p])=>p.direct).map(([id])=>+id));
assert.deepEqual(Object.keys(pay.byOeb).sort(),Object.keys(loot.rewardSlots).sort());
const total={rooms:0,immediate:0,only:0,opened:0,partial:0,full:0,split:0,replay:0,merged:0};
const rigs=new Map();
function load(dir) {
  if (!rigs.has(dir)) {
    const data=read(dir+"/"+dir.split("/").at(-1));
    const textures=data.textures.map(t=>t && {image:{width:t.w,height:t.h},dispose(){}});
    const hitbox=dir==="village/reward-chest"?read(dir+"/hitbox"):undefined;
    rigs.set(dir,{data,textures,hitbox});
  }
  return Promise.resolve(rigs.get(dir));
}
const clone=v=>JSON.parse(JSON.stringify(v));
const save=bag=>clone(bag.snapshot());
function reload(snapshot) {
  const bag=new Inventory(loot,clone(snapshot));
  assert.deepEqual(save(bag),snapshot,"round trip");
  return bag;
}
const key=({id,grade})=>grade?id+"@"+grade:String(id);
function quantities(rows) {
  const out={};
  for (const r of rows) {
    assert(Number.isInteger(r.count) && r.count>0);
    out[key(r)]=(out[key(r)]||0)+r.count;
  }
  return out;
}
// Independent ledger. Direct items have distinct destinations on disk. In
// particular, 632 belongs to the current chapter, 617..631 are named keys.
function ledger(bag,rows) {
  const carried={},prisms={},archive={},coins={},keyRing={},obtained={},bags=[];
  let money=0;
  for (const r of rows) {
    const {id,count}=r, it=loot.items[id];
    if (id===414 || id===416) money+=count*(id===416?10:1);
    else if ([415,417,418].includes(id)) coins[id]=(coins[id]||0)+count;
    else if (id>=371 && id<=374) bags.push(id);
    else if (id===632) keyRing[bag.round]=(keyRing[bag.round]||0)+count;
    else if (it.archiveId!=null) archive[it.archiveId]=1;
    else if (it.skillId!=null) prisms[it.skillId]=(prisms[it.skillId]||0)+count;
    else {
      assert(!direct.has(id) || id>=617 && id<=631,"unexpected direct item "+id);
      carried[key(r)]=(carried[key(r)]||0)+count;
      if (it.kind==="equipment") obtained[id]=1;
    }
  }
  for (const [k,v] of Object.entries({carried,coins,money,prisms,archive,keyRing,bags,obtained,pending:[]}))
    assert.deepEqual(bag[k],v,k);
}
function rating(oeb,ch,index) {
  const r=new BattleRating(pay,oeb,ch,0);
  if (index===2) { r.hurt(60,100); r.hurt(60,100); }
  else if (index) r.hurt(95,100);
  if (index>=3) {
    if (index===4) r.hurt(10,100);
    for (let n=0;n<pay.seconds[oeb]*60+1801;n++) r.step();
  }
  const result=r.result(5,100);
  assert.equal(result.index,index);
  // Select the first exchange candidate without touching process-wide random.
  const repeat=r.repeat.bind(r);
  r.repeat=rows=>repeat(rows,()=>0);
  return [r,result];
}
const site={x:540,y:52}, nextSite={x:920,y:76};
const away={x:-900,y:0};
const tick=(room,n)=>{for(let i=0;i<n;i++) room.step(away,false);};
async function view(bag,oeb) {
  let last;
  const scene=new Group();
  const room=new LootRoom(bag,load,scene,()=>last=save(bag),()=>{},()=>site.y);
  // Isolate the result chest from unrelated scenery and preplaced boxes.
  await room.enter({oeb,chapter:bag.round,units:[]},{x1:-1200,x2:2200});
  await room.showReward(oeb);
  await room.showReward(oeb);
  const chest=bag.chests[oeb];
  assert.equal(room.objects.length,chest?1:0,"idempotent showReward");
  if (chest) {
    const obj=room.objects[0];
    assert.equal(obj.actor.animName,(chest.opened?"OPEN_":"IDLE_")+chest.rank);
    assert.deepEqual([obj.x,obj.y],[chest.x,chest.y]);
    assert.equal(room.drops.length,chest.opened?chest.drops.length:0);
  } else assert.equal(room.drops.length,0);
  return {room,last:()=>last};
}
function scatter(room) {
  const {reward}=room.objects[0];
  assert.equal(room.drops.length,reward.drops.length);
  for (const [i,m] of room.drops.entries()) {
    assert.equal(m.drop,reward.drops[i]);
    assert(!direct.has(m.drop.id));
    assert(m.actor && m.actor.animName===room.bag.item(key(m.drop)).idle);
  }
}
const separate=id=>id>=1 && id<=7 || id>=245 && id<=249;
function fill(bag,id,count) {
  if (count) assert.equal(bag.pickup({id,count}),count);
}
function fullBag(opened,oeb) {
  const bag=reload(opened), rows=bag.chests[oeb].drops, left=[];
  fill(bag,8,bag.capacity-bag.size);
  for (const id of new Set(rows.map(r=>r.id).filter(separate)))
    fill(bag,id,loot.prices.byItem[id].limit);
  const before=save(bag);
  for (const row of rows) {
    const coin=pay.coins.includes(row.id);
    if (!coin) left.push(clone(row));
    const want=coin?row.count:0;
    assert.equal(bag.pickup(row),want);
  }
  const copy=reload(save(bag));
  assert.equal(copy.size,copy.capacity);
  assert.deepEqual(copy.carried,before.carried);
  assert.deepEqual(copy.chests[oeb]?.drops||[],left);
  if (left.length) total.full++;
  // A single free slot must accept only one unit and persist the remainder.
  const sample=left.find(r=>r.count>1);
  if (!sample) return;
  const split=reload(opened), row=split.chests[oeb].drops.find(r=>key(r)===key(sample)&&r.count===sample.count);
  const pooled=separate(row.id);
  fill(split,pooled?row.id:8,(pooled?loot.prices.byItem[row.id].limit:split.capacity)-1);
  assert.equal(split.pickup(row),1);
  assert.equal(row.count,sample.count-1);
  assert.equal(split.pickup(row),0);
  total.split++;
  const saved=save(split);
  reload(saved);
  return saved;
}
async function check(oeb,order) {
  const chapter=oeb.split("/").at(-1).split("_ARRANGE")[0];
  const ch=chapter==="Tutorial"?0:Number(chapter[0]);
  const only=pay.directOnly.includes(oeb), idx=order%5;
  const [r,res]=rating(oeb,ch,idx);
  const rows=loot.rewardSlots[oeb].slice(0,3).filter(row=>row.id);
  const paid=rows.filter(row=>direct.has(row.id));
  const drops=rows.filter(row=>!direct.has(row.id)).concat(res.coins);
  const fresh=new Inventory(loot);
  fresh.beginRound(chapter);
  const given=fresh.clearRoom(oeb,r,res,only?null:site);
  assert.deepEqual(quantities(given),quantities([...paid,...drops]));
  assert.equal(fresh.rewards[oeb],true);
  assert.equal(fresh.bestRanks[oeb],idx);
  total.immediate+=paid.length;
  ledger(fresh,paid);
  const closed=save(fresh);
  const bag=reload(closed);
  ledger(bag,paid);
  const stuffed=new Inventory(loot,{round:chapter,carried:{8:32}});
  assert.equal(stuffed.size,stuffed.capacity);
  assert.deepEqual(quantities(stuffed.clearRoom(oeb,r,res,only?null:site)),quantities(given));
  const stuffedAfter=reload(save(stuffed));
  ledger(stuffedAfter,[...paid,{id:8,count:32}]);
  assert.deepEqual(stuffedAfter.chests,bag.chests);
  const {room,last}=await view(bag,oeb);
  if (only) {
    assert(!drops.length && !bag.chests[oeb] && !res.coins.length);
    assert.deepEqual(bag.clearRoom(oeb,r,res,null),[]);
    assert.deepEqual(save(bag),closed);
    total.only++;
    room.dispose();
    return;
  }
  const chest=bag.chests[oeb];
  assert.equal(chest.opened,false);
  assert.equal(chest.rank,pay.ranks[idx]);
  assert.deepEqual(quantities(chest.drops),quantities(drops));
  const {x,y}=site, strike={x1:x-10,x2:x+10,y1:y+5,y2:y+40};
  assert(!room.hit({...strike,x1:x+800,x2:x+900},x+700));
  assert(room.hit(strike,x-60));
  assert(!room.hit(strike,x+60));
  assert.equal(room.objects[0].actor.animName,"OPEN_"+res.rank);
  const opened=last();
  assert.deepEqual(opened,{...closed,chests:{[oeb]:{...closed.chests[oeb],opened:true}}});
  tick(room,29);
  assert.equal(room.drops.length,0);
  tick(room,1);
  await new Promise(resolve=>setImmediate(resolve));
  scatter(room);
  assert.deepEqual(save(bag),opened);
  total.opened++;
  const split=fullBag(opened,oeb);
  // Approach only the outermost marker. No pickup until 36 frames, then
  // money is automatic while a regular item must wait for Down.
  const m=room.drops.at(-1), state={x:m.x+Math.sign(m.x-x)*70,y:m.y};
  const picked=clone(m.drop);
  tick(room,33);
  room.step(state,true);
  assert.equal(m.age,35);
  assert.deepEqual(save(bag),opened);
  room.step(state,false);
  if (!pay.coins.includes(picked.id)) {
    assert.deepEqual(save(bag),opened);
    room.step(state,true);
  }
  assert.equal(m.drop.count,0);
  ledger(bag,[...paid,picked]);
  const part=last(), remaining=drops.slice(0,-1);
  assert.deepEqual(quantities(part.chests[oeb]?.drops||[]),quantities(remaining));
  if (remaining.length) total.partial++;
  room.dispose();

  const mid=reload(part);
  const shown=await view(mid,oeb);
  if (remaining.length) {
    scatter(shown.room);
    assert(!shown.room.hit(strike,x-60));
    tick(shown.room,35);
    for (const marker of shown.room.drops) shown.room.step(marker,true);
    assert.deepEqual(shown.last(),save(mid));
  }
  shown.room.dispose();
  const done=save(mid);
  assert.deepEqual(done.chests,{});
  const collected=reload(done);
  ledger(collected,[...paid,...drops]);
  const empty=await view(collected,oeb);
  empty.room.dispose();
  if (!pay.repeat[oeb]) {
    assert.equal(ch,0);
    assert.deepEqual(collected.clearRoom(oeb,r,res,site),[]);
    assert.deepEqual(save(collected),done);
    return;
  }
  // Rechallenge both with and without uncollected contents, including partial
  // stacks. A different result changes the new chest but preserves best rank.
  const next=(idx+2)%5, [again,result]=rating(oeb,ch,next);
  const keep=pay.repeat[oeb].map(i=>rows.find(row=>row.slot===i));
  const expected=keep.concat(Array(rows.length-keep.length).fill(pay.exchange[ch-1][0]),result.coins);
  assert(expected.every(row=>!direct.has(row.id)));
  for (const saved of [done,closed,...(remaining.length?[part]:[]),...(split?[split]:[])]) {
    const prior=saved.chests[oeb]?.drops||[];
    const replay=reload(saved);
    const items=replay.clearRoom(oeb,again,result,nextSite);
    assert.deepEqual(quantities(items),quantities(expected));
    const after=reload(save(replay));
    const c=after.chests[oeb];
    assert.equal(after.bestRanks[oeb],Math.min(idx,next));
    assert.deepEqual([c.x,c.y,c.opened,c.rank],[nextSite.x,nextSite.y,false,result.rank]);
    assert.deepEqual(quantities(c.drops),quantities([...prior,...expected]));
    for (const k of ["money","coins","carried","archive","prisms","bags","keyRing","pending","obtained"])
      assert.deepEqual(after[k],saved[k],"replayed direct award "+k);
    if (prior.length) total.merged++;
    if (saved===split) continue;  // space is exhausted
    for (const drop of c.drops) {
      const n=drop.count;
      assert.equal(after.pickup(drop),n);
    }
    const final=reload(save(after));
    assert.deepEqual(final.chests,{});
    ledger(final,[...paid,...drops,...expected]);
  }
  total.replay++;
}
for (const oeb of Object.keys(pay.byOeb)) {
  try { await check(oeb,total.rooms++); }
  catch (error) { console.error(oeb,total); throw error; }
}
// 150 main route direct items, two end bosses, tutorial 09's text #730.
assert.deepEqual([total.rooms,total.only,total.opened,total.immediate,total.replay],[325,2,323,153,317]);
assert.equal(total.full,288);
assert.equal(total.split,37);
// Each tutorial has at least two markers but none allows a second clear.
const lessons=Object.keys(pay.byOeb).filter(oeb=>oeb.includes("/Tutorial_"));
assert.equal(lessons.length,6);
assert.equal(total.merged,total.replay+total.partial+total.split-lessons.length);

// A pre-existing or malformed save must not grant a second key, prism, etc.
// Valid normal and restaurant currencies must survive this filtering.
const keyRoom="EnemyArrange/GWE/5_Volkenon_ARRANGE38.oeb";
assert(loot.rewardSlots[keyRoom].some(r=>r.id===632));
const legitimate=[414,415,416,417,418].map((id,i)=>({id,count:i+1}));
for (const opened of [false,true]) {
  const record={rank:"S",...site,opened};
  const chests=Object.fromEntries(pay.directOnly.map(k=>[k,{...record,drops:legitimate}]));
  chests[keyRoom]={...record,drops:[...legitimate,...[...direct].map(id=>({id,count:1}))]};
  const round="5_Volkenon", keyRing={[round]:1};
  const rewards=Object.fromEntries(Object.keys(chests).map(oeb=>[oeb,true]));
  const fixed=new Inventory(loot,clone({round,keyRing,chests,rewards}));
  assert.deepEqual(Object.keys(fixed.chests),[keyRoom],"unexpected direct-only chest");
  const copy=reload(save(fixed));
  assert.deepEqual(copy.chests[keyRoom],{...record,drops:legitimate},"duplicated direct item");
  for (const row of copy.chests[keyRoom].drops) {
    const expected=row.count;
    assert.equal(copy.pickup(row),expected);
  }
  assert.equal(copy.keys,1);
  assert.equal(copy.money,31);
  assert.deepEqual(copy.coins,{415:2,417:4,418:5});
  assert.deepEqual(reload(save(copy)).chests,{});
}
// Restaurant coins have per-currency caps. Leave one free place, save,
// spend that currency, and collect the exact remainder from the same box.
for (const {id,limit} of loot.prices.coins.filter(c=>c.gold===0)) {
  const pending={...site,opened:true,rank:"S",drops:[{id,count:3}]};
  const bag=new Inventory(loot,{chests:{[keyRoom]:pending},rewards:{[keyRoom]:true},coins:{[id]:limit-1}});
  const row=bag.chests[keyRoom].drops[0];
  assert.equal(bag.pickup(row),1);
  assert.equal(bag.coins[id],limit);
  assert.equal(bag.pickup(row),0);
  const copy=reload(save(bag));
  assert.equal(copy.chests[keyRoom].drops[0].count,2);
  copy.coins[id]-=2;
  assert.equal(copy.pickup(copy.chests[keyRoom].drops[0]),2);
  assert.equal(copy.coins[id],limit);
  assert.deepEqual(reload(save(copy)).chests,{});
}
console.log("reward chest OK",total);
