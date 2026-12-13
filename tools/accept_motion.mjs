#!/usr/bin/env node
// Isolated browser. Exercise actual input, then inspect animation slots at 60 Hz.
// Persist only local diagnostic screenshots under ODIN_OUTPUT.
import assert from "node:assert/strict";
import {openGame} from "./playtest_browser.mjs";

const b=await openGame({freezeAtStart:true});
const {ev,send,go,resize,shot}=b;
const key=(code,down,autoRepeat=false)=>send("Input.dispatchKeyEvent",{
  type:down?"keyDown":"keyUp",code,key:code,autoRepeat,
});
const tick=n=>ev(`__test.advance(${n},false)`);
const motion=()=>ev("__test.motion()");
const reset=()=>ev("__test.reset(); __test.clearEnemies(); __test.clearProps(); __test.place(0); true");
const tap=async code=>{ await key(code,true); await key(code,false); };

async function controls() {
  await resize(1280,720);
  await go("?practice=1&scene=none");
  await reset();
  await key("ArrowRight",true);
  await tick(9);
  await key("ArrowRight",true,true);
  let r=await tick(111);
  assert.equal(r.state,"WALK");
  assert.equal(r.x,330,"a two-second hold must walk");
  await key("ArrowRight",false);
  await key("ArrowRight",true);
  assert.equal((await tick(1)).state,"WALK","late press");
  await key("ArrowRight",false);
  await key("ArrowLeft",true);
  assert.equal((await tick(2)).state,"WALK","reversal");
  await key("ArrowLeft",false);
  await tick(4);
  await key("ArrowLeft",true);
  const x=(await tick(0)).x;
  r=await tick(30);
  assert.equal(r.state,"RUN");
  assert.equal((await motion()).object,"MOVE_2");
  // First eight ticks accelerate from walking speed. Then 22 ticks at full speed.
  assert.ok(Math.abs(r.x-x+(8*(165+552)/2+22*552)/60)<0.01);
  await key("ArrowLeft",false);
  assert.equal((await tick(1)).state,"IDLE");
  assert.equal((await motion()).name,"RUN_BRAKE");
  await tick(18);
  await tap("KeyD");
  await key("KeyD",true);
  assert.equal((await tick(16)).state,"RUN");
  await key("KeyK",true);
  assert.equal((await tick(1)).state,"GUARD");
  await key("KeyK",false);
  assert.equal((await tick(1)).state,"WALK");
  await key("KeyD",false);
  await tap("KeyD");
  await tap("Escape"); await tap("Escape");
  await key("KeyD",true);
  assert.equal((await tick(1)).state,"WALK","pause must cancel buffered taps");
  await key("KeyD",false);
  await reset();
  await key("Space",true); await tick(10); await key("Space",false);
  assert.equal((await motion()).name,"RISE");
  await tick(17);
  assert.equal((await motion()).name,"FALL");
  await tick(25);
  assert.equal((await motion()).name,"LAND");
  await tick(18);
  await key("Space",true); await tick(5); await key("Space",false);
  await key("KeyJ",true); await tick(8); await key("KeyJ",false);
  const air=await motion();
  assert.ok(air.name==="AIR_ATTACK" && air.hit>0 && air.hidden===0);
  await tick(23);
  assert.equal((await motion()).name,"FALL","no second takeoff at the end of the swing");
  assert.equal((await tick(27)).grounded,false,"Gwen still falling after her air swing");
  assert.equal((await tick(1)).grounded,true,"Gwen lands on tick 64");
  assert.equal((await motion()).name,"LAND");
  await tick(10);
  assert.equal((await motion()).name,"LAND");
  await tick(1);
  assert.equal((await motion()).name,"IDLE");
  await ev("__test.setPlatforms([{x1:-20,x2:20,top:-80}]);__test.place(0,80)");
  await key("ArrowRight",true); await tick(10); await key("ArrowRight",false);
  assert.equal((await motion()).name,"FALL","walk off a ledge");
  console.log("PASS hold, repeat, reversal, double press, release, guard, pause, jump and fall");

  await resize(844,390,true);
  await reset();
  const point=await ev(`(()=>{
    const r=document.querySelector('[data-key=ArrowRight]').getBoundingClientRect();
    return {id:0,x:r.x+r.width/2,y:r.y+r.height/2};
  })()`);
  const touch=type=>send("Input.dispatchTouchEvent",{type,touchPoints:type==="touchStart"?[point]:[]});
  await touch("touchStart"); await tick(3); await touch("touchEnd"); await tick(2);
  await touch("touchStart"); assert.equal((await tick(18)).state,"RUN");
  await touch("touchCancel"); assert.equal((await tick(1)).state,"IDLE");
  await touch("touchStart"); assert.equal((await tick(8)).state,"WALK");
  await touch("touchEnd");
  await ev("Object.defineProperty(navigator,'getGamepads',{value:()=>[{buttons:[],axes:[window.stick||0,0]}]});true");
  const tilt=value=>ev(`new Promise(done=>{window.stick=${value};requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)))})`);
  await reset(); await tilt(-1); await tick(3); await tilt(0); await tick(1);
  await tilt(-1); assert.equal((await tick(16)).state,"RUN");
  await tilt(0); assert.equal((await tick(1)).state,"IDLE");
  console.log("PASS landscape touch, pointer cancellation, simulated pad stick");
}

