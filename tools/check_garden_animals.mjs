#!/usr/bin/env node
// Local deterministic tests. Use the original FMBS durations/hitboxes and
// AnimPlayer in memory. No WebGL context, player save or network is used.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {Garden} from "../src/js/garden.js";
import {Inventory} from "../src/js/loot.js";
import {animal,hitAnimal} from "../src/js/garden-animals.js";
import {readJsonDisk} from "./lib/disk-json.mjs";

const read=file=>readJsonDisk(new URL("../data/web/"+file+".json",import.meta.url));
const loot=read("loot/manifest"),cfg=loot.garden=read("garden/manifest");
loot.pallet=read("seed-pallet/manifest");
const data=read(cfg.dir+"/plants"),hitbox=read(cfg.dir+"/hitbox");
const textures=data.textures.map(t=>t && {image:{width:t.w,height:t.h}});
const sheet={data,hitbox,textures};
const params=cfg.params;

function garden(saved) {
  const room={
    bag:new Inventory(loot,saved),drops:[],bounds:{x1:-4000,x2:4000},
    support:()=>0,scene:{add(){}},save(){},
    placeDrop(drop,x,y) {this.drops.push({drop,x,y});}
  };
  const g=new Garden(room,sheet,"test","gwen",null);
  g.random=()=>0.7;
  return g;
}
function create(g,props,clip,phase) {
  const p={x:0,y:0,dir:-1,vx:0,vy:0,...props};
  g.rows.push(p);
  g.show(p,clip,phase);
  return p;
}
function tick(g,n=1) {
  for (let i=0;i<n;i++) for (const [p,a] of g.actors) {
    a.update(1);
    p.time++;
    animal(g,p,a);
    assert.deepEqual([a.group.position.x,a.group.position.y],[p.x,p.y]);
    assert.ok(Number.isFinite(p.x+p.y+p.vx+p.vy));
  }
}
function until(g,condition,n=800) {
  for (let i=0;i<n && !condition();i++) tick(g);
  assert.ok(condition(),JSON.stringify(g.rows));
}
function drop(g,id,count,x,y=0) {
  const row={drop:{id,count,grade:0},x,y};
  g.rows.push(row);
  g.room.placeDrop(row.drop,x,y);
  return row.drop;
}
const total=(g,id)=>g.room.drops.reduce((n,m)=>n+(m.drop.id===id?m.drop.count:0),0);
async function reload(g) {
  const saved=JSON.parse(JSON.stringify(g.room.bag.snapshot()));
  g.dispose();
  const next=garden(saved);
  await next.restore();
  return next;
}

