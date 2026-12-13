#!/usr/bin/env node
// No user saves. Run in an isolated CDP context; drive real key events.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {openGame} from "./playtest_browser.mjs";
import {Abilities} from "../src/js/growth.js";
import {Powers} from "../src/js/powers.js";
import {AnimPlayer} from "../src/js/anim-player.js";
import {Berserk} from "../src/js/berserk.js";
import {blockHit,startGuard,holdGuard,landGuard} from "../src/js/guard.js";
import {readJsonDisk} from "./lib/disk-json.mjs";

const read=path=>readJsonDisk((process.env.ODIN_WEB||"data/web")+"/"+path+".json");
function restore() {
  // DRAI is behind three still-previewed nodes. Exercise its isolated
  // effect without changing the actual tree, purchase rules or a save.
  const growth=read("growth/manifest"),a=new Abilities(growth.heroes.velvet,()=>100);
  const p=new Powers(growth,"velvet",{}, {bonus:()=>0},a);
  const actor={grounded:true,x:0};
  const impact=projectile=>blockHit({anims:{},setFlip(){}},actor,{x:80},
    projectile ? {vx:260} : null,p,a.value("DRAI"));
  assert(!a.learn(183));
  impact(true);
  assert.equal(p.pp,0);
  a.learned.add(182);
  assert(a.learn(183));
  assert.equal(a.value("DRAI"),1);
  impact(false);
  assert.equal(p.pp,0);
  assert.equal(actor.facing,1);
  impact(true);
  assert.equal(p.pp,1);
  assert.equal(actor.facing,-1,"face the incoming projectile even if its owner moved");
  p.pp=p.maxPP-.25;
  impact(true);
  assert.equal(p.pp,p.maxPP);
  console.log("PASS DRAI isolated effect, projectile only, PP cap");
}
restore();

function alternate() {
  const rig=read("heroes/oswald/oswald"),hits=read("heroes/oswald/hitbox"),pack=read("techniques/oswald");
  for (const p of [read("footwork/oswald"),read("phozons/oswald"),pack]) {
    Object.assign(rig.anims,p.anims);
    Object.assign(hits.actions,p.actions);
  }
  const a=new AnimPlayer(rig,rig.textures.map(({w,h})=>({image:{width:w,height:h}})));
  const rage=new Berserk(pack.berserk,a,hits);
  for(let i=0;i<100;i++) rage.guard();
  rage.toggle();
  for (let i=0;i<150 && rage.phase;i++) {a.update(1);rage.step();}
  assert(rage.active && !rage.phase);
  const s={name:"GUARD",grounded:true,x:0,facing:1};
  const expect=key=>{
    assert.equal(a.animName,key);
    assert.equal(a.anim,pack.anims["B_"+key]);
    assert.equal(hits.actions[key],pack.actions["B_"+key]);
    for (let i=0;i<a.anim.frames;i++) {
      if (i) a.update(1);
      assert.equal(a.frame,i);
      assert(a.slots.some(slot=>slot.mesh.visible));
    }
    a.update(1);
  };
  startGuard(a,s);
  expect("GUARD_START");
  assert.equal(a.anim.object,"B_G_IDLE");
  holdGuard(a,s,true,-1);
  expect("GUARD_TURN");
  blockHit(a,s,{x:80});
  expect("GUARD_HIT");
  s.grounded=false;
  startGuard(a,s);
  expect("AIR_GUARD_START");
  assert.equal(a.anim.object,"B_JG_IDLE");
  blockHit(a,s,{x:-80});
  expect("AIR_GUARD_HIT");
  s.grounded=true;
  landGuard(a,s);
  expect("GUARD_LAND");
  holdGuard(a,s,false,0,()=>s.name="IDLE");
  expect("GUARD_END");
  assert.equal(s.name,"IDLE");
  console.log("PASS Oswald active berserk guard animation and body aliases");
}
alternate();

