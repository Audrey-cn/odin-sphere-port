// Local FMBS GUI in the authored 800 × 450 coordinate space. HTML buttons are
// hit targets and accessible names only. No captured backgrounds or video.
import * as THREE from "../vendor/three.module.js";
import {createBoot,loadTitleLoop,titleHandoff} from "./boot.js";
import {skillTree,equipment} from "./growth.js";
import {archiveLevels} from "./archive.js";
import {progress,chooseHero,storeFinale} from "./finale.js";
import * as endings from "./story-flow.js";
import {gameHint,tutorialRoute,timeline,playback,seenScenes} from "./scenario.js";
import {Attic,CHAIR,SHELF,screenX} from "./attic.js";
import {stageView,loadTitleReel} from "./drama.js";
import {heroes, readSave} from "./campaign.js";
import {play, playCue, setMusicScene, audioStatus, enterDramaAudio, narrate} from "./sfx.js";

const $=id=>document.getElementById(id);
const ids=Object.keys(heroes);
const books=[...ids,"ragnarok","epilogue"];
const root="../../data/web/menu/";
const confirmKey=code=>["Enter","Space","KeyJ","KeyF","NumpadEnter"].includes(code);
const backKey=code=>["Escape","KeyK","Backspace"].includes(code);
const element=(parent,tag,cls,text)=>{
  const el=document.createElement(tag);
  el.className=cls;
  if (text) el.textContent=text;
  parent.append(el);
  return el;
};
function button(parent,id,label,click,cls="hotspot") {
  const el=element(parent,"button",cls);
  el.id=id;
  el.setAttribute("aria-label",label);
  el.onclick=()=>{ el.blur(); click(); };
  return el;
}

function prepare(rig) {
  for (const pose of rig.poses) for (const q of pose) {
    if (q.flags&4) q.solid=true;
  }
  if (rig.bank==="title") {
    // RE_BG track 7 and RE_TITLE_2 track 10 share this solid sky plate.
    const sky=rig.clips.RE_BG.tracks[7].keys[0][1];
    for (const q of rig.poses[sky]) if (q.solid && q.blend===2) q.credits=true;
    // The wipe stencil and transition overlays must not cover the final title.
    rig.clips.RE_TITLE_START.tracks.length=1;
    const intro=rig.clips.RE_TITLE_2;
    intro.tracks=intro.tracks.filter((_,i)=>i<=10 || i===12 || i===30);
  }
  if (rig.bank==="Interface") {
    const ink=new Set();
    for (const name of ["SELECT_YES_1","SELECT_NO_1"]) {
      const tracks=rig.clips[name].tracks;
      for (const tr of tracks) for (const [,pose] of tr.keys) ink.add(rig.poses[pose]);
      // The second track draws the ink circle. The last track is the quill.
      for (const [,pose] of tracks[1].keys) for (const q of rig.poses[pose]) q.blend=2;
    }
    for (const pose of rig.poses) for (const q of pose) {
      if (q.blend===2 && ink.has(pose)) q.credits=true;
      else if (q.blend===2) q.blend=0;
    }
  }

}
function rigView(renderer,version) {
  const view=stageView(renderer);
  const rigs=new Map();
  const load=names=>view.loadRigs(names,version,root,rig=>{
    prepare(rig);
    rigs.set(rig.bank,rig);
  });
  renderer.setPixelRatio(1);
  renderer.setSize(1280,720,false);
  return {load,paint:view.paint,rigs};
}

const elapsed=frames=>{
  const sec=Math.floor((Number.isSafeInteger(frames)?frames:0)/60);
  return [Math.floor(sec/3600),Math.floor(sec/60)%60,sec%60].map(n=>String(n).padStart(2,"0")).join(":");
};
const locations=["","冥界","冬角山脉","魔王城","瓦伦泰","泰坦尼亚","艾利特","妖精之森","火焰之国"];
function chapterName(save) {
  if (save.chapter==="Ragnarok") return "終焉";
  if (save.chapter==="Tutorial") return "序章　教學導覽";
  const [chapter,area]=save.chapter.split("_");
  const i=["","Endelphia","Winterhorn","Nebulapolis","Valentine","Titania","Elrit","Ringford","Volkenon"].indexOf(area);
  return "第 "+parseInt(chapter)+" 章"+(locations[i]?"　"+locations[i]:"");
}

