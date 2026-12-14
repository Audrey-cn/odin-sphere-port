// node --test tools/test_interp_determinism.mjs
// B / web adaptation. Synthetic clips/trajectories only. No browser or BYOG.
// Exercise the real fixed-step loop, strike dispatcher, damage formula,
// AnimPlayer and both projectile implementations, without launching the DOM.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {Group, OrthographicCamera} from "../src/vendor/three.module.js";
import {SkillShots, MercedesShots} from "../src/js/ice.js";
import {Projectile} from "../src/js/projectile.js";
import {damage} from "../src/js/damage.js";
import {createInterp} from "../src/js/render-interp.js";

const source=readFileSync(new URL("../src/js/game.js",import.meta.url),"utf8");
function section(from,to) {
  const start=source.indexOf(from),end=source.indexOf(to,start+1);
  assert.ok(start>=0 && end>start,"missing game integration: "+from);
  return source.slice(start,end);
}
const gameplay=[
  section("function resolveStrike(","let arrows,attackRates"),
  section("function updateBolts(","\n}")+"\n}",
  section("let last = performance.now(), acc = 0;","// 确定性测试钩子"),
  section("interp = createInterp(","window.__ready = true;")
].join("\n");
function sheet() {
  const anims={},actions={};
  for (const key of ["OUT","FLY","HIT","OUT2","FLY2","HIT2","IDLE","BREAK"]) {
    anims[key]={frames:2,loopStart:0,segs:[{f:2,move:[0,0],scale:[1,1],layers:[]}]};
    actions[key]={segs:[{boxes:[{role:"hit",aabb:[-1,-1,1,1]}]}]};
  }
  const arrow={fly:"FLY",out:"OUT",hit:"HIT",speed:80,accel:0,cap:80,life:8};
  return {textures:[],data:{anims,arrows:{267:arrow,305:arrow}},hitbox:{actions}};
}
const shot={speed:10,angle:0,spread:0,distance:0,delay:0,life:34,dx:1,dy:0};
function actors(sound) {
  const scene=new Group(),spec=sheet();
  return {ice:new SkillShots(spec,scene,sound),rapid:new SkillShots(spec,scene,sound),
    arrows:new MercedesShots(spec,scene,sound)};
}

test("flight, terrain following and collision boxes ignore stale or corrupted render nodes",()=>{
  const {arrows,ice,rapid}=actors();
  arrows.fire(305,0,0,30,1,0,{CHARGESHOT_CLAWLER_SCALE:1},[],1);
  ice.shoot(shot,0,1,0,30,1,[]);
  rapid.flash(shot,0,30,1);
  const moving=[arrows.live[0],ice.active[0],rapid.active[1]];
  for (const b of moving) b.actor.group.position.set(-1000,1234,0);
  const boxes=[];
  const record=box=>{boxes.push([box.x1,box.x2,box.y1,box.y2]);return false;};
  arrows.update(record,x=>x*.125,0);
  ice.update(record);
  rapid.update(record);
  assert.deepEqual(boxes,[[-1,81,29,41],[9,11,29,31],[9,11,29,31]]);
  assert.deepEqual(moving.map(b=>b.actor.group.position.toArray()),[[80,40,0],[10,30,0],[10,30,0]]);
  arrows.clear();ice.clear();rapid.clear();
});

