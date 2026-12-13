#!/usr/bin/env node
// Local browser only. Measure HTMLMediaElement output via Web Audio before a
// silent test destination. Neither a microphone nor an OS volume change.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {openGame} from "./playtest_browser.mjs";
import {readJsonDisk} from "./lib/disk-json.mjs";

const audio = path=>readJsonDisk(new URL("../data/web/audio/"+path,import.meta.url));
const map=audio("bgm.json"), bank=audio("runtime.json");
assert.equal(map.schema,"os-bgm@1");
assert.equal(Object.keys(map.areas).length,8);
assert.deepEqual(map.pairs[45],["BGM38"]);
assert.deepEqual(map.pairs[3],["BGM03"]);
assert.deepEqual(map.pairs[11],["BGM14","AMB07"]);
for (const chapters of Object.values(map.chapters)) {
  assert.equal(Object.keys(chapters).length,7);
  for (const data of Object.values(chapters)) {
    for (const role of ["home","rest","battle","mid","boss"]) {
      const ids=map.pairs[data[role]];
      assert.ok(ids?.length);
      for (const id of ids) assert.ok(bank.bgm[id],id);
    }
  }
}

const b=await openGame({freezeAtStart:true});
const {ev,send,wait,go}=b;
const key=async code=>{
  for (const type of ["keyDown","keyUp"]) await send("Input.dispatchKeyEvent",{type,code,key:code});
};
const setScene=scene=>ev("snd.setMusicScene("+JSON.stringify(scene)+")");
const status=()=>ev("__test.audio()");
const load=async query=>{
  await go(query);
  await ev("import('./js/sfx.js').then(s=>{window.snd=s;})");
};
const probe=`{
  window.musicMeters=[];
  const make=AudioContext.prototype.createMediaElementSource;
  AudioContext.prototype.createMediaElementSource=function(media) {
    const input=make.call(this,media);
    // NPC and event streams also use Web Audio for their own independent
    // level. Count only the two score stems here, including their AMB layer.
    if (!media.src.includes("/decoded/bgm/")) return input;
    const meter=this.createAnalyser();
    input.connect(meter);
    const row={media,peak:0};
    musicMeters.push(row);
    const buf=new Float32Array(meter.fftSize);
    const timer=setInterval(()=>{
      if (!media.src) return clearInterval(timer);
      meter.getFloatTimeDomainData(buf);
      for (const f of buf) row.peak=Math.max(row.peak,Math.abs(f));
    },16);
    return input;
  };
  const wire=AudioNode.prototype.connect;
  AudioNode.prototype.connect=function(dest,...args) {
    if (this.context.destination!==dest) return wire.call(this,dest,...args);
    const mute=this.context.createGain();
    mute.gain.value=0;
    wire.call(this,mute);
    wire.call(mute,dest);
    return dest;
  };
}`;
async function expect(id, layer) {
  await wait(`__test.audio().musicId==="${id}" && __test.audio().musicPlaying && __test.audio().music>0.12`);
  const a=await status();
  assert.equal(a.ambience,layer);
  assert.equal(a.ambiencePlaying,!!layer);
  assert.ok(a.track.startsWith(bank.bgm[id].split("/").pop()),id);
  const rows=await wait("musicMeters.filter(r=>!r.media.paused).length==="+(layer?2:1)+
    " && musicMeters.filter(r=>!r.media.paused).every(r=>r.peak>0.0001) && musicMeters.filter(r=>!r.media.paused).map(r=>r.peak)");
  console.log("PASS",a.musicRole,id,layer||"",rows.map(x=>x.toFixed(3)).join(" "));
}
async function silent() {
  const a=await status();
  assert.ok(!a.musicPlaying && !a.ambiencePlaying);
  assert.equal(await ev("musicMeters.filter(r=>!r.media.paused).length"),0);
}

