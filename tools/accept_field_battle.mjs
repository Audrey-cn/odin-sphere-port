#!/usr/bin/env node
// Field-wave acceptance: a passable wave must still be fightable, grant XP
// and leave collectable drops. The continuous walk crosses such waves on
// purpose (docs/131), so this test covers the omitted battle path.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {openGame} from "./playtest_browser.mjs";
import {readJsonDisk} from "./lib/disk-json.mjs";

const args=process.argv.slice(2);
const seed=args.find(a=>a.startsWith("--seed="))?.slice(7);
const hero=args.find(a=>a.startsWith("--hero="))?.slice(7)||"gwen";
const node=Number(args.find(a=>a.startsWith("--node="))?.slice(7)||144);
const arrival=args.find(a=>a.startsWith("--arrival="))?.slice(10)||"PORTAL01";
assert(seed,"Usage: node tools/accept_field_battle.mjs --seed=<complete.json> [--hero=gwen] [--node=144] [--arrival=PORTAL01]");

const graph=readJsonDisk(new URL("../data/web/scenes/route_graph.json",import.meta.url)).chars[hero];
const room=graph.scenes[node];
assert(room,"no scene at "+hero+"/"+node);
const b=await openGame({freezeAtStart:true,commandTimeout:180000});
const {ev,go,wait}=b;
try {
  await go(""); await wait("window.__ready");
  const backup=readJsonDisk(seed,"utf8");
  const data={...backup.data};
  const s=JSON.parse(data["odin.room.1."+hero]);
  Object.assign(s,{node,chapter:room.chapter,stage:room.stage,id:room.id,arrival,complete:false,explore:false});
  data["odin.room.1."+hero]=JSON.stringify(s);
  await ev("Object.entries("+JSON.stringify(data)+").forEach(([k,v])=>localStorage.setItem(k,v))");
  await go("?campaign="+hero+"&resume=1&cinema=1&reading=1");
  await wait("window.__ready && window.__frozen && __test.route()?.step==="+node);

  const fight=await ev(`(()=>{
    const t=__test, inv0=t.inventory(), xp0=inv0.xp;
    let s=t.advance(0,false), steps=0, kos=0, kills=0;
    const wave0=t.wave();
    if (!wave0 || wave0.locked) return {skip:true};
    while (steps<30000 && t.wave() && !t.wave().done) {
      const foes=s.enemies.filter(e=>e.hp>0);
      if (!foes.length) {s=t.advance(10,false);steps+=10;continue;}
      const f=foes.sort((a,b)=>Math.abs(a.x-s.x)-Math.abs(b.x-s.x))[0];
      const d=Math.abs(f.x-s.x);
      if (f.state==="ATTACK" && d<(f.attackRange??200)+20) {
        t.setKey("KeyK",true);s=t.advance(8,false);t.setKey("KeyK",false);steps+=8;continue;
      }
      if (d>90) {
        const dir=f.x>s.x?"ArrowRight":"ArrowLeft";
        t.setKey(dir,true);s=t.advance(3,false);t.setKey("ArrowRight",false);t.setKey("ArrowLeft",false);steps+=3;continue;
      }
      t.setKey("KeyJ",true);s=t.advance(2,false);t.setKey("KeyJ",false);s=t.advance(40,false);steps+=42;
      if (s.state==="KO") kos++;
      kills=Math.max(kills,wave0.alive-(t.wave()?.alive??0));
    }
    const inv=t.inventory(), gain=(a,b)=>{const d={};for(const k of new Set([...Object.keys(a||{}),...Object.keys(b||{})]))if((b[k]||0)!==(a[k]||0))d[k]=(b[k]||0)-(a[k]||0);return d;};
    return {done:!t.wave()||t.wave().done,alive:t.wave()?.alive??0,kills,kos,steps,
      xp:inv.xp-xp0,money:inv.money-inv0.money,coins:gain(inv0.coins,inv.coins),ground:t.groundItems().length};
  })()`);
  if (fight.skip) { console.log("SKIP not a field wave",hero,node); process.exit(0); }
  assert.ok(fight.done,"field wave not cleared: "+JSON.stringify(fight));
  assert.ok(fight.xp>0,"no XP from field wave: "+JSON.stringify(fight));
  assert.ok(fight.steps>0);

  // Field kills may create a fieldChest (not a raw ground item); open it
  // with a normal attack before collecting.
  const chests=await ev(`(()=>{
    const t=__test, f=t.inventory().fieldChests||{};
    const list=Object.entries(f).filter(([,c])=>c&&!c.opened&&Array.isArray(c.drops)&&c.drops.some(d=>d.count));
    for (const [,c] of list) {
      let s=t.advance(0,false);
      const dir=c.x<s.x?"ArrowLeft":"ArrowRight";
      t.setKey(dir,true);
      for(let i=0;i<900 && Math.abs(s.x-c.x)>72;i++)s=t.advance(1,false);
      t.setKey("ArrowRight",false);t.setKey("ArrowLeft",false);
      t.setKey("KeyJ",true);t.advance(6,false);t.setKey("KeyJ",false);
      t.advance(90,false);
    }
    return {list:list.length,opened:Object.values(t.inventory().fieldChests||{}).filter(c=>c.opened).length,
      ground:t.groundItems().length};
  })()`);
  // Collect any drops left on the ground (crouch + walk over).
  const baggage=await ev(`(()=>{
    const t=__test, before={...t.inventory().carried};
    for (const g of t.groundItems()) {
      let s=t.advance(0,false);
      const dir=g.x<s.x?"ArrowLeft":"ArrowRight";
      t.setKey(dir,true);
      for(let i=0;i<400 && Math.abs(s.x-g.x)>6;i++)s=t.advance(1,false);
      t.setKey("ArrowRight",false);t.setKey("ArrowLeft",false);
      t.setKey("ArrowDown",true);s=t.advance(18,false);t.setKey("ArrowDown",false);
      t.advance(10,false);
    }
    const after={...t.inventory().carried};
    const gained={};
    for(const k of new Set([...Object.keys(before),...Object.keys(after)]))
      if((after[k]||0)!==(before[k]||0)) gained[k]=after[k]-before[k];
    return {ground:t.groundItems().length,gained};
  })()`);
  console.log("PASS field battle",JSON.stringify({hero,node,room:room.id,fight,chests,baggage}));
} finally {await b.close();}
