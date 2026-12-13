// Ordinary input only, from a cleared battle room. Do not grant seeds,
// lights or XP. The next room and all skill purchases belong to the caller.
import {readFileSync} from "node:fs";
import {selectSlot} from "./playtest_ring.mjs";
import {packedSize} from "../src/js/loot.js";
import {readJsonDisk} from "./lib/disk-json.mjs";

const read=path=>readJsonDisk(new URL("../data/web/"+path+".json",import.meta.url));
const garden=read("garden/manifest"),growth=read("growth/manifest"),{items}=read("loot/manifest");

export async function farm(b,oeb,log=console.log) {
  const {ev,send,wait}=b;
  const hero=await ev("__test.route().name");
  const before=await ev("__test.inventory()");
  if (!before?.powers || !growth.heroes[hero] || ![1,2,3,4].some(i=>before.carried[i]) ||
      packedSize(before.carried)>=before.capacity || await ev(`(()=>{const t=__test,r=t.route();
        return r.switching || r.paused || r.interlude!=null || t.flight() || t.wave() && !t.wave().done ||
          !!document.querySelector("#itemRing,#stageReward");})()`)) return;
  log("farm start",hero,oeb,await ev(`(()=>{const s=__test.advance(0,false);
    return {state:s.state,grounded:s.grounded,motion:__test.itemMotion()?.clip||null,
      courseStage:__test.route().courseStage||null};})()`));

  const tap=async code=>{
    for (const type of ["keyDown","keyUp"]) await send("Input.dispatchKeyEvent",{type,code,key:code});
  };
  const step=(n,...keys)=>ev(`(()=>{
    const t=__test,keys=${JSON.stringify(keys)};
    for(const k of keys)t.setKey(k,true);
    try{return t.advance(${n},false);}
    finally{for(const k of keys)t.setKey(k,false);}
  })()`);
  const inventory=()=>ev(`(()=>{const b=__test.inventory();return {carried:b.carried,
    phozons:b.powers.phozons,xp:b.xp,level:b.stats.level,field:b.gardens[${JSON.stringify(oeb)}]||[]}})()`);
  async function use(slot) {
    await tap("KeyI");
    try {await wait('document.querySelector("#itemRing[data-ring=ready]")',8000);}
    catch {
      log("farm refused",hero,slot,"ring not ready",
        await ev(`({state:__test.advance(0,false).state,motion:__test.itemMotion()})`));
      return false;
    }
    await selectSlot(ev,tap,slot);
    await tap("KeyF");
    const refused=await ev('document.querySelector("#itemRing .ring-info")?.textContent');
    if (refused) {
      await tap("Escape");
      log("farm refused",hero,slot,refused);
      return false;
    }
    await wait('!document.querySelector("#itemRing")');
    // Seeds and the rose settle inside the ring and never start the modal
    // motion. Food, drink and hoist clips commit at a release marker and
    // play a closing clip, so step the whole motion before the next ring.
    await step(1);
    if (!await ev("!!__test.itemMotion()")) return true;
    const eat=await ev(`(()=>{const t=__test;let m=t.itemMotion(),applied=false;
      for(let i=0;i<300;i++){
        m=t.itemMotion();
        if(!m)return {applied,active:false};
        applied=applied||!!m.applied;
        t.advance(1,false);
      }
      return {applied,active:!!t.itemMotion()};})()`);
    if (!eat.applied) {log("farm refused",hero,slot,"no bite");return false;}
    if (eat.active) {log("farm refused",hero,slot,"motion stuck");return false;}
    return true;
  }
  // End the walk on the first crossing to avoid introducing double taps.
  async function walk(x) {
    return ev(`(()=>{
      const t=__test,x=${x};
      let s=t.advance(0,false);
      const key=s.x<x?"ArrowRight":"ArrowLeft";
      if(Math.abs(s.x-x)>4) {
        t.setKey(key,true);
        try {
          for(let i=0;i<180 && Math.abs(s.x-x)>4;i++) {
            const old=s.x;s=t.advance(1,false);
            if((old-x)*(s.x-x)<=0 || !s.grounded)break;
          }
        } finally {t.setKey(key,false);}
      }
      return t.advance(14,false);
    })()`);
  }
  const old=before.gardens[oeb]||[];
  if (old.some(p=>p.seed && !p.wild && !p.done)) return;
  let s=await step(70);
  if (!s.grounded || s.state!=="IDLE") return;
  if (before.floating) {await step(96,"KeyV");await step(68);}
  const initial=await inventory(),weapon=growth.heroes[hero].nodes[0];
  const rank=before.powers.ranks[weapon.id];
  // One harvest per battle. Save up for the first two upgrades and
  // avoid spending the last lights on a low-yield tree later in a book.
  const reserve=rank<3?Math.min(weapon.levels[rank].cost,rank===1?12:20):8;
  const rose=initial.carried[7] && initial.phozons<45;
  const available=initial.phozons+(rose?garden.seeds[7].emit:0);
  const seed=[4,3,2,1].find(i=>initial.carried[i] && garden.rules[i].need<=available &&
    (available-garden.rules[i].need>=reserve || initial.level<=4 || i===4));
  if (!seed) return;
  const rule=garden.rules[seed];
  if (rose) {
    if (!await use(7)) return;
    await step(610);
    if ((await inventory()).phozons<rule.need) return;
  }
  s=await step(1);
  if (!s.grounded || s.state!=="IDLE" || !await use(seed)) return;
  await step(95);
  const plot=async()=> (await inventory()).field.find(row=>row.seed===seed && !row.done);
  let plant=await plot();
  if (!plant) throw Error("sowing produced no plant in "+oeb);
  // Native RELEASE starts after 8 frames, one light every 6 frames.
  // Stop when the required number is out. Spares return automatically.
  for(let burst=0;burst<3 && plant.received<rule.need;burst++) {
    await step((rule.need-plant.received)*6+10,"KeyB");
    await step(176);
    plant=await plot();
    if (!plant) break;
  }
  for (let i=0;i<28 && plant && plant.phase!=="fruit";i++) {
    await step(36);
    plant=await plot();
  }
  if (!plant || plant.phase!=="fruit") {
    log("farm pending",hero,oeb,seed,plant?.phase,plant?.received);
    return;
  }

  // Two separate targets for apples and mulberries. Space the character
  // one normal attack away from the current fruit. Try the other side
  // when a slope or a low ceiling changes the attack's height.
  const at=plant.x,shooter=hero==="mercedes";
  const bounds=await ev("__test.bounds()");
  for(let i=0;i<8 && plant?.phase==="fruit";i++) {
    let dx=seed===4?((plant.picked&1)?80:-80):seed===1?(plant.clip===194?70:-70):-50;
    const reach=(shooter?[215,145,95,255]:[98,62,124,35])[i>>1];
    const target=at+dx;
    let dir=i%2?-1:1;
    if (target-dir*reach<bounds.x1+8 || target-dir*reach>bounds.x2-8) dir=-dir;
    s=await walk(target-dir*reach);
    if (!s.grounded || Math.abs(s.y-plant.y)>122) break;
    await step(2,dir>0?"ArrowRight":"ArrowLeft");
    await step(2);
    if (seed===4 && !shooter) await step([3,1,5,0][i>>1],"Space");
    if (shooter && seed===4) await step(8,"KeyW","KeyJ");
    else if (shooter && seed===1) await step(8,"ArrowDown","KeyJ");
    else if (seed!==1 && seed!==4 && i>=4 && !shooter) await step(22,"KeyW","KeyJ");
    else await step(shooter?8:24,"KeyJ");
    await step(80);
    plant=await plot();
    if (plant?.phase==="partial") {await step(42);plant=await plot();}
  }
  // Harvest only the newly dropped edible fruit. Each bite uses the ring
  // separately, including second and third bites and the final returned seed.
  let harvested=0;
  for(let i=0;i<rule.count;i++) {
    const fruit=(await inventory()).field.find(p=>p.drop?.id===rule.item && p.drop.count &&
      Math.abs(p.x-at)<165 && !old.some(other=>other.drop && p.x===other.x && p.y===other.y));
    if (!fruit) break;
    await walk(fruit.x);
    await step(7,"ArrowDown");
    await step(4);
    let id=rule.item;
    if (!(await inventory()).carried[id]) break;
    harvested++;
    for(let bite=0;bite<3 && items[id]?.kind==="food" && items[id]?.effect?.xp;bite++) {
      const prev=await inventory();
      if (!prev.carried[id] || !await use(id)) break;
      await step(4);
      if ((await inventory()).xp<=prev.xp) throw Error("no XP after eating "+id);
      id=items[id].effect.next;
    }
  }
  const after=await inventory();
  const result={hero,seed,harvested,spent:initial.phozons-after.phozons,
    xp:after.xp-initial.xp,level:after.level};
  log("farm",oeb,result);
  return result;
}