// Fixed-step cue dispatch is independent of the real audio device's clock.
// Cross-check source frames and wall-time waveform decoding separately.
async function footfalls(hero) {
  // OTM contact frames crossed by the distance-driven gait. These are
  // simulation ticks, not the raw FMBS frame numbers in action-audio.json.
  const expected = {
    gwen:[[8,26,43],[10,18,26]],
    cornelius:[[6,24,41],[14,24,33]],
    mercedes:[[5,23,41],[16,27,39]],
    oswald:[[19,40,60],[13,20,29]],
    velvet:[[31,61,91],[11,26,41]],
  };
  const record = await ev(`(()=>{
    const t=__test, reset=()=>{ t.reset(); t.clearEnemies(); t.clearProps(); t.place(0); };
    const right=v=>t.setKey("ArrowRight",v), left=v=>t.setKey("ArrowLeft",v);
    const tick=(n=1)=>t.advance(n,false), pose=()=>t.motion().name;
    function trace(run){
      reset();
      if (run) {right(true);right(false);}
      const steps=[], names=[], speeds=[];
      const key=run?"run":"step";
      let last=t.sfx()[key]||0, x=0;
      right(true);
      for(let i=1;i<=100;i++){
        const state=tick(), next=t.sfx()[key]||0;
        if(i<=10)speeds.push((state.x-x)*60);
        x=state.x;
        if(next>last)steps.push(i);
        if(pose()!==names.at(-1))names.push(pose());
        last=next;
      }
      right(false);tick();const stop=pose();tick(20);
      return {names,steps,speeds,stop,end:pose(),silent:(t.sfx()[key]||0)===last,x,after:tick(0).x};
    }
    const walk=trace(false),run=trace(true);
    reset();right(true);tick(30);right(false);left(true);
    const start=tick(), turn=pose(), last=t.sfx().step;
    tick(6);const resumed=pose(), quiet=t.sfx().step===last;
    left(false);tick(20);right(true);right(false);right(true);tick(9);
    right(false);tick();const short=pose();
    reset(); t.place(1459);
    const before=t.sfx(); right(true);const edge=tick(120);right(false);
    const blocked=t.sfx().step===before.step && t.sfx().run===before.run;
    reset();
    return {walk,run,turn,facing:start.facing,resumed,quiet,short,blocked,edge:edge.state};
  })()`);
  const {walk,run,turn,facing,resumed,quiet,short,blocked,edge}=record;
  assert.deepEqual([walk.steps.slice(0,3),run.steps.slice(0,3)],expected[hero],hero+" footfalls");
  assert.deepEqual(walk.names,["WALK"]);
  assert.deepEqual(run.names,["RUN_START","RUN"]);
  assert.equal(walk.stop,"WALK_END");
  assert.equal(run.stop,"RUN_BRAKE");
  for (const a of [walk,run]) {
    assert.equal(a.end,"IDLE");
    assert.ok(a.silent && a.x===a.after,"spurious contact or movement after stopping");
  }
  const cap=({cornelius:11.5,oswald:12}[hero]??9.2)*60;
  assert.ok(run.speeds.slice(0,9).every((v,i)=>v>=(i?run.speeds[i-1]:165) && v<cap+.01));
  assert.ok(Math.abs(run.speeds[9]-cap)<0.01);
  assert.deepEqual([turn,facing,resumed,quiet],["TURN",-1,"WALK",true]);
  assert.equal(short,"RUN_END");
  assert.ok(blocked && edge==="IDLE","walking against a wall");
  console.log("PASS",hero,"turn, start, stop, blocked edge, walk/run cue ticks",walk.steps,run.steps);
}