function replay(hz, interpolate) {
  const original=Math.random;
  let seed=0xc0ffee;
  Math.random=()=>((seed=(Math.imul(1664525,seed)+1013904223)>>>0)/4294967296);
  try {
    const events=[],trace=[],hits=[];
    const sound=(...args)=>events.push(["cue",...args]);
    const {ice,rapid,arrows}=actors(sound);
    const anim={group:new Group()},camera=new OrthographicCamera();
    const state={x:0,y:0,hp:100,grounded:true,name:"IDLE",viewW:800};
    const stats=[90,20,0,0,0,0];
    const foe={
      anim:{group:new Group()},x:205,y:30,hp:1000000,facing:1,stats:{level:1,defenseRate:100},
      hitbox(){return {x1:this.x-4,x2:this.x+4,y1:25,y2:35};},
      takeHit(box,origin,amount) {
        this.hp-=amount;
        hits.push([tick,amount]);
        events.push(["hit",amount,this.hp,origin,box.x1,box.x2]);
        return "hit";
      }
    };
    const projectiles=[],scene=new Group(),enemyClip=sheet().data;
    const enemies=[foe],targets={score:0,hitCheck(){}};
    let tick=0,now=0,draws=0,fractional=0,parallax=0,replacements=0;
    let movingArrows=0,movingEnemyShots=0;
    const noop=()=>{},zero=()=>0;
    const world={
      window:{__ready:true},performance:{now:()=>now},document:{hidden:false},
      pollPad:noop,syncTouchUI:noop,requestAnimationFrame:noop,createInterp,
      padCardOpen:false,portrait:false,viewingDrama:false,choicePanel:null,titleUI:null,
      campaign:true,story:null,paused:false,complete:false,flight:null,
      qualityPreset:()=>({interp:interpolate,skipIdleRender:false}),
      arrows,ice,rapid,anim,camera,enemies,projectiles,state,targets,
      groundAtX:null,GROUND_Y:0,lights:null,
      sceneObj:{update(x,dt,y){assert.equal(dt,0);assert.equal(x,camera.position.x);assert.equal(y,camera.position.y);parallax++;}},
      garden:null,lootRoom:null,kitchen:null,props:[],rage:null,currentRating:noop,
      InputMode:{rumble:sound},playSfx:sound,levelStats:()=>({level:1}),
      powers:{attributes:()=>stats},inventory:{effect:zero,bonus:zero},
      MAX_HP:100,skill:zero,multiplier:()=>1,charId:"test",calculateDamage:damage,
      growth:{heroes:{test:{otherStats:[stats]}},foes:{otherStats:[stats]}},
      step(dt) {
        assert.equal(dt,1/60);
        tick++;
        // Fast hero motion, a camera pan and a moving hitbox. A bolt crosses
        // the entire hurt box in one step (even though neither endpoint hits).
        state.x=tick%37===0 ? -432 : tick*2;
        state.y=tick%11;
        anim.group.position.set(state.x,state.y,0);
        camera.position.set(state.x*.75,state.y+50,0);
        foe.x=205+(tick%7);
        foe.anim.group.position.set(foe.x,foe.y,0);
        if (tick%3===1) arrows.fire(267,0,0,30,1,0,{},enemies,1.25);
        if (tick%17===1) ice.shoot(shot,0,1,0,30,1,enemies);
        if (tick%19===1) rapid.flash(shot,0,30,1);
        if (tick%29===0 && arrows.live.length) {
          // Despawn/respawn at constant population before the same capture.
          arrows.clear();
          arrows.fire(267,0,0,30,1,0,{},enemies,1);
          replacements++;
        }
        if (tick%120===1) projectiles.push(new Projectile(enemyClip,[],scene,900,10,-1,510));
        for (let i=projectiles.length-1;i>=0;i--) {
          const p=projectiles[i];
          if (p.update(dt)) { p.anim.dispose();projectiles.splice(i,1); }
        }
        world.updateBolts();
        ice.update(world.resolveStrike);
        rapid.update(world.resolveStrike);
        const row=b=>[b.actor.animName,b.age,b.pos?.x,b.pos?.y,b.actor.group.position.x,b.actor.group.position.y];
        trace.push(Buffer.from(JSON.stringify([tick,state.x,state.y,foe.x,foe.hp,targets.score,
          arrows.live.map(row),ice.active.map(row),rapid.active.map(row),
          projectiles.map(p=>[p.x,p.y,p.box(),p.alive]),events.splice(0)])));
      },
      render() {
        draws++;
        if (anim.group.position.x!==state.x) fractional++;
        if (arrows.live.some(b=>b.age>1 && b.actor.group.position.x<80*b.age-1)) movingArrows++;
        if (projectiles.some(p=>p.anim.group.position.x>p.x+1)) movingEnemyShots++;
      }
    };
    runInNewContext(gameplay,world);
    for (let i=1;i<=hz*10;i++) {
      now=i*1000/hz+1e-6; // avoid falling just below a tick at exact roundoff boundaries
      world.frame();
      assert.equal(anim.group.position.x,state.x,"render wrote through to the hero at "+hz+" Hz");
      assert.equal(foe.anim.group.position.x,tick?foe.x:0);
      assert.equal(camera.position.x,state.x*.75);
      for (const p of projectiles) assert.equal(p.anim.group.position.x,p.x);
      for (const b of [...arrows.live,...ice.active,...rapid.active]) if (!b.stationary) {
        assert.equal(b.actor.group.position.x,b.pos.x);
        assert.equal(b.actor.group.position.y,b.pos.y);
      }
      for (const b of arrows.live) assert.equal(b.pos.x,80*b.age);
    }
    assert.equal(draws,10*hz);
    assert.equal(trace.length,600);
    assert.ok(replacements>0 && hits.length>150 && hits[0][0]===3 && hits[0][1]>1);
    if (interpolate) {
      assert.ok(fractional>300,"the interpolated path must actually run");
      assert.ok(movingArrows>100 && movingEnemyShots>300,"both teams must draw real sub-tick poses");
      assert.equal(parallax,draws);
    }
    return trace;
  } finally { Math.random=original; }
}

