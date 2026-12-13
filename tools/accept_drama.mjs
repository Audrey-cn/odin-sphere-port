#!/usr/bin/env node
// ODIN_CDP and ODIN_ORIGIN refer to a dedicated test browser and local game.
// --all samples each scene at its first speech cue or the midpoint if silent.
import assert from "node:assert/strict";
import {setTimeout as delay} from "node:timers/promises";
import {openGame} from "./playtest_browser.mjs";

const browser=await openGame();
const {go,ev,wait,send,resize,shot}=browser;
async function click(selector) {
  const pos=await ev(`(r=>({x:r.x+r.width/2,y:r.y+r.height/2}))(
    document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect())`);
  for (const type of ["mousePressed","mouseReleased"]) {
    await send("Input.dispatchMouseEvent",{type,button:"left",clickCount:1,...pos});
  }
}
const root="document.getElementById('theatre')";
const selector="#theatre select";
const seek=frame=>ev(`(()=>{
  const slider=document.querySelector('#theatre input');
  slider.value=${frame};
  for(const type of ["input","change"]) slider.dispatchEvent(new Event(type,{bubbles:true}));
  return Number(slider.value);
})()`);
const state=()=>ev(`({...(${root}.dataset),audio:__test.audio(),
  text:document.querySelector('#theatre .captions').getAttribute('aria-label')})`);
const loaded=id=>wait(`${root}?.dataset.id===${JSON.stringify(id)}`,30000);