export async function titleScreen({renderer,version,graph,flow,choose,start,resume,theatre}) {
  // A first-save confirmation unlocks browser audio before RE_TITLE.
  // Keep the automatic attic music silent until the actual entry.
  setMusicScene({boot:true});
  const host=$("library");
  host.classList.add("original");
  $("book").hidden=true;
  const stage=element(host,"div","game-stage");
  stage.append(renderer.domElement);
  const controls=element(stage,"div","menu-input");
  const bookInfo=element(stage,"div","book-fields");
  bookInfo.hidden=true;
  const {load,paint,rigs}=rigView(renderer,version);
  // Prefetch independently. Missing optional audio must not delay the title
  // or the attic, including a direct link to a saved book.
  const atticSounds={};
  fetch("../../data/web/attic-audio.json"+version).then(r=>r.ok?r.json():null).then(data=>{
    if (data?.schema==="odin-sphere-port/attic-audio@1") Object.assign(atticSounds,data);
  }).catch(()=>{});
  await load(["title"]);
  // The boot player interpolates toward the next stored FMBS pose. The
  // menu player interpolates from the previous one. Preserve the two-key
  // PRESS ANY BUTTON cycle on handoff, including the steady copyright line.
  const titleRig=rigs.get("title");
  // Direct links use the small GUI bake, which drops the transparent end
  // key. Restore the same 943..1003 shrink and fade as the full boot player.
  const wordmark=titleRig.clips.RE_TITLE_2.tracks.at(-2);
  const [at,full,curve]=wordmark.keys.at(-1);
  const gone=titleRig.poses.push(titleRig.poses[full].map(q=>({...q,stage:true,tint:"#ffffff00",
    dst:q.dst.map(p=>p.map(v=>v*.84/.89))})))-1;
  wordmark.keys=[[0,full,0],[at,gone,curve]];
  wordmark.hideEnd=true;
  const prompt=titleRig.clips.RE_TITLE_2.tracks.at(-1);
  const [bright,dim]=prompt.keys.slice(-2);
  for (const [,pose] of [bright,dim]) for (const q of titleRig.poses[pose]) q.stage=true;
  prompt.keys=[[0,bright[1],0],[bright[0],dim[1],bright[2]],[dim[0],bright[1],dim[2]]];
  const rows=["RE_NEWGAME","RE_LOAD","RE_MODE"];
  for (const [index,name] of rows.entries()) {
    const tracks=titleRig.clips[name+"_3"].tracks;
    // The selected row flashes every four frames. Translate FMBS
    // outgoing tweens to the menu player's incoming tween convention.
    const flash=tracks[index], keys=flash.keys;
    for (const [,pose] of keys) for (const q of titleRig.poses[pose]) q.stage=true;
    flash.keys=[[0,keys[0][1],0],...keys.map(([t,pose,ink],i)=>[t,keys[i+1]?.[1]??pose,ink])];
    // The GUI bake omits the transparent key at 30. Its quad matches the
    // final black overlay, with alpha 0xff for NEW/MODE or 0x80 for LOAD.
    const mask=tracks.at(-1), [,start,end]=mask.keys;
    const finalPose=titleRig.poses[end[1]];
    for (const q of finalPose) q.stage=true;
    const clear=titleRig.poses.push(finalPose.map(q=>({...q,tint:"#ffffff00"})))-1;
    mask.keys=[[0,clear,0],[start[0],end[1],start[2]],end];
  }
  const regular=ids.map(id=>readSave(id,graph.chars[id]));
  const saves=ids.map((id,i)=>readSave(id,tutorialRoute(flow,id)) || regular[i]);
  const seen=seenScenes();
  const documents={};
  for (const save of [...regular,...saves]) {
    for (const [id,level] of Object.entries(save?.inventory?.archive||{}))
      documents[id]=Math.max(level,documents[id]||0);
  }
  const hasArchive=()=>Object.keys(archiveLevels(seenScenes(),documents)).length>0;
  const cleared=ids.map((id,i)=>regular[i]?.complete || seen.has(flow.books[id].chapters.at(-1).end.at(-1)));
  const unlocked=ids.map((_,i)=>i).filter(i=>!i || saves[i] || cleared[i-1]);
  if (cleared.every(Boolean)) unlocked.push(5);
  if (flow.finale.ending.every(id=>seen.has(id))) unlocked.push(6);
  let mode,selected=0,buttons=[],tick=0,clock=0,previous=0,locked=false;
  let alice=null,fromLoad=false,answer=true,replacing=false;
  const messages=flow.text;
  let levelTable;
  const levelData=fetch("../../data/web/growth/manifest.json"+version).then(r=>r.json())
    .then(data=>{levelTable=data.levels;}).catch(()=>{});
  const text=i=>i<0?"黑猫 · 苏格拉底":i>=ids.length?flow.text[841+i]:heroes[ids[i]];
  // RE title state 5 waits for the first music pass, state 6 uses its
  // own countdown. The game clock also works when sound is unavailable.
  let reel,pendingReel,nextReel=0,liveTitle=null;
  let titleBgm="BGM63",titleFrames=0,menuWait=720,transition=null,menuEntry=false;
  let quick=new URLSearchParams(location.search).get("boot")==="0",departure=null;
  const fadeFrames=30;
  const reelFade=60;
  const opacity=p=>"#ffffff"+Math.round(255*p).toString(16).padStart(2,"0");
  function endTransition() {
    if (!transition) return;
    transition.dispose?.();
    renderer.domElement.style.opacity="";
    transition=null;
  }
  function cancelPreview() {
    if (!pendingReel) return;
    pendingReel.loaded?.dispose();
    pendingReel.loop?.dispose();
    pendingReel=null;
    renderer.domElement.style.opacity="";
  }
  function reset(page) {
    endTransition();
    cancelPreview();
    if (reel?.audio) enterDramaAudio(false);
    reel?.dispose();reel=null;
    delete stage.dataset.reelFrame;
    delete stage.dataset.reel;
    mode=stage.dataset.page=page;
    bookInfo.hidden=true;
    controls.replaceChildren();
    buttons=[];
    selected=0;tick=0;
    delete controls.dataset.phase;
    if (!alice) for (const k of ["pose","phase","x"]) delete stage.dataset[k];
  }
  function select(i) {
    if (!buttons.length) return;
    const n=(i+buttons.length)%buttons.length;
    if (n!==selected) {
      play("select");
      if (mode==="menu") {cancelPreview();menuWait=720;}
    }
    selected=n;
    buttons.forEach((b,j)=>b.setAttribute("aria-current",String(n===j)));
  }
  function item(id,label,action,cls) {
    const i=buttons.length;
    const b=button(controls,id,label,()=>{ if (!locked) action(); },cls);
    buttons.push(b);
    b.onpointerenter=e=>{ if (e.pointerType==="mouse") select(i); };
    b.onfocus=()=>select(i);
    return b;
  }
  function pressTitle() {
    if (!playCue("TITLE_0701",.25*1.27)) play("confirm");
    const live=liveTitle,offset=clock;
    liveTitle=null;
    menu();
    transition=live ? {draw:t=>live.draw(offset+t),dispose:live.dispose} :
      {draw:()=>paint([["title","RE_TITLE_2",titleHandoff+clock]])};
    menuEntry=true;
    menuWait+=2*fadeFrames;
  }
  function drawTitle() {
    if (liveTitle) liveTitle.draw(clock);
    else paint([["title","RE_TITLE_2",titleHandoff+clock]]);
  }
  function title({live,clock:start=0,proceed,titleBgm:music="BGM63",musicFrames=0,quick:shortcut=quick}={}) {
    reset("title");
    quick=shortcut;
    titleBgm=music;
    titleFrames=Math.ceil((music==="BGM40"?58500:37222)*.06)-musicFrames;
    clock=start;
    liveTitle=live;
    if (proceed) return pressTitle();
    button(controls,"pressStart","按任意键",()=>pressTitle());
    setMusicScene({library:true,titleBgm});
    drawTitle();
  }
  function returnFromReel() {
    // Both natural end and interruption restart the heart assembly. A
    // second input on the title is required to enter the three-row menu.
    title({live:liveTitle});
  }
  function showReel() {
    reel.show(tick);
    stage.dataset.reelFrame=String(Math.floor(tick));
  }
  function beginPreview() {
    if (pendingReel.elapsed<reelFade || !pendingReel.loaded || locked) return;
    reel=pendingReel.loaded;
    liveTitle??=pendingReel.loop;
    pendingReel=null;
    nextReel++;
    renderer.domElement.style.opacity="";
    mode=stage.dataset.page="reel";
    stage.dataset.reel=reel.id;
    controls.replaceChildren();
    button(controls,"pressStart","按任意键",returnFromReel);
    if (reel.audio) {
      setMusicScene({boot:true});
      enterDramaAudio(true);
      narrate(reel.audio,0,"event");
    } else setMusicScene({library:true});
    tick=0;
    showReel();
  }
  function preview(elapsed) {
    if (!pendingReel) {
      const request=pendingReel={elapsed};
      loadTitleReel({renderer,version,index:nextReel}).then(async loaded=>{
        if (request!==pendingReel) return loaded.dispose();
        if (!liveTitle) {
          const loop=await loadTitleLoop(renderer,version);
          if (request!==pendingReel) {loop?.dispose();loaded.dispose();return;}
          request.loop=loop;
        }
        request.loaded=loaded;
        beginPreview();
      }).catch(e=>{
        if (request!==pendingReel) return;
        cancelPreview();
        if (mode==="menu") menuWait=720;
        else titleFrames=tick+720;
        console.warn("opening film unavailable",e);
      });
    }
    pendingReel.elapsed=elapsed;
    renderer.domElement.style.opacity=String(Math.max(0,1-elapsed/reelFade));
    beginPreview();
  }
  function menu(row=0) {
    reset("menu");
    menuEntry=false;
    menuWait=720;
    setMusicScene({library:true,titleBgm});
    function leave(i,run) {
      // Esc at boot and explicit direct links retain the fast entry.
      if (quick) return run(false);
      play("confirm");
      const clip=rows[i]+"_3";
      departure={clip,i,run,from:menuEntry?Math.max(0,tick-fadeFrames):tick+37,
        frames:titleRig.clips[clip].tracks[i].length};
      reset("menu-end");
    }
    item("newGame","NEW GAME · 开始游戏",()=>leave(0,confirmed=>enterAttic(0,false,confirmed)));
    item("loadGame","LOAD · 读取进度",()=>leave(1,loadPage));
    item("classic","CLASSIC MODE · 经典模式",()=>leave(2,confirmed=>{
      if (!confirmed) play("confirm");
      reset("classic");
      element(controls,"p","caption","经典模式的旧版战斗系统尚未移植。");
      goBack(()=>menu(2));
    }));
    select(row);
  }
  function goBack(fn) {
    const b=button(controls,"menuBack","返回",()=>{play("cancel");fn();},"gui-back");
    b.textContent="返回";
  }
  async function loadPage(confirmed=false) {
    if (!await banks(["Save_UI"])) return;
    reset("load");
    if (!confirmed) play("confirm");
    element(controls,"h2","load-heading","LOAD");
    ids.forEach((id,i)=>{
      const s=saves[i];
      if (!s) return;
      const b=item("save-"+id,text(i),()=>enterAttic(i,true),"save-row");
      element(b,"span","",text(i));
      element(b,"span","",s.complete?"CLEAR":chapterName(s));
    });
    if (unlocked.includes(5)) {
      const b=item("save-ragnarok",text(5),()=>enterAttic(5,true),"save-row");
      element(b,"span","",text(5));
      element(b,"span","",progress().won.length+" / 5");
    }
    if (!buttons.length) element(controls,"p","caption","尚无可继续的进度");
    else select(0);
    goBack(()=>menu(1));
  }
  async function banks(names) {
    if (locked) return false;
    locked=true;
    try { await load(names); return true; }
    catch (e) {
      console.error(e);
      element(controls,"p","caption","菜单资源加载失败，请重试。");
      return false;
    } finally { locked=false; }
  }
  async function enterAttic(i,loading,confirmed=false) {
    if (!confirmed) play("confirm");
    if (!await banks(["Area30","Area30_2","Alice","Interface"])) return;
    if (loading) await levelData;
    setMusicScene({library:true,books:true});
    fromLoad=loading;
    if (i<ids.length) choose(i);
    alice=new Attic({clips:rigs.get("Alice").clips,books:unlocked,selected:i,sound:play,schedule:atticSounds});
    alice.face=loading?-1:1;
    if (!loading) alice.enter();
    reset("attic");
    syncAttic();
  }
  let galleryRows=[],sceneIndex=0,continuous=false;
  function gallery(index=0) {
    reset("history");
    galleryRows=timeline(flow);
    sceneIndex=index;
    const panel=element(controls,"section","gallery");
    element(panel,"h2","","故事資料庫");
    const list=element(panel,"div","history-list");
    const detail=element(panel,"div","history-detail");
    function change(i) {
      if (sceneIndex!==i) play("select");
      sceneIndex=i;
      const row=galleryRows[i];
      if (!row) return;
      for (const [n,b] of [...list.children].entries()) b.setAttribute("aria-current",String(i===n));
      list.children[i].scrollIntoView({block:"nearest"});
      detail.replaceChildren();
      element(detail,"h3","",row.book+"　"+row.chapter);
      element(detail,"strong","",row.part);
      element(detail,"p","",row.summary);
      for (const all of [false,true]) {
        const b=button(detail,all?"playToEnd":"playScene",all?"TO END":"SCENE",()=>{continuous=all;replay();},"replay-scene");
        b.textContent=all?"TO END":"SCENE";
        b.setAttribute("aria-current",String(continuous===all));
      }
    }
    galleryRows.forEach((row,i)=>{
      const b=button(list,"scene-"+row.ids[0],row.part,()=>change(i),"scene-title");
      b.textContent=[row.book,row.part].join("　");
      b.onfocus=()=>change(i);
    });
    if (!galleryRows.length) element(panel,"p","empty","尚無看過的劇情過場");
    else change(index);
    goBack(()=>{alice.close();syncAttic();});
  }
  async function replay() {
    if (locked || !galleryRows.length) return;
    locked=true;
    try {await theatre($(continuous?"playToEnd":"playScene"),playback(galleryRows,sceneIndex,continuous));}
    finally {locked=false;}
  }
  function historyKey(code,horizontal) {
    if (backKey(code)) return $("menuBack").click();
    if (!galleryRows.length) return;
    if (horizontal) {
      continuous=!continuous;
      play("select");
      $("playScene").setAttribute("aria-current",String(!continuous));
      $("playToEnd").setAttribute("aria-current",String(continuous));
      $(continuous?"playToEnd":"playScene").focus({preventScroll:true});
    } else if (confirmKey(code)) replay();
    else if (code==="ArrowUp" || code==="ArrowDown") {
      const n=galleryRows.length;
      $("scene-"+galleryRows[(sceneIndex+(code==="ArrowUp"?n-1:1))%n].ids[0]).click();
    }
  }
  function selection() {
    reset("selection");
    const p=progress();
    if (p.won.length>=5) return;
    element(controls,"p","caption calamity",flow.text[1764+p.won.length]?.replace("\n","　"));
    for (const [i,id] of ids.entries()) {
      const b=p.won.includes(id)?element(controls,"div","used-hero"):
        item("choose-"+id,text(i),()=>challenge(id),"hotspot choose-hero");
      b.style.top=(22.5+100*i/15)+"%";
      b.dataset.hero=i;
    }
    select(Math.max(0,buttons.findIndex(b=>b.id==="choose-"+p.next)));
    goBack(()=>{alice.close();syncAttic();});
  }
  async function challenge(id) {
    if (locked || !chooseHero(id)) return;
    locked=true;
    play("confirm");
    choose(ids.indexOf(id));
    const order=[...progress().won,id];
    try {
      await theatre(null,endings.finaleQueue(flow,order,"before"),true);
      location.search=new URLSearchParams({campaign:id,ragnarok:1,cinema:1});
    } finally {locked=false;}
  }
  async function epilogue(full=false) {
    locked=true;
    try {
      const f=flow.finale;
      await theatre(null,[...(full?f.complete:f.credits),full?"StaffRollComplete":"StaffRollTrue",...f.curtain],true);
    } finally {
      locked=false;
      alice.close();syncAttic();
    }
  }
  function selectAnswer(yes) {
    if (yes!==answer) {answer=yes;tick=0;play("select");}
    $("answerYes")?.setAttribute("aria-current",String(answer));
    $("answerNo")?.setAttribute("aria-current",String(!answer));
  }
  async function reply(yes) {
    if (locked || mode!=="ask") return;
    if (!yes) {play("cancel");alice.cancel();syncAttic();return;}
    play("confirm");
    const target=alice.subject;
    const id=ids[target];
    const old=id && (readSave(id,tutorialRoute(flow,id)) || readSave(id,graph.chars[id]));
    const continuing=fromLoad && old && !old.complete;
    if (old && !continuing && !replacing) {
      replacing=true;
      controls.querySelector(".question").textContent=
        "重新開始將覆蓋「"+text(target)+"」的"+(old.chapter==="Tutorial"?"教學":old.complete?"通關":"章節")+"進度，確定嗎？";
      selectAnswer(false);
      return;
    }
    alice.accept();
    if (target===-1) return gallery();
    if (target===5) {
      const p=progress();
      locked=true;
      try {
        if (p.won.length===5) {
          await theatre(null,endings.finaleQueue(flow,p.won,"ending"),true);
          storeFinale({won:[]});
          location.search="?menu=0&boot=0&attic=5";
          return;
        }
        if (!p.won.length && !p.next) await theatre(null,flow.finale.prologue,true);
        return selection();
      } finally {locked=false;}
    }
    if (target===6) {
      const watched=seenScenes();
      watched.add(flow.finale.credits[0]);
      if (!endings.completeEnding(flow,watched)) return epilogue();
      reset("ending");
      element(controls,"p","caption question",flow.text[1778]);
      for (const yes of [true,false]) item(yes?"answerYes":"answerNo",yes?"YES":"NO",()=>epilogue(yes),"hotspot answer");
      select(0);
      goBack(()=>{alice.close();syncAttic();});
      return;
    }
    syncAttic();
    locked=true;
    try {
      if (target==="shelf") {
        const {openArchive}=await import("./archive.js");
        await openArchive({host,version,unlocked:documents});

      } else {
        choose(target);
        if (continuing) resume(old.chapter==="Tutorial");
        else await start();
      }
    } catch(e) {
      console.error(e);
    } finally {
      alice.close();
      locked=false;
      syncAttic();
    }
  }
  function direct(dir,down) {
    if (!alice) return;
    if (down) alice.direction(dir);
    else if (alice.dir===dir) alice.direction(0);
  }
  function touchWalk() {
    for (const dir of [-1,1]) {
      const b=button(controls,dir<0?"walkLeft":"walkRight",dir<0?"向左":"向右",()=>{},"hotspot attic-walk");
      b.onpointerdown=e=>{
        if (locked) return;
        e.preventDefault();
        b.setPointerCapture(e.pointerId);
        direct(dir,true);
      };
      b.onpointerup=b.onpointercancel=b.onlostpointercapture=()=>direct(dir,false);
    }
  }
  function hint(id) {
    return messages[id].replaceAll("@#(0)","↵　");
  }
  function syncAttic() {
    if (alice.phase==="shelfAsk" && !hasArchive()) {
      alice.descend();
      play("cancel");
    }
    const a=alice, ask=a.phase==="ask" || a.phase==="shelfAsk";
    const next=ask?"ask":a.carrying?"carry":"attic";
    const changed=mode!==next || controls.dataset.phase!==a.phase;
    if (changed) {
      reset(next);
      controls.dataset.phase=a.phase;
      stage.dataset.phase=a.phase;
      if (ask) {
        replacing=false;
        const id=a.subject==="shelf"?880:a.picked<0?879:872+a.picked;
        element(controls,"p","caption question",messages[id] || (a.picked<0?"进入故事资料库？":"确认阅读？"));
        for (const yes of [true,false]) {
          const b=button(controls,yes?"answerYes":"answerNo",yes?"YES":"NO",()=>reply(yes),"hotspot answer");
          b.onpointerenter=e=>{if(e.pointerType==="mouse") selectAnswer(yes);};
          b.onfocus=()=>selectAnswer(yes);
        }
        answer=true;
        selectAnswer(true);
      } else {
        if (a.phase==="enter") {
          button(controls,"skipEntry","跳过入场",()=>{a.skipEntry();syncAttic();});
        }
        if (a.phase==="free") {
          for (const i of a.positions.keys()) {
            const b=button(controls,i<0?"cat":"book-"+books[i],text(i),()=>a.approach(i),"hotspot object");
            b.dataset.object=i;
          }
          button(controls,"shelf","书柜",()=>a.shelf());

          button(controls,"pick","拾起",()=>a.take(),"caption");
        }
        if (a.canWalk || a.phase==="seated" || a.phase==="pickup") {
          button(controls,"chair","椅子",()=>a.phase==="seated"&&!a.carrying?a.stand():a.use());

          touchWalk();
          const label=a.phase==="seated"?(a.carrying?(a.picked<0?"故事资料库":"阅读书本"):"起身"):"坐上椅子";
          const b=button(controls,"readBook",label,()=>a.phase==="seated"&&!a.carrying?a.stand():a.use(),"caption");
          gameHint(b,a.phase!=="seated"?(a.carrying?hint(a.picked<0?867:865).split("／")[0]:hint(871)):
            a.picked>=0 && a.carrying?hint(868):"↓　"+label);
          if (a.carrying) {
            const drop=button(controls,"putDown","放下",()=>a.drop(),"caption");
            gameHint(drop,hint(a.picked<0?867:865).split("／")[1]);
          }
        }
        if (a.canWalk || a.phase==="seated" || a.phase==="chair" || a.phase==="shelfWalk")
          goBack(()=>{if(a.phase==="free"){alice=null;menu(fromLoad?1:0);}else a.cancel();});
      }
    }
    const left=x=>(50+screenX(x,a.cameraX)/8)+"%";
    const tag=(name,visible,label,x,y)=>{
      let el=$(name);
      if (!visible) {if (el) el.hidden=true;return;}
      if (!el) {
        el=element(controls,"span","object-name");
        el.id=name;
        el.setAttribute("aria-hidden","true");
      }
      el.hidden=false;
      if (el.textContent!==label) el.textContent=label;
      el.style.left=left(x);
      el.style.top=y+"%";
    };
    const free=a.phase==="free", nearest=free?a.nearest():null;
    tag("catName",nearest===-1,messages[855],a.positions.get(-1),59.9);
    tag("bookName",nearest!=null && nearest>=0,messages[841+nearest],a.positions.get(nearest)-13,75.8);
    tag("chairName",a.byChair && (free || a.phase==="carry" || a.phase==="chair"),messages[857],CHAIR+50,40.2);
    tag("shelfName",free && a.byShelf && hasArchive(),messages[856],135,35);
    controls.classList.toggle("has-hint",a.phase==="carry" || free && (nearest!==null || a.byShelf || a.byChair));
    controls.classList.toggle("on-chair",a.phase==="seated");
    if ($("chair")) $("chair").style.left=left(CHAIR+32);
    if ($("shelf")) $("shelf").style.left=left(SHELF);
    if (a.phase==="free") {
      for (const b of controls.querySelectorAll("[data-object]")) {
        const id=Number(b.dataset.object);
        b.style.left=left(a.positions.get(id)-(id<0?0:13));
      }
      const i=nearest, pick=$("pick"), seat=$("readBook");
      pick.hidden=i===null && !a.byShelf;
      pick.onclick=()=>{pick.blur();if (a.nearest()!==null) a.take(); else if (a.byShelf) a.shelf();};
      const label=i===null?(hasArchive()?"↑　書櫃":hint(870)):hint(i===-1?866:864);
      gameHint(pick,label);
      seat.hidden=!a.byChair || !pick.hidden;
    }
    stage.dataset.cat=String(a.positions.get(-1));
    stage.dataset.camera=String(a.cameraX);
    stage.dataset.pose=a.pose;
    stage.dataset.x=String(Math.round(a.x));
  }
  function atticKey(code,horizontal) {
    const a=alice;
    const up=code==="ArrowUp" || code==="KeyW",down=code==="ArrowDown" || code==="KeyS";
    if (a.phase==="enter") {a.skipEntry();syncAttic();return;}
    if (mode==="ask") {
      if (backKey(code)) return reply(false);
      if (confirmKey(code)) return reply(answer);
      if (horizontal || up || down) selectAnswer(!answer);
      return;
    }
    if (horizontal) direct(horizontal,true);
    else if (backKey(code)) {
      if (a.phase==="free") {alice=null;menu(fromLoad?1:0);return;}
      a.cancel();
    } else if (a.carrying) {
      if (up || confirmKey(code)) a.use();
      if (down) a.drop();
    } else if (a.phase==="seated") {
      if (down || confirmKey(code)) a.stand();
    } else if (a.phase==="free") {
      if (down || (confirmKey(code) && a.nearest()!==null)) a.take();
      else if (up || confirmKey(code)) {
        if (a.byShelf) a.shelf();
        else if (a.byChair) a.use();
      }
    }
    syncAttic();
  }
  function key(code,down=true) {
    const horizontal=code==="ArrowLeft" || code==="KeyA" ? -1:code==="ArrowRight" || code==="KeyD" ? 1:0;
    if (!down) { if (horizontal) direct(horizontal,false);return; }
    if (locked || code==="Tab" || code==="ShiftLeft" || code==="ShiftRight") return;
    if (boot?.active) {boot.skip(code);return;}
    if (mode==="menu-end") return;
    if (mode==="title" || mode==="reel") { $("pressStart").click();return; }
    if (mode==="history") return historyKey(code,horizontal);
    if (mode==="selection" || mode==="ending") {
      if (backKey(code)) return $("menuBack").click();
      if (confirmKey(code)) return buttons[selected].click();
      if (horizontal || ["ArrowUp","ArrowDown","KeyW","KeyS"].includes(code))
        select(selected+(horizontal || (code==="ArrowUp" || code==="KeyW"?-1:1)));
      return;
    }
    if (alice) return atticKey(code,horizontal);
    if (backKey(code)) {
      if (mode==="menu") title();
      else $("menuBack").click();
      return;
    }
    if (confirmKey(code)) (buttons[selected] || $("menuBack")).click();
    else if (code==="ArrowUp" || code==="KeyW") select(selected-1);
    else if (code==="ArrowDown" || code==="KeyS") select(selected+1);
  }
  function room(dt) {
    if (mode==="history") return paint(alice.draw());
    if (mode==="ending") return paint([...alice.draw(),["Interface",selected===0?"SELECT_YES_1":"SELECT_NO_1",tick]]);
    if (mode==="selection") {
      const tracks=alice.draw();
      const y=30*Number(buttons[selected]?.dataset.hero || 0);
      tracks.push(["Interface","END_BASE",tick],["Interface","END_WINDOW",tick],["Interface","END_SELECT",tick,0,y]);
      for (let i=0;i<5;i++) tracks.push(["Interface","END_"+(i+1),tick,0,30*i]);
      return paint(tracks);
    }
    if (!locked) alice.step(dt);
    syncAttic();
    const items=alice.draw();
    const focused=alice.picked??alice.nearest();
    const visible=focused!==null && focused>=0 && focused<ids.length;
    bookInfo.hidden=!visible;
    if (visible) {
      items.push(["Interface","BOOK_SE_BASE_A",0],["Interface","BOOK_SE_NAME"+(focused+1),0]);
      if (bookInfo.dataset.item!==String(focused)) {
        bookInfo.dataset.item=String(focused);
        bookInfo.replaceChildren();
        const save=fromLoad?saves[focused]:null;
        const level=levelTable?.findLast(row=>row.exp<=(save?.inventory?.xp||0))?.level??1;
        const gold=String(save?.inventory?.money??0).padStart(6,"0")+"G";
        const time=elapsed(save?.playFrames).padStart(9,"0");
        for (const value of [String(level),gold,time])
          element(bookInfo,"span","",value);
      }
    }
    if (mode==="ask") {
      items.push(["Interface",answer?"SELECT_YES_1":"SELECT_NO_1",tick,0,52]);
    }
    paint(items);
  }
  function frame(now,steps) {
    const dt=steps??(previous?Math.max(0,Math.min(10,(now-previous)*.06)):0);
    previous=now;
    if (boot?.active) { boot.frame(dt);return; }
    tick+=dt;
    clock+=dt;
    if (mode==="title") {
      liveTitle?.tone(clock-dt,clock);
      drawTitle();
      if (tick>=titleFrames) preview(tick-titleFrames);
    } else if (mode==="reel") {
      if (steps==null && reel.audio) {
        const audio=audioStatus();
        if (audio.playing && audio.voiceId===reel.audio && audio.voice>0) tick=audio.voice*60;
      }
      if (tick>=reel.frames) returnFromReel();
      else showReel();
    }
    else if (mode==="menu-end") {
      if (!departure) return;
      const {clip,frames,i,from,run}=departure;
      const out=Math.min(1,tick/(frames-1)),scale=1+.01*out;
      paint([["title","RE_BG",from+tick],
        ["title","RE_TITLE_END",0,0,50*(scale-1),scale,scale,0,opacity(1-out)],
        ["title",clip,tick]]);
      if (tick>=frames) {
        departure=null;
        Promise.resolve(run(true)).then(()=>{if (mode==="menu-end") menu(i);});
      }
    }
    else if (mode==="load") paint([["Save_UI","BG",300+tick]]);
    else if (alice) room(dt);
    else {
      if (mode==="menu" && !locked) menuWait-=dt;
      if (transition && tick<fadeFrames) {
        renderer.domElement.style.opacity=String(1-tick/fadeFrames);
        return transition.draw(tick);
      }
      const intro=transition && tick<2*fadeFrames;
      const menuTime=mode==="menu" && menuEntry ? tick-fadeFrames:tick+37;
      if (intro) renderer.domElement.style.opacity=String(menuTime/fadeFrames);
      else if (transition) endTransition();
      const row=rows[mode==="classic"?2:selected];
      // The menu bake omits fully transparent poses. Restore the source
      // 11..36 title tween and the 10..30 fade common to all four row tracks.
      const u=Math.min(1,Math.max(0,(menuTime-11)/25)),f=u*u*(3-2*u),scale=.99+.01*f;
      const logo=menuTime<36 ?
        ["title","RE_TITLE_START",36,0,50*(scale-1),scale,scale,0,opacity(f)] :
        ["title","RE_TITLE_START",menuTime];
      const options=menuTime<30 ?
        ["title",row+"_1",30,0,0,1,1,0,opacity(Math.max(0,(menuTime-10)/20))] :
        ["title",row+"_2",menuTime-30];
      paint([["title","RE_BG",menuTime],logo,options]);
      if (mode==="menu" && !locked && menuWait<=0) preview(-menuWait);
    }
  }
  // The YES/NO artwork is a compact stacked pair. On a short landscape
  // viewport each HTML button is only ~30 px tall, so give the pair a
  // combined 2 × 44 px band while keeping the painted art unchanged.
  // Taps on real buttons are left to their own handlers; empty areas around
  // the question resolve to the nearest answer by the band's midpoint.
  controls.addEventListener("pointerdown", e => {
    if (locked || mode!=="ask" && mode!=="ending" || !e.isPrimary ||
        (e.pointerType==="mouse" && e.button!==0)) return;
    if (e.target.closest?.("button,a,select,input,textarea")) return;
    const yes=$("answerYes"),no=$("answerNo");
    if (!yes || !no) return;
    const rect=stage.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x=(e.clientX-rect.left)/rect.width;
    if (x<.22 || x>.78) return;
    const a=yes.getBoundingClientRect(),b=no.getBoundingClientRect();
    const mid=(a.top+a.height/2+b.top+b.height/2)/2;
    if (e.clientY<mid-44 || e.clientY>mid+44) return;
    e.preventDefault();
    const answer=e.clientY<mid;
    if (mode==="ask") reply(answer);
    else buttons[answer?0:1]?.click();
  });
  let boot=await createBoot({renderer,version,stage,controls,hasSave:saves.some(Boolean),
    finish(options) {boot=null;title(options);}});
  if (!boot) {
    const q=new URLSearchParams(location.search);
    const i=Number(q.get("attic"));
    if (q.has("attic") && unlocked.includes(i)) {
      await enterAttic(i,true);
      if (i===5 && q.get("select")==="1" && progress().won.length<5) selection();
    } else title();
  }
  return {key,frame,release(){alice?.release();},get modal(){return locked;}};
}

