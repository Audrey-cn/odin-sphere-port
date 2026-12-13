#!/usr/bin/env node
// Offline audit of the local stage geometry. --all includes individual jumps,
// --scene=Area58_21 adds the source segments, door feet and projected positions.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {guide, terrain} from "../src/js/campaign.js";
import {readJsonDisk} from "./lib/disk-json.mjs";

const data = new URL("../data/", import.meta.url);
const json = file => readJsonDisk(new URL("web/scenes/"+file+".json",data));
const routes = json("route_graph").chars;
const motion = json("stage_motion").scenes;
const selected = process.argv.find(s=>s.startsWith("--scene="))?.slice(8).toLowerCase();
const verbose = process.argv.includes("--all");
const library = new Map();
const round = n=>+n.toFixed(3);
const count = (obj,k)=>obj[k]=(obj[k]||0)+1;
const clamp = (b,x)=>Math.max(b.x1+40,Math.min(b.x2-40,x));
const usable = ([a,b,c,d])=>c-a>=1 && Math.abs(d-b)<=1.5*(c-a);
const height = ([a,b,c,d],x)=>-b-(Math.max(a,Math.min(c,x))-a)*(d-b)/(c-a);
const types = [{},{},{}], feet = {}, active = {}, profiles = {}, endpoints={};
let segments=0, portals=0, activeCount=0, visits=0, guideFeet=0, guideOffsets=0;
const reprojected = new Set(), resized = new Set(), moved = new Set(), offRoute = new Set();

// Read all kind 8 lines and the lower endpoint of each kind 11 directly from
// the source. Reconstruct the bake's y datum independently of stage_motion.
function source(stage,m) {
  const b=readFileSync(new URL("dump/cpk/Odin2_RE/Stage/"+stage.family+"/"+stage.source,data));
  assert.equal(b.toString("ascii",0,3),"OSB");
  let left;
  const floors=[], doors=new Map(), flat=[];
  for (let p=16+b.readUInt32LE(20);p+16<=b.length;p+=16+b.readUInt32LE(p+4)) {
    const kind=b.readUInt32LE(p), pos=p+8;
    if (kind!==5 && kind!==8 && kind!==11) continue;
    const [x,y,u,v]=[26,30,34,38].map(i=>b.readFloatLE(pos+i));
    if (kind===5) {
      left=x;
      assert.equal(m.mode,b[pos+42]);
    } else if (kind===8) {
      const type=b[pos+42], flags=b[pos+43];
      floors.push({i:floors.length,line:[x,y,u,v],type,kind:type&3,flags});
      count(types[type&3],flags&128 ? "bit7Set":"bit7Clear");
      if (Math.abs(v-y)<=2 && Math.abs(u-x)>=20) flat.push((y+v)*.5);
    } else {
      const id=b.toString("ascii",pos+8,pos+24).split("\0")[0] || "PORTAL"+String(doors.size).padStart(2,"0");
      doors.set(id, y>=v ? [x,y] : [u,v]);
    }
  }
  const datum=flat.length ? Math.max(...flat) : floors[0]?.line[1] || 0;
  assert.equal(floors.length,m.floors.length);
  for (const s of floors) {
    s.line=s.line.map((n,j)=>n-(j%2 ? datum : left));
    assert.equal(s.type,m.floorTypes[s.i]);
    assert(s.line.every((n,j)=>Math.abs(n-m.floors[s.i][j])<.002),stage.id+" segment "+s.i);
    s.line=m.floors[s.i];
    segments++;
  }
  for (const [id,[x,y]] of doors) doors.set(id,[x-left,y-datum]);
  const floors01=floors.filter(s=>s.kind!==2);
  for (const {line:[x,y,u,v],kind,flags} of floors01) {
    if (kind!==0 || ![0x86,0x8a,0x8f].includes(flags)) continue;
    const left=floors01.some(({line:[,,a,b]})=>Math.abs(x-a)<.01 && Math.abs(y-b)<.01);
    const right=floors01.some(({line:[a,b]})=>Math.abs(u-a)<.01 && Math.abs(v-b)<.01);
    count(endpoints,flags.toString(16)+" "+((left?"L":"")+(right?"R":"") || "none"));
  }
  if (selected===stage.id.toLowerCase()) {
    console.log(stage.id,{left,datum,bounds:stage.bounds,mode:m.mode});
    for (const s of floors) console.log("#"+s.i,s.type.toString(16).padStart(2,"0"),
      s.flags.toString(16).padStart(2,"0"),s.line.map((v,i)=>i%2 ? -v : v));
    for (const [id,[x,y]] of doors) console.log(id,round(x),round(-y));
  }
  return {doors,lines:floors01.filter(s=>usable(s.line))};
}

// Frozen baseline before terrain(): both kinds compete, lowest support wins.
// A point outside every segment fell back to the arbitrary zero datum.
function original(lines) {
  return x=>{
    let h=Infinity;
    for (const {line} of lines) if (line[0]-.01<=x && x<=line[2]+.01)
      h=Math.min(h,height(line,x));
    return h===Infinity ? 0 : h;
  };
}

