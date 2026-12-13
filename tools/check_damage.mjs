#!/usr/bin/env node
// CPU-only comparison with independently decoded, single-precision RE constants.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {damage,combatAttributes} from "../src/js/damage.js";
import {Powers} from "../src/js/powers.js";
import {enemyStats} from "../src/js/growth.js";
import {readJsonDisk} from "./lib/disk-json.mjs";

const root=fileURLToPath(new URL("../",import.meta.url));
const data=readJsonDisk(root+"data/web/growth/manifest.json");
const cases=JSON.parse(execFileSync("python3",["-IB","tools/probe_damage.py","--samples"],
  {cwd:root,encoding:"utf8"}));
const powers={},foes=new Set();
for (const hero of Object.keys(data.heroes)) {
  powers[hero]=new Powers(data,hero,{}, {bonus:()=>0,defense:0},{});
  const rows=data.heroes[hero].otherStats;
  assert.equal(data.heroes[hero].nodes[0].levels[0].atkBonus,0);
  assert.equal(rows[0][4],12);
  for (const level of [1,23,99]) {
    const attrs=powers[hero].attributes(level);
    const checked=combatAttributes(data,hero,level,Object.freeze(attrs));
    assert.deepEqual(checked,[...rows[level-1].slice(0,4),12,0]);
  }
  const bag={defense:19,bonus:code=>({22:4,23:8,25:1,24:7}[code]??0)};
  const p=new Powers(data,hero,{},bag,{});
  p.ranks[p.weapon]=4;
  const attrs=combatAttributes(data,hero,99,p.attributes(99));
  assert.deepEqual(attrs,[...rows[98].slice(0,4).map((v,i)=>v+[4,8,1,7][i]),
    12+data.heroes[hero].nodes[0].levels.slice(0,4).reduce((sum,r)=>sum+r.atkBonus,0),19]);
}
let saved=0,guarded=0;
for (const [hero,level,key,foeLevel,rolls,opts,expected] of cases) {
  const values=[rolls[0]/32768,rolls[1]/32768,(rolls[2]+.5)/100];
  const f=enemyStats(data,key,foeLevel,"NORMAL");
  const attrs=powers[hero].attributes(level);
  const got=damage(data,hero,level,attrs,f,{...opts,random:()=>values.shift()});
  assert.deepEqual(got,expected,JSON.stringify({hero,level,key,foeLevel,opts,expected,got}));
  assert.equal(values.length,opts.incoming?0:2);
  saved+=Number(got.saved);
  guarded+=Number(opts.guard);
  foes.add(key);
}
assert.equal(cases.length,990);
assert.equal(foes.size,168);
assert.equal(saved,136);
assert.equal(guarded,99);

const attrs=powers.gwen.attributes(1);
function hit(options={},key="38:6",level=1) {
  const foe=enemyStats(data,key,level,"NORMAL");
  return damage(data,"gwen",1,attrs,foe,{hp:115,maxHp:115,random:()=>.5,...options});
}
assert.equal(hit().amount,14);
assert.equal(hit({},"24:0").amount,13);
assert.equal(hit({rate:1.7}).amount,24);
assert.equal(hit({random:()=>0}).amount,13);
assert.equal(hit({random:()=>1}).amount,14);
assert.equal(hit({rate:0},"24:0",99).amount,0);
assert.equal(hit({rate:.01},"24:0",99).amount,1);
assert.equal(hit({rate:.01,bonus:3},"24:0",99).amount,3);
assert.throws(()=>hit({rate:-1}),RangeError);
for (const [i,difficulty] of ["SWEET","NORMAL","EXPERT","HELL"].entries()) {
  assert.equal(hit({incoming:true,difficulty}).amount,[1,8,17,17][i]);
  assert.equal(hit({incoming:true,difficulty},"24:0").amount,[1,9,19,19][i]);
  assert.equal(hit({difficulty}).amount,14);
}
const lethal={incoming:true,rate:40};
assert.deepEqual(hit(lethal),{amount:113,n:1,saved:true});
assert.deepEqual(hit({...lethal,guard:true}),{amount:11,n:1,saved:true});
assert.equal(hit({...lethal,n:1}).saved,false);
assert.equal(hit({...lethal,hp:11,random:()=>0}).saved,false);
assert.equal(hit({...lethal,hp:12,random:()=>0}).saved,true);
assert.equal(hit({...lethal,hp:1,guard:true}).amount,0);
assert.equal(hit({...lethal,hp:4,guard:true}).amount,3);
assert.equal(hit({incoming:true,expertDouble:true,difficulty:2}).amount,34);
assert.equal(hit({incoming:true,quarterDefense:true}).amount,19);
console.log({heroes:Object.keys(powers).length,foes:foes.size,cases:cases.length,saved,guarded});