// Pause is layered over the live, frozen world. Reuse the existing map,
// route actions, save logic and sound settings behind the FMBS hit areas.
import {openOptions} from "./options.js";
const rows=["技能","装备","重试","据点","文本","故事","选项","系统","操作設定"];
const CONTROL=8;
// Preserve the semantic indices used by the authored pages and their public
// hotspots. Placing Controls beside OPTION keeps the native wrap to SYSTEM.
const ribbonOrder=[0,1,2,3,4,5,CONTROL,6,7];

// B · measure the visible OPTION ribbon once from the player's loaded
// Interface rig. Only read alpha, not its baked lettering or pixels for
// reuse. The same 800 × 450 projection is used by the normal menu draw.
function measurePauseRibbon(view,canvas) {
  if (!view.rigs.get("Interface")?.clips.LIST_G1) return null;
  try {
    const probe=document.createElement("canvas");
    probe.width=800;
    probe.height=450;
    const ctx=probe.getContext("2d",{willReadFrequently:true});
    if (!ctx) return null;
    view.paint([["Interface","LIST_G1",0]]);
    ctx.drawImage(canvas,0,0,800,450);
    const {data}=ctx.getImageData(0,0,800,450);
    let left=800,right=0,top=450,bottom=0;
    for (let y=0;y<450;y++) for (let x=0;x<800;x++) {
      if (data[(y*800+x)*4+3]<64) continue;
      left=Math.min(left,x);right=Math.max(right,x+1);
      top=Math.min(top,y);bottom=Math.max(bottom,y+1);
    }
    const width=right-left,height=bottom-top;
    // A denied/empty readback or an unexpected rig still gets CSS fallback.
    if (width>20 && width<=240 && height>=6 && height<=64)
      return {left:left-400,centerY:(top+bottom)/2-225,width,height};
  } catch {} // Preview/load fallback: never prevent the native pause menu.
  return null;
}

