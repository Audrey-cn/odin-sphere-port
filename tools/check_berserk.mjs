// Offline simulation against the actual AnimPlayer, collision and OTM data.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {AnimPlayer} from "../src/js/anim-player.js";
import {Berserk} from "../src/js/berserk.js";
import {ActionAudio} from "../src/js/action-audio.js";
import {readJsonDisk} from "./lib/disk-json.mjs";

const web=process.env.ODIN_WEB||"data/web";
const get=path=>readJsonDisk(web+"/"+path+".json");
const rig=get("heroes/oswald/oswald"),hits=get("heroes/oswald/hitbox");
const pack=get("techniques/oswald"),base=rig.anims,baseHits=hits.actions;
for (const p of [get("footwork/oswald"),get("phozons/oswald"),pack]) {
  Object.assign(rig.anims,p.anims);
  Object.assign(hits.actions,p.actions);
}
const textures=rig.textures.map(({w,h})=>({image:{width:w,height:h}}));
const anim=new AnimPlayer(rig,textures);
const sound=new ActionAudio(get("action-audio"),"oswald");
const levels={};
let lesson=false;
const rage=new Berserk(pack.berserk,anim,hits,{tutorial:()=>lesson,rank:id=>levels[id]||0});
const cues=[];
sound.rage=rage;
sound.attach(anim);
sound.emit=row=>cues.push(row);
const movement=get("movement"),physics={...movement.player,...movement.heroes.oswald};
const archive=get("growth/attack-rates");
assert.equal(archive.schema,"odin-sphere-port/attack-rates@1");
assert.equal(archive.rates.length,1833);
assert.equal(archive.rates[418],-1);
assert.deepEqual(Object.keys(archive.heroes).sort(),["cornelius","gwen","mercedes","oswald","velvet"]);
for (const [key,rows] of Object.entries(archive.heroes.oswald))
  assert.deepEqual(rows.map(([t,i])=>[t,archive.rates[i]]),pack.berserk.rates[key]);
assert.deepEqual(archive.heroes.velvet.ATTACK4,[[0,0x5e3],[12,0x5e4],[17,0x5e5]]);
assert.deepEqual(archive.heroes.velvet.ATTACK4_B,[[0,0x5e1],[21,0x5e2]]);
assert.equal(archive.arrows[0x10b],0x343);
assert.equal(archive.arrows[0x110],0x348);
for (const [name,rows] of Object.entries(archive.heroes)) {
  for (const key of ["ATTACK","ATTACK2","ATTACK3","AIR_ATTACK","AIR_ATTACK2","AIR_ATTACK3"]) {
    assert(rows[key],name+" missing "+key);
    for(const [,id] of rows[key]) assert(archive.rates[id]>0,name+" "+key);
  }
}
const close=(value,expected,tol=.0001)=>assert(Math.abs(value-expected)<tol,value+" != "+expected);
const names={IDLE:"B_N_IDLE",RUN:"B_MOVE_2",WALK:"B_MOVE_2",TURN:"B_TURN",
  ATTACK:"B_ATTACK_1",ATTACK4:"B_ATTACK_4",AIR_ATTACK:"B_J_ATTACK_1",
  JUMP:"B_N_JUMP_1",DOUBLE_JUMP:"B_JUMP2_1",WARP:"B_JUMP3_2",
  LAND:"B_JUMP_END",HURT:"B_KNOCKBACK",CHARGE2:"B_CC_DASHATK"};
