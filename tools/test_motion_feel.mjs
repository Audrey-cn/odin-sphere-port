// B / 网页适配 · node --test tools/test_motion_feel.mjs
// Synthetic FMBS tracks, strike boxes and Three objects only; no game assets.
import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "../src/vendor/three.module.js";
import {Footwork} from "../src/js/footwork.js";
import {AnimPlayer} from "../src/js/anim-player.js";
import {createInterp} from "../src/js/render-interp.js";
import {Targets} from "../src/js/targets.js";
import {loadScene} from "../src/js/scene-loader.js";

const quad=x=>[[x,0],[x+12,0],[x+12,12],[x,12]];
function seg(x,f=4,move=0) {
  return {f,inKey:1,move:[move,0],scale:[1,1],layers:Array.from({length:4},(_,i)=>({
    tex:0,blend:0,flags:0,dst:quad(x+i*4),uv:quad(i*4)
  }))};
}
function rig({batch=true,second=seg(16,4,8)}={}) {
  const clip={frames:4+second.f,segs:[seg(0),second],loopStart:0};
  clip.segs[0].inKey=0;
  const data={fps:60,anims:{IDLE:clip,WALK:clip,ATTACK3:clip,ATTACK4_B:clip}};
  const scene=new THREE.Scene(),camera=new THREE.OrthographicCamera();
  const a=new AnimPlayer(data,[new THREE.Texture({width:64,height:64})],400,{batch});
  a.group.name="player"; scene.add(a.group);
  const interp=createInterp({sample(track){track(camera,camera);track(a,a.group);}});
  const geo=batch?[...a.batches.values()][0].geo:a.slots[0].geo;
  return {a,scene,camera,interp,geo};
}

for (const batch of [false,true]) test("render-only corners & s7 offsets, no sound replay; batch="+batch,()=>{
  const {a,interp,geo}=rig({batch});
  const events=[];
  a.soundTrack=(...args)=>events.push(args);
  a.play("IDLE",{frame:3});
  interp.capture();
  a.update(1);interp.capture();
  interp.render(1/120,()=>assert.equal(a.moveGroup.position.x,4));
  assert.equal(a.moveGroup.position.x,8);
  a.update(1);interp.capture();
  const {position,uv,color}=geo.attributes;
  const expected=position.array.slice(),oldUV=uv.version,oldColor=color.version;
  for(const fraction of [0,.25,.5,.75,1]) {
    interp.render(fraction/60,()=>{
      assert.equal(a.frame,5);
      assert.equal(a.segIndex,1);
      assert.equal(position.getX(0),4*fraction);
      assert.equal(a.slots[0].corners[0][0],4);
    });
    assert.deepEqual(position.array,expected);
  }
  assert.throws(()=>interp.render(1/120,()=>{throw Error("paint");}),/paint/);
  assert.deepEqual(position.array,expected);
  assert.equal(uv.version,oldUV);
  assert.equal(color.version,oldColor);
  assert.deepEqual(events,[["IDLE",3,4],["IDLE",4,5]]);
  a.dispose();
});

test("UV, winding, mirror, teleport, one-frame strike, seek and clip reset are hard cuts",()=>{
  for(const cut of ["atlas","winding","flip","warp","one","seek","play","step"]) {
    const s=seg(16,cut==="one"?1:4,8);
    if(cut==="atlas")s.layers[0].uv=quad(32);
    if(cut==="winding")s.layers[0].dst.reverse();
    if(cut==="step")s.inKey=0;
    const {a,interp,geo}=rig({second:s});
    a.play("ATTACK3",{frame:3});
    interp.capture();
    if(cut==="flip")a.setFlip(-1);
    if(cut==="warp")a.group.position.x=500;
    if(cut==="seek")a.setFrame(5);
    else if(cut==="play")a.play("ATTACK4_B",{frame:5});
    else a.update(1);
    interp.capture();
    const dst=geo.attributes.position.array.slice();
    interp.render(1/120,()=>{
      assert.equal(a.moveGroup.position.x,8,cut);
      assert.equal(a.group.position.x,cut==="warp"?500:0,cut);
      assert.deepEqual(geo.attributes.position.array,dst,cut);
      if(cut==="atlas"||cut==="winding")assert.equal(geo.attributes.position.getX(0),16,cut);
    });
    a.dispose();
  }
});