async function choose(id) {
  await ev(`(s=>{s.value=${JSON.stringify(id)};s.dispatchEvent(new Event("change"));})(
    document.querySelector("${selector}"))`);
  await loaded(id);
}
const samples=[
  ["A1_2_1",154,"gwendolyn/SHOUT_C_TALK"],
  ["B0_2_2",225,"king/"],
  ["C0_2_2",302,"matthew/"],
  ["D0_2_2",830,"oswald/STAND_C"],
  ["E0_2_2",213,"velbet/"],
  ["A0_2_2",195,"grizelda_a/"],
  ["A1_6_1",350,"valkyie_a/KNEEL_TALK"],
  ["F4_2_4",480,"ValentineKing/"],
];
try {
  await resize(960,540);
  await go("?menu=1");
  await click("#library [data-drama]");
  await loaded("A1_2_1");
  await wait("__test.audio().voiceId==='A1_2_1_0' && __test.audio().playing && __test.audio().voice>.25");
  assert((await state()).audio.drama);
  const ids=await ev(`[...document.querySelector('${selector}').options].map(o=>o.value)`);
  assert(ids.length===209 && new Set(ids).size===ids.length);
  assert.deepEqual(ids.slice(0,4),["A0_2_3","A0_2_2","A0_2_4","A0_6_1"]);
  assert.match(await ev(`document.querySelector('${selector}').options[0].text`),/科爾德隆戰爭/);
  for(const [id,t,pose] of samples) {
    if(id!==samples[0][0]) await choose(id);
    await wait("__test.audio().voiceId==='"+id+"_0' && __test.audio().playing");
    await click("#theatre .play");
    await seek(t);
    const row=await state();
    assert.equal(row.playing,"false");
    assert.equal(row.audio.playing,false);
    assert.equal(+row.frame,t);
    assert(row.text,id+" has no text");
    assert(row.cast.includes(pose),id+" expected "+pose+" in "+row.cast);
    if (id==="A1_2_1") {
      const button="#theatre .lang";
      if (!await ev("document.querySelector('#theatre .lang').hidden")) {
        await click(button);
        assert.notEqual((await state()).text,row.text);
        await click(button);
      }
      await seek(1250);
      assert((await state()).cast.includes("robin/BIRD_FLY"));
      await seek(4180);
      assert((await state()).cast.includes("gwendolyn/DRAMA_CRY"));
      await seek(t);
    }
    await shot("theatre-"+id);
    await click("#theatre .play");
    await wait("__test.audio().playing && __test.audio().voice>"+(t/60+.08));
    await wait("Number("+root+".dataset.frame)>"+t);
    console.log("PASS",id,t,pose);
  }
  await click("#theatre .mute");
  const before=+(await state()).frame;
  await wait("Number("+root+".dataset.frame)>"+(before+4));
  assert.equal((await state()).audio.enabled,false);
  await click("#theatre .mute");
  await wait("__test.audio().playing");
  await resize(390,844,true);
  await wait(root+".dataset.playing==='false' && !__test.audio().playing");
  const stopped=(await state()).frame;
  await delay(300);
  assert.equal((await state()).frame,stopped);
  await resize(844,390,true);
  await wait("__test.audio().playing && "+root+".dataset.playing==='true'");
  await shot("theatre-landscape");
  if(process.argv.includes("--all")) {
    const empty=[];
    const silent=[];
    const translations=await ev(`fetch("../../data/web/drama/manifest.json").then(r=>r.json()).then(
      m=>m.subtitles ? fetch("../../data/web/drama/"+m.subtitles+".json").then(r=>r.json()).then(t=>t.scenes) : {})`);
    for(const [i,id] of ids.entries()) {
      if (i%25===0) console.log("Sampling",i+1,id);
      await choose(id);
      const [t,seq,original,voice]=await ev(`fetch("../../data/web/drama/${id}.json").then(r=>r.json()).then(
        d=>{
          if(d.intertitles) {
            const c=d.intertitles[0];
            return [c[0]+Math.floor(c[1]/2),c[3],"",d.audio];
          }
          if(!d.cues.length) return [Math.floor(d.frames/2),null,"",d.audio];
          const t=Math.floor(d.cues[0][0]+d.cues[0][1]/2);
          const cue=d.cues.findLast(c=>c[0]<=t);
          return [t,cue[3],cue[4],d.audio];
        })`);
      if (seq===null || id.startsWith("G0_")) silent.push(id);
      if (seq===null || id.startsWith("G0_") || id.startsWith("F6_2_2_"))
        await wait("__test.audio().voiceId==="+JSON.stringify(voice)+" && __test.audio().playing");
      await click("#theatre .play");
      await seek(t);
      const row=await state();
      if(!row.cast) empty.push(id);
      assert.equal(row.id,id);
      assert.equal(row.text,translations[id]?.[seq] || original,id+" first caption");
      assert.equal(await ev("document.querySelector('#theatre .lang').hidden"),!translations[id],id+" language");
      assert.equal(+row.frame,t);
      if (seq===null || id.startsWith("G0_") || ["F6_1_2","F6_2_2_B","F6_2_3"].includes(id)) await shot("theatre-"+id);
      if (id==="F6_2_3") {
        assert(!row.cast.includes("dummy_B/BLACK"),"opening obscured by opaque mask");
        assert(row.cast.includes("Velbet_P/") && row.cast.includes("cornelius_P/"));
      }
      if (id==="A0_2_3") {
        await seek(1074);
        assert((await state()).cast.includes("gwendolyn/MOVE_1_2"),"missing running lead after MOVE2");
        await shot("theatre-A0_2_3-running");
      }
      if (id==="F6_2_2_A" || id==="F6_2_2_B") {
        await seek(1050);
        assert((await state()).cast.includes("staff/N_00"),id+" credits out of view");
        assert(await ev("document.querySelector('#theatre .captions').classList.contains('above')"),
          id+" captions cover the credits");
        await shot("theatre-"+id+"-credits");
      }
      if (id==="B0_2_3") {
        // A letter is read by dummy_a. The first actual actor enters at f1500.
        await seek(1630);
        assert((await state()).cast.includes("velbet/"));
      }
    }
    assert.deepEqual(silent.sort(),["A0_2_3","G0_2_1","G0_3_1","G0_4_1","G0_5_1"]);
    assert.deepEqual(empty.sort(),["B0_2_3"]);
    console.log("Loaded",ids.length,"scenes,",Object.keys(translations).length,"with translations. Empty first-dialogue casts:",empty);
  }
  await click("#theatre .leave");
  await wait("!"+root+" && !__test.audio().drama");
  assert.equal(await ev("document.getElementById('library').inert"),false);
  for (const [id,hero,rig] of [["F1_2_1","oswald","oswald_event02"],
          ["F2_2_1","mercedes","mercedes_event01"],["F2_2_1","velvet","velbet_event01"]]) {
    await ev(`import("./js/drama.js").then(({openDrama})=>{openDrama({id:"${id}",hero:"${hero}",autoClose:true});})`);
    await loaded(id);
    assert.equal((await state()).playcha,rig);
    await click("#theatre .leave");
    await wait("!"+root);
  }
  console.log("PASS three alternate playcha bindings");
  for (const [id,voice,offset,fin] of [
    ["StaffRollTrue","OS_M111_RE",94.5,"FIN2"],["StaffRollComplete","OS_M112_RE",0,"FIN3"]
  ]) {
    await ev(`(async()=>{
      const {enterDramaAudio}=await import("./js/sfx.js");
      const {openDrama}=await import("./js/drama.js");
      enterDramaAudio(true);
      openDrama({id:"${id}",autoClose:true}).then(()=>enterDramaAudio(false));
    })()`);
    await loaded(id);
    await wait(`__test.audio().voiceId==="${voice}" && __test.audio().playing && __test.audio().voice>${offset+.1}`);
    const s=await state();
    assert(Math.abs(+s.frame-(s.audio.voice-offset)*60)<50);
    await click("#theatre .play");
    const scan=async frame=>{
      const count=await ev(`(()=>{
        const slider=document.querySelector('#theatre input');
        slider.value=${frame};
        slider.dispatchEvent(new Event("change"));
        const canvas=document.createElement("canvas");
        canvas.width=320;canvas.height=180;
        const ctx=canvas.getContext("2d");
        ctx.drawImage(document.querySelector("#theatre .film"),0,0,320,180);
        const pixels=ctx.getImageData(80,30,160,120).data;
        let lit=0;
        for(let i=0;i<pixels.length;i+=4)
          if(Math.max(pixels[i],pixels[i+1],pixels[i+2])>128) lit++;
        return lit;
      })()`);
      assert(count>25,id+" frame "+frame+" lacks visible foreground");
      assert.equal(await ev('getComputedStyle(document.querySelector("#theatre .shade")).opacity'),"0");
    };
    await scan(1500);
    assert((await state()).cast.includes("ANIME_00"));
    await shot(id+"-cast");
    // At 19500, FIN3 is 567 frames in, between the 541-frame blackout
    // and the appearance of its second illustration.
    await scan(fin==="FIN3"?20300:19500);
    assert((await state()).cast.includes(fin));
    await shot(id+"-fin");
    if (id==="StaffRollTrue") await click("#theatre .leave");
    else await seek(99999);
    await wait("!"+root+" && !__test.audio().drama && !__test.audio().playing");
    console.log("PASS",id,voice,fin);
  }
  if (process.argv.includes("--all")) {
    const opening=await ev(`(async()=>{
      const [THREE,{loadTitleReel}]=await Promise.all([
        import("./vendor/three.module.js"),import("./js/drama.js")
      ]);
      const renderer=new THREE.WebGLRenderer();
      renderer.setSize(640,360);
      const style=renderer.domElement.style;
      try {
        const reel=await loadTitleReel({renderer});
        const samples=[0,500,1500,1810,2250,3040,3520,4750,6390].map(t=>{
          const {visible}=reel.show(t);
          return {visible:visible.join(" "),opacity:style.opacity,draws:renderer.info.render.calls};
        });
        reel.dispose();
        return {frames:reel.frames,samples,opacity:style.opacity};
      } finally {
        renderer.dispose();
        renderer.forceContextLoss();
      }
    })()`);
    const shots=opening.samples;
    assert.equal(opening.frames,6390);
    assert.equal(opening.opacity,"");
    assert.equal(shots[0].opacity,"0");
    assert.equal(shots.at(-1).opacity,"0");
    assert(shots[1].visible.includes("op_press_start/PRESS"));
    assert(!shots[3].visible.includes("op_press_start/PRESS"));
    for (const [i,pose] of [[2,"gwendolyn/WALK_END"],[4,"cornelius/SMILE_B"],
           [5,"Mercedes/E_STAND_C_3"],[6,"Oswald/_ACT_A"],[7,"Velbet/E_CHAIN_1"]]) {
      assert(shots[i].visible.includes(pose),pose+" absent during title reel");
      assert.equal(shots[i].opacity,"1");
      assert(shots[i].draws>100);
    }
    console.log("PASS separate OP_0_0 title reel, five heroes, prompt and fades");
  }
  await send("Network.setBlockedURLs",{urls:["*drama/subtitles.json*"]});
  await click("#library [data-drama]");
  await loaded("A1_2_1");
  await wait("__test.audio().playing");
  await click("#theatre .play");
  await seek(154);
  assert(await ev("document.querySelector('#theatre .lang').hidden"));
  const ja=await ev('fetch("../../data/web/drama/A1_2_1.json").then(r=>r.json()).then(d=>d.cues.findLast(c=>c[0]<=154)[4])');
  assert.equal((await state()).text,ja);
  await click("#theatre .leave");
  await wait("!"+root+" && !__test.motion().viewingDrama");
  await send("Network.setBlockedURLs",{urls:[]});
  console.log("PASS missing local subtitles preserve original captions and audio");
  await click("#start");
  await loaded("A1_2_1");
  assert(await ev("document.querySelector('#theatre select').hidden"));
  await click("#theatre .leave");
  // During navigation the new document may not yet contain the library.
  await wait("location.search.includes('campaign=gwen') && window.__ready && !"+root+
    " && document.getElementById('library')?.checkVisibility()===false");
  console.log("PASS audio, seek, language, orientation, return, campaign skip");
} finally {
  await browser.close();
}