const charge="BERSERK_CHARGE",start="BERSERK_START",end="BERSERK_END";
function ticks(count) {
  for (let i=0;i<count;i++) {
    anim.update(1);
    rage.step();
  }
}
assert.equal(rage.value,0);
assert.equal(rage.max,100);
assert.equal(rage.physics(physics),physics);
assert.equal(rage.damage(80,"ATTACK"),80);
close(rage.hit(),.7);
lesson=true;
close(rage.hit(),1.4);
close(rage.guard(),1);
close(rage.hurt(25,100),12.5);
close(rage.hurt(101,100),50);
assert.equal(rage.toggle(),charge);
ticks(12);
assert.equal(rage.phase,charge);
assert.equal(rage.toggle(),"");
ticks(1);
assert.equal(rage.active,false);
assert.equal(rage.phase,end);
ticks(18);
assert.equal(rage.phase,"");
close(rage.value,65.6);
for (const rapid of [true,false]) {
  rage.reset();
  for (let i=0;i<180;i++) rage.absorb(i,rapid);
  close(rage.value,1.45*(rapid?7:5));
}
rage.reset();
for (let i=0;i<71;i++) rage.hit();
assert(!rage.full);
rage.hit();
assert(rage.full && rage.ratio===1);
assert.equal(rage.toggle(),charge);
ticks(13);
assert(rage.active && !rage.flash);
assert.equal(rage.phase,start);
assert.equal(rage.guard()+rage.hurt(50,100)+rage.hit(),0);
assert.equal(rage.physics(physics).MOVE_SPD_MAX,26);
assert.equal(rage.physics(physics).JUMP_START_SPD_Y_AIR,28);
assert.equal(physics.MOVE_SPD_MAX,12);
assert(!rage.immune);
assert.equal(rage.incoming(10),10);
assert.equal(rage.recover(7),7);
for (const id of [86,165,166,167]) levels[id]=1;
assert(rage.flash && rage.immune);
assert.equal(rage.incoming(10),5);
assert.equal(rage.recover(7),14);
ticks(60);
assert.equal(rage.phase,start);
close(rage.value,93,.0005);
ticks(1);
assert.equal(anim.animName,"IDLE");
assert(rage.active);
assert.equal(anim.anim.object,"B_N_IDLE");
for (const prefix of ["","AIR_"]) {
  const attack=prefix+"ATTACK";
  for (const [i,n] of [80,90,100].entries())
    close(rage.damage(n,attack+(i?i+1:"")),[130,130,140][i]);
  const frame=prefix?10:20;
  close(rage.damage(60,attack+"4",frame-1),250);
  close(rage.damage(110,attack+"4",frame),250);
}
close(rage.damage(110,"CHARGE",17),150);
close(rage.damage(150,"CHARGE",18),200);
close(rage.damage(100,"B_CHARGE2"),120);
assert.equal(rage.damage(100,"DODGE"),100);
assert.equal(rage.phase,"");
assert.equal(base.ATTACK.object,"N_ATTACK_1");
assert.equal(baseHits.ATTACK.object,"N_ATTACK_1");
let frames=0;
// Looping cue handles persist across the receiving clip's frame zero.
// Unlike one-shots, repeated notes must not start duplicate voices.
const sustaining=new Map();
const keys=new Set([...Object.keys(pack.berserk.aliases),...Object.keys(names),
                    charge,start,end,"B_CHARGE2_END_A","B_CHARGE2_END_B",
                    ...Object.keys(pack.anims).filter(name=>name.startsWith("GRAB_"))]);
for (const key of keys) {
  cues.length=0;
  anim.play(key,{loop:false,restart:true});
  const alt=rage.clip(key),clip=anim.anim;
  if (names[key]) assert.equal(clip.object,names[key]);
  assert.equal(clip,pack.anims[alt]);
  assert.equal(hits.actions[key],pack.actions[alt]);
  assert.equal(hits.actions[key].object,clip.object);
  for (let i=0;i<clip.frames;i++) {
    if (i) anim.update(1);
    const seg=hits.actions[key].segs[anim.segIndex];
    assert(seg.start<=i && i<seg.start+seg.f,key+" "+i);
    assert(anim.slots.some(s=>s.mesh.visible),key+" invisible "+i);
    frames++;
  }
  const rows=sound.table.heroes.oswald[alt]||[];
  const expected=[];
  for (const [id,name] of sustaining) {
    if (!rows.some(r=>r[0]===0 && r[1]===id && !r[4] && sound.name(r)===name)) sustaining.delete(id);
  }
  for (const row of rows) {
    const [,id,,,flag]=row,name=sound.name(row);
    if (flag===1) sustaining.delete(id);
    if (flag) continue;
    if (sound.table.loops?.[name]) {
      if (sustaining.get(id)===name) continue;
      sustaining.set(id,name);
    }
    expected.push(row);
  }
  assert.deepEqual(cues,expected,key+" OTM");
}
const kept=rage.value;
assert.equal(rage.toggle(),end);
assert(!rage.active && !rage.immune);
assert.equal(anim.anims,base);
assert.equal(hits.actions,baseHits);
assert.equal(rage.clip("ATTACK"),"ATTACK");
ticks(17);
assert.equal(rage.phase,end);
ticks(1);
assert.equal(rage.phase,"");
assert.equal(rage.value,kept);
const durations=[];
for (const [rank,bonus] of [0,25,40,50].entries()) {
  levels[87]=rank;
  rage.reset();
  for (let i=0;i<100;i++) rage.guard();
  rage.toggle();
  ticks(13);
  let count=0;
  while (rage.active && count<1500) {rage.step();count++;}
  assert.equal(count,Math.ceil(60*(100+bonus)/7));
  assert.equal(rage.phase,end);
  assert.equal(rage.value,0);
  durations.push(count);
}
rage.reset();
assert.equal(anim.anim,base.IDLE);
assert.equal(hits.actions,baseHits);
assert.equal(new Berserk(null).toggle(),"");
anim.dispose();
console.log("PASS Oswald berserk", {motions:keys.size,frames,durations});
