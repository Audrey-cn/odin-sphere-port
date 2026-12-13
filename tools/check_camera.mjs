#!/usr/bin/env node
// Offline camera arithmetic and local stage/entrance fixtures. No CDP.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {entryPose,terrain} from "../src/js/campaign.js";
import {reset,follow} from "../src/js/camera.js";
import {readJsonDisk} from "./lib/disk-json.mjs";

const read=name=>readJsonDisk(new URL("../data/web/"+name+".json",import.meta.url));
const close=(x,y,tol=1e-6)=>assert.ok(Math.abs(x-y)<=tol,`${x} differs from ${y}`);
const player=()=>({x:0,y:0,vy:0,grounded:true,facing:1});
const steps=(c,p,n,dx=0,opts)=>{
  for (let i=0;i<n;i++) {
    p.x+=dx;
    assert.equal(follow(c,p,opts),c);
  }
};

// Tutorial 0. The 60-step input is a reconstruction, not a recording.
const row=read("village/arrivals").tutorials.gwen[0].PORTAL00;
const stage=read("scenes/camera").scenes.area04_09;
const {support}=terrain(read("scenes/stage_motion").scenes.area04_09,{x1:0,x2:stage.bounds[2]});
const start={...player(),...entryPose(row,x=>x)};
const g=reset(start);
close(start.x,50.01);
close(support(start.x,start.y+11),start.y,.001);
close(g.y,start.y+150);
steps(g,start,180);
const screenX=()=>480+1.2*(start.x-Math.max(416,g.x));
close(screenX(),40.812);
assert.ok(g.x<51); // the rendered left wall is at 416, never written to g.x
for (let n=1;n<=60;n++) {
  start.x+=Math.min(3*n,9.2);
  start.y=support(start.x,start.y+11);
  follow(g,start);
}
close(start.x,592.41);
close(g.x,669.371169);
close(g.y,141.793205);
const elapsed=g.t;
steps(g,start,60);
assert.equal(g.t,elapsed);
close(g.lead,86.738515);
close(g.x,678.531319);
close(g.y,start.y+150);
close(screenX(),376.654417);

// Startup, threshold, direction, remote error and partial zoom.
{
  const p=player(),c=reset(p,false);
  close(c.y,p.y);
  steps(c,p,180);
  close(c.y,150);
  close(c.t,2);
  steps(c,p,5,3.999);
  steps(c,p,5,-4);
  close(c.t,2);
  steps(c,p,1,4);
  assert.ok(c.t>3);
  steps(c,p,100,9.2);
  close(c.lead,88);
  p.facing=-1;
  steps(c,p,1,-9.2);
  close(c.from,88);
  close(c.lead,88);
  close(c.to,-88);
  steps(c,p,100,-9.2);
  close(c.lead,-88);
  steps(c,p,1,0,{instant:true});
  close(c.x,p.x-88);
  c.x=p.x-200;
  const x=c.x;
  steps(c,p,1,-9.2);
  close(c.x,x); // displacement toward the target opposes travel and exceeds 88
}
for (const [opts,amp] of [[{zoom:.8},110],[{mercedes:true},220],
    [{mercedes:true,noRange:true},88],[{noLead:true},0]]) {
  const p=player(),c=reset(p);
  steps(c,p,350,0,{...opts,advance:true});
  close(c.lead,amp);
  close(c.y,150);
}

// Priority, near/far target selection, and continuity at a loop boundary.
{
  const p=player(),c=reset(p);
  const aim=(...enemies)=>steps(c,p,2,0,{enemies});
  aim({x:-100,hp:0},{x:2001});
  assert.equal(c.mode,0);
  aim({x:-100},{x:120});
  close(c.to,0);
  aim({x:-100},{x:120,boss:true});
  close(c.to,88);
  aim({x:-100,priority:true},{x:-160,priority:true},{x:800,priority:true});
  close(c.to,-88);
  aim({x:-100,priority:true},{x:160,priority:true});
  close(c.to,0);
  aim();
  close(c.to,88);
  aim({x:-2000});
  assert.equal(c.mode,0);
  steps(c,p,2,-4,{enemies:[{x:-2000}]});
  close(c.to,-88);
  p.x=999;
  const loop=reset(p);
  p.x=2;
  follow(loop,p,{near:(x,v)=>v+1000*Math.round((x-v)/1000)});
  close(loop.t,2.03);
  close(loop.x,-.295);
}

// Ordinary jump, brief loss of support, projected landing and recovery.
{
  const p=player(),c=reset(p);
  follow(c,p);
  p.grounded=false;
  p.vy=18.4*60;
  for (let i=1;i<=110;i++) {
    if (!p.grounded) {
      p.vy-=42;
      p.y+=p.vy/60;
      if (p.y<=0) { p.y=p.vy=0; p.grounded=true; }
    }
    follow(c,p);
    if (i===1) { close(c.mix,.005); close(c.y,152.565); }
    if (i===26 || i===32) close(c.y,287.065032);
    if (i===48) { close(c.eta,3); close(c.y,216.932155); }
  }
  close(c.y,150,1e-5);
  p.grounded=false;
  p.y=40;
  follow(c,p);
  const eta=c.eta;
  assert.ok(eta>0);
  steps(c,p,180,0,{support:()=>null});
  close(c.eta,eta);
  steps(c,p,1,0,{support:()=>-Infinity});
  close(c.eta,-1);
  steps(c,p,120,0,{support:()=>null,zoom:.7});
  close(c.y,p.y,1e-5);
  const prev={...c};
  follow(c,{...p,x:NaN});
  assert.deepEqual(c,prev);
  follow(c,{...p,vy:NaN},{zoom:0,vx:NaN,enemies:[null,{x:Infinity}]});
  assert.ok(Number.isFinite(c.x) && Number.isFinite(c.y));
}
console.log("camera OK — tutorial X",screenX().toFixed(2),"camera",g.x.toFixed(2),g.y.toFixed(2),
  "turn, zoom, targets, loop, jump and delayed contact");