test("position, UV and colour upload independently in a batch and in fallback",()=>{
  for(const batch of [true,false]) {
    const {a,geo}=rig({batch});
    a.play("IDLE",{frame:4});
    const {position,uv,color}=geo.attributes;
    const v0=uv.version,c0=color.version,p0=position.version;
    a.update(1);a.update(1);
    assert.ok(position.version>p0);assert.equal(uv.version,v0);assert.equal(color.version,c0);
    const p1=position.version;
    a.anim.segs[1].layers[0].tint="#10ffffff";
    a.update(0);
    assert.equal(position.version,p1);assert.equal(uv.version,v0);assert.ok(color.version>c0);
    a.dispose();
  }
});

test("playable #13: partial IDLE → WALK match fades on the first gait tick, gone after 12 more",()=>{
  for (const batch of [false,true]) {
    // Synthetic layers, real Footwork clock. One changed atlas region and
    // one missing layer must not veto the two remaining matches.
    const clip=(x,frames)=>{
      const pose=seg(x,frames);
      pose.inKey=0;
      return {frames,loopStart:0,segs:[pose]};
    };
    const anims={IDLE:clip(0,24),WALK:clip(8,67),RUN:clip(0,87),RUN_START:clip(0,8)};
    const layers=anims.WALK.segs[0].layers;
    layers[0].uv=quad(42);
    layers.splice(2,1);
    layers.reverse();
    const a=new AnimPlayer({fps:60,anims},[new THREE.Texture({width:64,height:64})],400,{batch});
    const feet=new Footwork("gwen",a,()=>{});
    feet.enter("IDLE","",false);
    for (let i=0;i<20;i++) feet.update(1,0);
    feet.enter("WALK","IDLE",false);
    const step=()=>{a.setFlip(1);feet.update(1,165/60);}; // game.js: WALK_SPEED, one fixed tick
    step();
    const ghosts=a.ghostGroup.children;
    assert.equal(a.animName,"WALK");
    assert.ok(a.fade>0 && a.fade<1,`fade=${a.fade} ghosts=${ghosts.length} matched=${a.morphCount()}`);
    assert.equal(ghosts.length,4);
    assert.equal(a.morphCount(),2);
    assert.equal(ghosts[0].userData.to,null); // fade in place, never morph across UVs
    assert.equal(ghosts[0].material.opacity,1-a.fade);
    assert.equal(ghosts[1].userData.to,layers[1].dst);
    assert.equal(ghosts[3].userData.to,layers[0].dst);
    for (let i=0;i<12;i++) step();
    assert.equal(a.fade,1);
    assert.equal(ghosts.length,0);
    a.dispose();
  }
});

test("slot ghosts are reused, retired on turns, disposed once; no new geometry over 100 switches",()=>{
  const {a}=rig();
  a.play("IDLE");a.play("WALK");
  const ghosts=a.ghostGroup.children.slice();
  assert.equal(ghosts.length,4);
  let disposed=0;
  for(const g of ghosts)g.geometry.addEventListener("dispose",()=>disposed++);
  for(let i=0;i<100;i++) {
    a.update(4);
    assert.equal(a.ghostGroup.children.length,0);
    a.play(i%2?"WALK":"IDLE");
    assert.equal(a.ghostGroup.children.length,4);
    for(let j=0;j<4;j++)assert.equal(a.ghostGroup.children[j]===ghosts[j],true);
  }
  a.setFlip(-1);
  assert.equal(a.ghostGroup.children.length,0);
  assert.equal(a.fade,1);
  assert.equal(disposed,0);
  a.dispose();assert.equal(disposed,4);
});