try {
  await send("Page.addScriptToEvaluateOnNewDocument",{source:probe});
  await b.resize(1280,720);
  await load("?campaign=gwen&mode=explore");
  await wait("__test.audio().musicId");
  assert.equal((await status()).musicPlaying,false);
  await setScene({library:true});
  await key("KeyJ");
  await expect("BGM38");
  await setScene({library:true,books:true});
  await expect("BGM03");
  await setScene({chapter:"Tutorial"});
  await expect("BGM28");
  await setScene({chapter:"Tutorial",battle:true});
  await expect("BGM12","AMB05");
  const finaleMusic=[["BGM22","AMB21"],["BGM16","AMB20"],["BGM15","AMB21"],["BGM26","AMB15"],["BGM04","AMB23"]];
  for (const [finalBattle,tracks] of finaleMusic.entries()) {
    await setScene({chapter:"Ragnarok",battle:true,exit:true,finalBattle,prophecy:true});
    await expect(...tracks);
  }
  await setScene({chapter:"Ragnarok",battle:true,exit:true,finalBattle:4,prophecy:false});
  await expect("BGM20","AMB22");
  const a1={chapter:"1_Valentine",id:"Area04_09"};
  await setScene(a1);
  await expect("BGM47","AMB06");
  const before=(await status()).music;
  await setScene({...a1,id:"Area54_a_19"});
  assert.ok((await status()).music>=before,"same music must not restart");
  await setScene({...a1,levelRaw:3});
  await expect("BGM37","AMB06");
  await setScene({chapter:"7_Endelphia",id:"Area01_07"});
  await expect("BGM49","AMB01");
  await setScene({chapter:"7_Endelphia",battle:true});
  await expect("BGM50","AMB01");
  await setScene({...a1,battle:true});
  await expect("BGM12","AMB05");
  await setScene({...a1,battle:true,levelRaw:1});
  await expect("BGM11","AMB05");
  await setScene({...a1,battle:true,exit:true});
  await expect("BGM13","AMB15");
  await setScene({...a1,home:true});
  await expect("BGM18","AMB14");
  await ev("snd.pauseAudio(true)");
  await silent();
  const paused=(await status()).music;
  await ev("snd.pauseAudio(false)");
  await wait("__test.audio().music>"+(paused+.1));
  await ev("snd.toggleAudio()");
  await silent();
  await ev("snd.toggleAudio();snd.enterDramaAudio(true);snd.narrate('A1_2_1_0',0,'event')");
  await wait("__test.audio().eventMix && __test.audio().voice>.1");
  await silent();
  await ev("snd.stopVoice();snd.enterDramaAudio(false)");
  await expect("BGM18","AMB14");
  assert.equal((await status()).playing,false);
  await ev("snd.selectMusic('BGM17')");
  await expect("BGM17");
  await setScene({...a1,battle:true});
  assert.equal((await status()).musicMode,"BGM17");
  const [start,end]=bank.loops.BGM17;
  await ev(`musicMeters.find(r=>!r.media.paused).media.currentTime=${end-.18}`);
  await wait(`__test.audio().music>=${start} && __test.audio().music<${start+1.5}`,5000);
  assert.ok((await status()).musicPlaying);
  await ev("snd.selectMusic('off')");
  await silent();
  await ev("snd.selectMusic('auto')");
  await expect("BGM12","AMB05");
  console.log("PASS pause, resume, mute, event master mix, manual override, source loop, off, auto");
  if (process.argv.includes("--rooms")) {
    await load("?menu=0&boot=0");
    await wait("!!document.querySelector('#pressStart')");
    await key("KeyJ");
    await wait("!!document.querySelector('#newGame')");
    await expect("BGM63");
    await key("Enter");
    await wait("document.getElementById('skipEntry')");
    await ev("__test.advance(320)");
    await wait("!!document.querySelector('#pick')");
    await expect("BGM03");
    await key("Escape");
    await expect("BGM63");
    await load("?campaign=gwen&node=2");
    await key("KeyJ");
    await expect("BGM12","AMB05");
    await key("Escape");
    await silent();
    assert.equal(await ev("document.querySelector('select[aria-label=背景音乐]').value"),"auto");
    const choose=id=>ev(`{
      const menu=document.querySelector('select[aria-label=背景音乐]');
      menu.value="${id}";
      menu.dispatchEvent(new Event("change"));
    }`);
    await choose("BGM09");
    await silent();
    await key("Escape");
    await expect("BGM09");
    await key("Escape");
    await choose("off");
    await key("Escape");
    await silent();
    await key("Escape");
    await choose("auto");
    await key("Escape");
    await expect("BGM12","AMB05");
    await load("?campaign=gwen&node=3");
    await key("KeyJ");
    await expect("BGM13","AMB15");
    // Audio unit test only. End the boss with a test hit, then enter the
    // chapter exit with gameplay keys and verify the in-place transition.
    await wait("__test.advance(2,false).enemies.length");
    await ev("__test.killEnemy(0);__test.advance(2,false)");
    await wait("__test.wave()?.done");
    await expect("BGM47","AMB06");
    await load("?campaign=gwen&mode=explore&node=3&cinema=1");
    const page=await b.loader();
    await key("ArrowRight");
    await expect("BGM47","AMB06");
    await send("Input.dispatchKeyEvent",{type:"keyDown",code:"ArrowRight",key:"ArrowRight"});
    assert.ok(await ev(`(()=>{
      const exit=__test.route().actions.find(x=>x.finish);
      for(let i=0;i<1000;i++) if(Math.abs(exit.x-__test.advance(1,false).x)<10) return true;
    })()`));
    await send("Input.dispatchKeyEvent",{type:"keyUp",code:"ArrowRight",key:"ArrowRight"});
    await key("KeyF");
    for (const id of ["A1_6_1","A1_6_2","A2_2_1"]) {
      await wait(`document.querySelector("#theatre")?.dataset.id==="${id}" &&
        __test.audio().eventMix && __test.audio().voice>.12`);
      await silent();
      await ev(`{
        const range=document.querySelector("#theatre input[type=range]");
        range.value=range.max;
        range.dispatchEvent(new Event("change"));
      }`);
    }
    await wait("__test.route().chapter==='2_Elrit' && !__test.route().switching");
    assert.equal(await b.loader(),page);
    await expect("BGM44","AMB09");
    console.log("PASS battle clear, A1 ending, A2 opening, chapter change without reload");
  }
  await send("Network.setBlockedURLs",{urls:["*/data/web/audio/bgm.json*"]});
  await load("?campaign=gwen&bgm=BGM02");
  await key("KeyJ");
  await expect("BGM02");
  await send("Network.setBlockedURLs",{urls:["*/data/web/audio/*"]});
  await load("?campaign=gwen&mode=explore");
  await key("KeyJ");
  await silent();
  assert.equal((await status()).loaded,false);
  assert.deepEqual(b.errors,[]);
  console.log("PASS no mapping / no audio pack");
} finally { await b.close(); }
