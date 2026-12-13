#!/usr/bin/env node
// Offline checks against the user's baked source poses. No browser or assets in git.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {inflateSync} from "node:zlib";
import {gait} from "../src/js/footwork.js";
import {readJsonDisk} from "./lib/disk-json.mjs";

// One stance sample per actor/action. [start frame, quad, end frame, quad].
// The layer index can change if another track appears in front of the body.
// The other fields are independent visually identified source contacts, including
// intro poses, and where the source contacts repeat (not necessarily the clip).
const stance = {
  gwen: [
    [[14,4,38,4],[14,43],58],
    [[47,6,56,6],[4,21,43,67,83],40],
  ],
  cornelius: [
    [[6,0,28,0],[6,33],54],
    [[66,5,75,4],[16,38,66,88],50],
  ],
  mercedes: [
    [[0,8,24,8],[35],41],
    [[71,5,84,5],[17,44,71,98],54],
  ],
  oswald: [
    [[21,10,51,9],[21,51,81],60],
    [[52,10,63,10],[8,32,52,72],40],
  ],
  velvet: [
    [[33,24,64,23],[33],31],
    [[84,23,96,23],[3,27,54,84],27],
  ],
};

// ftex_decode.write_png always writes unfiltered 8-bit RGBA.
function readTexture(path) {
  const png = readFileSync(path);
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  assert.equal(png.readUInt16BE(24),0x0806);
  const chunks = [];
  for (let i=8; i<png.length;) {
    const length = png.readUInt32BE(i);
    if (png.toString("ascii",i+4,i+8)==="IDAT") chunks.push(png.subarray(i+8,i+8+length));
    i += 12+length;
  }
  const raw = inflateSync(Buffer.concat(chunks)), stride = width*4+1;
  assert.equal(raw.length,stride*height);
  for (let i=0; i<raw.length; i+=stride) assert.equal(raw[i],0);
  return (u,v)=>raw[stride*v+4*u+4];
}

// Project opaque texel centres through the actual bilinear quad. Find the
// horizontal centre of the lowest 3 source pixels, excluding transparent padding.
function sole(clip, textures, frame, index) {
  let start = 0;
  const seg = clip.segs.find(s=>{
    if (start===frame) return true;
    start+=s.f;
    return false;
  });
  const {dst,uv,tex}=seg.layers[index];
  const [[x0,y0],,[x1,y1]]=uv;
  assert.deepEqual(uv,[[x0,y0],[x0,y1],[x1,y1],[x1,y0]]);
  const points=[];
  for (let x=x0;x<x1;x++) for(let y=y0;y<y1;y++) {
    if (textures[tex](x,y)<96) continue;
    const u=(x+.5-x0)/(x1-x0), v=(y+.5-y0)/(y1-y0);
    const w=[(1-u)*(1-v),(1-u)*v,u*v,u*(1-v)];
    points.push([0,1].map(k=>dst.reduce((sum,pt,j)=>sum+pt[k]*w[j],0)));
  }
  const low=Math.max(...points.map(p=>p[1]));
  assert.ok(low>=-5 && low<=26,"sample no longer near the floor");
  const pad=points.filter(p=>p[1]>=low-3);
  return pad.reduce((sum,p)=>sum+p[0],0)/pad.length;
}

function traverse(clip,clock,dx,laps) {
  const marks=[], distance=[0];
  let frame=0, lapsDone=0;
  for (let i=1; lapsDone<laps; i++) {
    assert.ok(i<200000,"unreachable seam");
    const {delta,plant}=clock(frame,dx);
    assert.ok(Number.isFinite(delta) && delta>0);
    const next = frame+delta;
    if (!lapsDone) {
      for (let j=Math.floor(frame)+1;j<=next;j++) distance[j]=i*dx;
    }
    if (next>=clip.frames) lapsDone++;
    frame=next>=clip.frames ? next-clip.frames+clip.loopStart : next;
    if (plant) marks.push(frame);
    assert.deepEqual(clock(frame,0),{delta:0,plant:false});
  }
  return {marks,distance};
}

for (const [hero,pairs] of Object.entries(stance)) {
  const dir=new URL("../data/web/heroes/"+hero+"/",import.meta.url);
  const data=readJsonDisk(new URL(hero+".json",dir));
  const textures=data.textures.map(t=>t&&readTexture(new URL(t.file,dir)));
  for (const [i,[[a,ia,b,ib],initial,period]] of pairs.entries()) {
    const name=i?"RUN":"WALK", clip=data.anims[name], speed=i?410:165;
    const expected=initial.slice();
    for(let f=initial.at(-1)+period;f<clip.frames;f+=period) {
      // The alternating legs can have different lengths within one cycle.
      for (const contact of initial.filter(c=>c>initial.at(-1)-period))
        expected.push(contact+f-initial.at(-1));
    }
    const phase=gait(hero,name,clip);
    const {distance}=traverse(clip,phase,.125,1);
    const drag=sole(clip,textures,a,ia)-sole(clip,textures,b,ib);
    const old=Math.abs((b-a)*speed/60-drag), residual=Math.abs(distance[b]-distance[a]-drag);
    assert.ok(residual<7 && residual<old,hero+" "+name+" stance error "+residual);
    const loop=expected.filter(f=>f>=clip.loopStart);
    const all=expected.concat(loop,loop);
    if (loop[0]===clip.loopStart) all.push(clip.loopStart);
    const {marks}=traverse(clip,phase,speed/60,3);
    assert.equal(marks.length,all.length,hero+" "+name+" count");
    marks.forEach((f,j)=>assert.ok(f>=all[j]-.0001 && f<all[j]+3,
      [hero,name,j,"expected contact",all[j],"actual",f].join(" ")));
    console.log("PASS",hero,name,marks.length,"contacts, stance endpoint error (px)",
      old.toFixed(1),"->",residual.toFixed(1));
  }
}
