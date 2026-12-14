#!/usr/bin/env node
// A disposable Chapter 4 save with just enough coins for two meals. Use the
// regular map, village doors and menu inputs. No direct calls into sfx.js.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {openGame} from "./playtest_browser.mjs";
import {activateDoor} from "./playtest_door.mjs";
import {readJsonDisk} from "./lib/disk-json.mjs";

const read=name=>readJsonDisk(new URL("../data/web/"+name+".json",import.meta.url));
const bank=read("audio/runtime"),art=read("village/art"),dishes=read("village/dishes");
const otm=read("action-audio");
const hero=otm.heroes.gwen;
const bite=read("cooking/gwen/gwen").anims.HT_EAT_A1.endFrame;
const menu=name=>art.cues[name][0].cue;
const foot=slot=>otm.surfaces[slot][1];
const wave=id=>"decoded/all_re/"+String(id).padStart(4,"0")+".m4a";

// Trace each fetch through the real decoder so two equal-length samples
// cannot be mistaken for each other. Meter each source after its gain and
// silence only this page's final output. NPCs normally use direct HTML audio.
function installMeters(){
  const files=new WeakMap(),connected=new WeakSet(),meters=[];
  const path=url=>new URL(url).pathname.split("/data/web/audio/")[1];
  const bytes=Response.prototype.arrayBuffer,decode=BaseAudioContext.prototype.decodeAudioData;
  Response.prototype.arrayBuffer=async function(){
    const buf=await bytes.call(this);
    files.set(buf,path(this.url));
    return buf;
  };
  BaseAudioContext.prototype.decodeAudioData=async function(buf,...args){
    const audio=await decode.call(this,buf,...args);
    files.set(audio,files.get(buf));
    return audio;
  };
  let context;
  const wire=AudioNode.prototype.connect;
  AudioNode.prototype.connect=function(dest,...args){
    if (dest===this.context.destination){
      context=this.context;
      const mute=context.createGain();
      mute.gain.value=0;
      wire.call(this,mute);
      wire.call(mute,dest);
      return dest;
    }
    if (this instanceof MediaElementAudioSourceNode || this instanceof AudioBufferSourceNode){
      const media=this.mediaElement,file=media?path(media.src):files.get(this.buffer);
      if (media) connected.add(media);
      const meter=this.context.createAnalyser();
      // Retain short clicks while chapter changes occupy the main thread.
      meter.fftSize=32768;
      wire.call(dest,meter);
      const row={file,media,peak:0};
      meters.push(row);
      const data=new Float32Array(meter.fftSize);
      const timer=setInterval(()=>{
        meter.getFloatTimeDomainData(data);
        for (const n of data) row.peak=Math.max(row.peak,Math.abs(n));
        if (row.peak>.001 || (media?!media.src || media.ended:!this.buffer)) clearInterval(timer);
      },16);
      if (!media) this.addEventListener("ended",()=>setTimeout(()=>clearInterval(timer),100));
    }
    return wire.call(this,dest,...args);
  };
  const play=HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play=function(...args){
    if (!connected.has(this) && path(this.src)?.startsWith("decoded/npc_re/")){
      const gain=context.createGain();
      context.createMediaElementSource(this).connect(gain);
      gain.connect(context.destination);
    }
    return play.apply(this,args);
  };
  window.audioRows=()=>meters.map(({media,file,peak})=>({
    file,peak,active:media && !media.paused,seconds:media?.currentTime
  }));
}

