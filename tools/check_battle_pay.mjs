#!/usr/bin/env node
// Local offline contract checks. The oracle reads ScoreParam, ExchangeItem and
// every MAPSTAGE independently, without importing the Python bake pipeline.
import assert from "node:assert/strict";
import {existsSync, readFileSync} from "node:fs";
import {BattleRating} from "../src/js/rating.js";
import {readJsonDisk} from "./lib/disk-json.mjs";

const root = new URL("../data/",import.meta.url);
const json = p => readJsonDisk(new URL("web/"+p,root),"utf8");
function source(name) {
  const patch = new URL("dump/cpk/Odin2_PATCH1_RE/"+name,root);
  return readFileSync(existsSync(patch)?patch:new URL("dump/cpk/Odin2_RE/"+name,root));
}
const data=json("village/rewards.json"), slots=json("loot/manifest.json").rewardSlots;
const raw=source("Other/ScoreParam.bin"), swaps=source("Other/ExchangeItem.bin");
const categories=json("loot/catalog.json").items.map(item=>item.fields[1]);
const {byClass}=json("growth/manifest.json").foes;
const f=Math.fround, ranks=Array.from("SABCD"), coinIds=[418,417,415,416,414];
const nums=(count,fn)=>Array.from({length:count},(_,i)=>fn(i));
assert.equal(data.schema,"odin-sphere-port/battle-pay@1");
assert.deepEqual(data.ranks,ranks);
assert.deepEqual(data.coins,coinIds);
const directItems=categories.flatMap((kind,id)=>[5,8,9,10,11,12,13].includes(kind)?[id]:[]);
assert.equal(directItems.length,421);
assert.deepEqual(data.directItems,directItems);
assert(data.coins.every(i=>!directItems.includes(i)));
assert([371,374,615,617,631,632,693,704,730,830].every(i=>directItems.includes(i)));
assert.deepEqual(data.params,{keepSec:0,zeroSec:30,damagedKeep:20,damagedDec:150,timeRatio:[1,1,1.5,1.5]});
assert.equal(raw.length,2160);
assert.equal(swaps.length,536);
const weights=nums(8,ch=>nums(24,i=>raw.readFloatLE(72+96*ch+4*i)));
const cap=nums(24,i=>raw.readFloatLE(840+4*i));
const thresholds=nums(8,ch=>nums(4,i=>raw.readUInt32LE(1032+16*ch+4*i)));
const coins=(ch,tier,rank)=>nums(5,i=>raw[1160+125*ch+25*tier+5*(4-rank)+i]);
assert.deepEqual(data.weights,weights);
assert.deepEqual(data.caps,cap);
assert.deepEqual(data.thresholds,thresholds);
assert.equal(data.labels.length,24);
assert.deepEqual(data.pay,nums(8,ch=>nums(5,t=>nums(5,i=>coins(ch,t,i)))));
const exchanges=nums(7,n=>{
  const pos=40+n*16, start=swaps.readUInt32LE(pos), count=swaps.readUInt32LE(pos+4);
  assert.equal(count,swaps.readUInt32LE(start));
  return nums(count,i=>{
    const p=start+8+i*8,id=swaps.readUInt32LE(p);
    return {id,chance:swaps[p+4],grade:[3,6].includes(categories[id])?swaps[p+5]:0,count:swaps[p+6]};
  });
});
assert.deepEqual(data.exchange,exchanges);
const exclusions=Object.keys(byClass).filter(key=>byClass[key].type===7||["86:0","86:1","87:0"].includes(key));
assert.deepEqual(data.noOverkill.toSorted(),exclusions.toSorted());

// Use the chapter archive's own path pool and slot bytes, including the first
// slot which precedes the old five-slot landmark by twelve bytes.
const graph=json("scenes/route_graph.json").chars;
const rounds=new Set(["Round/Tutorial.orb","Round/Ragnarok.orb"]);
for (const {scenes} of Object.values(graph)) for (const {oeb,chapter} of scenes)
  rounds.add("Round/"+oeb.split("/")[1]+"/"+chapter+".orb");