export function pauseScreen(version,{mountControls}={}) {
  const overlay=$("overlay"), paper=overlay.querySelector(".paper");
  overlay.classList.add("original");
  const stage=element(overlay,"div","game-stage pause-stage");
  const renderer=new THREE.WebGLRenderer({alpha:true,antialias:true});
  const view=rigView(renderer,version);
  stage.append(renderer.domElement,paper);
  const bottom=paper.querySelector(".row");
  const name=element(stage,"div","pause-label");
  const stats=element(stage,"div","status-fields");
  const mapButton=button(bottom,"roomMap","地图",()=>show(index===-2?0:-2),"");
  bottom.insertBefore(mapButton,bottom.querySelector("a"));
  mapButton.textContent="地图";
  const status=element(paper,"div","hero-status");
  paper.insertBefore(status,$("progress"));
  let ready=false,index=-1,actions,summary,done,subpage,details,settings,controls;
  let layout,help,hovered=-1,previous=-1,changed=0,timer,playTime,totalTime;
  const locked=i=>!!summary?.tutorial && i!==6 && i!==CONTROL && !done;
  const tag=(i,n)=>"LIST_"+"ABCDEFGH"[i]+n;
  // B · web adaptation in the same 448-unit LIST_FRAME_2 coordinate space.
  // Keep the native first-row gutter and reserve its mirror at the foot.
  // Move the DOM hits and the authored art using exactly the same pitch.
  let tagY=-190,tagHeight=48,pitch,first;
  const yAt=i=>first+ribbonOrder.indexOf(i)*pitch;
  function layoutRibbons() {
    const gutter=Math.max(0,224+tagY-tagHeight/2);
    pitch=(448-2*gutter)/ribbonOrder.length;
    first=-224+gutter+pitch/2;
    stage.style.setProperty("--pause-row",100*pitch/448+"%");
    buttons.forEach((b,i)=>b.style.top=(50+yAt(i)/4.48)+"%");
  }
  view.load(["Interface","SKILL_COMMON"]).then(()=>{
    const rig=view.rigs.get("Interface");
    if (!rig.pause) throw Error("请重新烘焙 Interface 以读取暂停页布局");
    layout=rig.pause.PLAYERINFO;
    help=rig.pause.help;
    ({TAG_POS_Y:tagY,TAG_SIZE_Y:tagHeight}=rig.pause.PAUSEMENU);
    layoutRibbons();
    buttons.forEach((b,i)=>{
      b.setAttribute("aria-label",(i===CONTROL?"CONTROL":rig.pause.names[i])+" · "+rows[i]);
    });
    // The stage renderer expects incoming interpolation. The LIST strips
    // instead put the tween flag on the pose that starts each slide.
    for (const [key,clip] of Object.entries(rig.clips)) {
      if (!/^(LIST_[A-H]\d+|S_(STATUS|ITEMS|DATA)_._2)$/.test(key)) continue;
      for (const tr of clip.tracks) {
        for (const [,n] of tr.keys) for (const q of rig.poses[n]) {
          q.credits=true; // Interface uses display-space tint, including panel alpha.
          if (!key.startsWith("LIST_")) continue;
          if (q.color==="#80808080" || q.color==="#808080ff") q.blend=2;
          if (q.blend===1) q.blend=3;
        }
        if (/^LIST_[A-H](3|4|6|10|11|12)$/.test(key) && tr.keys.length>1) {
          const keys=tr.keys;
          tr.keys=[[0,keys[0][1],0],...keys.map(([t,n,ink],i)=>[t,keys[i+1]?.[1]??n,ink])];
        }
      }
    }
    for (const key of ["VOLUME_A","VOLUME_B","SLIDER_A"]) {
      const tr=rig.clips[key].tracks[0],keys=tr.keys;
      tr.keys=[[0,keys[0][1],0],...keys.map(([t,n,ink],i)=>[t,keys[i+1]?.[1]??n,ink])];
    }
    for (const [,n] of rig.clips.MULTI_B_2_3.tracks[1].keys) {
      for (const lamp of rig.poses[n].slice(0,2)) lamp.blend=3;
    }
    const face=measurePauseRibbon(view,renderer.domElement);
    if (face) {
      const style=buttons[CONTROL].style, x=rig.pause.PAUSEMENU.TAG_POS_X;
      const scaleY=Math.min(1,pitch/tagHeight)*100*544/(960*448);
      // The sampled face is center-relative; the CSS target already starts
      // at viewport x=0. Clip the left overhang without moving the right cap.
      const left=400+x+face.left;
      const width=face.width+Math.min(0,left);
      if (width>0) {
        style.setProperty("--control-face-x",Math.max(0,left)/8+"cqw");
        style.setProperty("--control-face-w",width/8+"cqw");
      }
      style.setProperty("--control-face-y",face.centerY*scaleY+"cqw");
      style.setProperty("--control-face-h",face.height*scaleY+"cqw");
    }
    ready=true;
    stage.classList.add("drawn");
    if (summary) {
      values(summary);
      if (controls) draw();
      else show(index,details);
    }
  })
    .catch(e=>console.warn("pause artwork",e));

  // Each seat/cursor clip has five colour tracks, one per hero. Cache
  // their transparent sprites using the existing GL context so the OAB
  // map can pan with its labels without rebuilding every FMBS quad.
  let seatHero;
  function skillSprites() {
    if (seatHero===summary.id) return;
    const rig=view.rigs.get("SKILL_COMMON");
    const clips=["SEAT_00","SEAT_01","SEAT_02","SEAT_03","CURSOR_1"];
    const canvas=document.createElement("canvas");
    const ctx=canvas.getContext("2d");
    for (const [i,name] of clips.entries()) {
      const track=rig.clips[name].tracks[ids.indexOf(summary.id)];
      for (const [,n] of track.keys) for (const q of rig.poses[n]) q.credits=true;
      rig.clips.active={tracks:[track]};
      const cursor=i===4;
      canvas.width=cursor?200:384;
      canvas.height=cursor?120:280;
      view.paint([["SKILL_COMMON","active",0,0,cursor?170:0,.625,.625]]);
      const src=renderer.domElement;
      ctx.drawImage(src,(canvas.width-src.width)/2,(canvas.height-src.height)/2);
      stage.style.setProperty(cursor?"--skill-cursor":"--skill-seat-"+i,"url("+canvas.toDataURL()+")");
    }
    delete rig.clips.active;
    seatHero=summary.id;
  }

  function leaveControls() {
    if (!controls) return;
    const dispose=controls;
    controls=null;
    buttons[CONTROL].setAttribute("aria-expanded","false");
    stage.classList.remove("with-controls");
    dispose();
  }
  function closeControls() {
    if (!controls) return;
    play("cancel");
    show(CONTROL);
    buttons[CONTROL].focus({preventScroll:true});
  }
  function openControls() {
    if (overlay.hidden || !summary || controls || settings || subpage || !mountControls) return;
    show(CONTROL,true);
    stage.classList.add("with-controls");
    controls=mountControls(stage,closeControls);
    if (controls) {buttons[CONTROL].setAttribute("aria-expanded","true");play("confirm");}
    else {stage.classList.remove("with-controls");show(CONTROL);}
  }
  function dismiss() {
    leaveControls();
    settings?.dispose();
    settings=null;
    subpage?.dispose();
    subpage=null;
    stage.classList.remove("subpage");
  }
  function inspect(i) {
    if (i===CONTROL) return openControls();
    if (controls) {
      // Switch back to the standard roster before opening an authored
      // subpage. A second click/confirm opens the newly selected page.
      show(i);
      buttons[i].focus({preventScroll:true});
      return;
    }
    if (locked(i)) {
      show(i);
      return;
    }
    if (i===6 && ready) {
      show(i);
      changed=-1000;
      draw();
      cancelAnimationFrame(timer);
      // Keep the status still underneath the modal while reusing its
      // single WebGL context and resident Interface textures.
      const live=renderer.domElement;
      const still=document.createElement("canvas");
      still.className="pause-still";
      still.width=live.width; still.height=live.height;
      const ctx=still.getContext("2d");
      ctx.globalCompositeOperation="copy"; // replace transparent regions on resize too
      const capture=()=>ctx.drawImage(live,0,0);
      capture();
      stage.prepend(still);
      stage.append(live);
      stage.classList.add("with-options");
      const close=(expanded=false)=>{
        dismiss();
        values(summary);
        show(i,expanded);
      };
      let foreground;
      const popupView={...view,paint(items){foreground=items;view.paint(items);}};
      const popup=openOptions({stage,summary,view:popupView,sound:play,close,web:()=>close(true)});
      settings={key:popup.key,resize(){capture();view.paint(foreground);},dispose(){
        popup.dispose();
        stage.classList.remove("with-options");
        still.remove();
        stage.prepend(live);
      }};
      play("confirm");
      return;
    }
    show(i,i>1);
    if (i!==0 && i!==1) return;
    play("confirm");
    const back=()=>{
      play("cancel");
      dismiss();
      open(summary,i);
    };
    stage.classList.add("subpage");
    subpage=i===0?skillTree(stage,summary,version,play,back,draw):
      equipment(stage,summary,version,play,back);
    draw();
  }
  function draw() {
    cancelAnimationFrame(timer);
    if (!ready || overlay.hidden) return;
    const id="GCMOV"[ids.indexOf(summary.id)];
    if (subpage) {
      if (index===1) view.paint([["Interface","EQUIPMENT_2"+id,35]]);
      else {
        skillSprites();
        const items=[["SKILL_COMMON","BG_"+id,0,0,0,.42,.42]];
        if (!subpage.expanded) items.push(["SKILL_COMMON","BASE",90,0,0,.4,.4],
          ["SKILL_COMMON","BASE_COLOR_1",90,0,0,.4,.4]);
        view.paint(items);
      }
      return;
    }
    const rig=view.rigs.get("Interface");
    const {TAG_POS_X}=rig.pause.PAUSEMENU;
    // The transparent pause canvas covers the viewport. Keep PLAYERINFO in
    // its centred 960 x 544 box, but attach the whole LIST to the left edge.
    // Its authored x=-400 is the screen edge, not the fitted box's edge.
    const rect=stage.getBoundingClientRect();
    const sx=rect.width/innerWidth, sy=rect.height/innerHeight*225/224;
    const left=400*(sx-1);
    const tracks=[];
    const layer=(key,t,x,y)=>tracks.push(["Interface",key,t,x*sx,y*sy,sx,sy]);
    // LIST_FRAME_2 reaches y=-265.688..270.812, including a transparent
    // texel at each end of its 34-texel black backing. The opaque span
    // starts near -242. Only the frame needs extra height on tall screens.
    tracks.push(["Interface","LIST_FRAME_2",0,left,0,sx,Math.max(sy,225/240)]);
    if (!details) {
      for (const part of ["STATUS","ITEMS","DATA"]) {
        const clip="S_"+part+"_"+id+"_2";
        layer(clip,0,layout[part+"GROUP_POS_X"],layout[part+"GROUP_POS_Y"]);
      }
    }
    const frame=(performance.now()-changed)*.06;
    for (const i of ribbonOrder) {
      // All eight clips contain baked labels. The CONTROL ink/chrome is
      // DOM-drawn, never an OPTION clip with an overlapping second label.
      if (i===CONTROL) continue;
      const active=i===index;
      const mode=active?(frame<10?3:4):i===hovered?4:i===previous && frame<5?6:1;
      const n=locked(i)?(mode===1?7:mode===6?12:mode+7):mode;
      tracks.push(["Interface",tag(i,n),frame,left+TAG_POS_X*sx,yAt(i)*sy,sx,sy*Math.min(1,pitch/tagHeight)]);
    }
    view.paint(tracks);
    if (frame<10) timer=requestAnimationFrame(draw);
  }
  window.addEventListener("resize",()=>{
    if (!ready || !summary || overlay.hidden || subpage || !stage.clientWidth) return;
    draw();
    // Options keep their own centred projection over the frozen pause art.
    settings?.resize();
  });
  const buttons=[];
  for (const i of ribbonOrder) {
    const b=button(stage,i===CONTROL?"padSettingsBtn":"list-"+i,rows[i],()=>inspect(i),"hotspot pause-item");
    if (i===CONTROL) {
      const face=element(b,"span","control-ribbon-face");
      face.setAttribute("aria-hidden","true");
      element(face,"span","control-ribbon-ink","CONTROL");
      element(face,"span","control-ribbon-jewel");
      b.setAttribute("aria-label","CONTROL · 操作設定");
      // Same native focus/confirm path as the authored tabs. Do not disable
      // adjacent tabs while this page is open.
      b.setAttribute("aria-expanded","false");
    } else b.textContent=rows[i];
    b.onfocus=()=>{if (!controls && b.matches(":focus-visible") && i!==index && !overlay.hidden && summary) show(i);};
    b.onpointerenter=e=>{
      if (e.pointerType!=="mouse" || settings || subpage || locked(i)) return;
      hovered=i;
      draw();
    };
    b.onpointerleave=()=>{if (hovered===i) {hovered=-1;if (!settings && !subpage) draw();}};
    buttons[i]=b;
  }
  layoutRibbons();
  function show(i,expanded=false) {
    leaveControls();
    if (i!==-2) summary?.pointMenu?.stop();
    if (i!==index && i>=0 && index>=0) {
      play("select");
      previous=index;
      changed=performance.now();
    }
    index=i;
    details=expanded || done || i===-2;
    const display=ready && !details && !subpage;
    paper.classList.toggle("display-status",display);
    stats.hidden=!display;
    stage.classList.toggle("field-map",i===-2);
    const home=actions.find(b=>/据点|返回原房间|返回章首/.test(b.textContent));
    const info=[
      "魔晶技能與能力　查看取得條件與各級效果", "選擇裝備", "从最近保存的位置重新开始",home?.textContent || "此处无法返回据点",
      "操作说明","观看剧情演出","声音与画面","游戏进度"
    ];
    name.textContent=i<0 || done || i===CONTROL?"":help?.[i]||info[i];
    buttons.forEach((b,n)=>{
      b.setAttribute("aria-current",String(n===i));
      b.setAttribute("aria-disabled",String(locked(n)));
    });
    $("heading").textContent=i===-2?"地图":i<0?(done?"本次旅程结束":summary.hero):rows[i];
    mapButton.hidden=done || !summary.room;
    mapButton.textContent=i===-2?"状态":"地图";
    $("progress").hidden=![7,-1,-2].includes(i);
    $("map").hidden=![7,3,-1,-2].includes(i);
    $("help").hidden=i!==4 && !(i===6 && summary.tutorial);
    status.hidden=i!==-1;
    bottom.querySelector("a").hidden=!(i===7 || done || (summary.tutorial && i===6));
    bottom.querySelector(".sound").hidden=i!==6;
    actions.forEach(b=>{
      const type=b.matches("[data-world],[data-travel-point]")?-2:b===home ? 3 : b.matches("[data-drama]") ? 5 :
        b.matches("select") || b.textContent.includes("全屏") ? 6 :
        b.textContent==="重进房间" ? 2 : 7;
      b.hidden=(i!==type && !(summary.tutorial && i===6 && type!==-2)) ||
        b===summary.pointMenu?.cancel && summary.pointMenu.selected===null;
    });
    $("options").hidden=!actions.some(b=>!b.hidden);
    let description=$("categoryInfo");
    if (!description) {
      description=element(paper,"p","category-info");
      description.id="categoryInfo";
      paper.insertBefore(description,$("options"));
    }
    description.textContent=info[i] || "";
    description.hidden=i<0 || [4,7].includes(i) || (i===3 && !!home);
    draw();
  }
  let refreshId;
  function refreshTime() {
    clearTimeout(refreshId);
    if (overlay.hidden || !playTime) return;
    const delta=summary.elapsedFrames?.()||0;
    for (const [node,base] of [[playTime,summary.playFrames],[totalTime,summary.totalFrames]]) {
      const value=elapsed(base+delta).padStart(9,"0");
      if (node.textContent!==value) node.textContent=value;
    }
    refreshId=setTimeout(refreshTime,250);
  }
  function values(data) {
    const rig=view.rigs.get("Interface"),id="GCMOV"[ids.indexOf(data.id)];
    const clip=part=>rig.clips["S_"+part+"_"+id+"_2"];
    const {level,xp,prev=0,next}=data.stats||{};
    const ratio=next>prev?Math.max(0,Math.min(1,(xp-prev)/(next-prev))):level?1:0;
    // STATUS track 1 masks the filled (pink) bar at 0 and exposes it at
    // 99. Shorten the overlay from the left, keeping the border intact.
    const bar=clip("STATUS").tracks[1];
    const empty=bar.empty??=rig.poses[bar.keys[0][1]];
    const filled=rig.poses[bar.keys.at(-1)[1]];
    const clipped=empty[1];
    const span=points=>points.map(([u,v],i)=>[i<2?u+ratio*(points[2][0]-u):u,v]);
    rig.poses[bar.keys[0][1]]=ratio<1?[empty[0],{...clipped,dst:span(clipped.dst),uv:span(clipped.uv)},empty[2]]:filled;
    // The observed page shows only PXP. VXP's visibility is conditional
    // at 8145018c, independent of the number of unspent prism items.
    const items=clip("ITEMS");
    const base=items.original??=items.tracks;
    items.tracks=[base[0],{...base[1],keys:[[0,base[1].keys.at(-1)[1],0]]}];
    stats.replaceChildren();
    const group=(part,key,text,cls="",baseline=0)=>{
      const x=layout[part+"GROUP_POS_X"]+layout[key+"_POS_X"];
      const y=layout[part+"GROUP_POS_Y"]+layout[key+"_POS_Y"]+baseline;
      const node=element(stats,"span",cls,String(text??"—"));
      node.dataset.value=key;
      node.style.left=(50+x/8)+"%";
      node.style.top=(50+y/4.48)+"%";
      return node;
    };
    const stat=(key,text)=>group("STATUS",key,text,"",7);
    stat("LV",level);
    stat("EXP",level?(next?next-xp:0):"—");
    stat("HP",data.hp+"/"+data.maxHp);
    stat("PP",data.powers?Math.floor(data.powers.pp)+"/"+data.powers.maxPP:"—");
    const attrs=data.attributes?.(level)??data.powers?.attributes(level);
    ["STR","CON","DEX","LUC","ATK"].forEach((key,i)=>stat(key,attrs?.[i]));
    stat("DEF",data.displayDefense??data.bag?.defense);
    group("ITEMS","PXP",data.powers?.phozons,"phozon-count",7);
    group("ITEMS","GOLD",data.bag?data.bag.money+"G":"—","gold-count",7);
    // 8144f7d6..836. The drawing order of the coins differs from the
    // left-to-right inventory order of the quantities at 8144f670.
    for (const [i,id] of [414,416,415,417,418].entries()) {
      const item=data.bag?.item(id);
      if (!item?.icon) continue;
      const coin=i>=2;
      const count=coin?group("ITEMS","COINNUM"+(i-1),data.bag.coins[id]||0,"coin-count",15):
        group("ITEMS",i===0?"GOLD2":"GOLD1","","gold-icon");
      const image=new Image();
      image.src="../../data/web/"+item.icon+version;
      image.alt=item.name;
      if (coin) {
        const pos=["COIN2","COIN1","COIN3"][i-2];
        image.style.left=(layout[pos+"_POS_X"]-layout["COINNUM"+(i-1)+"_POS_X"])*.125+"cqw";
        image.style.top=(layout[pos+"_POS_Y"]-layout["COINNUM"+(i-1)+"_POS_Y"]-15)*.125+"cqw";
      }
      count.prepend(image);
    }
    for (const [key,text] of [["BOOKNAME",data.heroLabel||data.hero],
      ["CHAPTER",data.chapterLabel||(data.room?chapterName(data.room):"练习场")],
      ["PLACENAME",data.placeLabel||""]]) {
      const node=group("DATA",key,text,"book-place",6);
      node.style.fontSize=layout[key+"_SCALE"]*3.4+"cqw";
      node.style.maxWidth=layout.DATATEXT_LIMIT_WIDTH/8+"cqw";
    }
    playTime=group("DATA","PLAYTIME","","pause-time",6);
    totalTime=group("DATA","TOTALTIME","","pause-time",6);
    group("DATA","DIFFICULTY",data.difficulty||"—","",6);
    refreshTime();
  }
  function open(data,selection=0) {
    dismiss();
    summary=data;
    done=data.complete;
    index=previous=hovered=-1;
    changed=-1000;
    $("where").textContent=data.room?chapterName(data.room):data.hero;
    if (ready) values(data);
    status.replaceChildren();
    for (const [key,value] of [["HP",data.hp+" / "+data.maxHp],["SCORE",data.score]]) {
      const line=element(status,"span","");
      element(line,"small","",key);
      element(line,"b","",String(value));
    }
    actions=[...$("options").children];
    show(data.map?-2:done?7:selection);
  }
  function key(code) {
    if (settings) return settings.key(code);
    if (subpage) return subpage.key(code);
    if (index===-2 && summary.pointMenu?.key(code)) return true;
    if (index===-2 && ["KeyM","KeyF","Enter","Space"].includes(code)) {
      const travel=actions.find(b=>b.matches("[data-world]"));
      if (travel) {travel.click();return true;}
    }
    if (index===-2 && code.startsWith("Arrow")) {
      const svg=$("map").querySelector("svg[data-battle-map]");
      if (svg) {
        const dx=code==="ArrowLeft"?-96:code==="ArrowRight"?96:0;
        const dy=code==="ArrowUp"?-96:code==="ArrowDown"?96:0;
        svg.dispatchEvent(new CustomEvent("map-pan",{detail:{dx,dy}}));
        return true;
      }
    }
    if (code==="ArrowDown" || code==="ArrowUp") {
      const at=ribbonOrder.indexOf(index),len=ribbonOrder.length;
      const i=at<0?(code==="ArrowDown"?0:len-1):(at+(code==="ArrowDown"?1:len-1))%len;
      show(ribbonOrder[i]);
      buttons[ribbonOrder[i]].focus({preventScroll:true});
    } else if (confirmKey(code)) {
      const current=actions.find(el=>!el.hidden);
      if (!details || index===0 || index===1) inspect(index);
      else if (index<0 && !done) $("unpause").click();
      else if (index===7 || done) bottom.querySelector("a").click();
      else if (index===6) actions.find(el=>el.matches("select"))?.focus();
      else if (current) current.click();
      else show(index);
    } else if (code==="KeyK") {
      if (details && !done) show(Math.max(0,index));
      else if (!done) $("unpause").click();
    } else if (code==="KeyM" && index>=0 && !mapButton.hidden) {
      mapButton.click();
    } else if (index===6 && (code==="ArrowLeft" || code==="ArrowRight")) {
      if (!details) show(index,true);
      const music=actions.find(b=>b.matches("select"));
      music.selectedIndex=(music.selectedIndex+(code==="ArrowRight"?1:-1)+music.length)%music.length;
      music.onchange();
    } else return false;
    return true;
  }
  return {open,key,openControls,get skill(){return subpage?.steer ? subpage : null;},
    get subpage(){return !!(subpage || settings);},get map(){return index===-2;}};
}