function fixture(t) {
  const media={matches:false},flash={hidden:false};
  globalThis.matchMedia=()=>media;
  globalThis.document={
    getElementById:id=>id==="flash"?flash:null,
    createElement:()=>({getContext:()=>({createRadialGradient:()=>({addColorStop(){}}),fillRect(){}})})
  };
  t.after(()=>{delete globalThis.document;delete globalThis.matchMedia;});
  const r=rig(),targets=new Targets(r.scene);
  t.after(()=>{r.a.dispose();targets.dispose();});
  r.a.play("ATTACK3",{frame:4,loop:false});
  return {...r,targets,media,flash};
}

test("only a confirmed heavy hit holds the displayed pose; tick, hit window and end event run on",t=>{
  const {a,targets,geo,interp}=fixture(t);
  const events=[];
  a.soundTrack=(...cue)=>events.push(cue);a.onEnd=()=>events.push("end");
  interp.capture();
  a.update(1);targets.hitCheck({b02:2,x1:2,x2:15,y1:-5,y2:3});
  targets.update(1/60);interp.capture();
  assert.equal(targets.score,0);
  assert.equal(geo.attributes.position.getX(0),4);
  targets.hitCheck({b02:2,x1:-50,x2:10,y1:-32,y2:32});
  targets.update(1/60);interp.capture();
  assert.equal(targets.score,1);
  a.update(1);targets.update(1/60);interp.capture();
  assert.equal(a.frame,6);assert.equal(a.segIndex,1);
  interp.render(1/120,()=>assert.equal(geo.attributes.position.getX(0),4));
  a.update(1);targets.update(1/60);interp.capture();
  assert.equal(geo.attributes.position.getX(0),12);
  a.update(1);
  assert.deepEqual(events,[["ATTACK3",4,5],["ATTACK3",5,6],["ATTACK3",6,7],["ATTACK3",7,7],"end"]);
});

test("a bounded tip strip follows resolved world-space attack boxes; turn and cancel cut it immediately",t=>{
  const {a,targets}=fixture(t);
  function swing() {
    for(let i=0;i<6;i++){
      targets.hitCheck({b02:2,x1:i,x2:15+i,y1:0,y2:4});
      targets.update(1/60);
    }
    assert.ok(a.trail.mesh.visible);
    assert.ok(a.trail.mesh.geometry.drawRange.count<=24);
  }
  swing();a.setFlip(-1);assert.equal(a.trail.mesh.visible,false);
  a.setFlip(1);swing();a.play("IDLE");assert.equal(a.trail.mesh.visible,false);
});

test("80 shards occupy one batch; expiry, room cleanup and reduced motion",t=>{
  const {targets,media,scene,interp,flash}=fixture(t);
  for(let n=0;n<8;n++)targets.burst(2,4);
  targets.update(1/60);
  assert.equal(targets.parts.filter(p=>p.life>0).length,80);
  const meshes=scene.children.filter(x=>x.isMesh&&x.visible);
  assert.equal(meshes.length,1);
  assert.equal(meshes[0].geometry.drawRange.count,80*6);
  for(const p of targets.parts){p.life=0;p.mesh.visible=false;}
  assert.equal(meshes[0].visible,false);
  targets.burst(1,2);targets.update(1);
  assert.equal(meshes[0].visible,false);
  media.matches=true;interp.capture();
  targets.burst(0,0);targets.update(1/60);
  assert.equal(meshes[0].visible,false);
  assert.equal(flash.hidden,true);
  media.matches=false;interp.capture();assert.equal(flash.hidden,false);
});

