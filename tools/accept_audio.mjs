#!/usr/bin/env node
// Real browser decoding and Web Audio playback in a disposable test context.
// Measure the effects mix upstream of a silent output. No microphone or OS mute.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {openGame} from "./playtest_browser.mjs";
import {readJsonDisk} from "./lib/disk-json.mjs";

const json = file => readJsonDisk(new URL("../data/web/audio/"+file,import.meta.url));
const bank = json("runtime.json").actions;
const otm=json("../action-audio.json").heroes;
const source = json("decoded/audio_manifest.json");
const waves = new Map(source.waveforms.filter(w=>w.container==="all_re").map(w=>[w.wave,w]));
const cues = new Map(source.cues.filter(c=>c.container==="all_re").map(c=>[c.name,c]));
assert.equal(Object.keys(bank.cues).length,[...cues.values()].filter(c=>c.notes.length).length);
for (const [name, choices] of Object.entries(bank.cues)) {
  const original = cues.get(name);
  const groups = new Map();
  assert([0,3,4,6].includes(original.sequence_type));
  for (const n of original.notes) {
    const k = original.sequence_type===0 ? 0 : n.track;
    if (!groups.has(k)) groups.set(k,[]);
    groups.get(k).push([n.wave,n.ms]);
  }
  const rows = [...groups.values()];
  if (original.sequence_type===6) {
    assert.equal(rows.length,2);
    assert.deepEqual(rows[1],rows[0],name);
    rows.pop();
  }
  assert.deepEqual(choices,rows,name);
}

assert.equal(Object.keys(bank.actors).length,5);
for (const [hero,actor] of Object.entries(bank.actors)) {
  const clips=json("../heroes/"+hero+"/hitbox.json").actions;
  for (const [i,[,,ground,air]] of actor.attack.entries()) {
    for (const [prefix,frame] of [["",ground],["AIR_",air]]) {
      const name=prefix+"ATTACK"+(i ? i+1 : "");
      const contact=clips[name].segs.find(s=>s.boxes.some(box=>
        hero==="mercedes" ? box.flags===3 : box.role==="hit"));
      assert.equal(frame,contact.start,hero+" "+name);
    }
  }
}

const b = await openGame({freezeAtStart:true});
const {ev,send,wait,go} = b;
const key = (code, down) => send("Input.dispatchKeyEvent",{type:down?"keyDown":"keyUp",code,key:code});
const tick = n => ev("__test.advance("+n+")");
const tap = async (code,n) => { await key(code,true); await tick(n); await key(code,false); };
const probe = `{
  window.probe = {peak:0, clips:[], tones:0};
  const original = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function(target,...args) {
    if (target===this.context.destination) {
      const mute=this.context.createGain();
      mute.gain.value=0;
      original.call(mute,target);
      original.call(this,mute);
      return target;
    }
    // The effects compressor now feeds the shared mono/stereo output.
    if (!(this instanceof DynamicsCompressorNode)) return original.call(this,target,...args);
    const meter = this.context.createAnalyser();
    // The first scene render can occupy the main thread for >200 ms.
    // Retain 683 ms at 48 kHz so a 90 ms fallback survives that first draw.
    meter.fftSize = 32768;
    original.call(this,meter);
    original.call(meter,target);
    const samples = new Float32Array(meter.fftSize);
    const timer = setInterval(()=>{
      meter.getFloatTimeDomainData(samples);
      let peak=probe.peak;
      for (const s of samples) peak=Math.max(peak,Math.abs(s));
      probe.peak=peak;
      if (peak>.08 || (probe.tones && peak>.001)) clearInterval(timer);
    },16);
    return target;
  };
  const tone = OscillatorNode.prototype.start;
  OscillatorNode.prototype.start = function(...args){
    const out = tone.apply(this,args);
    probe.tones++;
    return out;
  };
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function(...args){
    const out = start.apply(this,args);
    probe.clips.push([this.buffer.duration,args[0]]);
    return out;
  };
}`;

async function expectNotes(rows) {
  // A previous cue may still be scheduled on the audio clock. Count only
  // sources that start at or after the marker set by the caller.
  const fresh=`probe.clips.filter(c=>typeof c[1]!=="number" || c[1]>=(window.__t0??0)-0.002)`;
  const actual=await wait(fresh+".length>="+rows.length+" && "+fresh,5000);
  assert.equal(actual.length,rows.length,JSON.stringify({rows,actual,sfx:await ev("__test.sfx()")}));
  const sorted = rows.map(([wave,ms])=>{
    const w=waves.get(wave);
    return [w.samples/w.rate,ms];
  }).sort(([a],[b])=>a-b);
  actual.sort(([a],[b])=>a-b);
  for (const [i,[duration]] of actual.entries())
    assert.ok(Math.abs(duration-sorted[i][0])<0.002,"wrong decoded waveform");
  return actual;
}