async function exercise() {
  await resize(1280,720);
  for (const hero of ["gwen","cornelius","mercedes","oswald","velvet"]) {
    await go("?practice=1&scene=none&char="+hero);
    await footfalls(hero);
    await reset();
    const combo=await ev(`(()=>{
      const t=__test, seq=[];
      t.setKey("KeyJ",true);
      for(let n=0;n<230;n++){
        const r=t.advance(1,false), m=t.motion();
        if (!r.state.startsWith("ATTACK")) break;
        if (seq.at(-1)?.state!==r.state) seq.push({state:r.state,hit:0,first:0});
        if (r.state==="ATTACK3") t.setKey("KeyJ",false);
        if (m.hidden || m.layers!==m.counts.reduce((x,y)=>x+y,0)) throw Error(JSON.stringify(m));
        const s=seq.at(-1);
        if(m.hit||m.bolts){s.hit++;s.first ||= m.frame;}
      }
      return seq;
    })()`);
    assert.deepEqual(combo.map(x=>x.state),["ATTACK","ATTACK2","ATTACK3"]);
    assert.ok(combo.every(x=>x.hit>0), JSON.stringify({hero,combo}));
    if (hero==="velvet") assert.deepEqual(combo.map(x=>x.first),[2,6,7]);
    if (hero==="gwen") assert.equal(combo[0].hit,18);
    if (hero==="mercedes") {
      await reset();
      await ev("__test.spawnEnemy('elfknight',300)");
      await key("KeyJ",true); await tick(2); await key("KeyJ",false);
      assert.equal((await motion()).bolts,1);
      const far=await tick(20);
      assert.equal(far.enemy.hp,1);
      assert.equal((await motion()).bolts,0);
      await reset();
      await ev("__test.spawnEnemy('elfknight',8)");
      await key("KeyJ",true);
      assert.equal((await tick(2)).enemy.hp,1,"point-blank shot");
      await key("KeyJ",false);
    }
    await reset();
    await key("ArrowRight",true); await tick(1); await key("ArrowRight",false);
    await key("ArrowRight",true); await tick(20);
    assert.equal((await motion()).name,"RUN");
    // A tap from a run gives an ordinary swing. A held chord is a dash.
    await tap("KeyJ"); await tick(3);
    const strike=await motion();
    assert.equal(strike.name,"ATTACK");
    assert.equal(strike.hidden,0);
    if (hero==="gwen") assert.equal(strike.counts[3],5,"missing head on second pose");
    await key("ArrowRight",false);
    console.log("PASS",hero,"combo contact frames",combo.map(s=>s.first));
  }
}