process.env.ODIN_CDP||="http://127.0.0.1:19327";
const b=await openGame({freezeAtStart:true});
const {ev,send,go,wait}=b;
const tick=n=>ev("__test.advance("+n+",false)");
const mark=()=>ev("audioRows().length");
const status=()=>ev("__test.audio()");
async function tap(...codes){
  for (const code of codes) for (const type of ["keyDown","keyUp"])
    await send("Input.dispatchKeyEvent",{type,code,key:code});
}
async function cue(name,action){
  const [notes,...variants]=bank.actions.cues[name];
  assert.equal(variants.length,0,"expected fixed notes "+name);
  const files=notes.map(n=>wave(n[0])).sort();
  // B (test sync): setup keys such as the pause-map button play their own
  // confirmation cue. Its first-use wave is still decoding when this cue is
  // measured, so the source connects after mark() and would be counted here.
  // Solely fixing the measurement window; the runtime still plays each cue
  // once per input, as the synchronous __test.sfx() counts show.
  await wait("__test.sfx().pendingSamples===0",3000);
  const start=await mark();
  await action();
  await wait("audioRows().slice("+start+").filter(r=>r.peak>.00001 && "+
    JSON.stringify(files)+".includes(r.file)).length>="+files.length,5000);
  const rows=await ev("audioRows().slice("+start+").filter(r=>"+JSON.stringify(files)+".includes(r.file))");
  assert.deepEqual(rows.map(r=>r.file).sort(),files,name);
}
async function music(role,...ids){
  const files=ids.map(id=>bank.bgm[id]).sort();
  const rows=await wait("(()=>{const a=audioRows().filter(r=>r.active);return a.length==="+files.length+
    " && a.every(r=>r.seconds>.12 && r.peak>.00001) && a})()",8000);
  assert.deepEqual(rows.map(r=>r.file).sort(),files);
  const audio=await status();
  assert.deepEqual([audio.musicRole,audio.musicId,audio.ambience],[role,ids[0],ids[1]]);
  assert(!audio.voiceId,"voice leaked across rooms");
  console.log("PASS",role,ids.join("+"),"peaks",rows.map(r=>r.peak.toFixed(5)).join(", "));
}
async function speak(id,action){
  const {voice}=dishes.dialogue[id],file=bank.npc[voice];
  const start=await mark();
  await action();
  const audio=await status();
  assert.equal(audio.voiceId,voice);
  const row=await wait("audioRows().slice("+start+").find(r=>r.active && r.file==="+JSON.stringify(file)+
    " && r.seconds>.1 && r.peak>.0001)",5000);
  const active=await ev("audioRows().filter(r=>r.active).map(r=>r.file)");
  assert.deepEqual(active.sort(),[file,bank.bgm[audio.musicId],bank.bgm[audio.ambience]].sort());
  return row;
}
async function stage(phase,chef=null){
  const k=await ev(`(()=>{
    for (let i=0;i<=2000;i++){
      const k=__test.inventory().kitchen;
      if (k?.phase==="${phase}" && (!${JSON.stringify(chef)} || k.chef===${JSON.stringify(chef)})) return k;
      __test.advance(1,false);
    }
  })()`);
  assert(k,"missing phase "+phase+" "+(chef||""));
  return k;
}
async function notes(rows){
  let prev=0;
  for (const [frame,name] of rows.sort(([a],[b])=>a-b)){
    assert(frame>prev);
    await tick(frame-prev-1);
    await cue(name,()=>tick(1));
    prev=frame;
  }
}
const room=scene=>wait('!__test.route().switching && __test.route().scene==="'+scene+'"');
const town=async()=>{await room("Area40");await music("town","BGM19","AMB27");};
async function dine(scene,door,role,recipe,down){
  await activateDoor(b,door);
  await room(scene);
  const spec=art.rooms[scene],server=art.characters.find(c=>c.id===spec.server);
  await music(role,...spec.music.ids);
  // The initial walk has already advanced once in DiningRoom.enter().
  assert.equal(await ev("__test.inventory().kitchen.frame"),0);
  await notes(hero.WALK.map(([frame,slot])=>[frame-1,foot(slot)]));
  await tick(79-(await ev("__test.inventory().kitchen.frame")));
  assert.equal((await status()).voiceId,null);
  const voices=[];
  voices.push(await speak(977,()=>tick(1)));
  voices.push(await speak(981,()=>stage("ask")));
  await cue(menu("PRICE_3"),()=>stage("menu"));
  await cue(menu("PRICE_3"),()=>tap("KeyE"));
  await cue(menu("PRICE_3"),()=>tap("KeyQ"));
  for (let i=0;i<down;i++) await cue("ON_MEMORY_0804",()=>tap("ArrowDown"));
  assert.equal(await ev("document.querySelector('#cookMenu').dataset.recipe"),String(recipe));
  await cue(menu("SELECT_2"),()=>tap("KeyF"));
  await cue(menu("SELECT_3"),async()=>voices.push(await speak(983,()=>tap("KeyF"))));
  const steps=clip=>server.steps[clip].map(n=>[n.frame,foot(n.slot)]);
  await stage("fetch","MOVE_B");
  await notes(steps("MOVE_B"));
  await cue("ON_MEMORY_0820",()=>stage("serve"));
  await notes(steps("MOVE_D"));
  await stage("present","MOVE_D_DISH");
  await notes(steps("MOVE_D_DISH"));
  voices.push(await speak(984,()=>stage("wait")));
  await stage("place","DISH_1");
  await notes(steps("DISH_1"));
  const first=await stage("bite","DISH_2");
  assert.equal(first.pose,"HT_EAT_A1");
  // Returning to the counter and the first bite overlap.
  await notes([...steps("DISH_2"),...hero.HT_EAT_A2.map(([frame,,name])=>[frame+bite,name])]);
  assert.equal(await ev("__test.inventory().kitchen.pose"),"HT_EAT_A2");
  await stage("receipt");
  voices.push(await speak(985,()=>stage("ask")));
  await cue(menu("PRICE_3"),()=>stage("menu"));
  await cue("ON_MEMORY_0806",()=>tap("KeyK"));
  await cue(menu("PRICE_4"),async()=>voices.push(await speak(986,()=>tap("KeyF"))));
  await tick(500);
  await town();
  console.log("PASS",spec.server,recipe,"WALK, MOVE_B/D, MOVE_D_DISH, DISH_1/2, eating OTM, menu, NPC peaks",
    voices.map(v=>v.peak.toFixed(4)).join(", "));
}