try {
  await send("Page.addScriptToEvaluateOnNewDocument",{source:probe});
  await b.resize(1280,720);
  for (const [hero,actor] of Object.entries(bank.actors)) {
    await go("?practice=1&char="+hero+"&scene=none&bgm=off");
    await wait("__test.audio().loaded");
    await ev("__test.clearEnemies(); __test.clearProps(); __test.place(-650);true");
    const starts=otm[hero].ATTACK.filter(([frame,id,,,flag])=>id>31 && !flag && frame<15);
    const names=starts.map(row=>row[2]);
    assert(starts.length>=2);
    // Boot/room cues may still be decoding when the first attack starts.
    // Clear only the measurement window, never the playback path (v1.6).
    await ev("probe.clips=[]; window.__t0=__test.sfx().now??0");
    await wait("__test.sfx().pendingSamples===0",3000);
    await tap("KeyJ",Math.max(...starts.map(row=>row[0])));
    await expectNotes(names.flatMap(k=>bank.cues[k][0]));
    const peak=await wait("probe.peak>0.08 && probe.peak",5000);
    assert.equal(await ev("probe.tones"),0,"unexpected synthesized attack");
    console.log("PASS",hero,names,"peak",peak.toFixed(3));
    await tick(90);
    await ev("import('./js/sfx.js').then(m=>{window.sounds=m})");
    for (const [i,[weapon,effort]] of actor.attack.entries()) {
      await ev("probe.clips=[]; window.__t0=__test.sfx().now??0; sounds.play('attack',"+(i+1)+",true)");
      await expectNotes([...bank.cues[weapon][0],...bank.cues[effort][0]]);
    }
    for (const event of ["hurt","ko","wake"]) {
      const choices=bank.cues[actor[event]];
      for (const notes of [...choices,choices[0]]) {
        await ev("probe.clips=[]; window.__t0=__test.sfx().now??0; sounds.play("+JSON.stringify(event)+")");
        const actual=await expectNotes(notes);
        if (notes.length===2 && notes[1][1]>100) {
          const gap=Math.abs(actual[0][1]-actual[1][1])*1000;
          assert.ok(Math.abs(gap-notes[1][1])<10,"lost note delay for "+actor[event]);
        }
      }
    }
  }

  await go("?campaign=gwen&mode=explore");
  await wait("__test.audio().loaded");
  await tap("ArrowRight",16);
  await tick(2);
  await tap("ArrowRight",2);
  await tick(1);
  await tap("ArrowRight",12);
  await tick(2);
  await tap("Space",2);
  await tick(90);
  const stats=await ev("__test.sfx()");
  for (const action of ["step","run","jump","land"]) assert.ok(stats[action]>0,action);
  assert(!stats.dash,"no extra jump cue on double tap");
  await wait("__test.audio().samples >= 6");
  await ev("import('./js/sfx.js').then(m=>{window.sounds=m})");
  for (const [action,detail] of [["guard"],["hit","elfknight"],["kill","brigand"],
       ["enemyAttack","boss_ordyne"],["door","1_Valentine"],["select"],["confirm"],["cancel"],["menu"]]) {
    await ev("probe.clips=[]; sounds.play(..."+JSON.stringify([action,detail])+")");
    const id=detail?.replace(/^boss_/,"");
    const names=[(action==="door" ? bank.common.door_Valentine : bank.common[action])[0],bank.foes[id]?.[action]];
    await expectNotes(names.filter(Boolean).flatMap(name=>bank.cues[name][0]));
  }
  await ev("sounds.pauseAudio(true); sounds.play('attack',2)");
  assert.equal((await ev("__test.audio()")).effects,0);
  await ev("probe.clips=[]; sounds.pauseAudio(false); sounds.play('attack',2); sounds.toggleAudio(); sounds.play('attack',2)");
  assert.equal((await ev("__test.audio()")).effects,0);
  assert.equal((await ev("__test.audio()")).enabled,false);
  assert.equal(await ev("probe.clips.length"),0,"late PCM started after mute");
  await ev("sounds.toggleAudio()");
  console.log("PASS movement, impacts, enemies, menus, pause, mute");

  await send("Network.setBlockedURLs",{urls:["*/data/web/audio/*"]});
  await go("?campaign=gwen&mode=explore");
  await tap("KeyJ",2);
  assert.equal((await ev("__test.audio()")).loaded,false);
  assert.ok((await ev("__test.sfx()")).attack>0);
  const peak=await wait("probe.peak>0.001 && probe.peak",5000);
  assert.equal(await ev("probe.tones"),1,"expected one synthesized attack");
  assert.equal(await ev("probe.clips.length"),0);
  assert.deepEqual(b.errors,[]);
  console.log("PASS missing pack fallback, peak",peak.toFixed(5),Object.keys(bank.cues).length,"source cue recipes");
} finally {
  await b.close();
}