test("reduced-motion camera follows unshaken level coordinates, not a dt=0 interpolated echo",async t=>{
  const {media,scene,camera,interp}=fixture(t);
  globalThis.location={search:""};
  t.after(()=>{delete globalThis.location;});
  t.mock.method(globalThis,"fetch",async path=>({ok:true,async json(){
    if(path.includes("/scene.json"))return {stage:{rect:[0]},id:"motion",layers:[],textures:[]};
    return {scenes:{}};
  }}));
  const room=await loadScene("motion","");
  scene.add(room.root);
  t.after(()=>room.dispose());
  interp.capture();
  const state={camX:4,camY:5,shakeT:.5};
  camera.position.set(9,10,0);
  room.update(4,1/60,5,800,state);
  assert.equal(camera.position.x,9);
  media.matches=true;
  room.update(4,1/60,5,800,state);
  assert.deepEqual(camera.position.toArray(),[4,5,0]);
  camera.position.x=2;room.update(2,0,5,800,state);
  assert.equal(camera.position.x,2);
  assert.deepEqual(state,{camX:4,camY:5,shakeT:.5});
});

test("melee tips exclude shots and their score, early combo trails without a hit hold",t=>{
  const {a,targets,media}=fixture(t);
  const strike={x1:4,x2:38,y1:-30,y2:30,b02:undefined};
  const shot={x1:-50,x2:5,y1:-32,y2:32};
  targets.hitCheck(strike);
  targets.hitCheck(shot);
  targets.update(1/60);
  assert.equal(targets.score,1);
  assert.equal(a.hold,0,"an unrelated arrow must not freeze combat");
  targets.hitCheck(shot);targets.update(1/60);
  assert.ok(!a.trail?.mesh.visible);
  a.anims.ATTACK2=a.anims.ATTACK3;
  a.play("ATTACK2",{frame:4});
  targets.items[2].alive=true;
  for(let i=0;i<5;i++){
    targets.hitCheck({...strike,x1:-50,x2:40+i,y1:-32,y2:32});targets.update(1/60);
  }
  assert.equal(targets.score,2);
  assert.equal(a.hold,0);
  assert.ok(a.trail?.mesh.visible);
  assert.equal(a.trail.pos.getX(0),44);
  media.matches=true;targets.hitCheck(strike);targets.update(1/60);
  assert.equal(a.trail.mesh.visible,false);
});

test("equal numeric channels do not upload again on a UV-only step; an atlas swap has no locomotion ghost",()=>{
  for(const batch of [false,true]) {
    const s=seg(0);
    s.inKey=0;
    for(const L of s.layers)L.uv=quad(42);
    const {a,geo}=rig({batch,second:s});
    a.play("IDLE",{frame:3});
    const {position,uv,color}=geo.attributes;
    const x=position.version,u=uv.version,c=color.version;
    a.update(1);
    assert.equal(position.version,x);assert.equal(color.version,c);assert.ok(uv.version>u);
    a.play("WALK");
    assert.equal(a.ghostGroup.children.length,0);
    a.dispose();
  }
});

test("the same scratch arrays, batch member storage and event cadence survive 600 captures and 1200 draws",()=>{
  const {a,interp}=rig();
  a.play("ATTACK3");
  const slots=a.slots.map(s=>[s.scratch,s.sampled,s.previous,s.history]);
  const batch=a.batchList[0],members=batch.members;
  let cues=0;
  a.soundTrack=()=>cues++;
  interp.capture();
  for(let i=0;i<600;i++){
    a.update(1);interp.capture();
    for(const f of [.25,.75])interp.render(f/60,()=>assert.equal(a.frame,(i+1)%8));
    assert.equal(batch.members===members,true);
    for(let j=0;j<slots.length;j++){
      const s=a.slots[j],pool=slots[j];
      assert.ok(pool[0]===s.scratch && pool[1]===s.sampled);
      assert.ok(pool.includes(s.history) && pool.includes(s.previous) && s.history!==s.previous);
    }
  }
  assert.equal(cues,675);
  a.dispose();
});