function support(lines,x,h,tolX=2,tolH=2) {
  return lines.filter(({line})=>line[0]-tolX<=x && x<=line[2]+tolX && Math.abs(h-height(line,x))<=tolH);
}
const label = rows => rows.length ? [...new Set(rows.map(s=>s.kind))].sort().join("+") : "gap";
function sample(lines,fn,from,to) {
  const steps=Math.ceil(Math.abs(to-from)), out=[];
  let lastX=from, last=fn(from);
  for (let i=1;i<=steps;i++) {
    const x=from+(to-from)*i/steps, h=fn(x);
    assert(Number.isFinite(h));
    if (Math.abs(h-last)>14) {
      const before=support(lines,lastX,last,.01,.02), after=support(lines,x,h,.01,.02);
      out.push({x:round(x),a:round(last),b:round(h),types:label(before)+"→"+label(after),
        source:[before.map(s=>s.i),after.map(s=>s.i)]});
    }
    last=h;
    lastX=x;
  }
  return out;
}
function tally(name,scene,jumps) {
  const p=profiles[name]??={samples:0,affected:0,scenes:new Set(),over14:0,over75:0,rises75:0,types:{}};
  p.samples++;
  if (jumps.length) {p.affected++; p.scenes.add(scene);}
  for (const e of jumps) {
    p.over14++;
    if (Math.abs(e.b-e.a)>75) p.over75++;
    if (e.b-e.a>75) p.rises75++;
    count(p.types,e.types);
  }
  if (jumps.length && (verbose || scene.toLowerCase()===selected)) console.log(name,scene,JSON.stringify(jumps));
}

for (const stage of json("stage_manifest").scenes.filter(s=>s.origin==="kind9-stage")) {
  const key=stage.id.toLowerCase(), m=motion[key], {lines,doors}=source(stage,m);
  const old=original(lines), current=terrain(m,stage.bounds).ground;
  library.set(key,{stage,m,lines,doors,old});
  const from=stage.bounds.x1+40,to=stage.bounds.x2-40;
  tally("libraryOld",stage.id,sample(lines,old,from,to));
  tally("libraryNow",stage.id,sample(lines,current,from,to));
}

for (const r of Object.values(routes)) {
  const path=new Map();
  let i=r.chapters[0].start, arrival;
  while (i!=null) {
    assert(!path.has(i));
    const next=guide(r,i).doors.find(d=>d.preferred);
    path.set(i,{arrival,next});
    i=next.target;
    arrival=next.targetPortal;
  }
  for (const [n,node] of r.scenes.entries()) {
    const key=node.id.toLowerCase(), {stage,m,lines,doors,old}=library.get(key);
    const {ground,bounds,portalX}=terrain(m,stage.bounds,node.portals);
    const name=r.code+n;
    if (bounds.x1!==stage.bounds.x1 || bounds.x2!==stage.bounds.x2) resized.add(node.id);
    if (Math.abs(bounds.x1-stage.bounds.x1)>2 || Math.abs(bounds.x2-stage.bounds.x2)>2)
      moved.add(node.id);
    for (const door of node.portals) {
      const [raw,y]=doors.get(door.id);
      assert(Math.abs(raw-(door.rawX??door.x))<.002 && Math.abs(y-door.y)<.002,name+" "+door.id);
      portals++;
      const fn=label(support(lines,raw,-y));
      count(feet,fn);
      const px=portalX(door), x=clamp(bounds,px);
      if (px!==door.x) reprojected.add(node.id);
      if (Number.isInteger(door.target)) {
        activeCount++;
        count(active,fn);
        if (Math.abs(ground(x)+y)>75) {
          count(active,"offsetOver75");
          if (verbose) console.log("offset",name,node.id,door.id,fn,round(raw),round(x),round(-y),round(ground(x)));
        }
      }
      if (selected===key) console.log(name,door.id,"support",fn,"projected",px,"player",x,round(ground(x)));
    }
    if (!path.has(n)) continue;
    visits++;
    const {arrival,next}=path.get(n);
    const start=node.portals.find(p=>arrival ? p.id===arrival : p.flags===1);
    for (const door of [start,next]) {
      if (!Number.isFinite(door.y)) continue;
      guideFeet++;
      if (Math.abs(ground(clamp(bounds,portalX(door)))+door.y)>75) {
        guideOffsets++;
        offRoute.add(name);
      }
    }
    const test=(profile,b,fn,project)=>{
      const from=clamp(b,project(start));
      const to=clamp(b,project(next)??(from<(b.x1+b.x2)/2 ? b.x2 : b.x1));
      const events=sample(lines,fn,from,to);
      tally(profile,node.id,events);
      return {from:round(from),to:round(to),jumps:events.length,
        max:Math.round(Math.max(0,...events.map(e=>Math.abs(e.b-e.a))))};
    };
    const before=test("guideOld",stage.bounds,old,p=>p.x);
    const after=test("guideNow",bounds,ground,portalX);
    if (before.jumps || after.jumps || selected===key)
      console.log(name,node.id,JSON.stringify({before,after}));
  }
}
if (selected) assert(library.has(selected),"unknown --scene");
assert.deepEqual([library.size,segments,visits,portals,activeCount],[466,11853,399,2379,1804]);
assert.deepEqual([profiles.libraryOld.over14,profiles.guideOld.affected,profiles.guideOld.over14],[147,13,33]);
console.log({segments,types,endpoints,portals,feet,activeCount,active,visits,
  guideFeet,guideOffsets,guideRoomsOff:offRoute.size,
  resized:resized.size,movedOver2:moved.size,reprojected:reprojected.size});
console.log(JSON.stringify(profiles,(_,v)=>v instanceof Set ? v.size : v,2));