{
  const g=garden();
  const p=create(g,{lamb:true,seed:5,y:90},153,"fall");
  until(g,()=>p.phase==="rest");
  assert.equal(p.y,0);
  tick(g,59);assert.equal(p.clip,150);
  tick(g);assert.equal(p.clip,151);
  tick(g,6);assert.equal(p.vx,-6);
  tick(g,122);
  assert.deepEqual([p.phase,p.clip,p.vx,p.vy],["jump",153,-10,8]);
  until(g,()=>p.phase==="walk");
  assert.equal(p.y,0);
  g.random=()=>0.1;
  tick(g,128);
  assert.deepEqual([p.clip,p.dir],[152,1]);
  until(g,()=>p.phase==="walk");
  assert.equal(hitAnimal(g,p,g.actors.get(p)),true);
  assert.equal(hitAnimal(g,p,g.actors.get(p)),false);
  assert.deepEqual([p.clip,total(g,37)],[154,1]);
  g.dispose();
  console.log("PASS lamb descent, idle, acceleration, jump, turn and one meat drop");
}
{
  const g=garden();
  g.random=()=>0.05;
  g.room.bounds={x1:-100,x2:100};
  const p=create(g,{lamb:true,seed:5,x:59,dir:1},151,"walk");
  tick(g,2);
  assert.deepEqual([p.x,p.dir,p.clip],[60,-1,152]);
  g.room.support=x=>x>20?0:-200;
  tick(g,100);
  assert.ok(p.x>20 && p.x<=60 && p.y===0);
  g.dispose();
  console.log("PASS walls and platform edge");
}
{
  const g=garden();
  g.random=()=>0.2;
  const p=create(g,{chick:true,adult:true,seed:212,dir:1},90,"walk");
  tick(g,26);assert.equal(p.x,0);
  tick(g,102);
  assert.deepEqual([p.vx,p.dir,p.braking],[3,1,true]);
  tick(g,88);assert.equal(p.dir,1);
  tick(g);assert.deepEqual([p.clip,p.dir],[91,-1]);
  g.dispose();
  console.log("PASS hen start, speed cap and deceleration before a roaming turn");
}
{
  const g=garden();
  const p=create(g,{chick:true,seed:212},70,"egg");
  tick(g,299);assert.equal(p.clip,70);
  assert.equal(hitAnimal(g,p,g.actors.get(p)),false);
  tick(g);assert.equal(p.clip,72);
  tick(g,124);assert.equal(p.clip,73);
  assert.equal(p.dir,-1);
  const stack=drop(g,2,6,120);
  tick(g);assert.equal(p.clip,78);
  until(g,()=>p.phase==="pick");
  assert.equal(p.clip,79);
  tick(g,49);assert.equal(stack.count,6);
  tick(g);assert.equal(stack.count,5);
  assert.equal(p.feeds,1);
  until(g,()=>p.phase==="molt");
  assert.deepEqual([p.clip,p.feeds,stack.count],[82,3,3]);
  tick(g,228);assert.equal(p.clip,83);
  assert.equal(p.adult,true);
  until(g,()=>p.phase==="pick");
  assert.equal(p.clip,85);
  tick(g,31);assert.equal(stack.count,3);
  tick(g);assert.equal(stack.count,2);
  until(g,()=>p.phase==="lay");
  assert.deepEqual([p.clip,p.feeds,stack.count],[86,3,0]);
  tick(g,79);assert.equal(total(g,212),0);
  tick(g);assert.equal(total(g,212),1);
  assert.equal(g.room.drops.at(-1).x,p.x-p.dir*params.layX);
  tick(g,350);assert.equal(total(g,212),1);
  assert.equal(hitAnimal(g,p,g.actors.get(p)),true);
  assert.deepEqual([p.clip,total(g,35)],[89,1]);
  g.dispose();
  console.log("PASS egg, chick, 3+3 feeds, growth, laying and hen meat");
}
{
  const g=garden();
  const chick={seed:212,chick:true,feeds:0};
  const p=create(g,chick,73,"rest");
  const q=create(g,{...chick,x:-5},73,"rest");
  const seed=drop(g,7,1,-8);
  const fruit=drop(g,8,1,-10);
  const high=drop(g,1,1,-10,300);
  tick(g);
  assert.equal(p.clip,79);assert.equal(q.clip,73);
  seed.count=0; // Taken by the player during a peck.
  tick(g,60);
  assert.deepEqual([p.feeds,q.feeds,fruit.count,high.count],[0,0,1,1]);
  g.dispose();
  console.log("PASS exclusive claims, cancelled peck, reject fruit and other platform");
}
{
  let g=garden();
  create(g,{chick:true,seed:212,feeds:2},73,"rest");
  drop(g,3,4,-25);
  tick(g,50);
  g=await reload(g);
  assert.equal(g.rows[0].time,49);
  tick(g);
  assert.equal(total(g,3),3);
  g=await reload(g);
  tick(g,31);
  assert.equal(g.rows[0].clip,82);
  until(g,()=>g.rows[0].phase==="lay");
  tick(g,79);
  g=await reload(g);
  tick(g);
  assert.equal(total(g,212),1);
  g=await reload(g);
  tick(g,60);
  assert.equal(total(g,212),1);
  assert.equal(total(g,3),0);
  g.dispose();
  console.log("PASS inventory/garden restore during a peck and on both sides of laying");
}
{
  // Exercise Garden's actual dispatch, collision boxes and inventory snapshot
  // outside the individual state handlers.
  const g=garden({carried:{212:1,7:6,5:1}});
  const state={x:20,y:0,facing:1};
  assert.equal(g.start(["212"],state),true);
  assert.equal(g.size,1);
  for (let i=0;i<6;i++) assert.equal(g.start(["7"],state,true),true);
  assert.equal(g.size,7);
  const p=g.rows[0];
  const field={x1:-4000,x2:4000,y1:-500,y2:1000};
  for (let i=0;i<423;i++) g.step();
  assert.equal(g.size,7);
  g.step();
  assert.equal(p.clip,73);
  assert.equal(g.size,6);
  assert.equal(g.hit(field),false);
  for (let i=0;i<1300 && total(g,212)===0;i++) g.step();
  assert.deepEqual([total(g,7),p.adult,total(g,212)],[0,true,1]);
  assert.equal(g.size,1);
  assert.equal(g.hit(field),true);
  assert.equal(g.hit(field),false);
  assert.equal(total(g,35),1);
  assert.equal(g.size,2);
  assert.equal(g.start(["5"],state),true);
  assert.equal(g.size,3);
  for (let i=0;i<36;i++) g.absorb(g.target(state.x,state.y));
  assert.equal(g.target(state.x,state.y),null);
  for (let i=0;i<1200 && g.size>2;i++) g.step();
  assert.equal(g.size,2);
  const sheep=g.rows.filter(p=>p.lamb);
  assert.deepEqual(sheep.map(p=>p.dir),[-1,1]);
  assert.equal(g.hit(field),true);
  assert.equal(g.hit(field),false);
  for (let i=0;i<20;i++) g.step();
  assert.equal(g.actors.size,0);
  assert.equal(g.size,4);
  const saved=g.room.bag.snapshot();
  assert.deepEqual(saved.gardens.test.map(p=>p.drop.id).sort((a,b)=>a-b),[35,37,37,212]);
  assert.deepEqual(saved.carried,{});
  g.dispose();
  console.log("PASS Garden sow/discard, 36 phozons, two lambs, actual hurt boxes and loot snapshot");
}