assert.equal(rounds.size,37);
const all={},eligible=[],repeat={},tiers={},directOnly=[];
for (const filename of rounds) {
  const b=source(filename), special=filename.split("/").length===2;
  const ch=special?0:Number(filename.split("/")[2][0]);
  for (let p=16+b.readUInt32LE(20);p<b.length;p+=16+b.readUInt32LE(p+4)) {
    if (b.readUInt32LE(p)!==21) continue;
    const body=p+8, base=body+44+2*b[body+43];
    const start=16+b.readUInt32LE(24+4*b.readUInt16LE(base+25));
    const name=b.toString("ascii",start,b.indexOf(0,start)).replaceAll("\\","/");
    const tier=b.readUInt32LE(base+29),first=b.readUInt32LE(base+57);
    assert(!Object.hasOwn(all,name));
    all[name]={tier,ch};
    assert(data.seconds[name]>=0 && Number.isFinite(data.seconds[name]),name);
    if (!first) {
      assert(!Object.hasOwn(slots,name));
      assert.deepEqual(new BattleRating(data,name,ch,0).result(1,1).coins,[],name);
      continue;
    }
    assert(data.seconds[name]>0,name);
    const rows=nums(6,slot=>{
      const p=base+53+12*slot,id=b.readUInt32LE(p+4),rawGrade=b.readUInt16LE(p+10);
      return {slot,id,rank:b.readUInt32LE(p),count:b.readUInt16LE(p+8),rawGrade,
        grade:[3,6].includes(categories[id])&&![401,402,403].includes(id)?rawGrade:0};
    });
    assert.deepEqual(slots[name],rows,name);
    tiers[name]=tier;
    eligible.push({name,ch,tier,rows});
    // Count RoundClearBoss directly in the unit stream, excluding wave headers.
    const units=source(name);
    let bosses=0;
    for(let q=16+units.readUInt32LE(20)+129;q<units.length-4;q+=16+units.readUInt32LE(q+8)){
      if(units.readUInt32LE(q+4)===18) continue;
      assert.equal(units.readUInt32LE(q+4),19);
      if(units[q+0x3c]) bosses+=units[q+0x30];
    }
    if(bosses) directOnly.push(name);
    else if (!special) repeat[name]=rows.slice(0,3).filter(r=>r.id!==0&&
      ![4,5,8,9,10,11,12,13].includes(categories[r.id])&&![202,203,204].includes(r.id)).map(r=>r.slot);
  }
}
assert.equal(Object.keys(all).length,929);
assert.equal(eligible.length,325);
assert.equal(Object.keys(repeat).length,317);
assert.deepEqual(directOnly.map(p=>slots[p][0].id).toSorted(),[503,532]);
assert.deepEqual(data.directOnly.toSorted(),directOnly.toSorted());
assert.deepEqual(data.byOeb,tiers);
assert.deepEqual(data.repeat,repeat);
assert.deepEqual(Object.keys(data.seconds).toSorted(),Object.keys(all).toSorted());
assert.deepEqual(Object.keys(slots).toSorted(),Object.keys(tiers).toSorted());
const sample="EnemyArrange/GWE/1_Valentine_ARRANGE00.oeb";
assert.equal(data.seconds[sample],12);
assert.equal(data.seconds["EnemyArrange/GWE/1_Valentine_ARRANGE15.oeb"],90);
assert.equal(data.seconds["EnemyArrange/Tutorial_ARRANGE09.oeb"],18);

const advance=(b,n)=>{for(let i=0;i<n;i++) b.step();};
const awards=(ch,tier,index)=>coins(ch,tier,index).flatMap((count,i)=>count?[{id:coinIds[i],count}]:[]);
function checkScore(result,ch,tier,direct=false) {
  let sum=0;
  for (let i=0;i<24;i++) sum=f(sum+f(weights[ch][i]*Math.min(result.values[i],cap[i])));
  const score=Math.floor(sum), index=thresholds[ch].filter(v=>v>score).length;
  assert.equal(result.score,score);
  assert.equal(result.index,index);
  assert.equal(result.rank,ranks[index]);
  assert.deepEqual(result.coins,direct?[]:awards(ch,tier,index));
}
function ratingCase(name,ch,tier,want) {
  const b=new BattleRating(data,name,ch,0);
  // Reach all 5 bands with native actions. No writes to counters or clock.
  if (want===1) b.hurt(95,100);                    // 750 at the exact A boundary
  if (want===2) { b.hurt(60,100); b.hurt(60,100); }
  if (want>=3) {
    b.hurt(95,100);
    if (want===4) b.hurt(10,100);
    advance(b,data.seconds[name]*60+1801);
  }
  const a=b.result(5,100);
  assert.equal(a.index,want,name+" expected "+ranks[want]);
  assert.equal(a.score,[1100,750,666,250,216][want]);
  checkScore(a,ch,tier,directOnly.includes(name));
  assert.deepEqual(b.result(5,100),a);
}
let payments=0,actual=0,redraws=0;
const select=arr=>arr.map(({id,grade,count})=>({id,grade,count}));
for (const {name,ch,tier,rows} of eligible) {
  for (let rank=0;rank<5;rank++) { ratingCase(name,ch,tier,rank); actual++; }
  const b=new BattleRating(data,name,ch,1);
  if (!repeat[name]) {
    assert.deepEqual(b.repeat(rows,()=>assert.fail("unexpected redraw "+name)),[]);
    continue;
  }
  const base=repeat[name].map(i=>rows[i]), count=rows.slice(0,3).filter(r=>r.id).length;
  const table=exchanges[ch-1], missing=count-base.length;
  redraws+=missing;
  // Replay every candidate independently. Test equality misses the '<' test,
  // and failing every roll must return the final row, not an empty award.
  for(let target=0;target<=table.length;target++) {
    let calls=0;
    const draw=()=>{
      const i=calls++%Math.min(target+1,table.length);
      return (table[i].chance+(i===target?-0.5:0.5))/100;
    };
    const expected=base.concat(nums(missing,()=>table[Math.min(target,table.length-1)]));
    assert.deepEqual(select(b.repeat(rows,draw)),select(expected),name);
    assert.equal(calls,missing*Math.min(target+1,table.length));
  }
}
assert.equal(redraws,224);
// Also exercise lookup cells absent at first visit, separate from live rooms.
for (let tier=0;tier<5;tier++) {
  const {name}=eligible.find(row=>row.tier===tier&&!directOnly.includes(row.name));
  for(let ch=0;ch<8;ch++) for(let rank=0;rank<5;rank++) {
    ratingCase(name,ch,tier,rank);
    payments++;
  }
}