async function inspect() {
  const THREE=await import("./vendor/three.module.js");
  const {AnimPlayer}=await import("./js/anim-player.js");
  const board=document.createElement("canvas");
  board.width=1440; board.height=940;
  board.style="position:fixed;inset:0;z-index:5000";
  document.body.append(board);
  const ctx=board.getContext("2d"), scene=new THREE.Scene();
  const renderer=new THREE.WebGLRenderer({alpha:true,antialias:true});
  renderer.setSize(206,162);
  const cam=new THREE.OrthographicCamera(-155,185,232,-35,-1000,1000);
  ctx.fillStyle="#101c28"; ctx.fillRect(0,0,1440,940);
  ctx.fillStyle="#f1d39b"; ctx.font="16px system-ui";
  ["角色","待机","行走","冲刺","第一击","第二击","第三击"].forEach((s,i)=>ctx.fillText(s,20+(i? (i-1)*222+100:0),36));
  const names={gwen:"关德琳",cornelius:"柯涅利乌斯",mercedes:"梅赛德丝",oswald:"奥斯瓦德",velvet:"薇尔贝特"};
  const totals={frames:0,strikes:0,segments:0};
  for(const [i,hero] of Object.keys(names).entries()) {
    const dir="/data/web/heroes/"+hero+"/";
    const data=await (await fetch(dir+hero+".json")).json();
    const steps=await (await fetch("/data/web/footwork/"+hero+".json")).json();
    Object.assign(data.anims,steps.anims);
    const textures=await Promise.all(data.textures.map(async item=>{
      if(!item) return null;
      const t=await new THREE.TextureLoader().loadAsync(dir+item.file);
      t.flipY=false; t.colorSpace=THREE.SRGBColorSpace;
      return t;
    }));
    const p=new AnimPlayer(data,textures);
    scene.add(p.group);
    const y=54+i*176;
    ctx.fillStyle="#e1e6ee";
    ctx.font="16px system-ui";
    ctx.fillText(names[hero],15,y+90);
    const poses=["IDLE","WALK","RUN","ATTACK","ATTACK2","ATTACK3"];
    const capture=[7,12,25,...({gwen:[7,13,15],cornelius:[12,13,16],mercedes:[1,2,1],oswald:[10,8,11],velvet:[2,6,9]})[hero]];
    for(const [name,clip] of Object.entries(data.anims)){
      const attack=name.includes("ATTACK");
      const column=poses.indexOf(name);
      p.play(name,{loop:true});
      totals.segments+=clip.segs.length;
      for(let f=0;f<clip.frames;f++) {
        const seg=clip.segs[p.segIndex];
        const visible=p.slots.filter(s=>s.mesh.visible);
        if (p.frame!==f || visible.length!==seg.layers.length || !visible.length ||
            visible.some(s=>!s.mesh.material.map?.image?.width || (attack && !s.mesh.material.opacity)))
          throw Error([hero,name,f,"broken sprite"].join(" "));
        if (attack) {
          if (p.ghostGroup.children.length) throw Error("stale attack blend");
          totals.strikes++;
        }
        totals.frames++;
        if(column>=0 && f===capture[column]){
          const x=114+222*column;
          ctx.fillStyle=i%2?"#20364a":"#273e52";
          ctx.fillRect(x,y,216,171);
          renderer.render(scene,cam);
          ctx.drawImage(renderer.domElement,x+4,y+3);
          const pixels=ctx.getImageData(x+4,y+3,206,162).data;
          if(new Set(new Uint32Array(pixels.buffer)).size<300) throw Error("blank pose "+hero+name);
          ctx.fillStyle="#abbaca"; ctx.font="11px monospace";
          ctx.fillText("f"+f,x+7,y+160);
        }
        p.update(1);
      }
      if(p.frame!==Math.max(0,clip.loopStart)) throw Error(hero+" bad loop "+name);
    }
    p.dispose();
    textures.forEach(t=>t?.dispose());
  }
  renderer.dispose();
  return totals;
}

try {
  // Area06_a_05 descends below the global datum. A horizontal shot
  // must stay alive after it clears the emitter at this elevation.
  await go("?campaign=mercedes&node=17&mode=explore");
  await ev("__test.place(1450,-442)");
  await tick(2);
  await key("ArrowRight",true);await tick(3);await key("ArrowRight",false);
  assert.ok((await tick(12)).y<-400);
  await key("KeyJ",true);await tick(2);await key("KeyJ",false);
  await tick(8);
  assert.equal((await motion()).bolts,1,"shot below world zero");
  await tick(55);
  assert.equal((await motion()).bolts,0);
  console.log("PASS deep stage shot and expiry");
  await controls();
  await exercise();
  await resize(1440,940);
  const counts=await ev("("+inspect.toString()+")()");
  assert.deepEqual([counts.frames,counts.segments],[11167,2182]);
  await shot("hero-motion");
  assert.deepEqual(b.errors,[]);
  console.log("PASS fixed-step animation slots, rendered samples and loop points",counts);
} finally { await b.close(); }
