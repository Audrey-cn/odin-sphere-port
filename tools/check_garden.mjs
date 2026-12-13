#!/usr/bin/env node
// Tick the actual animation and inventory objects in memory. No renderer,
// controller or timed awards here. See accept_garden for the in-game path.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {Scene,Texture} from "../src/vendor/three.module.js";
import {Garden} from "../src/js/garden.js";
import {Inventory,LootRoom} from "../src/js/loot.js";
import {readJsonDisk} from "./lib/disk-json.mjs";

const read=path=>readJsonDisk(new URL("../data/web/"+path+".json",import.meta.url));
const loot=read("loot/manifest"),cfg=loot.garden=read("garden/manifest");
loot.pallet=read("seed-pallet/manifest");
const data=read("garden/plants/plants");
const sheet={data,hitbox:read("garden/plants/hitbox"),textures:data.textures.map(t=>new Texture({width:t.w,height:t.h}))};
const all={x1:-2000,y1:-2000,x2:2000,y2:2000};
const expected=[[],[8,8],[9],[11],[13,13],[37,37],[215],[]];
function setup(seed,saved) {
  const bag=new Inventory(loot,saved||{carried:{[seed]:1}});
  const scene=new Scene(),room=new LootRoom(bag,null,scene,()=>{},()=>{},()=>0);
  room.paintDrop=async()=>{};
  room.bounds={x1:-2000,x2:2000};
  const lights={config:read("phozons/manifest"),lights:[],scatter(x,y,n,source){this.lights.push({x,y,n,source});}};
  const g=new Garden(room,sheet,"room","gwen",lights,1);
  if (!saved) assert(g.start([String(seed)],{x:0,y:0,facing:1}));
  return g;
}
const advance=(g,n)=>{for(let t=0;t<n;t++) g.step();};
function ids(g) {return g.room.drops.map(m=>m.drop.id);}
function dispose(g) {
  g.dispose();g.room.dispose();
  assert.equal(g.room.scene.children.length,0);
}
for(let id=1;id<=7;id++) {
  const rule=cfg.rules[id],g=setup(id),p=g.rows[0];
  if (rule.need) {
    for(let i=1;i<rule.need;i++) g.absorb(g.target(0,0));
    advance(g,550);
    assert.notEqual(p.phase,"fruit","not yet paid for "+id);
    const save=JSON.parse(JSON.stringify(g.room.bag.snapshot()));
    const restored=setup(id,save);await restored.restore();
    assert.equal(restored.rows[0].received,rule.need-1);
    assert.equal(restored.rows[0].stage,p.stage);
    assert.equal(restored.rows[0].phase,p.phase);
    dispose(restored);
    g.absorb(g.target(0,0));
    assert.equal(g.target(0,0),null);
  }
  advance(g,750);
  if (id===7) {
    assert.equal(g.lights.lights.length,12);
    assert(g.lights.lights.every(l=>l.y===200 && l.n===1));
    assert(p.done);
  } else {
    if (id===5) assert.equal([...g.actors.keys()].filter(p=>p.lamb).length,2);
    else assert.equal(p.phase,"fruit");
    assert(g.hit(all),"harvest "+id);
    assert.deepEqual(ids(g),expected[id]);
    assert.equal(g.hit(all),false);
    advance(g,400);
    assert.equal(g.actors.size,0);
  }
  console.log("PASS",id,rule.need,"lights",ids(g));
  dispose(g);
}
for(const id of [1,2,3,4,6]) {
  const g=setup(id),p=g.rows[0];
  for(let i=0;i<cfg.rules[id].need;i++) g.absorb(p);
  advance(g,2900);
  if (id===6) {
    assert.equal(p.phase,"fruit");assert.deepEqual(ids(g),[]);
  } else assert.deepEqual(ids(g),expected[id].map(()=>15+id));
  dispose(g);
}
console.log("PASS 4 overripe outcomes and persistent herb");
const apple=setup(4),tree=apple.rows[0];
for(let n=0;n<26;n++) apple.absorb(tree);
advance(apple,800);
assert.equal(tree.clip,127);
assert(!apple.hit(all));
for(let n=0;n<4;n++) apple.absorb(tree);
advance(apple,cfg.params.appleWait);
assert.equal(tree.clip,127);
advance(apple,16);
assert.equal(tree.clip,128);
assert.equal(apple.actors.get(tree).fruit.filter(Boolean).length,1);
assert(apple.hit(all));
assert.deepEqual(ids(apple),[13]);
advance(apple,60);
assert.equal(tree.clip,129);
assert.equal(apple.actors.get(tree).fruit.filter(Boolean).length,1);
advance(apple,apple.spoilFrames);
assert.equal(tree.clip,138);
assert(!apple.hit(all));
advance(apple,320);
assert.deepEqual(ids(apple),[13,19]);
dispose(apple);
console.log("PASS separate apple anchors, single harvest, wither and dry fruit");

for (const x of [-1960,0,1960]) {
  const plots=setup(1,{carried:{1:12}});
  assert(plots.start(Array(12).fill("1"),{x,y:0,facing:x>0?-1:1}));
  const xs=plots.rows.map(p=>p.x).sort((a,b)=>a-b);
  assert.equal(xs.length,12);
  assert(xs.every((v,i)=>!i || v-xs[i-1]>=cfg.params.spacing-.01),JSON.stringify(xs));
  dispose(plots);
}
console.log("PASS 12 plants at center and both playable edges");

const crowded=setup(1,{carried:{1:2,212:1}});
for(let i=0;i<31;i++) crowded.drop({y:0},8,i);
assert(!crowded.order(["1","1"]));
assert(crowded.start(["212"],{x:0,y:0,facing:1}));
assert.equal(crowded.size,32);
assert(!crowded.order(["1"]));
assert(!crowded.order(["1"],true));
advance(crowded,440);
assert.equal(crowded.size,31);
assert(crowded.order(["1"]));
assert(crowded.order(["1"],true));
dispose(crowded);
console.log("PASS shared field limit, restores a slot when the egg hatches");