for (let diff=0;diff<4;diff++) {
  const b=new BattleRating(data,sample,1,diff);
  const before=b.result(1,1);
  assert.equal(before.score,[1100,1125,1150,1200][diff]);
  assert.equal(before.values[19],0);
  assert.equal(before.values[20+diff],1);
  advance(b,diff<2?720:1080);
  assert.equal(b.result(100,100).values[18],1);
  b.step();
  assert.equal(b.result(100,100).values[18],f(1-f(1/1800)));
  advance(b,1799);
  assert(b.result(100,100).values[18]<0.0001);
  advance(b,2);
  assert.equal(b.result(100,100).values[18],0);
  b.hurt(20,100);
  const hurt=b.result(30,100);
  assert.equal(hurt.values[15],0);
  assert.equal(hurt.values[16],1);
  assert.equal(hurt.values[17],1);
  b.hurt(75,100);
  assert.equal(b.result(100,100).values[16],0.5); // healing does not reset damage
  b.hurt(75,100);
  const final=b.result(31,100);
  assert.equal(final.values[16],0);
  assert.equal(final.values[17],0);
  checkScore(final,1,0);
}
// Boundary cases including the exact minimum, followed by the first
// decaying frame. Preserve binary32 rounding instead of decimal rounding.
for(const [hits,score,index] of [[[20],1000,0],[[95],750,1],[[90,80],500,2]]){
  const b=new BattleRating(data,sample,1,0);
  for(const n of hits) b.hurt(n,100);
  advance(b,720);
  const exact=b.result(10,100);
  assert.equal(exact.score,score);
  assert.equal(exact.index,index);
  b.step();
  const next=b.result(10,100);
  assert.equal(next.score,score-1);
  assert.equal(next.index,index+1);
}
for (const key of Object.keys(byClass)) {
  const b=new BattleRating(data,sample,1,1);
  b.hit(30,10,key);
  assert.equal(b.result(1,1).values[7],0);
  b.hit(31,10,key);
  assert.equal(b.result(1,1).values[7],Number(!exclusions.includes(key)),key);
}
const chain=new BattleRating(data,sample,1,0);
for (let i=0;i<3;i++) {
  for (let j=0;j<200;j++) chain.hit(1,100,"61:0");
  advance(chain,160);
}
const combos=chain.result(1,1);
assert.deepEqual(combos.values.slice(0,7),[200,3,3,3,3,3,200]);
assert.equal(combos.score,1900);
for (let i=0;i<1100;i++) chain.hit(1,100,"61:0");
assert.equal(chain.result(1,1).values[0],999);
for (let i=8;i<=13;i++) for(let n=0;n<22;n++) chain.record(i);
const crowded=chain.result(1,1);
assert.deepEqual(crowded.values.slice(8,14),[22,22,22,22,22,22]);
checkScore(crowded,1,0);
const burst=new BattleRating(data,sample,1,0);
burst.hit(5,10,"61:0");
advance(burst,119);
burst.hit(2,10,"61:0");
burst.step();
burst.hit(3,10,"61:0");
assert.equal(burst.result(1,1).values[6],7);
console.log("battle-pay OK",{rooms:Object.keys(all).length,stages:eligible.length,directOnly:directOnly.length,
  actualRoomRanks:actual,lookupCells:payments,replayReplacements:redraws,
  foes:Object.keys(byClass).length,difficulties:4});