test("600 ticks: 60/90/120Hz presentation is byte-identical to a non-interpolated logical run",()=>{
  const reference=replay(60,false);
  for (const hz of [60,90,120]) {
    const result=replay(hz,true);
    for (let i=0;i<600;i++) assert.ok(reference[i].equals(result[i]),hz+" Hz diverged at tick "+(i+1));
  }
});

test("render transactions follow identity through reorder, replacement, reuse, reset and exceptions",()=>{
  const a={group:new Group()},b={group:new Group()};
  const live=[a,b];
  b.group.position.x=50;
  const interp=createInterp({sample(track){for (const e of live) track(e,e.group);}});
  interp.reset();
  interp.capture();
  live.reverse();
  a.group.position.x=12;b.group.position.x=80;
  interp.capture();
  assert.throws(()=>interp.render(1/120,()=>{
    assert.equal(a.group.position.x,6);assert.equal(b.group.position.x,65);
    throw Error("renderer failed");
  }),/renderer failed/);
  assert.equal(a.group.position.x,12);assert.equal(b.group.position.x,80);
  live[0]={group:b.group}; // same display id, new birth
  b.group.position.x=-500;
  a.group.position.x=20;
  interp.capture();
  interp.render(1/120,()=>{
    assert.equal(b.group.position.x,-500);assert.equal(a.group.position.x,16);
  });
  a.group.position.x=111; // external teleport between a tick and its redraw
  interp.render(1/120,()=>assert.equal(a.group.position.x,111));
  assert.equal(a.group.position.x,111);
  interp.reset();
  interp.capture();
  interp.render(0,()=>assert.equal(a.group.position.x,111));
  assert.equal(interp.state().stepHz,60);
});

test("capacity growth preserves prior slots, including when a projectile disappears before its neighbours",()=>{
  const live=Array.from({length:100},(_,i)=>({group:new Group(),x:i}));
  const interp=createInterp({sample(track){for (const e of live) track(e,e.group);}});
  for (const e of live) e.group.position.x=e.x;
  interp.capture();
  live.shift();
  for (const e of live) e.group.position.x+=8;
  interp.capture();
  interp.render(1/240,()=>{for (const e of live) assert.equal(e.group.position.x,e.x+2);});
  for (const e of live) assert.equal(e.group.position.x,e.x+8);
});

test("render light collection reuses scratch entries without retaining removed sources",()=>{
  const lights={fx:[{group:new Group()}],lights:[]};
  const arrows={live:[{actor:{group:new Group()}}]};
  const env={lights,arrows,ice:null,rapid:null};
  runInNewContext(section("// 只收集当前场景","function render()"),env);
  const a=env.atmosphereSources(),second=a[1];
  assert.equal(second.kind,"shot");
  arrows.live.length=0;
  assert.equal(env.atmosphereSources().length,1);
  lights.lights.push({actor:{group:new Group()}});
  lights.lights[0].actor.group.position.set(7,8,0);
  const b=env.atmosphereSources();
  assert.equal(b,a);assert.equal(b[1],second);
  assert.equal(second.kind,"phozon");assert.equal(second.x,7);assert.equal(second.y,8);
});