const b=await openGame({freezeAtStart:true});
const {send,ev,go,resize,shot}=b;
const key=(code,down)=>send("Input.dispatchKeyEvent",{type:down?"keyDown":"keyUp",code,key:code});
const tap=async code=>{await key(code,true);await key(code,false);};
const reset=()=>ev("__test.reset();__test.clearEnemies();__test.clearProps();__test.clearProjectiles();__test.place(0);true");
const step=async(n,name,frame)=>{
  const r=await ev(`({p:__test.advance(${n},false),m:__test.motion()})`);
  if (name) assert.equal(r.m.name,name,JSON.stringify(r));
  if (frame!=null) assert.equal(r.m.frame,frame,name);
  if (r.p.state==="GUARD") {
    assert(r.m.layers>0 && !r.m.hidden && !r.m.hit,name+" pose");
    assert(await ev("!!__test.hitbox().body"),name+" body");
  }
  return r.p;
};
const capture=async name=>{await ev("__test.advance(0)");await shot(name);};
async function run(hero) {
  const clips=read("techniques/"+hero).anims;
  const frames=name=>clips[name].frames;
  await go("?practice=1&scene=none&char="+hero);
  await reset();
  // A down/up entirely between two animation frames still gets a pose.
  await tap("KeyK");
  await step(1,"GUARD_START",1);
  await step(1,"GUARD_END",1);
  await key("KeyK",true);
  await step(1,"GUARD_START",1);
  await step(frames("GUARD_START")-2,"GUARD_START");
  await step(1,"GUARD",0);
  const held=await step(90,"GUARD");
  await key("ArrowLeft",true);
  const turning=await step(1,"GUARD_TURN",1);
  assert.equal(turning.x,held.x);
  assert.equal(turning.facing,-1);
  await step(frames("GUARD_TURN")-1,"GUARD",0);
  await key("ArrowLeft",false);
  await key("KeyK",false);
  await step(frames("GUARD_END")-1,"GUARD_END");
  await step(1,"IDLE",0);
  await reset();
  await tap("Space");await step(4);
  await key("ArrowRight",true);
  await key("ShiftLeft",true);
  assert.equal((await step(1)).state,"JUMP","air guard must start neutral");
  await key("ArrowRight",false);
  const a=await step(1,"AIR_GUARD_START",1);
  const air=await step(frames("AIR_GUARD_START")-1,"AIR_GUARD",0);
  assert(Math.abs(a.vy-air.vy-42*(frames("AIR_GUARD_START")-1))<.001);
  if (hero==="gwen") await capture("guard-air");
  const land=await ev(`(()=>{for(let i=0;i<80;i++)if(__test.advance(1,false).grounded)return __test.motion()})()`);
  assert.equal(land.name,clips.GUARD_LAND?"GUARD_LAND":"GUARD");
  if (clips.GUARD_LAND) await step(frames("GUARD_LAND")-1,"GUARD",0);
  await key("ShiftLeft",false);
  await reset();
  await tap("Space");await step(5);
  await key("KeyK",true);await step(4,"AIR_GUARD_START");
  await key("KeyK",false);await step(1,"AIR_GUARD_END");
  await step(frames("AIR_GUARD_END")-1,"JUMP",0);
  if (hero==="velvet") {
    await reset();
    await tap("Space");await step(4);
    await key("KeyK",true);await step(40,"AIR_GUARD");
    await key("KeyK",false);await step(1,"AIR_GUARD_END");
    await step(7,"GUARD_LAND_END",1);
    await step(frames("GUARD_LAND_END")-1,"IDLE",0);
  }

  for (const [kind,x] of [["elfknight",-80],["elfknight",80],["salamander",-200]]) {
    await reset();
    const before=await step(0);
    await key("KeyK",true);
    await ev(`__test.spawnEnemy("${kind}",${x})`);
    const impact=await ev(`(()=>{for(let i=0;i<150;i++){
      const p=__test.advance(1,false);
      if(__test.motion().name==="GUARD_HIT" || p.state==="HURT")return p;
    }})()`);
    assert(impact,hero+" missing "+kind+" "+x);
    assert.equal(impact.hp,before.hp,"practice guard");
    assert.equal(impact.facing,Math.sign(x));
    await step(0,"GUARD_HIT",0);
    if (x===-80 && hero==="gwen") await capture("guard-rear");
    await step(frames("GUARD_HIT"),"GUARD",0);
    await key("KeyK",false);
  }
  if (hero==="gwen") {
    // The same swing reaches the body on f26, during the first two frames
    // of J_GUARD. Without guard it must connect and remove training HP.
    await reset();
    await ev('__test.spawnEnemy("elfknight",80)');
    const hp=(await step(24)).hp;
    await tap("Space");await step(1,"JUMP");
    await key("KeyK",true);
    await step(1,"AIR_GUARD_HIT",0);
    await key("KeyK",false);
    await reset();
    await ev('__test.spawnEnemy("elfknight",80)');
    assert.equal((await step(26,"HURT")).hp,hp-1);
  }
  console.log("PASS",hero,"tap, re-press, turn, release, air, landing, front/rear and ranged block");
}
try {
  await resize(960,540);
  for(const hero of ["gwen","cornelius","mercedes","oswald","velvet"]) await run(hero);
  assert.deepEqual(b.errors,[]);
} finally {await b.close();}