try {
  await send("Page.addScriptToEvaluateOnNewDocument",{source:"("+installMeters.toString()+")()"});
  await b.resize(960,540);
  await go("?campaign=gwen&chapter=4");
  await ev(`{
    const key="odin.room.1.gwen",save=JSON.parse(localStorage.getItem(key));
    save.inventory.coins={415:3};
    localStorage.setItem(key,JSON.stringify(save));
  }`);
  await go("?campaign=gwen&resume=1");
  await wait("__test.audio().loaded && __test.audio().musicId");
  await tap("KeyM","KeyM");
  await cue("ON_MEMORY_0805",()=>tap("KeyF"));
  await wait("document.querySelector('#worldAtlas section')?.dataset.chapter==='4'");
  await music("worldMap","BGM04");
  await tick(9);
  assert(!await ev("__test.sfx().GWENDLYN_0191"));
  await cue("GWENDLYN_0191",()=>tick(1));
  await cue("ON_MEMORY_0804",()=>tap("KeyQ"));
  await cue("ON_MEMORY_0809",()=>tap("KeyJ"));
  await cue("ON_MEMORY_0804",()=>tap("KeyE"));
  await tap("KeyJ","KeyF");
  await town();
  await dine("Area37","PORTAL00","restaurant",693,1);
  await dine("Area36","PORTAL02","cafe",660,2);
  assert.deepEqual(await ev("__test.inventory().coins"),{});
  await activateDoor(b,"PORTAL01");
  await wait("document.querySelector('#worldAtlas section')?.dataset.chapter==='4'");
  await music("worldMap","BGM04");
  assert.deepEqual(b.errors,[]);
} catch(error) {
  console.error(error,b.errors);
  console.error(await ev("({audio:__test.audio(),k:__test.inventory().kitchen,sfx:__test.sfx(),rows:audioRows().slice(-10)})").catch(()=>null));
  process.exitCode=1;
} finally {await b.close();}
