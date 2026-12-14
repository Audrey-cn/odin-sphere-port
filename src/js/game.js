import {combatAttributes,damage as calculateDamage} from "./damage.js";
import {difficultyPanel} from "./difficulty.js";
// 章节探索、线性场景回放与练习场
// ←/→ 或 A/D 行走，同向双击冲刺　J/Z/X 普通连击　空格 跳跃　K/Shift 格挡
// 敌人接近会挥击：被打掉血会硬直（KNOCKBACK），血量归零短暂倒下后重生。
// 逻辑固定 60fps 步长（累加器 + 真实时钟），渲染跟随 rAF。

import {preferences as prefs, setPreference, controlCode, keySettings, actionKey, menuDirection, panelCode} from "./settings.js";
import * as InputMode from "./input-mode.js";
import {mountTouchPad} from "./touch-pad.js";
import {createContextActions,hitTestWorldTargets} from "./context-actions.js";
import {reset as resetCamera,follow as followCamera} from "./camera.js";
import {FieldGroups,battleLocked} from "./field.js";
import * as THREE from "../vendor/three.module.js";
import { AnimPlayer } from "./anim-player.js";
import {Shop,loadShopUI,vendorPose} from "./shop.js";
import {ItemMotion} from "./item-motion.js";
import {ItemEffects} from "./item-effects.js";
import {Garden} from "./garden.js";
import {Inventory,LootRoom,itemRing,edible} from "./loot.js";
import {Abilities,progressAt,enemyStats,earnedExperience,killExperience} from "./growth.js";
import {skillRing} from "./skill-ring.js";
import {ActionAudio} from "./action-audio.js";
import {Kitchen,finishMeal} from "./cooking.js";
import {townScene,townDoors,townStores} from "./village.js";
import {gateMessage,routeAdvice,migrateGates} from "./gates.js";
import {BattleRating} from "./rating.js";
import {DiningRoom} from "./village-dining.js";
import {openWorldMap,askTravel} from "./world-map.js";
import {Phozons} from "./phozons.js";
import {Powers} from "./powers.js";
import {SkillShots,MercedesShots} from "./ice.js";
import {loadFlight,showFlightGroups} from "./flight-stage.js";
import {Berserk} from "./berserk.js";
import {Commands} from "./commands.js";
import { Techniques } from "./techniques.js";
import { Combo, WINDOWS } from "./combo.js";
import { Footwork } from "./footwork.js";
import { startGuard, holdGuard, landGuard, blockHit } from "./guard.js";
import { World, GROUND_Y } from "./world.js";
import { boxesAt, hurtBoxes, union } from "./hitbox.js";
import { Targets } from "./targets.js";
import { Enemy } from "./enemy.js";
import { canPress, contactDistance, spaceBodies } from "./bodies.js";
import { loadScene, prepareScene, sceneStats, setTextureQuality } from "./scene-loader.js";
import {createPostFX} from "./postfx.js";
import {createAtmosphere} from "./atmosphere.js";
import {applyTo as applyQuality, getQuality, getPreset as qualityPreset, setQuality,
  subscribe as subscribeQuality} from "./quality.js";
import {createInterp} from "./render-interp.js";
import {applyBookTheme} from "./book-theme.js";
import { Prop } from "./props.js";
import { Projectile } from "./projectile.js";
import {heroes, guide, saveRoom, readSave, inspectSave, terrain, encounter} from "./campaign.js";
import {play as playSfx, applyMix, playCue, unlockAudio, sfxStats, configureAudio, soundEnabled,
        warmCues, pauseAudio, enterDramaAudio, toggleAudio, narrate, stopVoice, audioStatus, musicTracks, selectMusic, musicMode, setMusicScene} from "./sfx.js";
import { renderMap } from "./map.js";
import {pauseScreen, titleScreen} from "./menu.js";
import {battleRoute,progress as finaleProgress,finishBattle,storeFinale} from "./finale.js";
import {storyQueue,finaleQueue} from "./story-flow.js";
import {tutorialRoute,teach,rememberScenes,seenScenes} from "./scenario.js";
import {createHud} from "./hud.js";
import {entryPose,reachesFall} from "./campaign.js";
import {gateLights} from "./gate-lights.js";
import {portalWipe,clearWipe} from "./portal-wipe.js";
import {tickSigns} from "./portal-hud.js";
import {activePoints,pointSelector} from "./checkpoints.js";
import { loadFont } from "./font.js";
import {atSwitch,overhear,drawDialogue} from "./npc-dialogue.js";

const qs = new URLSearchParams(location.search);
const $ = id => document.getElementById(id);
const campaign = qs.get("campaign");
const ragnarok=!!campaign && qs.get("ragnarok")==="1";
const tutorial=!!campaign && !ragnarok && qs.get("tutorial")==="1";
const reading=qs.get("reading")==="1";
const cardParams=qs.get("cards")==="0"?{cards:"0"}:{};
const guideLabels=qs.get("guide")==="1";
document.body.classList.toggle("field-hud",!!campaign && !guideLabels);
let choices;
let flow,choicePanel,inventory,growth,levels,abilities,powers,ice,rapid,lights,lootRoom,noticeTicks=0,castQueued=false;
const skill=(code,param=0)=>abilities?.value(code,param)??0;
const multiplier=code=>1+skill(code)/100;
const bagState=()=>inventory && {...inventory.snapshot(),powers:powers?.snapshot(),learned:[...abilities.learned]};
const difficulties=["SWEET","NORMAL","EXPERT"];
let difficulty="NORMAL";
const library = !location.search || qs.has("menu") || (!campaign && qs.has("boot"));
const originalTitle=library && qs.get("menu")!=="1";
let titleUI,pauseUI,readingArchive=false;
const choice = campaign || qs.get("char") || qs.get("route");
let charId = Object.hasOwn(heroes, choice) ? choice : "gwen";
let graph, chapterRoute, plan, room, arrival, checkpoint, saveSlot, graduationSlot, groundAtX, terrainNow, transit;
let garden,gardenSheet,planting;
let flight,flightBook,shooterBook;
let actionAudio,kitchen,dining=false,fastMeal=false;
let village,sideTrip,revisit,opening,locks;
let away,interlude,courseStage,courseTimer=0,teaching;
let courses=new Set();
function insertedLesson(dest,loot) {
  if (!reading || tutorial || ragnarok || explore || complete || !loot) return;
  const item=loot.interludes?.[dest.oeb];
  if (item && (item.stage==="PSYPHER" || item.stage==="MAURY_COOKING" || loot.mix?.rules && loot.mix.lessons[item.oeb]) && !courses.has(item.tutorialIndex)) return {...item,exit:false};
}
// Prompts follow the input that last really happened: keyboard keycaps,
// touch button names or controller glyphs (docs/135).
function touchHintText(text) {
  if (!(touchScreen.matches || navigator.maxTouchPoints > 0) && InputMode.current()==="keyboard") return text;
  return InputMode.hintText(text);
}

function updateCourse() {
  if (!interlude || state.switching) return;
  const note=$("lesson");
  const hint=(...ids)=>ids.map(id=>interlude.messages.find(m=>m.id===id).text).join("\n")
    .replace(/@c\(\d+\)|@\/c/g,"").replaceAll("@#(22)"," Esc ").replaceAll("##(SKILLLIST)"," "+actionKey("list")+" ")
    .replaceAll("##(ITEMRING)"," "+actionKey("bag")+" ").replaceAll("@#(103)"," "+actionKey("attack")+" ").replaceAll("@#(100)"," F ")
    .replaceAll("@#(4)@#(5)"," "+actionKey("pageLeft")+"／"+actionKey("pageRight")+" ")
    .replaceAll("##(MALBERRY_C)","桑椹").replaceAll("##(MM_HEAL_C)","治癒");
  const set=(stage,text)=>{
    if (courseStage===stage) return;
    courseStage=stage;
    note.hidden=false;
    note.textContent=touchHintText(text);
    note.onclick=()=>{note.hidden=true;};
  };
  if (interlude.stage==="MAURY_COOKING") {
    if (courses.has(interlude.tutorialIndex)) {
      if (courseTimer<210) set("served",hint(189,190));
      else set("goodbye",hint(191));
      if (++courseTimer>=320) {courseTimer=0;switchRoom(routeStep,arrival);}
    } else if (!kitchen || kitchen.phase==="bell") {
      if (++courseTimer>60) set("bell",hint(192)+"　"+actionKey("attack"));
    } else if (kitchen.phase==="arrival") {
      if (kitchen.time>150) set("maury",hint(180,181));
    } else if (!inventory.carried[212] || !inventory.archive[130]) {
      set("egg",hint(183,184)+"\n"+actionKey("attack")+"　攻擊　　 ↓　拾取");
    } else set("chef",hint(182,186)+"　F");
    return;
  }
  const mix=inventory.source.mix?.lessons[interlude.oeb];
  if (mix) {
    const index=interlude.tutorialIndex;
    if (courses.has(index)) {
      set("mixed",index===4?hint(243,244):index===5?hint(251,253):hint(262,263));
      if (++courseTimer>=165) {courseTimer=0;switchRoom(routeStep,arrival);}
    } else if (index===4 && !inventory.carried[245]) {
      set(lootRoom?.plant?.phase==="buried"?"plant":"carrot",
        lootRoom?.plant?.phase==="buried"?hint(236)+"\n"+actionKey("attack")+"　攻擊":hint(237)+"\n↓　拾取");
    } else if (inventory.carried[mix.base.id] && inventory.carried[mix.materials[0].id]>=mix.materials[0].count) {
      set("blend",index===4?hint(240,241):index===5?hint(249,250):hint(258,261));
    } else set("supplies",hint(index===4?238:index===5?248:257)+"\n"+actionKey("attack")+"　攻擊　　 ↓　拾取");
    return;
  }
  if (courseStage==="cast") {
    if (++courseTimer>=130) {
      set("end",hint(223,225));
      courseTimer=0;
    }
  } else if (courseStage==="end") {
    if (++courseTimer>=150) {
      courseTimer=0;
      courses.add(interlude.tutorialIndex);
      switchRoom(routeStep,arrival);
    }
  } else if (powers.ranks[6]) {
    if (courseStage!=="learned") powers.pp=powers.maxPP;
    set("learned",hint(220,222));
    if (techniques.name==="POWER_6") {
      courseStage="cast";courseTimer=0;note.hidden=true;
    }
  } else if (inventory.prisms[6]) {
    if (courseStage==="chest" && ++courseTimer<150) return;
    set("prism",hint(215,216));
  } else set("chest",hint(212,214)+"\n"+actionKey("attack")+"　攻擊　　 ↓　拾取");
}
let won = new Set(), visited = new Set(), explore = qs.get("mode") === "explore";
let failedLoad = false, portrait = false, paused = false, complete = false, saved = true;
let markers = [], available = [], events = [], roomSpawns = [], roomEpoch = 0;
let message = "", viewingDrama = false, storyRequest = 0;
const playMode = !!campaign || qs.has("route");

const STAGE_MANIFEST = "../../data/web/scenes/stage_manifest.json";
const ROUTES = "../../data/web/scenes/routes.json";
const V = "?v=" + (qs.get("v") || "20261213-item3");   // 数据版本：管线重烘焙后升级；临时绕缓存用 ?v=xxx

// 本地服务/浏览器偶发连接重置：取数重试（最终仍失败才抛出）
async function fetchJSON(url, tries = 3) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url);
      if (!r.ok) throw Error(url + " HTTP " + r.status);
      return await r.json();
    }
    catch (e) {
      if (i >= tries - 1) throw new Error(url.split("?")[0]+" · "+e.message);
      await new Promise(r => setTimeout(r, 120 * (i + 1)));
    }
  }
}
let zoom = 1.6;
let MAX_HP = 3;

let renderer;
try {
  // The 2D-sprite renderer never needed 4x MSAA: every quad is alpha-tested
  // and the scene's own blend order is authored. MSAA cost the fill rate
  // without fixing hand-drawn edges; RCAS/DPR handle sharpness instead.
  renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: "high-performance" });
} catch (err) {
  $("loading").textContent = "此浏览器无法启动 WebGL。请在开启硬件加速的 Safari、Edge 或 Chrome 中打开。";
  throw err;
}
renderer.setPixelRatio(Math.min(devicePixelRatio, qualityPreset().dprMax));
document.body.appendChild(renderer.domElement);

const postfx = createPostFX(renderer);
applyQuality(renderer, postfx);
setTextureQuality(getQuality(), renderer);
subscribeQuality(() => {
  applyQuality(renderer, postfx);
  setTextureQuality(getQuality(), renderer);
  atmosphere.setQuality(getQuality());
  resize();
});

const scene = new THREE.Scene();
const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -1000, 1000);
// v2.1 绘本光影/空气透视/氛围粒子：只在 balanced/storybook 启用，eco 零开销。
const atmosphere = createAtmosphere(scene, camera);
atmosphere.setQuality(getQuality());
postfx.setAuxInfo(() => atmosphere.info());

let portalParams,portalScenes,drawGateLights,dormantLight,pointTable,arrivalTable,battleTable,pointMenu,points=new Set();
const drawHud = createHud({version:V,onOpenMap(){
  if (campaign && window.__ready && !uiOverlayOpen()) showPause(true,true);
},onPortals:campaign?(data,image)=>{
  portalParams=data.params;
  portalScenes=data.scenes;
  drawGateLights=gateLights(scene,data,image);
  tickSigns(markers,state,portalParams);
}:null});
const hud = {
  score: document.getElementById("score"),
  state: document.getElementById("state"),
  hp: document.getElementById("hp"),
  objective: document.getElementById("objective"),
};
const fadeEl = document.getElementById("fade");
const flashEl = document.getElementById("flash");

document.body.classList.toggle("hide-tips",!prefs.tips);
const keys = {};
window.__keys = keys;
const hintEl=document.getElementById("hint");
const hintOriginal=hintEl?.innerHTML ?? "";
function refreshKeyHints() {
  for (const el of document.querySelectorAll("[data-binding]")) {
    const label=InputMode.label(el.dataset.binding);
    el.textContent=label;
    el.classList.toggle("pad-glyph",InputMode.current()==="gamepad");
  }
  if (hintEl) {
    if (InputMode.current()==="gamepad") {
      hintEl.textContent="左摇杆 移动　X 连击　A 跳跃　B 格挡　RB 闪避　LB 道具环　LT 技能列表　Back 地图　Start 暂停";
    } else {
      hintEl.innerHTML=hintOriginal;
      for (const el of hintEl.querySelectorAll("[data-binding]")) el.textContent=InputMode.label(el.dataset.binding);
    }
  }
}
refreshKeyHints();
InputMode.subscribe(()=>refreshKeyHints());
const commands=new Commands(keys);
const padHeld = new Set();
let padRageChord=false,carryWalk=false;
const horizontal=code=>["KeyA","KeyD","ArrowLeft","ArrowRight"].includes(code);
const steering=code=>!state.switching || carryWalk && horizontal(code);
const vertical=()=>Number(!!(keys.ArrowUp || keys.KeyW))-Number(!!(keys.ArrowDown || keys.KeyS));
const held = new Map();
const direction = () => Number(!!(keys.ArrowRight || keys.KeyD)) - Number(!!(keys.ArrowLeft || keys.KeyA));
let lastTap, runDir = 0, footwork, techniques;
function locomotion() {
  if (!state.grounded) return "JUMP";
  const dir = direction();
  if (!dir || movePlayerX(state.x,state.x+dir) === state.x) return "IDLE";
  return dir === runDir ? "RUN" : "WALK";
}
function cancelRun() {
  lastTap = null;
  runDir = 0;
}
function setControl(code, down, source, cancelled = false) {
  if (down && waveState?.showResult) return;
  const owners = held.get(code) || new Set();
  if (owners.has(source) === down) return;
  const prev = direction();
  if (down) { owners.add(source); held.set(code,owners); }
  else { owners.delete(source); if (!owners.size) held.delete(code); }
  if (code==="KeyR" && down && !keys[code]) rageQueued=true;
  if (code==="KeyC" && down && !keys[code]) castQueued=true;
  commands.set(code,owners.size>0,cancelled,prev,vertical());
  const dir = direction();
  if (down && (horizontal(code) || ["KeyW","KeyS","ArrowUp","ArrowDown"].includes(code)))
    commands.steer(dir,vertical());
  if (dir === prev) return;
  runDir = 0;
  // Count the second press even when the first press/release was between ticks.
  // Repeated keydowns and releasing one of two conflicting directions cannot start a run.
  if (cancelled || (down && !dir) || (!down && dir)) { cancelRun(); return; }
  if (!down) return;
  const now = window.__frozen ? window.__dbg.steps * 1000/60 : performance.now();
  if (lastTap?.dir === dir && now - lastTap.time <= 250) {
    runDir = dir;
    lastTap = null;
  } else lastTap = {dir, time:now};
}
function clearInput(keepWalking=false) {
  touchPad?.cancelEvade();
  actionAudio?.cancelSteps();
  titleUI?.release();
  pauseUI?.skill?.release();
  for (const k in keys) {
    if (keepWalking===true && horizontal(k)) continue;
    keys[k]=false;
    held.delete(k);
  }
  commands.clear();
  techniques?.clearButtons();
  castQueued=rageQueued=false;
  // Only continuous horizontal input crosses a room boundary. Keep its
  // original owners live so a release during the load really stops walking.
  if (keepWalking===true) lastTap=null;
  else cancelRun();
}
function syncAudio() {
  pauseAudio(document.hidden || portrait || (paused && !viewingDrama));
}

let selectedAction = 0;
function positionAction() {
  const m=available.length===1 && available[0];
  const hit=m && m.sign && !m.lock && m.hit;
  const box=$("actions");
  box.classList.toggle("at-sign",!!hit);
  if (hit) for (const [key,value] of Object.entries(hit)) {
    box.style.setProperty("--sign-"+key,Math.round(value)+"px");
  }
}
function paintActions() {
  $("actions").classList.remove("at-sign");
  $("actions").replaceChildren();
  available.forEach((m,i)=>{
    const active = i===selectedAction;
    // Touch layouts must not advertise keyboard keys. The prompt keeps the
    // hold-Up affordance for a locked gate and drops the "F" prefix.
    const touchHint=touchScreen.matches || navigator.maxTouchPoints>0;
    const prefix=!active?"":touchHint?(m.lock?"↑　":""):(m.lock?"↑ + F　":"F　");
    const b = actionButton($("actions"), prefix + m.label,m.run);
    b.dataset.id=m.id;
    if (m.sign && !m.lock) b.dataset.sign="";
    b.setAttribute("aria-pressed",active);
  });
}
function confirmLesson(code) {
  if (!teaching?.manual() || paused || choicePanel || portrait || viewingDrama || state.switching) return false;
  if (["Escape","KeyP"].includes(code)) return false;
  if (["Enter","Space","KeyF","KeyJ","KeyZ","KeyX"].includes(code)) teaching.confirm();
  return true;
}
function press(code) {
  if (choicePanel) return choicePanel.key(code);
  if (waveState?.showResult) return;
  if (portrait || viewingDrama || !window.__ready || state.switching || failedLoad) return;
  if (library) {
    if (titleUI) return titleUI.key(code);
    if (code==="Enter") ($("continue").hidden ? $("start") : $("continue")).click();
    if (["ArrowUp","ArrowDown"].includes(code)) {
      const list = Object.keys(heroes);
      const i = list.indexOf(charId);
      $("heroes").children[(i+(code==="ArrowUp"?4:1))%5].click();
    }
    return;
  }
  if (dining) return;
  if (code==="KeyI") return openBag();
  if (campaign && code==="KeyQ") return openPowers();
  if (code === "Escape" || code === "KeyP" || (campaign && code==="KeyM")) {
    if (story) hideStory();
    else if (!complete) showPause(!paused,code==="KeyM");
    return;
  }
  if (paused || complete || transit) return;
  if (story && ["KeyT","KeyF","Enter"].includes(code)) { advanceStory(); return; }
  if (campaign && !story && ["ArrowUp","KeyW"].includes(code)) {
    const point=available.find(m=>m.checkpoint);
    if (point && !available[selectedAction]?.lock) {point.run();return;}
  }
  if (campaign && !story && !available[0]?.lock && available.length>1 && ["ArrowUp","ArrowDown"].includes(menuDirection(code))) {
    selectedAction = (selectedAction+(menuDirection(code)==="ArrowUp" ? -1:1)+available.length)%available.length;
    playSfx("select");
    paintActions();
    return;
  }
  if (campaign && ["KeyF","Enter","KeyT"].includes(code)) {
    const action=available[selectedAction];
    if (action?.lock && !(keys.ArrowUp || keys.KeyW || padHeld.has("ArrowUp"))) {
      announce(action.gate?gateMessage(action.gate,inventory,locks.messages):"開啟　↑ + F");
      return;
    }
    action?.run();
    return;
  }
  if (browseList && (code === "KeyQ" || code === "KeyE")) browse(code==="KeyE"?1:-1);
}

function browse(delta) {
  const i = Math.max(0, Math.min(browseList.length - 1,browseIndex+delta));
  const q = new URLSearchParams(location.search);
  q.set("scene", browseList[i].dir);
  location.search = q;
}
addEventListener("keydown", e => {
  if (!e.repeat && e.code && e.code!=="Unidentified" && !e.ctrlKey && !e.altKey && !e.metaKey)
    InputMode.note("keyboard");
  if (padCardOpen) { padCardKey(e); return; }
  if (portrait || viewingDrama || readingArchive || titleUI?.modal || e.altKey || e.ctrlKey || e.metaKey || (originalTitle && !titleUI)) return;
  unlockAudio();
  if (choicePanel) {
    e.preventDefault();
    const code=panelCode(e.code,choicePanel.paging,$("itemRing") || $("skillRing"));
    if (code && !e.repeat) choicePanel.key(code);
    return;
  }
  if (paused && pauseUI?.skill) {
    const code=e.code && e.code!=="Unidentified" ? e.code : e.key;
    if (pauseUI.skill.steer(code,true,"keyboard") || e.repeat || pauseUI.skill.key(code)) {
      e.preventDefault();
      return;
    }
  }
  const nav=menuDirection(e.code);
  if ((paused || library) && nav!==e.code && e.target.matches?.("select")) {
    e.preventDefault();
    const select=e.target,dir=nav==="ArrowLeft" || nav==="ArrowUp"?-1:1;
    if (!select.disabled && select.length) {
      select.selectedIndex=(select.selectedIndex+dir+select.length)%select.length;
      select.dispatchEvent(new Event("change"));
    }
    return;
  }
  if (paused && !pauseUI?.skill && !e.repeat && (pauseUI?.subpage || nav.startsWith("Arrow") && !e.target.matches?.("select") ||
      !e.target.matches?.("button,select,a")) && pauseUI?.key(!pauseUI.subpage && controlCode(e.code)==="KeyM"?"KeyM":nav)) {
    e.preventDefault();
    return;
  }
  if (paused && pauseUI?.subpage) return; // no fall-through to the pause menu or live actions
  if (titleUI && e.code!=="Tab" && !/^F[0-9]+$/.test(e.code)) {
    if (e.code==="Enter" && e.target.matches?.(".game-stage button:focus-visible")) return;
    e.preventDefault();
    if (!e.repeat) titleUI.key(nav);
    return;
  }
  if ((e.target.matches?.("select") && e.code!=="Escape") || (e.target.matches?.("button,a") &&
      (library || paused) && ["Space","Enter"].includes(e.code))) return;
  if (["ArrowLeft","ArrowRight","ArrowDown","ArrowUp","Space","Enter"].includes(e.code)) e.preventDefault();
  const code=library || paused || story ? nav : controlCode(e.code);
  if (!code) return;
  if (!e.repeat && confirmLesson(code)) {e.preventDefault();return;}
  if (!e.repeat) press(code);
  if (!library && !paused && !choicePanel && steering(code) && !(campaign && story) && !e.repeat && !transit && !state.ko) setControl(code,true,"keyboard");
});
addEventListener("keyup", e => {
  if (!padCardOpen && !choicePanel) {
    titleUI?.key(menuDirection(e.code),false);
    pauseUI?.skill?.steer(e.code && e.code!=="Unidentified" ? e.code : e.key,false,"keyboard");
  }
  const code=controlCode(e.code);
  if (code) setControl(code,false,"keyboard");
});
addEventListener("blur", clearInput);
document.addEventListener("visibilitychange", () => {
  clearInput();
  syncPauseClock();
  syncAudio();
});
addEventListener("pointerdown", unlockAudio);
addEventListener("pointerup", unlockAudio);
addEventListener("click", unlockAudio);
// The touch pad owns its geometry (fan layout, drag edits, presets) and
// feeds the same logical codes as the keyboard.
const touchPad=mountTouchPad({
  hero: charId,
  onBag(){ InputMode.note("touch"); openBag(); },
  onPowers(){ InputMode.note("touch"); openPowers(); },
  onKey(code,down,source,cancelled){ setControl(code,down,source,cancelled); },
  accept(code,retained=false) {
    if (document.hidden || padCardOpen || portrait || viewingDrama || choicePanel || state.ko || paused || !steering(code) || transit || (campaign && story)) return false;
    if (state.name==="HURT" && (code==="KeyK" || code==="KeyL")) return false;
    if (confirmLesson(code)) return false;
    if (!retained) InputMode.note("touch");
    return true;
  },
  onSettings(){ showPadSettings(); },
  onPause(){ if (!complete && !waveState?.showResult) showPause(true); },
  onWorldTap(x,y){ worldTap(x,y); },
});
// The atlas lives under data/web; carry the same ?v cache key as the item
// ring and skill ring, otherwise a rebuilt atlas can be served stale.
touchPad?.setAtlasVersion(V.replace(/^\?v=/, ""));
applyBookTheme(charId);

// v1.6 contextual capsules / world taps (src/js/context-actions.js).
// The module owns only DOM: game.js decides which entities are interactable.
const touchUI=createContextActions({onActivate(target){ target.run?.(); }});

// Track a real pointer edge even on modal controls. Deferred long-press
// callbacks and releases must not steal the mode back from newer input.
addEventListener("pointerdown", e => {
  if (e.pointerType==="touch" || e.pointerType==="pen") InputMode.note("touch");
}, {capture:true,passive:true});

// A short, still tap on the world canvas is an entity click. Drags and long
// presses stay with the camera/selection code; only a <10px, <500ms tap is
// promoted, so accidental swipes never open a menu.
let canvasTapStart=null;
renderer.domElement.addEventListener("pointerdown", e=>{
  if (e.target!==renderer.domElement || e.button!==0 || (e.pointerType==="touch" && !e.isPrimary)) return;
  canvasTapStart={id:e.pointerId,x:e.clientX,y:e.clientY,at:performance.now()};
});
renderer.domElement.addEventListener("pointerup", e=>{
  const start=canvasTapStart;
  canvasTapStart=null;
  if (!start || start.id!==e.pointerId || e.target!==renderer.domElement || e.button!==0) return;
  if (performance.now()-start.at>500 || Math.hypot(e.clientX-start.x,e.clientY-start.y)>10) return;
  worldTap(e.clientX,e.clientY);
});

// ---- Control settings card (docs/135) ---------------------------------
// Web-only: a controller button map, rumble strength and the touch layout
// presets. Everything here is browser-scoped, like the other web settings.
let padCard=null,padCardOpen=false,padCardPaused=false,padFocus=null;
function closePadSettings() {
  if (!padCardOpen) return;
  padCardOpen=false;
  touchPad?.setEdit(false);
  padCard?.remove();
  padFocus?.release();
  padFocus=null;
  padCard=null;
  // The card owns the screen. When it was opened straight from gameplay it
  // paused the room and resumes after 完成/Esc; from the pause card it simply
  // returns to the still-paused pause screen.
  if (padCardPaused) { padCardPaused=false; showPause(false); }
  syncTouchUI();
}
function padCardBack() {
  if (touchPad?.editing) $("padEdit").click();
  else closePadSettings();
}
function padCardKey(e) {
  if (e.code==="Tab") {
    e.preventDefault();
    padFocus.move(e.shiftKey?-1:1);
  } else if (e.code==="Escape" || e.code==="Backspace") {
    e.preventDefault();
    if (!e.repeat) padCardBack();
  }
  // Native Enter/Space, checkbox and range behavior stays inside the dialog.
}
function padCardCommand(code) {
  if (code==="Escape" || code==="KeyK") return padCardBack();
  const current=document.activeElement;
  if (code.startsWith("Arrow")) {
    const dir=code==="ArrowLeft" || code==="ArrowUp"?-1:1;
    if ((code==="ArrowLeft" || code==="ArrowRight") && padCard.contains(current) &&
        current.matches("input[type=range]")) {
      if (dir>0) current.stepUp(); else current.stepDown();
      current.dispatchEvent(new Event("input"));
    } else padFocus.move(dir);
  } else if (code==="Space" && padCard.contains(current)) current.click();
}
function showPadSettings() {
  if (padCardOpen || choicePanel || readingArchive || viewingDrama || portrait || dining ||
      story || state.switching || waveState?.showResult) return;
  // v2.2: reached from the unified pause card's 操作設定 entry. If a caller
  // opens it straight from live gameplay, pause first, or the room keeps
  // simulating (and enemies keep hitting) behind the card.
  if (!paused && !!campaign && !complete && !choicePanel && !story && !viewingDrama) {
    padCardPaused=true;
    showPause(true);
  }
  padCardOpen=true;
  clearInput();
  syncTouchUI(); // suspend before editing, even when opened in the same frame as pause
  const touch=!!touchPad;
  // v2.3: on a finger UI the first screen is the touch guide + quality; the
  // Xbox table collapses below. Keyboard/gamepad keep the table expanded.
  // Mode, not device capability: a touchscreen laptop driven by keyboard
  // must still open on the expanded Xbox table, and vice versa.
  const touchMode=document.body.classList.contains("input-touch");
  const tableOpen=touchMode?"":" open";
  const ui=document.createElement("div");
  ui.id="padSettings";
  ui.setAttribute("role","dialog");
  ui.setAttribute("aria-modal","true");
  ui.innerHTML=`
    <h2>操作設定</h2>
    ${touchMode?`<div class="pad-intro"><b>觸屏操作</b>
      <p>左半屏拖動＝移動（同向雙擊並按住＝衝刺）；右下「攻／跳／閃擋」。點左上血條＝道具環，
      點魔晶＝技能環；點右上地圖本體＝全圖；閃＝輕點，擋＝按住，鬆手收盾。</p></div>`:""}
    <div class="pad-row"><b>畫質</b>
      <button data-quality="eco">省電</button>
      <button data-quality="balanced">均衡</button>
      <button data-quality="storybook">繪本極致</button></div>
    <p class="pad-note">畫質即時切換；繪本極致含 RCAS 銳化與暖調柔光，較耗電。</p>
    ${touch?`<div class="pad-touch">
      <div class="pad-row"><b>觸控鍵位</b>
        <button data-preset="fan">扇形</button><button data-preset="compact">緊湊</button>
        <button data-preset="left">左手</button><button data-preset="reset">重置</button>
        <button id="padEdit">編輯位置</button></div>
      <label class="pad-slider">大小 <input id="padSize" type="range" min="65" max="150" value="${Math.round(touchPad.state.size*100)}"></label>
      <label class="pad-slider">透明 <input id="padAlpha" type="range" min="25" max="100" value="${Math.round(touchPad.state.opacity*100)}"></label>
      <label class="pad-toggle"><input id="padFloat" type="checkbox" ${touchPad.state.stickMode==="float"?"checked":""}> 浮動搖桿</label>
      <p class="pad-note">編輯位置時可拖曳任一圓鍵；設定會存在此瀏覽器。</p>
    </div>`:""}
    <details class="pad-map-wrap"${tableOpen}><summary>手把按鍵（標準 Xbox 對應）</summary>
      <table class="pad-map"><tbody>
        <tr><td>A</td><td>跳躍</td><td>B</td><td>格擋</td></tr>
        <tr><td>X</td><td>攻擊</td><td>Y</td><td>互動</td></tr>
        <tr><td>LB</td><td>道具環</td><td>RB</td><td>迴避</td></tr>
        <tr><td>LT</td><td>魔晶技能列表</td><td>RT</td><td>快捷技能</td></tr>
        <tr><td>Back</td><td>地圖</td><td>Start</td><td>暫停</td></tr>
        <tr><td>L3</td><td>吸收魔素</td><td>R3</td><td>釋放魔素</td></tr>
        <tr><td colspan="2">RB + Y</td><td colspan="2">狂暴化</td></tr>
      </tbody></table>
      <label class="pad-toggle"><input id="padVibe" type="checkbox" ${prefs.vibration?"checked":""}> 手把震動</label>
      <label class="pad-slider">強度 <input id="padStrength" type="range" min="0" max="100" value="${prefs.padStrength}"></label>
    </details>
    <div class="pad-fade" aria-hidden="true"></div>
    <div class="pad-row end"><button id="padClose" class="primary">完成</button></div>`;
  document.body.append(ui);
  padCard=ui;
  padFocus=InputMode.modalScope(ui,$("touch"));
  // v2.3 scroll affordance: the bottom hairline fade only shows while more
  // content remains below, and disappears at the end so it never dims 完成.
  const syncPadFade=()=>ui.classList.toggle("can-scroll",
    ui.scrollHeight-ui.clientHeight>2 && ui.scrollTop+ui.clientHeight<ui.scrollHeight-2);
  ui.addEventListener("scroll",syncPadFade,{passive:true});
  requestAnimationFrame(syncPadFade);
  ui.querySelector("#padClose").onclick=closePadSettings;
  // 畫質 hot-switch: quality.js notifies the renderer/postfx subscription,
  // so the button only persists the choice and repaints its pressed state.
  const qualityButtons=[...ui.querySelectorAll("[data-quality]")];
  const syncQualityButtons=()=>qualityButtons.forEach(b=>
    b.setAttribute("aria-pressed",String(b.dataset.quality===getQuality())));
  syncQualityButtons();
  for (const b of qualityButtons)
    b.onclick=()=>{ setQuality(b.dataset.quality); syncQualityButtons(); };
  ui.querySelector("#padVibe").onchange=e=>setPreference("vibration",e.target.checked);
  ui.querySelector("#padStrength").oninput=e=>setPreference("padStrength",Number(e.target.value));
  if (touch) {
    ui.querySelector("#padEdit").onclick=e=>{
      const on=!touchPad.editing;
      ui.classList.toggle("editing",on);
      touchPad.setEdit(on);
      e.target.focus({preventScroll:true});
      if (on) ui.scrollTop=0;
      else e.target.scrollIntoView({block:"nearest"});
      e.target.setAttribute("aria-pressed",String(on));
      e.target.textContent=on?"完成拖曳":"編輯位置";
    };
    for (const b of ui.querySelectorAll("[data-preset]"))
      b.onclick=()=>{ touchPad.applyPreset(b.dataset.preset);
        ui.querySelector("#padSize").value=Math.round(touchPad.state.size*100);
        ui.querySelector("#padAlpha").value=Math.round(touchPad.state.opacity*100);
        ui.querySelector("#padFloat").checked=touchPad.state.stickMode==="float"; };
    ui.querySelector("#padSize").oninput=e=>touchPad.setSize(Number(e.target.value)/100);
    ui.querySelector("#padAlpha").oninput=e=>touchPad.setOpacity(Number(e.target.value)/100);
    ui.querySelector("#padFloat").onchange=e=>touchPad.setFloat(e.target.checked);
  }
}
// Menu navigation is separate from game controls. Use physical button
// names as the latch so holding A/Start across a mode change cannot repeat.
function menuPad(code) {
  if (titleUI) return titleUI.key(code);
  if (paused) {
    const nested=pauseUI?.subpage;
    if (pauseUI?.key(code) || nested) return;
  }
  const panel = library ? $("library") : $("overlay");
  const controls = [...panel.querySelectorAll("button,a,select")].filter(b=>!b.hidden);
  const initial = library ? ($("continue").hidden ? $("start") : $("continue"))
    : complete ? panel.querySelector("a") : $("unpause");
  const current = controls.includes(document.activeElement) ? document.activeElement : initial;
  if (code==="Escape" || code==="KeyK") {
    if (paused && !complete) showPause(false);
    return;
  }
  if (code==="Space") {
    if (!current.matches("select")) current.click();
    return;
  }
  const adjust = code==="ArrowLeft" || code==="ArrowRight";
  const dir = code==="ArrowLeft" || code==="ArrowUp" ? -1 : 1;
  if (adjust && current.matches("select")) {
    current.selectedIndex=(current.selectedIndex+dir+current.length)%current.length;
    current.dispatchEvent(new Event("change"));
  } else if (code.startsWith("Arrow")) {
    const next = controls[(controls.indexOf(current)+dir+controls.length)%controls.length];
    if (next.parentNode===$("heroes")) next.click();
    next.focus();
  }
}
const notePadEdges=InputMode.padEdgeTracker();
function pollPad() {
  const modal=readingArchive || titleUI?.modal && !viewingDrama;
  const pad = Array.from(navigator.getGamepads?.() || []).find(Boolean);
  const canPan=paused && pauseUI?.map && !padCardOpen && !portrait && !document.hidden &&
    !viewingDrama && !choicePanel && !modal;
  const simpleMap=prefs.simpleMap && campaign && !paused && !portrait && !document.hidden && !story &&
    !choicePanel && !viewingDrama && !modal && !padCardOpen && !state.switching && !complete && !state.ko;
  notePadEdges(pad,canPan,!document.hidden && !portrait,simpleMap);
  if (!pad) padRageChord=false;
  if (failedLoad || (!pad && !padHeld.size)) return;
  const active = new Set();
  if (pad) {
    const mapping = {0:"Space",1:"KeyK",2:"KeyJ",3:"KeyF",4:"KeyI",5:"KeyL",6:"KeyQ",7:"KeyC",8:"KeyM",9:"Escape",10:"KeyV",11:"KeyB",
      12:"ArrowUp",13:"ArrowDown",14:"ArrowLeft",15:"ArrowRight"};
    for (const [i,code] of Object.entries(mapping)) if (pad.buttons[i]?.pressed) active.add(code);
    // R + triangle on the original controller. Do not fire dodge or a
    // shortcut skill when both buttons form the berserk command.
    if (!active.has("KeyL") && !active.has("KeyF")) padRageChord=false;
    if (rage && !paused && !choicePanel && !story && !viewingDrama && !state.switching &&
        active.has("KeyL") && active.has("KeyF")) padRageChord=true;
    if (padRageChord) {
      // Releasing triangle before R (or vice versa) is not a new command.
      if (active.has("KeyL") && active.has("KeyF")) active.add("KeyR");
      active.delete("KeyL"); active.delete("KeyF");
    }
    if (canPan) {
      const pan=v=>Math.abs(v)>.22 ? v*8 : 0;
      const dx=pan(pad.axes[2]),dy=pan(pad.axes[3]);
      if (dx || dy) $("map").querySelector("svg[data-battle-map]")?.dispatchEvent(
        new CustomEvent("map-pan",{detail:{dx,dy}}));
    }
    if (Math.abs(pad.axes[0])>0.32) active.add(pad.axes[0]<0?"ArrowLeft":"ArrowRight");
    if (Math.abs(pad.axes[1])>0.55) active.add(pad.axes[1]<0?"ArrowUp":"ArrowDown");
  }
  if (simpleMap && pad && Math.hypot(pad.axes[2]||0,pad.axes[3]||0)>.55) active.add("KeyM");
  for (const code of padHeld) if (!active.has(code)) {
    if (!padCardOpen && !choicePanel) {
      titleUI?.key(code,false);
      pauseUI?.skill?.steer(code,false,"pad");
    }
    setControl(code,false,"pad",!pad);
    padHeld.delete(code);
  }
  // A chord belongs to the sheet that was on top at sample time. Never
  // send its second edge into a newly opened or just uncovered screen.
  const card=padCard,panel=choicePanel,wasPaused=paused,nested=pauseUI?.subpage,drama=viewingDrama;
  for (const code of active) if (!padHeld.has(code)) {
    padHeld.add(code);
    if (modal || portrait || document.hidden || card!==padCard || panel!==choicePanel ||
        wasPaused!==paused || nested!==pauseUI?.subpage || drama!==viewingDrama) continue;
    if (card) {padCardCommand(code);continue;}
    if (choicePanel) {
      if (choicePanel.pad) choicePanel.pad(code);
      else choicePanel.key(choicePanel.world?({KeyI:"KeyQ",KeyL:"KeyE",KeyF:"KeyJ"}[code]||code):code);
      continue;
    }
    if (viewingDrama) {
      document.querySelector("#theatre, #drama-card")?.dispatchEvent(new CustomEvent("drama-pad",{detail:code}));
      continue;
    }
    unlockAudio();
    if (paused && pauseUI?.skill?.steer(code,true,"pad")) continue;
    if (library || paused) { menuPad(paused && pauseUI?.map && pointMenu && code==="Escape"?"KeyP":code); continue; }
    if (state.switching) {
      if (steering(code)) setControl(code,true,"pad");
      continue;
    }
    if (story && code==="Space") { advanceStory(); continue; }
    if (confirmLesson(code)) continue;
    press(code);
    if (!paused && !choicePanel && !state.switching && !(campaign && story) && !state.ko && !transit) setControl(code,true,"pad");
  }
}
// v2.2 diegetic HUD entries (brief §一.1–3). The original HUD canvas paints
// the LV crest, HP bar, PP crystal row and the clipped minimap; nothing is
// covered any more:
//   * #pause (the old black "Ⅱ" block) is hidden — pause lives on the LV
//     bookmark clasp below the crest, on Esc, and on the gamepad Start.
//   * the clasp is one shared 選單 · 設定 entry (pause overlay owns continue,
//     quality, key rebinding, save and the return-to-attic link).
//   * tapping the painted HP bar opens the item/food ring; tapping the painted
//     PP crystal row opens the skill wheel.
// Rectangle placement comes from hud.js (`window.__hudHits`), i.e. the exact
// boxes the native gauge actually painted, so no guessed offsets are used.
let hudEntries = null;
function buildHudEntries() {
  if (hudEntries) return hudEntries;
  const hud = document.getElementById("hud");
  if (!hud) return null;
  const clasp = document.createElement("button");
  clasp.id = "pauseClasp";
  clasp.type = "button";
  clasp.innerHTML = '<span class="clasp-dot" aria-hidden="true"></span><span>選單 · 設定</span>';
  clasp.setAttribute("aria-label", "開選單與設定");
  clasp.onclick = () => { if (!complete && !waveState?.showResult) showPause(true); };
  const entry = (id, label, run) => {
    const b = document.createElement("button");
    b.id = id;
    b.type = "button";
    b.className = "hud-tap";
    b.setAttribute("aria-label", label);
    b.onclick = run;
    return b;
  };
  const hp = entry("hpTap", "點血條開道具環", () => { if (!uiOverlayOpen()) openBag(); });
  const pp = entry("ppTap", "點魔晶開技能環", () => { if (!uiOverlayOpen()) openPowers(); });
  hud.append(clasp, hp, pp);
  hudEntries = {clasp, hp, pp};
  return hudEntries;
}
function placeHudEntries() {
  const ui = buildHudEntries();
  if (!ui) return;
  const hits = window.__hudHits;
  const open = uiOverlayOpen();
  const available=!open && !!campaign && !portrait && !library;
  const show=available && prefs.hud && !!hits?.crest;
  const put = (el, box, pad) => {
    if (!box) { el.hidden = true; return; }
    el.hidden = !show;
    if (!show) return;
    // Grow the painted box to at least a 44 px thumb target, centred on it so
    // the HP and PP zones never trade their own bands.
    const w = Math.max(44, box.w + pad * 2), h = Math.max(44, box.h + pad * 2);
    Object.assign(el.style, {
      left: Math.round(box.x + box.w / 2 - w / 2) + "px",
      top: Math.round(box.y + box.h / 2 - h / 2) + "px",
      width: Math.round(w) + "px", height: Math.round(h) + "px",
    });
  };
  put(ui.hp, hits?.hp, 4);
  put(ui.pp, hits?.pp, 4);
  // The clasp hangs directly under the crest/PP block, flush to the HUD's
  // left inset. Its painted tab is small; ::after widens the hit area.
  const crest = hits?.crest, pp = hits?.pp;
  ui.clasp.classList.toggle("fallback",!show);
  if (!show) {
    ui.clasp.hidden=!available;
    ui.clasp.style.removeProperty("top");
    ui.clasp.style.removeProperty("left");
    return;
  }
  // Clear both the crest and the PP crystal row: in the native layout the
  // crest overlaps the PP row's left edge, so a fixed crest-only offset cut
  // into the crystal.
  const under = Math.max(crest.y + crest.h, (pp ? pp.y + pp.h : 0)) + 6;
  Object.assign(ui.clasp.style, {
    left: Math.round(Math.max(10, crest.x - 44)) + "px",
    top: Math.round(under) + "px",
  });
  ui.clasp.hidden = false;
}

$("pause").onclick = () => showPause(true);
$("unpause").onclick = () => showPause(false);
$("story").onclick = () => advanceStory();
// The theatre owns input and audio while open. Preserve the book or the pause map underneath.
const books = {gwen:"A",cornelius:"B",mercedes:"C",oswald:"D",velvet:"E"};
// OP_DRAMA is a title reel. Three reels contain scenes from chapters 4 and 5.
const theatreStart = {gwen:"A0_0_0",cornelius:"B0_2_2",mercedes:"C0_2_2",oswald:"D0_2_2",velvet:"E0_2_2"};
async function watchDrama(button,chapter=0,group="start",replay) {
  if (viewingDrama || (portrait && !chapter) || !window.__ready || state.switching) return;
  viewingDrama = true;
  const panel = library ? $("library") : $("overlay");
  panel.inert = true;
  clearInput();
  unlockAudio();
  enterDramaAudio(true);
  syncAudio();
  try {
    const {openDrama,showDramaCard} = await import("./drama.js");
    if (!chapter && !replay) {
      await openDrama({version:V,id:theatreStart[charId]});
    } else {
      const ids=replay || storyQueue(flow,charId,chapter,group);
      // StageName belongs to an act, not each ODB. A new page is keyed
      // to its first cutscene. RE deliberately omits C6 and D3's last page.
      const showCards=!replay && ids.length && !cardParams.cards && (reading || originalTitle);
      const before=showCards && ({prologue:1,afterTutorial:3,start:2,boss:4,outro:6})[group];
      const actChapter=group==="prologue" || group==="afterTutorial"?0:chapter;
      const card=(chapter,act,id)=>showDramaCard({version:V,hero:charId,chapter,act,id});
      if (before) await card(actChapter,before,ids[0]);
      const reached=[];
      for (const id of ids) {
        const result=await openDrama({version:V,id,autoClose:true,hero:charId});
        if (!id.startsWith("StaffRoll")) reached.push(id);
        if (result==="next" && !id.startsWith("StaffRoll")) continue;
        if (result!=="end") break;
      }
      // A skipped staff roll bypasses the curtain call. Don't unlock a
      // scene in the attic that the ending script never reached.
      if (ids.some(id=>id.startsWith("StaffRoll"))) rememberScenes(reached);
      else if (!replay || group==="finale") rememberScenes(ids);
      if (before) {
        if (group==="outro" || group==="afterTutorial") {
          if (actChapter<7) await card(actChapter+1,1);
        } else await card(actChapter,before+1);
      }
    }
  } catch (e) {
    console.error("theatre",e);
    $(library?"note":"progress").textContent = "剧情加载失败，请检查本地演出数据后重试。";
  } finally {
    viewingDrama = false;
    panel.inert = false;
    clearInput();
    syncAudio();
    enterDramaAudio(false, !!chapter && group!=="boss");
    soundLabels();
    if (!chapter) button?.focus({preventScroll:true});
    last = performance.now();
    acc = 0;
  }
}
for (const button of document.querySelectorAll("[data-drama]")) button.onclick = () => watchDrama(button);

function soundLabels() {
  for (const b of document.querySelectorAll(".sound")) {
    b.textContent = soundEnabled() ? "声音开" : "声音关";
    b.onclick = () => { toggleAudio(); soundLabels(); };
  }
}
soundLabels();
function actionButton(container,label,run) {
  const b = document.createElement("button");
  b.textContent = label;
  b.onclick = e => { b.blur(); if (e.isTrusted || !library) playSfx(container===$("heroes")?"select":"confirm"); run(); };
  container.append(b);
  return b;
}
function setDifficulty(value) {
  difficulty=difficulties.includes(value)?value:"NORMAL";
  try { localStorage.setItem("odin.difficulty",difficulty); } catch {}
}
function announce(text,icon) {
  const el=$("find");
  el.replaceChildren();
  if (icon) {
    const img=document.createElement("img");
    img.src="../../data/web/"+icon+V;
    el.append(img);
  }
  el.append(text);
  el.hidden=false;
  noticeTicks=114;
}
function levelStats() {
  if (!inventory) return;
  const stats=progressAt(growth,charId,inventory.xp,inventory.foodHP);
  const bonus=inventory.bonus(12);
  stats.maxHp=Math.floor(stats.maxHp*(100+bonus)/100);
  stats.ap-=abilities?.spent??0;
  return stats;
}
function refreshHealth(heal=0,topUp=true) {
  const limit=levelStats().maxHp;
  state.hp=Math.min(limit,state.hp+heal+(topUp?Math.max(0,limit-MAX_HP):0));
  MAX_HP=limit;
  setHud();
}
function openPowers() {
  if (!powers || teaching?.manual() || flight || dining || waveState?.showResult || choicePanel || paused || complete || portrait || state.ko || transit ||
      story || viewingDrama || state.switching || !window.__ready) return;
  clearInput();
  if (techniques.items?.active && !techniques.items.locked) techniques.items.stop();
  let selected;
  choicePanel=skillRing(powers,V,id=>{
    if (techniques.name || state.clearing || state.name==="HURT" || state.name.startsWith("ATTACK"))
      return "現在無法發動";
    const test=powers.check(state.grounded,id);
    if (test.error) return test.error;
    selected=id;
    return true;
  },()=>{
    choicePanel=null;
    clearInput();
    storeRoom();
    if (selected!=null) castQueued=selected;
    last=performance.now();
    acc=0;
  },id=>{
    const result=powers.select(id);
    if (result) { const key=$("skillKey"); if (key) key.hidden=false; }
    return result;
  });
}
function equipItem(i,key) {
  if (ragnarok || !inventory?.equip(i,key)) return false;
  powers.pp=Math.min(powers.pp,powers.maxPP);
  refreshHealth(0,false);
  storeRoom();
  return {hp:state.hp,maxHp:MAX_HP};
}

function consumeItems(items,result) {
  let ate=false,heal=0;
  for (const [i,e] of result.rows.entries()) {
    const item=items[i];
    if (tutorial && charId==="gwen" && routeStep===3 && item.id===8 && won.has(3)) lessonSave.ate=true;
    if (item.kind==="potion") currentRating()?.record(8);
    heal+=Math.floor((e.hp||0)*multiplier("CURE"));
    if (e.pp) powers.pp=Math.min(powers.maxPP,powers.pp+e.pp);
    if (e.phozons) lights.scatter(state.x,heroY()+90,e.phozons,"potion");
    if (edible(item)) {
      ate=true;
      state.energized=skill("ENER");
      powers.add(growth.gauges.powEat);
    }
  }
  refreshHealth(heal);
  if (ate && !(techniques.items && lootRoom)) playSfx("eat");
  storeRoom();
  const label=items.length===1?items[0].name:inventory.source.pallet.messages[840]+" × "+items.length;
  announce([label,result.xp && prefs.exp?"EXP +"+result.xp:"",result.maxHp?"HP MAX +"+result.maxHp:""]
    .filter(Boolean).join("　"),items[0].icon);
  return true;
}

function applyItem(item) {
  // THROW/DUMP potions are consumed by releaseItem at the authored release
  // frame; the direct-use fallback (no ItemMotion) must not eat them.
  if (item.effect?.potion) return "無法使用這個道具。";
  if (!inventory.carried[item.slot]) return false;
  if (item.effect?.transform && !lootRoom?.transform(item.effect.transform-1)) {
    announce("目前沒有可以變換的掉落物。");
    return false;
  }
  const e=inventory.eat(item.slot,skill("GOUR"));
  return !!e && consumeItems([item],{...e,rows:[e]});
}

// docs/133: THROW/DUMP release frame debits one item and starts the effect.
function floorWorld(x) {
  const h = terrainNow ? terrainNow.support(x, 100) : (groundAtX ? groundAtX(x) : 0);
  return GROUND_Y + h;
}
// Effect damage bypasses the attack chain but still uses the same enemy hit
// and kill bookkeeping (docs/133 §6: +0xd44 is only a power scalar, A−).
function effectHit(e, damage, fromX) {
  if (!e || e.hp <= 0 || e.state === "DEAD") return null;
  const hpBefore = e.hp;
  const result = e.takeHit({x1: e.x - 40, x2: e.x + 40, y1: -9999, y2: 9999}, fromX, damage);
  if (!result) return null;
  if (e.stats) currentRating()?.hit(damage, hpBefore, e.stats.classKey);
  targets.burst(e.x, GROUND_Y + e.y + 70);
  if (result === "kill") { shake(5, .22); flashScreen(.2); onEnemyKilled(e); }
  else playSfx("hit", e.kind);
  return result;
}
function releaseItem(item, mode) {
  if (!item || !inventory.carried[item.slot]) return false;
  if (!--inventory.carried[item.slot]) delete inventory.carried[item.slot];
  const grade = item.grade || 0;
  const row = inventory.source.items[item.id]?.grades?.[grade] || [];
  if (item.kind === "potion") currentRating()?.record(8);
  itemEffects?.cast({id: item.id, grade, values: row, dir: item.dir, idle: item.idle}, mode,
    {x: state.x, y: heroY() + 96, facing: state.facing});
  playCue("ON_MEMORY_0625", .2);
  announce(item.name + "　" + (mode === "DUMP" ? "傾倒" : "投擲"));
  storeRoom();
  return true;
}
function useItems(items) {
  if (items[0].effect?.transform && !lootRoom?.canTransform(items[0].effect.transform-1))
    return "目前沒有可以變換的掉落物。";
  if (techniques.items && lootRoom) return techniques.items.begin(lootRoom,items);
  // Old local asset packs still allow instant use.
  if (items[0].effect?.potion) return "無法使用這個道具。";
  if (items.length===1) return applyItem(items[0]);
  const result=inventory.eatMany(items,skill("GOUR"));
  return result?consumeItems(items,result):"無法使用這個道具。";
}

function openBag() {
  if (!inventory || teaching?.manual() || flight || dining || waveState?.showResult || choicePanel || paused || complete || portrait || state.ko || transit ||
    story || viewingDrama || state.switching || !window.__ready) return;
  clearInput();
  if (techniques.items?.locked) return;
  if (interlude?.stage==="MAURY_COOKING") return announce("請將食材交給莫瑞");
  playSfx("menu");
  if (techniques.items?.active) techniques.items.stop();
  const pose=techniques.items?.openRing();
  choicePanel=itemRing(inventory,V,item=>useItems([item]),()=>{
    pose?.close();
    choicePanel=null;
    clearInput();
    last=performance.now();
    acc=0;
  },{garden,equip:ragnarok?undefined:(i,key)=>!!equipItem(i,key),category:prefs.category,hero:charId,stored:powers?.phozons,
    eatBatch:useItems,
    focus(item) {
      if (item?.effect && lootRoom && techniques.items && !navigator.connection?.saveData)
        lootRoom.rig(techniques.items.model(item));
    },
    sow(slots,discard) {
      if (!garden || !garden.order(slots,discard)) return discard?"無法再丟棄更多道具。":inventory.source.pallet.messages[746];
      if (!state.grounded || techniques.name || state.clearing ||
          !["IDLE","WALK","RUN","GUARD"].includes(state.name))
        return "請站穩後播種。";
      const action=discard?"DUMP_B":"PLANT";
      if (!techniques.start(action)) return "無法使用這個道具。";
      planting={action,slots,discard};
      garden.hold(slots[0],state,0,discard);
      return true;
    },
    table:inventory.source.mix,bonus:skill("WOND"),lesson:inventory.source.mix?.lessons[interlude?.oeb],
    done(item) {
      if (interlude && inventory.source.mix.lessons[interlude.oeb]) {
        courses.add(interlude.tutorialIndex);
        courseTimer=0;
      }
      announce(item.name+"　Lv. "+(item.grade+1),item.icon);
      storeRoom();
    }});
  if (pose) choicePanel.frame=n=>{
    pose.frame(n);
    paint();
  };
}
function askDifficulty() {
  clearInput();
  let initial="SWEET";
  try {
    const saved=localStorage.getItem("odin.difficulty");
    if (difficulties.includes(saved)) initial=saved;
  } catch {}
  return new Promise(resolve=>{
    choicePanel=difficultyPanel({version:V,initial,sound:playSfx,done:value=>{
      setDifficulty(value);
      choicePanel=null;
      clearInput();
      resolve();
    }});
  });
}
let savedFrames=0, menuMilliseconds=0, pauseStart=null, bookWorld;
function syncPauseClock() {
  const now=performance.now();
  if (pauseStart!==null) menuMilliseconds+=now-pauseStart;
  pauseStart=paused && !document.hidden && !portrait && !complete ? now : null;
}
function bookFrames() {
  const open=pauseStart===null?0:performance.now()-pauseStart;
  return savedFrames+window.__dbg.steps+Math.floor((menuMilliseconds+open)*.06);
}
function bookLabels() {
  if (!campaign) return {};
  const chapter=tutorial?0:parseInt(chapterRoute.scenes[routeStep]?.chapter);
  const current=bookWorld?.chapters[charId][chapter];
  const point=bookWorld?.points.find(q=>q.round<9 && current?.[q.round-1]===2);
  const place=point?.round===1 && chapter>=bookWorld.alternateWhen[charId] ? bookWorld.altLabel : point?.label;
  return {
    heroLabel:flow.text[ragnarok?846:flow.books[charId].titleId],
    chapterLabel:tutorial?"序章 2 幕":ragnarok?"":Number.isInteger(chapter)?"第 "+chapter+" 章":null,
    placeLabel:room?.label||place
  };
}
// This also guards the keyboard SYSTEM action, which clicks the same link.
function canLeave() {
  if (!campaign || saved || ragnarok) return true;
  storeRoom();
  return saved || confirm("进度仍未保存，离开将丢失本页的进度。确定离开？");
}
document.querySelector("#overlay .row a").addEventListener("click",e=>{
  if (!canLeave()) e.preventDefault();
});
function showPause(v,map=false,confirmed=false) {
  if (padCardOpen || viewingDrama || choicePanel || dining || waveState?.showResult) return;
  const changed = paused !== v;
  paused = v;
  syncPauseClock();
  clearInput();
  syncAudio();
  if (changed && !confirmed) playSfx(v?"menu":"cancel");
  $("overlay").hidden = !v;
  document.body.classList.toggle("paused",v);
  pointMenu=null;
  if (!v) {
    teaching?.refresh();
    syncTouchUI();
    return;
  }
  $("where").textContent = heroes[charId] + (room ? "　·　"+room.chapter+" / "+room.stage : "");
  $("heading").textContent = complete ? "本次旅程结束" : "暂停";
  $("map").replaceChildren();
  const returning = campaign && plan.remaining == null && away &&
    chapterRoute.scenes[away.node]?.chapter===room.chapter && guide(chapterRoute,away.node).remaining != null;
  const redraw=()=>{
    if (sideTrip) $("map").textContent=room.label;
    else if (campaign) renderMap($("map"),chapterRoute,routeStep,visited,won,!!returning,
      ragnarok || !!inventory?.maps[room.chapter],plan.advice,
      {inventory,checkpoints:points,selected:pointMenu?.selected??null,version:V,player:{x:state.x,y:-state.y,facing:state.facing},
        onSelect:pointMenu && (n=>{if (!pauseUI.map) $("roomMap").click();pointMenu?.choose(n);})});
  };
  $("progress").textContent = campaign
    ? "已探索 "+visited.size+" 个房间，完成 "+won.size+" 场战斗。"+(saved?"已保存房间进度。":"浏览器未允许保存。")
    : "本局得分 "+targets.score;
  $("unpause").hidden = complete;
  const area = $("options");
  area.replaceChildren();
  delete area.dataset.travelPoint;
  if (campaign && !complete && !interlude) {
    actionButton(area,"重进房间",()=>{if (canLeave()) location.reload();});
    const home = chapterRoute.scenes.findIndex(s=>s.chapter===room.chapter && s.home);
    if (sideTrip || revisit) actionButton(area,"返回原房间",()=>{
      showPause(false,false,true);if (sideTrip) switchRoom(routeStep,sideTrip.gate||arrival);else resumeStory();
    });
    else if (home>=0 && !(opening && room.home)) actionButton(area,room.home ? (returning?"返回原房间":"返回章首"):"前往据点",()=>{
      showPause(false,false,true);
      if (room.home) switchRoom(returning ? away.node : plan.chapter.start, returning ? away.arrival : null);
      else {
        switchRoom(home,undefined,undefined,plan.remaining==null?{}:{away:{node:routeStep,arrival}});
      }
    });
    if (village && !sideTrip && !battleLocked(waveState)) {
      actionButton(area,(touchScreen.matches||navigator.maxTouchPoints>0)?"世界地圖":"世界地圖　"+actionKey("map"),()=>{showPause(false,false,true);travel({world:true});}).dataset.world="";
      if (points.size && !state.ko && !transit && !state.switching && !waveState?.showResult) {
        pointMenu=pointSelector({route:chapterRoute,node:routeStep,points,entries:pointTable.entries[charId],
          messages:pointTable.messages,redraw,sound:playSfx,
          transfer(n,id){
            if (!paused || !points.has(n) || n===routeStep) return;
            showPause(false,false,true);
            playCue("ON_MEMORY_0858");
            switchRoom(n,id,null,{checkpoint:true});
          }});
      }
    }
    if (ragnarok) actionButton(area,"重新选择角色",()=>{location.search="?menu=0&boot=0&attic=5&select=1";});
    if (waveState?.failed && !ragnarok) actionButton(area,"改为探索",()=>{
      showPause(false,false,true); explore=true; switchRoom(routeStep);
    });
  }
  if (browseList) {
    actionButton(area,"上一景",()=>browse(-1));
    actionButton(area,"下一景",()=>browse(1));
  }
  if (document.fullscreenEnabled) {
    const button = actionButton(area,document.fullscreenElement ? "退出全屏" : "全屏",async ()=>{
      try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await document.documentElement.requestFullscreen();
        button.textContent=document.fullscreenElement ? "退出全屏" : "全屏";
      } catch { button.textContent="无法全屏"; }
    });
  }
  const theatre = actionButton(area,"剧情剧场",()=>watchDrama(theatre));
  theatre.dataset.drama = "";
  const music = document.createElement("select");
  music.setAttribute("aria-label","背景音乐");
  music.add(new Option("自动配乐","auto"));
  music.add(new Option("关闭配乐","off"));
  for (const id of musicTracks()) music.add(new Option(id,id));
  music.value = musicMode();
  music.onchange = () => {
    const url = new URL(location.href);
    if (music.value !== "auto") url.searchParams.set("bgm",music.value);
    else url.searchParams.delete("bgm");
    replaceURL(url);
    qs.set("bgm",music.value);
    selectMusic(music.value);
  };
  area.append(music);
  // v2.2 unified 選單 · 設定: the clasp opens this pause card, whose 操作設定
  // entry (the v2.0 tag in the left roster) carries the three quality presets
  // plus the key map, rumble and touch presets. Quality is intentionally kept
  // on that page instead of duplicating a strip over the native painted pause:
  // the original screen owns its own bottom hint band.
  if (campaign && !tutorial) {
    const levels=document.createElement("select");
    levels.id="levelSetting";
    levels.setAttribute("aria-label","难度");
    for (const value of difficulties) levels.add(new Option(value,value));
    levels.value=difficulty;
    levels.disabled=battleLocked(waveState);
    levels.onchange=()=>setDifficulty(levels.value);
    area.append(levels);
  }
  redraw();
  pauseUI ??= pauseScreen(V);
  const playFrames=bookFrames();
  let totalFrames=playFrames;
  if (campaign) for (const name of Object.keys(heroes)) {
    if (name===charId) continue;
    const frames=readSave(name,graph.chars[name])?.playFrames;
    if (Number.isSafeInteger(frames) && frames>0) totalFrames+=frames;
  }
  const settings={
    get keys(){return keySettings.keys;},
    bind(action,code) {
      if (!keySettings.bind(action,code)) return false;
      refreshKeyHints();
      return true;
    },
    reset(){keySettings.reset();refreshKeyHints();return true;},
    get(key){return key==="difficulty"?difficulty:Object.hasOwn(prefs,key)?prefs[key]:undefined;},
    set(key,value) {
      if (key==="difficulty") {
        const levels=$("levelSetting");
        if (!campaign || tutorial || !levels || levels.disabled || !difficulties.includes(value)) return false;
        setDifficulty(value);
        levels.value=difficulty;
        return true;
      }
      if (!setPreference(key,value)) return false;
      if (["output","bgm","se","voice","drama"].includes(key)) applyMix();
      if (key==="tips") document.body.classList.toggle("hide-tips",!prefs.tips);
      return true;
    }
  };
  pauseUI.open({room,pointMenu,settings,id:charId,hero:heroes[charId],hp:state.hp,maxHp:MAX_HP,
    chart:growth.heroes[charId],stats:levelStats(),bag:inventory,difficulty,
    // 811b8dfc: the opening book introduces AP later. Retain access
    // for prior saves with learned abilities and for free exploration.
    showAbilities:!reading || explore || ragnarok || charId!=="gwen" || !!abilities?.learned.size ||
      [...visited].some(i=>parseInt(chapterRoute.scenes[i]?.chapter)>=3),
    attributes:level=>powers && combatAttributes(growth,charId,level,powers.attributes(level)),
    abilities:ragnarok?null:abilities,powers,
    upgradePower(id) {
      if (ragnarok || !powers?.upgrade(id)) return false;
      storeRoom();
      return true;
    },
    choosePower(id) {
      if (ragnarok || !(powers.select(id) || powers.learn(id))) return false;
      { const key=$("skillKey"); if (key) key.hidden=false; }
      storeRoom();
      return true;
    },
    learn(id){
      if (ragnarok || !abilities?.learn(id)) return false;
      storeRoom();
      return true;
    },
    equip:equipItem,
    ...bookLabels(),tutorial,playFrames,totalFrames,elapsedFrames:()=>bookFrames()-playFrames,
    explore,map,score:targets.score,complete});
  syncTouchUI();
}


let anim, world, targets, enemy, sceneObj;
const props = [];
const residents = [];
let npcManifest;
const enemies = [];          // enemy 恒为 enemies[0]（默认 ElfKnight）
const projectiles = [];
const pendingSpawns = [];     // scene spawns 里带 delay 的条目
const foeCache = Object.create(null);         // kind -> {data,textures}
let enemyAI=null;                             // data/web/enemy-ai.json (docs/132)
let projectileAssets = null;
let charManifest = null, bossBook;
let browseList = null;       // ?browse=1：Q/E 在 469 个烘焙场景间切换
let browseIndex = -1;
let stageManifest = null;    // kind9 场景库：id/旧目录 → k9 目录

// 场景参数既可是 id 也可是目录名；kind9 库优先，未收录的回退旧目录（Area30 等）
async function sceneDirOf(id) {
  if (!stageManifest) {
    try {
      stageManifest = await fetchJSON(STAGE_MANIFEST + V);
    } catch (e) { console.warn("stage manifest missing:", e.message); stageManifest = { scenes: [] }; }
  }
  const hit = (stageManifest.scenes || []).find(s =>
    s.id === id || s.dir === id || s.id.toLowerCase() === String(id).toLowerCase());
  return hit ? hit.dir : id;
}
async function stageScenes() {
  if (!stageManifest) await sceneDirOf("");
  return stageManifest.scenes || [];
}
let routes = null, routeName = null, routeStep = 0, routeCode = null;
async function routeScene() {
  routeName = campaign || qs.get("route");
  if (playMode || library) {
    try { graph = await fetchJSON("../../data/web/scenes/route_graph.json"+V); }
    catch (e) { if (campaign || library) throw e; }
  }
  if (campaign || library) {
    flow=await fetchJSON("../../data/web/story-flow.json"+V);
    try {
      const level=localStorage.getItem("odin.difficulty");
      if (difficulties.includes(level)) difficulty=level;
    } catch {}
  }
  if (!routeName) return null;
  routes = campaign ? graph : await fetchJSON(ROUTES + V);
  if (!Object.hasOwn(heroes, routeName)) throw Error("未知角色");
  if (tutorial || ragnarok) {
    if (ragnarok) {
      const p=finaleProgress();
      if (p.next!==routeName || explore) throw Error("請從《終焉》選擇出場角色");
      choices=[...p.won,routeName];
    }
    const special=ragnarok?battleRoute(flow,choices):tutorialRoute(flow,routeName);
    routes={chars:{[routeName]:{...special,code:graph.chars[routeName].code}}};
  }
  const r = routes.chars[routeName];
  routeCode = r.code;
  if (campaign) {
    chapterRoute = r;
    if (tutorial) {
      const [arrivals,atlas]=await Promise.all(["arrivals","route"].map(n=>fetchJSON("../../data/web/village/"+n+".json"+V)));
      arrivalTable=arrivals;
      bookWorld=atlas.world;
      if (arrivalTable.tutorials?.[routeName]?.length!==r.scenes.length)
        throw Error("請更新教學入口資料 · bake_arrivals.py");
    }
    if (!tutorial && !ragnarok) {
      [village,locks,pointTable,arrivalTable,battleTable]=await Promise.all([
        fetchJSON("../../data/web/village/route.json"+V),
        reading?fetchJSON("../../data/web/village/locks.json"+V):null,
        fetchJSON("../../data/web/village/checkpoints.json"+V),
        reading?fetchJSON("../../data/web/village/arrivals.json"+V):null,
        reading?fetchJSON("../../data/web/village/battle-locks.json"+V):null
      ]);
      if (reading && battleTable?.schema!=="odin-sphere-port/battle-locks@1") throw Error("戰鬥封門資料錯誤");
      if (reading && arrivalTable?.schema!=="odin-sphere-port/arrivals@1") throw Error("入口座標資料錯誤");
      if (pointTable.schema!=="odin-sphere-port/checkpoints@1") throw Error("檢查點資料錯誤");
      if (reading && locks?.schema!=="odin-sphere-port/locks@1") throw Error("缺少關卡鑰匙資料");
      if (village.schema!=="odin-sphere-port/village@1") throw Error("村莊資料錯誤");
      bookWorld=village.world;
    }
    if (ragnarok) return r.scenes[0];
    const chapter = r.chapters[Number(qs.get("chapter") || 1)-1];
    saveSlot=inspectSave(routeName,r);
    checkpoint = qs.get("resume")==="1" && saveSlot.save;
    if (checkpoint) {
      routeStep = checkpoint.node;
      arrival = checkpoint.arrival;
      away = checkpoint.away;
      won = new Set(checkpoint.won);
      visited = new Set(checkpoint.visited);
      explore = !!checkpoint.explore;
      complete = !!checkpoint.complete;
      if (village && !complete && Number.isInteger(checkpoint.opening) &&
          checkpoint.opening===parseInt(checkpoint.revisit?.chapter||checkpoint.chapter))
        opening=checkpoint.opening;
    } else if (reading && village && qs.get("graduate")==="1") {
      opening=1;
      routeStep=chapterHome(1);
      arrival=village.world.spawn[charId][routeStep];
    } else routeStep = qs.has("node") ? Number(qs.get("node")) : chapter?.start;
  } else routeStep = Number(qs.get("step") || 0);
  if (!Number.isInteger(routeStep) || !r.scenes[routeStep]) throw Error("该章节或房间不存在");
  const base=r.scenes[routeStep];
  const side=townScene(village,charId,base,checkpoint?.village,routeStep);
  const prior=checkpoint?.revisit;
  if (village && prior && Number.isInteger(prior.node) && r.scenes[prior.node]?.chapter===prior.chapter &&
      parseInt(prior.chapter)>parseInt(base.chapter)) revisit=prior;
  if (side && !complete) {
    sideTrip=checkpoint.village;
    return side;
  }
  return base;
}

function replaceURL(url) {
  try { history.replaceState(null,"",url); }
  catch (e) { console.warn("URL could not be updated",e); }
}
function storeRoom() {
  if (ragnarok) return;
  if (tutorial && charId==="gwen" && routeStep===3 && inventory?.carried[1]) lessonSave.seed=true;
  saved = saveRoom(routeName,chapterRoute,routeStep,arrival,won,visited,explore,complete,
    {lesson:tutorial?lessonSave:undefined,village:sideTrip,revisit,opening,courses:[...courses],inLesson:interlude?.tutorialIndex,chefHere:kitchen?.lesson && kitchen.phase!=="bell",healthVersion:2,inventory:bagState()??checkpoint?.inventory,away:plan.remaining == null ? away : null,score:targets.score,hp:Math.max(1,state.hp),playFrames:bookFrames()},saveSlot);
  if (saved) saveSlot=null;
  else if (saveSlot?.status==="corrupt" || saveSlot?.status==="recovered")
    $("saveWarning").textContent="存档受损，已保留原档。本次进度尚未保存。";
  else if (saveSlot?.status==="read_error")
    $("saveWarning").textContent="无法读取存档，已暂停保存，避免覆盖原档。";
  $("saveWarning").hidden=saved;
  if (saved && plan?.advice) refreshAdvice();
  if (saved && graduationSlot?.status==="ok") {
    try {
      const key="odin.tutorial.1."+routeName;
      if (localStorage.getItem(key)===graduationSlot.raw) localStorage.removeItem(key);
    } catch {}
    graduationSlot=null;
  }
  const url = new URL(location.href);
  url.searchParams.set("node",routeStep);
  url.searchParams.delete("chapter");
  url.searchParams.delete("graduate");
  if (saved) url.searchParams.set("resume","1");
  replaceURL(url);
}
function positionPreview() {
  state.x = 950 + Math.min(280,state.viewW*0.24);
  state.camX = 950;
  state.camY = clampCamY(90);
  anim.group.position.set(state.x, 14,0);
  anim.setFlip(-1);
  world.shadow.visible = false;
}
function showLibrary() {
  document.body.classList.add("menu");
  $("library").hidden = false;
  $("textLibrary").onclick=async ()=>{
    if (readingArchive || portrait) return;
    clearInput();
    readingArchive=true;
    $("book").inert=true;
    try {
      const {openArchive}=await import("./archive.js");
      await openArchive({host:$("library"),version:V,debug:true});
    } finally {
      $("book").inert=false;
      readingArchive=false;
      clearInput();
    }
  };
  let request = 0;
  const numbers = ["I","II","III","IV","V"];
  for (const [name,title] of Object.entries(heroes)) {
    const b = actionButton($("heroes"),title,async () => {
      const token = ++request;
      charId = name;
      const route = graph.chars[name], save = readSave(name,route);
      for (const item of $("heroes").children) item.setAttribute("aria-pressed",item===b);
      $("chapter").replaceChildren(...route.chapters.map((_,i)=>new Option("第 "+(i+1)+" 章",i+1)));
      $("continue").hidden = !save || save.complete;
      $("start").textContent = save && !save.complete ? "重新开始" : "开始章节";
      if (save) $("continue").textContent = "继续 · 第 "+parseInt(save.chapter)+" 章";
      $("practice").href="?char="+name+"&practice=1";
      $("note").textContent = "章节演出可跳过。战斗采用简化编队，切换房间时自动保存。开始章节将更新该角色的进度。";
      if (originalTitle || name===anim.group.userData.hero) return;
      try {
        const ch = await loadChar("heroes/"+name);
        if (token !== request) { ch.textures.forEach(t=>t?.dispose()); return; }
        const old = anim;
        anim = new AnimPlayer(ch.data,ch.textures,400);
        anim.group.userData.hero = name;
        anim.play("IDLE");
        scene.add(anim.group);
        positionPreview();
        old.dispose();
        old.textures.forEach(t=>t?.dispose());
      } catch { $("note").textContent = "角色预览加载失败，请重试。"; }
    });
    b.dataset.number = numbers.shift();
  }
  if (anim) anim.group.userData.hero = charId;
  $("heroes").children[Object.keys(heroes).indexOf(charId)].click();
  $("continue").onclick=()=>{ playSfx("confirm"); location.search=new URLSearchParams({campaign:charId,resume:"1",cinema:"1",...(originalTitle?{reading:"1"}:{})}); };
  for (const id of ["chapter","mode"]) $(id).onchange = () => playSfx("select");
  $("start").onclick=startBook;
}
async function startBook() {
    if (viewingDrama || portrait) return;
    if (!originalTitle && readSave(charId,graph.chars[charId]) && !confirm("开始新章节将替换"+heroes[charId]+"的本机进度。确定开始？")) return;
    playSfx("confirm");
    const chapter = $("chapter").value;
    await chapterOut();
    if (originalTitle) {
      await watchDrama($("start"),1,"prologue");
      return turnPage(new URLSearchParams({...cardParams,campaign:charId,tutorial:"1",cinema:"1",reading:"1"}));
    } else {
      await watchDrama($("start"),Number(chapter));
      return turnPage(new URLSearchParams({campaign:charId,chapter,mode:$("mode").value,cinema:"1"}));
    }
}


let story = null;            // ?story=msgsheet/DramaMsg_GWE4：T 键翻页的字幕
let nextScene = null;        // ?next_scene=<dir>：过关后自动切场景
let nextT = 0;
let nextDone = false;
let playerHitbox = null;     // data/web/heroes/<hero>/hitbox.json
let itemEffects = null;      // THROW/DUMP 药瓶效果（docs/133）
let waveState = null;        // 场景 spawns 的波次状态（无 spawns 场景为 null）
const MAX_ATTACKERS = 2;     // 包夹上限：同时处于 ATTACK 的敌人数量
// 远程敌人：攻击段发射投射物（其余走近战）
const RANGED_KINDS = new Set(["extra_dwarf","extra_gyrodwarf","salamander", "mage", "geist", "gargoyle", "elfhunter"]);
const state = {
  name: "IDLE", facing: 1, x: -600, camX: -600, camY: 90,
  hitDone: false, combo: 0,
  hp: MAX_HP, invuln: 0,
  y: 0, vy: 0, grounded: true, jumpHeld: false, dropHeld:false, airSpeed: 0,
  ko: false, koTimer: 0, koRespawned: false,
  fade: 0, flash: 0, switching: false,
  shakeT: 0, shakeAmp: 0, shakeDur: 0,
  bounds: { x1: -1500, x2: 1500 },
  vertical: null,             // 场景纵向范围（世界坐标 y）：{top,bottom}；null=不跟随
  platforms: [],
  viewW: 800, viewH: 450, halfH: 225,
  objective: null, objectiveDone: false, exits: [],
  clearing: false, clearT: 0, clearDone: false,
};
const heroY = () => GROUND_Y + 27 + state.y; // FMBS origin relative to the collision floor
const WALK_SPEED = 165;
let basePhysics,physics,rageQueued=false; // player DRG, overloaded by the current hero
const BODY_RADIUS = 60;     // 812dc97a, common player collision circle
const BOUNDS_MARGIN = 40;    // 玩家中心离场景边缘的最小距离



const touchScreen = matchMedia("(any-pointer: coarse)");
// Portrait is a hint, not a gate (docs/135): a real coarse *primary* pointer
// on a portrait viewport sees a dismissible notice. Narrow desktop windows
// and split screens simply keep the adaptive camera. Nothing here stops the
// asset loader or the audio graph.
const coarsePrimary = matchMedia("(pointer: coarse)");
let resumeLaunch, rotateDismissed = false;
function portraitHint() {
  const coarse = coarsePrimary.matches || (navigator.maxTouchPoints > 0 && matchMedia("(hover: none)").matches);
  return coarse && innerHeight >= innerWidth && !rotateDismissed;
}
function checkRotation() {
  const next = portraitHint();
  document.body.classList.toggle("rotate", next);
  document.getElementById("rotation")?.setAttribute("aria-hidden", String(!next));
  if (portrait === next) return;
  portrait = next;
  // Input is held while the notice is up; loading and sound keep running.
  clearInput();
  last = performance.now();
  acc = 0;
  if (!portrait) resumeLaunch?.();
}
function dismissRotation(lock=false) {
  rotateDismissed = true;
  if (lock) {
    const root = document.documentElement;
    const go = async () => {
      try { await root.requestFullscreen?.(); } catch {}
      try { await screen.orientation?.lock?.("landscape"); } catch {}
    };
    go().finally(checkRotation);
  }
  checkRotation();
  resize();
}
$("padSettingsBtn").onclick=()=>showPadSettings();
document.getElementById("rotateContinue").onclick = () => dismissRotation(false);
document.getElementById("rotateLock").onclick = () => dismissRotation(true);
let restaurantView,tracking;
function fixedCamera() {
  // Flight has a scripted camera. A boolean short circuit here used to
  // leave c=false, making optional property access on its zoom array throw.
  if (!campaign || flight) return null;
  const c=sceneObj?.framing;
  if (c?.zoom?.[0]===1 && c.zoom[1]===1 && !c.loop && !c.zones && !c.cameraWallOff)
    return {...c,factor:1,inset:16};
  return c?.factor ? c : null;
}
function setViewport(amount) {
  const fixed=fixedCamera();
  let standard=Math.min(innerHeight/480,innerWidth/800);
  if (fixed) {
    const [left,bottom,right,top]=fixed.bounds;
    standard=Math.min(innerWidth/800,innerHeight/448)*fixed.factor;
    // Adapt the fixed 800 × 448 view to wide or tall screens without
    // exposing the outside of a bounded stage.
    if (fixed.limit) standard=Math.max(standard,innerWidth/(fixed.limit[2]-fixed.limit[0]-2*fixed.limitInset));
    else if (fixed.inset) standard=Math.max(standard,innerWidth/(right-left-2*fixed.inset),innerHeight/(top-bottom));
  }
  const closeup=.95*Math.min(innerHeight/448,innerWidth/800);
  zoom=dining && kitchen?.service ? Math.min(innerWidth/790,innerHeight/442) :
    flight ? standard*flight.zoom : standard+(closeup-standard)*amount;
  state.viewW = innerWidth / zoom;
  state.viewH = innerHeight / zoom;
  state.halfH = state.viewH / 2;
  camera.left = -state.viewW/2;
  camera.right = state.viewW/2;
  camera.top = state.halfH;
  camera.bottom = -state.halfH;
  camera.updateProjectionMatrix();
}
// Original interaction camera follows the guest. Preserve the normal
// chapter framing outside the conversation and the meal. See docs/75.
function frameRestaurant(frames,departing=false) {
  const v=restaurantView;
  if (dining && kitchen?.service) {
    const {rect,floor_y}=sceneObj.data.stage;
    state.camX=kitchen.seatX+70;
    state.camY=floor_y-(rect[1]+rect[3])/2;
    camera.position.set(state.camX,state.camY,0);
    return;
  }
  if (!v) return;
  if (departing && !v.exiting) {
    v.exiting=true;
    v.from=v.amount;
    v.elapsed=0;
    v.x=state.camX;
    v.y=state.camY;
  }
  v.elapsed+=frames;
  const ratio=Math.min(1,v.elapsed/(v.exiting?80:50));
  const amount=v.exiting?v.from*(1-ratio):ratio;
  if (v.amount!==amount) setViewport(v.amount=amount);
  const factor=.95;
  const targetX=v.exiting?state.x:state.x+v.offset/factor;
  const targetY=v.exiting?playerCameraY():state.y+130/factor;
  state.camX=clampCamX(v.x+(targetX-v.x)*ratio);
  state.camY=v.y+(targetY-v.y)*ratio;
  if (v.exiting && ratio===1) restaurantView=null;
  camera.position.set(state.camX,state.camY,0);
}
function resize() {
  checkRotation();
  if (portrait || !anim) return;
  // The preset owns the DPR ceiling (eco 1.25 / balanced 1.5 / storybook 2.0).
  renderer.setPixelRatio(Math.min(devicePixelRatio, qualityPreset().dprMax));
  renderer.setSize(innerWidth, innerHeight);
  setViewport(restaurantView?.amount||0);
  if (library) positionPreview();
  if (flight) flight.anchor();
  else {
    if (!library) state.camX = clampCamX(tracking?.x??state.x);
    state.camY = tracking?clampCamY(tracking.y):playerCameraY();
  }
  camera.position.set(state.camX,state.camY,0);
  interp?.reset();
  frameRestaurant(0);
  drawStory();
  if (window.__ready) {
    sceneObj?.update(state.camX,0,state.camY,state.viewW,state);
    render();
  }
}

// 字幕：SD_Font 图集逐格绘制（docs/29），缺字用系统字体兜底；控制码 @w(6) 等不显示
const storyText = t => String(t || "").replace(/@[A-Za-z]+(?:\([^)]*\))?/g, "");
function projectSpeaker(name,id=story?.event?.id) {
  if (!state.viewW) return null;
  let x=state.x,y=state.y+GROUND_Y,facing=state.facing;
  if (name!=="player") {
    const npc=residents.find(a=>a.group.userData.event===id && a.group.userData.speaker===name);
    if (!npc) return null;
    x=npc.group.position.x;
    y=npc.group.position.y-2;
    facing=Math.sign(npc.flipGroup.scale.x)*npc.group.userData.forward;
  }
  return {x:innerWidth/2+(x-state.camX)*zoom,y:innerHeight/2+(state.camY-y)*zoom,scale:zoom,facing};
}

function drawStory() {
  const c = document.getElementById("story");
  if (!story || !c) return;
  document.body.classList.add("reading");
  drawDialogue(c,story,storyText,{touch:touchScreen.matches,version:V,projectSpeaker});
}

function hideStory(accepted=false) {
  const {store,partner,after,retreat}=story||{};
  ++storyRequest;
  $("story").style.display = "none";
  document.body.classList.remove("reading");
  if (story?.partner) {
    const group=story.partner.group;
    group.position.copy(group.userData.origin);
  }
  story = null;
  stopVoice();
  if (store) vendorPose(partner,"IDLE");
  after?.(accepted);
  if (store && accepted) startShop(store,partner,retreat);
  else if (store) stopRetreat();
}

function followVoice() {
  if (!story?.event || paused || portrait) return;
  const {voice,playing} = audioStatus();
  const lines = story.event.lines;
  if (!playing || !Number.isFinite(voice)) return;
  let index = story.index;
  while (index+1<lines.length && lines[index+1].frame<=voice*60) index++;
  if (index!==story.index) {
    story.index=index;
    drawStory();
  }
}

function advanceStory() {
  if (!story) return;
  playSfx("select");
  if (++story.index >= story.entries.length) { hideStory(true); return; }
  if (story.entries[story.index].voice) narrate(story.entries[story.index].voice);
  if (story.event) narrate(story.event.id,story.event.lines[story.index].frame);
  drawStory();
}

let fontPromise, textIndex, eventBook, ambient;
async function readDialogue(path,event) {
  textIndex ||= await fetchJSON("../../data/web/text/text_index.json"+V);
  const file = textIndex.tables.find(t=>t.table===path)?.file;
  if (!file) throw Error("未找到字幕表 "+path);
  const [t,font] = await Promise.all([fetchJSON("../../data/web/text/"+file+V),
    fontPromise ||= loadFont(V).catch(e => { fontPromise=null; throw e; })]);
  const rows = new Map(t.entries.map(r=>[r.id,r]));
  const entries = event ? event.lines.map(line=>rows.get(line.id)) : t.entries;
  if (!entries.length || entries.some(row=>!row)) throw Error("字幕序号不完整");
  return {table:t.table,entries,index:0,font,event};
}
async function openStory(path, event, store) {
  const token = ++storyRequest;
  try {
    const dialogue=await readDialogue(path,event);
    if (token !== storyRequest) return;
    if (event?.switch && (event.switch.auto || !atSwitch(event,state))) return;
    ambient?.stop();
    if (campaign) clearInput();
    story = dialogue;
    if (campaign) {
      const participants=residents.filter(a=>a.group.userData.event===event?.id);
      // Paired NPCs are staged around a switch. They keep their original
      // positions and interact with one another, even when the hero crosses.
      const partner=participants.find(a=>!a.group.userData.side);
      if (!partner && participants.length) {
        story.group=participants;
        if (event.switch?.turn) {
          state.facing=Math.sign(event.x-state.x)||state.facing;
          anim.setFlip(state.facing);
        }
      }
      if (partner) {
        story.partner=partner;
        if (store) {
          story.store=store;
          vendorPose(partner,"IDLE_A_TALK_1|IDLE_E_TALK|IDLE_D_TALK|TALK_A_1|IDLE_TALK|IDLE");
        }
        const x=partner.group.userData.origin.x;
        let facing=Math.sign(x-state.x) || state.facing;
        if (!store && Math.abs(clampPlayerX(state.x+facing*138)-state.x)<110) facing*=-1;
        story.stand=store?x:clampPlayerX(state.x+facing*138);
        partner.setFlip(-facing*partner.group.userData.forward);
        state.facing=facing;
        anim.setFlip(facing);
      }
      if (state.grounded && ["WALK","RUN"].includes(state.name)) enterState("IDLE");
      if (story.store) story.retreat=startRetreat(store,partner);
    }
    if (event) narrate(event.id,event.lines[0].frame);
    drawStory();
  } catch (e) { console.warn("dialogue:",e.message); }
}
async function sceneEvents(node) {
  if (node?.events) return node.events.map(e=>({...e}));
  if (!node || !node.drama_sheet) return [];
  try {
    eventBook ||= await fetchJSON("../../data/web/text/story_events.json"+V);
    const item = eventBook.chapters[routeCode]?.[node.chapter]?.[node.stage];
    if (item?.id === node.id) return item.events.map(e=>({table:item.table,...e}));
  } catch (e) { console.warn("story index:",e.message); }
  return [];
}


const attacking = () => commands.active("attack");
const consumeAttackPress = () => commands.consumeAttack();
const guardHeld = () => commands.active("guard");
const jumping = () => commands.active("jump");
const exitGuard = () => enterState(locomotion());
function guarding() {
  const held=guardHeld(), {dir,vertical:dy}=commands.axes(direction(),vertical());
  if (state.name==="GUARD") return holdGuard(anim,state,held,dir,exitGuard);
  // AIRGUARD_NEUTRAL_ONLY applies on entry. A grounded guard may turn.
  if (!held || (!state.grounded && (dir || dy))) return false;
  if (inventory) delete inventory.effectsLeft[395];
  enterState("GUARD");
  return true;
}

const ATTACK_NAMES = ["ATTACK", "ATTACK2", "ATTACK3", "ATTACK4"];
const struck = new Set(); // one hit per enemy per continuous contact window
const normal = new Combo();
const comboSize=()=>anim.anims.ATTACK4 ? 4 : 3;

function movePlayerX(from,x,oldY=state.y) {
  const to=clampPlayerX(x);
  return terrainNow ? clampPlayerX(terrainNow.slide(from,to,state.y,BODY_RADIUS,oldY)) : to;
}

function clampPlayerX(x) {
  // Loop stages have no synthetic side walls. Keep their route margin.
  const b=state.bounds, m=campaign && !sceneObj?.framing?.loop ? BODY_RADIUS+.01 : BOUNDS_MARGIN;
  const lo = b.x1 + m, hi = b.x2 - m;
  return lo <= hi ? Math.max(lo, Math.min(hi, x)) : (b.x1 + b.x2) / 2;
}

// 当前 x 处可站立的最高面（脚底高度，相对地面）；prevY 防止从下方穿过单向平台
function groundSupport(x, prevY, dropping=false) {
  const skip=!!dropping || (vertical()<0 && !state.grounded && (keys.Space || prefs.dropThrough));
  let s = terrainNow ? terrainNow.support(x,prevY,skip) : groundAtX ? groundAtX(x) : 0;
  if (skip) return s;
  for (const p of state.platforms) {
    if (x >= p.x1 && x <= p.x2 && prevY >= p.top - 0.5 && p.top > s) s = p.top;
  }
  return s;
}

function onPlatform() {
  return state.grounded && state.y>(groundAtX?.(state.x)??0)+1;
}

function beginJump() {
  state.secondJump=!state.grounded;
  state.launched=true;
  if (!actionAudio) playSfx("jump");
  if (!state.secondJump) {
    state.airCap=Math.max(Math.abs(state.groundVX||0),physics.JUMP_START_MINSPD_X);
  }
  const dir=commands.axes(direction(),vertical()).dir;
  if (dir) state.facing=dir;
  state.airVX=dir*Math.min(physics.JUMP_START_MAXSPD_X,state.airCap??physics.JUMP_START_MINSPD_X);
  state.vy = (state.secondJump ? physics.JUMP_START_SPD_Y_AIR : physics.JUMP_START_SPD_Y_LAND)*60;
  state.grounded = false;
  state.name = "";
  enterState("JUMP");
  if (state.secondJump) techniques.launch();
}

function clampCamX(x) {
  const fixed=fixedCamera();
  if (fixed?.inset || fixed?.limit) {
    const [left,,right]=fixed.limit||fixed.bounds, half=state.viewW/2+(fixed.limitInset??fixed.inset);
    if (right-left<=2*half) return (left+right)/2;
    return Math.max(left+half,Math.min(right-half,x));
  }
  const b = state.bounds, half = state.viewW / 2;
  if (b.x2 - b.x1 <= state.viewW) return (b.x1 + b.x2) / 2;
  return Math.max(b.x1 + half, Math.min(b.x2 - half, x));
}

// 0x81323b56. The native camera tracks the physical origin, independent
// of the rendered bounds. Restaurants, flight and result shots own theirs.
function playCamera() {
  return campaign && !flight && !room?.exit && !waveState?.showResult && !restaurantView;
}
function playerCameraY() {
  return clampCamY(state.y+(playCamera()?150:GROUND_Y+120));
}

function clampCamY(y) {
  if (library) return 89;
  const fixed=fixedCamera();
  if (fixed?.inset) {
    const [,bottom,,top]=fixed.bounds;
    return Math.max(bottom+state.halfH,Math.min(top-state.halfH,y));
  }
  if (groundAtX) {
    // The art under the standing surface is shallow in the exit arenas.
    // Leave more space above the actors, keeping their feet above the HUD.
    if (campaign && room?.exit) return y+62;
    // The viewport can run below the stage on dips (Area04_09). Respect
    // the art boundary without letting tall rooms push the hero offscreen.
    if (campaign && state.vertical) {
      const lower = state.vertical.bottom + state.halfH + 4;
      return Math.min(y+66,Math.max(y,lower));
    }
    return y;
  }
  const v = state.vertical;
  if (!v) return sceneObj ? 90 : Math.max(90,y);
  const half = state.halfH || 225;
  if (v.top - v.bottom <= half * 2) return (v.top + v.bottom) / 2;
  return Math.max(v.bottom + half, Math.min(v.top - half, y));
}

// 场景目标/出口：exits 用 scene 数据 x；可选的 y1/y2 为 scene 数据 y（向下为正）
function checkObjective() {
  if (campaign || state.ko || state.switching) return;
  // 路线模式兜底：门线坐标在部分舞台对不上地面时，走到右边界也算过关
  const routeEdge = routeName && state.x >= state.bounds.x2 - BOUNDS_MARGIN - 1;
  if (state.objectiveDone || (!state.exits.length && !routeEdge)) return;
  const feetDataY = -(GROUND_Y + state.y);
  if (routeEdge) { triggerClear(); return; }
  for (const ex of state.exits) {
    if (state.x < ex.x1 || state.x > ex.x2) continue;
    if (ex.y1 !== undefined && ex.y2 !== undefined) {
      const lo = Math.min(ex.y1, ex.y2), hi = Math.max(ex.y1, ex.y2);
      if (feetDataY < lo - 20 || feetDataY > hi + 20) continue;
    }
    triggerClear();
    return;
  }
}

function triggerClear() {
  state.objectiveDone = true;
  state.clearing = true; state.clearT = 0;
  clearInput();   // 锁定输入，停在出口
  setHud();
  flashScreen(0.25);
}

function shake(amp, dur) {
  if (state.shakeT <= 0) { state.shakeAmp = 0; state.shakeDur = 0; }
  state.shakeAmp = Math.max(state.shakeAmp, amp);
  state.shakeDur = Math.max(state.shakeDur, dur);
  state.shakeT = Math.max(state.shakeT, dur);
}

function flashScreen(v) { state.flash = Math.max(state.flash, v); }

// 玩家 K.O.：2s 演出——0.35s 淡黑 → 1.0s 时重生（黑屏中）→ 1.3s 起淡出
function startKO() {
  if (rage?.active) rage.reset();
  techniques?.reset();
  state.ko = true;
  state.koTimer = 2.0;
  state.koRespawned = false;
  state.hp = 0;
  state.invuln = 999;
  state.combo = 0;
  state.name = "KO";
  clearInput();
  anim.play("KO", { loop: false });
  anim.onEnd = null;
  setHud();
  hud.state.textContent = "K.O.";
  shake(10, 0.5);
  flashScreen(0.5);
  playSfx("ko");
}

function respawnPlayer() {
  playSfx("wake");
  state.hp = MAX_HP;
  state.x = clampPlayerX(state.spawn?.x ?? -600);
  state.y = state.spawn?.y ?? 0; state.vy = 0; state.grounded = !state.spawn?.airborne;
  if (flight) {
    state.x=flight.lines.camera-flight.lines.half*.5;
    state.y=flight.mid-90;
    state.grounded=false;
  }
  tracking=null;
  state.camX = clampCamX(state.x);
  state.camY = playerCameraY();
  state.invuln = 1.2;
  state.combo = 0;
  state.name = "";
  setHud();
  enterState(state.spawn?.airborne?"JUMP":"IDLE");
}

function setHud() {
  hud.state.textContent = state.name;
  hud.hp.textContent = campaign ? Math.max(0,state.hp)+" / "+MAX_HP :
    "♥".repeat(Math.max(0, state.hp)) + "♡".repeat(MAX_HP - Math.max(0, state.hp));
  if (hud.objective) {
    const o = state.objective;
    hud.objective.textContent = o ? (state.objectiveDone ? "已完成" : o.text || "—")
      : browseList ? `场景 ${browseIndex + 1}/${browseList.length}：${browseList[browseIndex].id}（Q/E 切换）`
      : "—";
  }
}

function enterState(name) {
  const turn = (name === "WALK" || name === "RUN") && state.facing !== direction();
  if (state.name === name && !turn) return;
  const previous = state.name;
  if (previous.startsWith("ATTACK")) {
    commands.nextJump=null;
    castQueued=false;
  }
  state.name = name;
  state.runTime=0;
  state.hitDone = false;
  if (!["IDLE","WALK","RUN"].includes(name)) cancelRun();
  hud.state.textContent = name;
  anim.onEnd = null;   // 防上一段动画的收尾回调串线

  if (["IDLE","WALK","RUN"].includes(name)) {
    if (turn) state.facing = direction();
    footwork.enter(name,previous,turn);
  } else if (name === "GUARD") {
    startGuard(anim,state);
  } else if (name === "HURT") {
    anim.play(name, {loop:false});
    anim.onEnd = () => enterState(locomotion());
  } else if (name === "JUMP") {
    if (!state.secondJump || !anim.anims.DOUBLE_JUMP) anim.play(name, {loop:false});
  } else if (name.startsWith("ATTACK")) {
    struck.clear();
    const aim = commands.axes(direction(),vertical());
    const shot = aim.vertical>0 ? "ATTACK2" : aim.vertical<0 ? "ATTACK3" : "ATTACK";
    const clip = charId === "mercedes" ? shot :
      name==="ATTACK4" && state.grounded && !aim.dir && anim.anims.ATTACK4_B?"ATTACK4_B":name;
    if (!actionAudio) playSfx("attack", ATTACK_NAMES.indexOf(name)+1, !state.grounded);
    anim.play((state.grounded ? "" : "AIR_") + clip, {loop:false, restart:true});
    normal.begin(charId,rage?.clip(anim.animName)??anim.animName,state.combo,aim.dir);
    anim.onEnd = () => { if (state.name===name) finishCombo(); };
  }
}

function playLead(lead, loop) {
  if (anim.anims[lead].loopStart >= 0) { anim.play(loop); return; }
  anim.play(lead,{loop:false});
  anim.onEnd = () => anim.play(loop);
}

function startCombo(step=0) {
  const dir=commands.axes(direction(),vertical()).dir;
  if (dir) state.facing=dir;
  state.combo = step;
  enterState(ATTACK_NAMES[step]);
}

function finishCombo() {
  state.combo=0;
  enterState(locomotion());
  // The stop marker can fire after the jump pose update. Resume the
  // current arc immediately instead of flashing one frame of takeoff.
  if (!state.grounded) anim.play(state.vy>0?"RISE":"FALL");
}

function playerBoxes(role) {
  if (!playerHitbox || !anim.anim) return [];
  return boxesAt(playerHitbox, anim.animName, anim.segIndex,
    anim.anim.segs[anim.segIndex], role, state.x, heroY(), state.facing);
}

function attackHitbox() {
  return union(playerBoxes("hit"));
}

function playerBodyBox() {
  if (!playerHitbox || !anim.anim) return {
    x1: state.x - 40, x2: state.x + 40,
    y1: GROUND_Y + state.y, y2: GROUND_Y + state.y + 180,
  };
  const u = union(hurtBoxes(playerHitbox, anim.animName, anim.segIndex,
    anim.anim.segs[anim.segIndex], state.x, heroY(), state.facing));
  if (u) return u;
  return { x1: state.x - 40, x2: state.x + 40,
           y1: GROUND_Y + state.y, y2: GROUND_Y + state.y + 180 };
}

function incomingDamage(source,guard) {
  if (!source?.stats || !powers) return guard?0:1;
  const level=levelStats().level;
  const bonus=(1+inventory.bonus(13)/100)*(1-inventory.effect(390)/100);
  const hit=calculateDamage(growth,charId,level,powers.attributes(level),source.stats,{
    incoming:true,guard,bonus:rage?rage.incoming(bonus):bonus,difficulty:tutorial?"NORMAL":difficulty,
    hp:state.hp,maxHp:MAX_HP,n:waveState?.survived||0
  });
  if (waveState) waveState.survived=hit.n;
  return hit.amount;
}
function receiveHit(source,projectile=null) {
  if (state.name!=="GUARD") return hurtPlayer(source);
  if (state.ko || state.clearing || state.invuln>0) return;
  const amount=inventory?.effect(379) || inventory?.effect(395)?0:incomingDamage(source,true);
  if (amount) {
    state.hp-=amount;
    powers?.hurt(amount,MAX_HP);
  }
  rage?.guard();
  currentRating()?.record(10);
  powers?.add(growth.gauges.powGuard);
  state.counter=skill("COUN");
  blockHit(anim,state,source,projectile,powers,skill("DRAI"));
  state.invuln=.4;
  playSfx("guard");
  flashScreen(.1);
  setHud();
}
function hurtPlayer(source) {
  if (state.clearing) return;
  if (rage?.phase) return;
  if (techniques?.invulnerable) {
    if (techniques.warping) return;
    if (!techniques.dodged) powers?.add(growth.gauges.powDodge);
    techniques.dodged=true;
    return;
  }
  if (state.invuln > 0 || state.name === "HURT" || state.ko || inventory?.effect(379) || inventory?.effect(395)) return;
  if (inventory?.bonus(14) && Math.random()*100<inventory.bonus(14)) return;
  touchPad?.cancelEvade(); // cancel a pending tap or unlatched hold before entering HURT
  const damage=incomingDamage(source,false);
  rage?.hurt(damage,MAX_HP);
  currentRating()?.hurt(damage,MAX_HP,!inventory?.effect(390));
  state.hp-=damage;
  InputMode.rumble("hurt");
  powers?.hurt(damage,MAX_HP);
  state.invuln = campaign && !tutorial && difficulty==="SWEET"?2.2:1.1;
  shake(6, 0.3);
  flashScreen(0.18);
  if (state.hp<=0 && skill("REVI") && waveState && !waveState.revived) {
    waveState.revived=true;
    state.hp=Math.max(1,Math.round(MAX_HP*skill("REVI")/100));
  }
  if (state.hp<=0 && inventory?.bonus(17)) {
    state.hp=inventory.revive();
    refreshHealth(0,false);
    storeRoom();
  }
  if (state.hp <= 0) { startKO(); return; }
  if (state.hp*100<MAX_HP*skill("INTE")) state.invuln=Math.max(state.invuln,skill("INTE",1));
  if (!actionAudio || inventory?.effect(390)) playSfx("hurt");
  setHud();
  if (inventory?.effect(390) || rage?.immune) return;
  techniques?.items?.clear();
  state.name = "";
  enterState("HURT");
}

// 波次敌人死亡记账（玩家攻击与测试钩子共用）
function onEnemyKilled(e) {
  const gain=(level,field=false)=>earnedExperience(killExperience(growth,level,e.stats,field),
    inventory.effect(399),skill("GOUR"));
  if (e.waveIndex===-1) {e.removeAt=1.5;return;}
  if (e.waveIndex !== undefined && waveState) {
    // Field kills persist at once. Loop stages settle at room clear.
    if (skill("A_RI")) powers.add(skill("A_RI"));
    if (e.stats && e.ordinal) lights?.drop(e);
    if (waveState.field) {
      inventory.fieldKills.add(e.ordinal);
      lootRoom?.fieldDrop(e,progressChapter());
      if (e.stats) {
        const before=levelStats().level;
        inventory.xp+=gain(before,true);
        refreshHealth();
        const after=levelStats().level;
        if (after>before) announce("LEVEL UP　"+after);
      }
      storeRoom();
    } else if (e.stats && !ragnarok) {
      const player=progressAt(growth,charId,inventory.xp+waveState.reward).level;
      waveState.reward+=gain(player);
    }
    waveState.alive = Math.max(0, waveState.alive - 1);
    e.removeAt = Math.max(1.2, (e.anims.DIE ? e.anims.DIE.frames / 60 : 0) + 0.2);
  }
}

function resolveStrike(box, fromX, alreadyHit,scale=1,chain=null) {
  if (inventory?.effect(395)) return false;
  const before = targets.score;
  targets.hitCheck(box);
  let contact = targets.score !== before;
  if (contact) playSfx("break");
  if (!flight && garden?.hit(box)) contact=true;
  if (!flight && lootRoom?.hit(box,fromX)) contact=true;
  if (kitchen?.hit(box,fromX)) {contact=true;if (kitchen.lesson) storeRoom();}
  for (const p of props) if (p.takeHit(box)) {
    playSfx("break");
    targets.score++;
    targets.onScore?.(targets.score);
    contact = true;
  }
  for (const e of enemies) {
    if (alreadyHit?.has(e)) continue;
    // On the airship the two balloons are separate. A shot in the
    // intervening gap must not hit the union of their bounding boxes.
    if (flight && (!e.shown || !e.targetable || !e.boxes("hurt").some(h=>
      box.x1<=h.x2 && box.x2>=h.x1 && box.y1<=h.y2 && box.y2>=h.y1))) continue;
    // Roll spread and compare stats only when the two active boxes touch.
    if (e.hp<=0 || (e.iframe>0 && !(chain && chain===e.hitChain))) continue;
    const hurt=e.hitbox();
    if (box.x2<hurt.x1 || box.x1>hurt.x2 || box.y2<hurt.y1 || box.y1>hurt.y2) continue;
    let damage=1;
    if (e.stats && powers) {
      const level=levelStats().level;
      const boost=(1+inventory.effect(389)/100)*(1+inventory.bonus(13)/100)*(1+inventory.bonus(21)/100*(1-state.hp/MAX_HP));
      const back=(fromX-e.x)*e.facing<0;
      const bonus=(back?multiplier("BACK"):1)*multiplier(state.grounded?"TERA":"ARIA")*
        (state.name.includes("DASH_ATTACK")?multiplier("STRA"):1)*
        (1+skill("MADN")*(1-state.hp/MAX_HP)/100)*(1+(state.counter||0)/100)*(1+(state.energized||0)/100);
      damage=calculateDamage(growth,charId,level,powers.attributes(level),e.stats,{
        rate:scale,bonus:boost*bonus
      }).amount;
    }
    const hpBefore=e.hp,dealt=Math.min(damage,e.hp);
    const result = e.takeHit(box,fromX,damage,chain);
    if (!result) continue;
    if (chain) normal.connect(anim.frame);
    if (rage) {
      rage.hit();
      if (result==="hit") techniques.grab(e);
    }
    if (e.waveIndex!==-1) currentRating()?.hit(damage,hpBefore,e.stats?.classKey);
    InputMode.rumble("hit");
    alreadyHit?.add(e);
    state.counter=state.energized=0;
    if (inventory?.bonus(11)) refreshHealth(Math.floor(dealt*inventory.bonus(11)/100));
    contact = true;
    playSfx(result,e.kind);
    targets.score += result === "kill" ? 2 : 1;
    targets.onScore?.(targets.score);
    if (result === "kill") {
      targets.burst(e.x, GROUND_Y + e.y + 90);
      targets.burst(e.x, GROUND_Y + e.y + 55);
      shake(5,0.22);
      flashScreen(0.3);
      onEnemyKilled(e);
    }
  }
  return contact;
}

let arrows,attackRates;
function meleeRate() {
  const rows=attackRates.heroes[charId][rage?.clip(anim.animName)??anim.animName];
  if (!rows) return 1;
  let id;
  for (const [start,attack] of rows) {
    if (anim.frame<start) break;
    id=attack;
  }
  return attackRates.rates[id]??1;
}
function fireBolt() {
  const segments=playerHitbox.actions[anim.animName].segs;
  const port=segments[0].boxes.find(b=>b.flags===3);
  const fallback=segments[anim.segIndex].boxes.find(b=>b.flags===16);
  const origin=port?.origin??fallback?.poly[3];
  if (!origin) return;
  const id=techniques.name==="LOW_SHOT_L"?269:techniques.name==="LOW_SHOT"?305:
    arrowClock>=physics.NORMALSHOT_CHARGE_TIME?272:267;
  arrowClock=0;
  const rank=powers?.ranks[64];
  const rate=id===272 && rank?powers.skills.get(64).levels[rank-1].params[0]/100:
    attackRates.rates[attackRates.arrows[id]];
  arrows.fire(id,state.x,state.x+state.facing*origin[0],heroY()-origin[1],state.facing,
    -(port?.angle??0),physics,enemies,rate);
}
function clearBolts() {
  ice?.clear();
  rapid?.clear();
  arrows?.clear();
  arrowClock=0;
  struck.clear();
}
function updateBolts() {
  // Ground is relative to the room datum and may be negative or above a
  // valley. The flight course has its own bounds and world scroll.
  arrows?.update(resolveStrike,x=>flight?-Infinity:GROUND_Y+(groundAtX?.(x)??0),flight?.lines.speed??0);
}

function currentRating() {
  return waveState && !waveState.drill && !waveState.done && !waveState.failed ? waveState.rating:null;
}
function resultLocation() {
  const gate=waveState.landing;
  const x=clampPlayerX(gate?.x??state.x+350);
  return {x,y:terrainNow.support(x,gate?.y??state.y+300)};
}
// UI 0x29 starts after 180 simulation frames. The win, all direct items
// and the rolled chest are saved together even if reloaded during this pause.
function stageResult(wave) {
  clearInput();
  const button=document.createElement("button");
  button.id="stageReward";
  button.ariaLabel="確認戰鬥結果";
  document.body.append(button);
  const reward=inventory.chests[room.oeb];
  let closing=false;
  function frame(delta) {
    const next=wave.age+delta;
    for (const [start,cue] of [[185,"ON_MEMORY_0822"],[284,"ON_MEMORY_0814"]])
      if (wave.age<start && next>=start) playCue(cue,.25);
    wave.age=next;
    render();
  }
  async function confirm() {
    if (closing || portrait) return;
    if (wave.age<300) return frame(300-wave.age);
    closing=true;
    playSfx("confirm");
    try {
      if (reward) await lootRoom.showReward(room.oeb,actionAudio);
    } catch (e) {
      console.warn("戰利品寶箱",e);
      announce("寶箱讀取失敗，獎勵已保存，請重新進入");
    } finally {
      wave.showResult=false;
      button.remove();
      choicePanel=null;
      clearInput();last=performance.now();acc=0;
      updateActions();
      render();
    }
  }
  button.onclick=confirm;
  choicePanel={frame,key:code=>{
    if (["Enter","KeyJ","KeyF","Space","NumpadEnter"].includes(code)) confirm();
  }};
  render();
}
function awardRoom() {
  if (campaign && !room?.village && waveState?.done && !waveState.field && !won.has(routeStep)) {
    playSfx("clear");
    won.add(routeStep);
    const rating=waveState.rating;
    const result=waveState.result=rating?.result(state.hp,MAX_HP);
    const normal=result && !rating.data.directOnly.includes(room.oeb);
    const rewardItems=ragnarok?[]:inventory.clearRoom(room.oeb,rating,result,normal?resultLocation():null);
    if (normal) {
      Object.assign(result,{items:rewardItems,elapsed:rating.elapsed,hits:rating.hits});
      Object.assign(waveState,{showResult:true,age:0});
      clearInput();
    }
    // Won rooms no longer spawn enemies, so their per-spawn marks can go.
    for (const id in powers.claimed) if (id.startsWith(room.oeb+"#")) delete powers.claimed[id];
    if (waveState.reward || rewardItems.length) {
      const was=levelStats().level;
      inventory.xp+=waveState.reward;
      refreshHealth();
      const level=levelStats().level;
      const first=rewardItems.find(i=>i.skillId!=null)??rewardItems[0];
      const name=first?.skillId!=null?growth.heroes[charId].nodes.find(n=>n.id===first.skillId)?.name:first?.name;
      const text=[waveState.reward && prefs.exp?"EXP +"+waveState.reward:"",level>was?"LEVEL UP　"+level:"",normal?"":name]
        .filter(Boolean).join("　");
      if (text) announce(text,normal?null:first?.icon);
    }
    storeRoom();
  }
}

const readFlight=path=>fetchJSON("../../data/web/"+path+V);
async function startFlight() {
  flightBook??=await readFlight("flight-stages.json");
  shooterBook??=await readFlight("shooters/manifest.json");
  const timing=levels.rooms[room.oeb];
  flight=await loadFlight({
    scene,background:sceneObj,state,player:anim,enemies,oeb:room.oeb,load:loadChar,read:readFlight,
    body:playerBodyBox,hurt:hurtPlayer,bolts:updateBolts,
    stats:u=>enemyStats(growth,u.classId+":"+u.variant,timing.units[u.sourceIndex],difficulty),
    shoot() {
      const cost=powers.powerCost(powers.g.mercedes.shot);
      if (powers.pow<cost) return false;
      powers.pow-=cost;
      fireBolt();
      return true;
    }
  },flightBook,shooterBook,routeStep);
  waveState={groups:[],index:0,alive:0,pending:0,done:false,reward:0};
  for (const item of lootRoom?.objects??[]) if (item.actor) item.actor.group.visible=false;
  world.shadow.visible=false;
  world.hideShadowsFrom(0);
  $("actions").hidden=true;
  $("markers").hidden=true;
  setViewport(0);
}

function stopFlight() {
  if (!flight) return;
  flight.dispose();
  for (const item of lootRoom?.objects??[]) if (item.actor) item.actor.group.visible=!item.opened || item.spec.kind==="chest";
  flight=null;
  enemy=null;
  clearBolts();
  $("actions").hidden=false;
  $("markers").hidden=false;
  world.shadow.visible=true;
  setViewport(0);
}

function flyFrame(dt) {
  castQueued=false;
  if (state.ko) {
    if (fadeEl) fadeEl.style.opacity=state.fade;
    if (flashEl) flashEl.style.opacity=0;
    return;
  }
  powers.recover(levelStats().level,difficulty);
  flight.step({x:direction(),y:Number(!!(keys.ArrowUp||keys.KeyW))-Number(!!(keys.ArrowDown||keys.KeyS)),
    attack:!!attacking(),fast:!!keys.KeyL});
  waveState.alive=enemies.filter(e=>e.hp>0).length;
  lights?.step(state.x,heroY(),true,state.facing,[]);
  if (flight.done) {
    const {exit}=flight.stage;
    stopFlight();
    lights?.clear();
    clearInput();
    techniques.reset();
    const [dx,dy]=flightBook.clear.chest;
    waveState.landing={x:exit.x+dx,y:exit.y+dy};
    state.x=clampPlayerX(exit.x+dx-185);
    state.y=terrainNow.support(state.x,exit.y+dy);
    state.vy=0;
    state.grounded=true;
    state.camX=clampCamX(state.x);
    state.camY=playerCameraY();
    enterState("IDLE");
    waveState.done=true;
    waveState.alive=0;
    awardRoom();
    setMusicScene({...room,battle:false});
    updateActions();
    syncFrame();
    return;
  }
  state.flash=Math.max(0,state.flash-dt*3.5);
  if (fadeEl) fadeEl.style.opacity=state.fade;
  if (flashEl) flashEl.style.opacity=state.flash;
  camera.position.set(state.camX,state.camY,0);
  sceneObj.update(state.camX,dt,state.camY,state.viewW,state);
  targets.update(dt);
  if (inventory.tickEffects()) storeRoom();
  window.__game_x=state.x;
}

function step(dt) {
  if (choicePanel || portrait || viewingDrama || paused || state.switching || complete || titleUI || (campaign && story)) return;
  if (library) {
    anim.update(dt*60);
    sceneObj?.update(state.camX,dt,state.camY,state.viewW,state);
    return;
  }
  window.__dbg.steps++;
  if (campaign && !flight) tickSigns(markers,state,portalParams);
  if (teaching && !waveState?.showResult && !state.ko) {
    const modal=teaching.manual();
    teaching.step();
    if (teaching.manual() || modal) {
      if (!modal) clearInput();
      return;
    }
  }
  if (charId==="mercedes" && arrowClock<physics.NORMALSHOT_CHARGE_TIME) arrowClock++;
  if (!state.ko) currentRating()?.step();
  if (waveState?.showResult && ++waveState.age>=180) return stageResult(waveState);
  if (dining) {
    const fast=fastMeal || keys.KeyF || keys.KeyJ || keys.Space;
    const ticks=kitchen.service && fast?4:1;
    for (let i=0;i<ticks && !choicePanel && !state.switching;i++) kitchen.step(state,fast);
    frameRestaurant(1);
    sceneObj.update(state.camX,dt,state.camY,state.viewW,state);
    projectShadows();
    return;
  }
  state.invuln = Math.max(0, state.invuln - dt);

  if (transit) {
    // Multi-storey rooms can have two exits in the same column. Traverse
    // the selected height explicitly until native lift scripts are known.
    const {door,fromX,fromY,duration} = transit;
    transit.elapsed+=dt;
    const t = Math.min(1,transit.elapsed/duration);
    const k = t*t*(3-2*t);
    state.x = fromX+(clampPlayerX(door.x)-fromX)*k;
    state.y = fromY+(door.height-fromY)*k;
    state.camX = clampCamX(state.x);
    state.camY = playerCameraY();
    anim.update(1);
    anim.group.position.set(state.x,heroY(),0);
    camera.position.set(state.camX,state.camY,0);
    sceneObj.update(state.camX,dt,state.camY,state.viewW,state);
    if (t===1) {
      transit=null;
      $("actions").hidden=false;
      world.shadow.visible=true;
      through(door);
    }
    return;
  }

  // K.O. 演出：淡黑 → 黑屏中重生 → 淡出
  if (state.ko) {
    state.koTimer -= dt;
    const elapsed = 2.0 - state.koTimer;
    state.fade = elapsed < 0.35 ? elapsed / 0.35
      : elapsed < 1.3 ? 1
      : Math.max(0, 1 - (elapsed - 1.3) / 0.7);
    if (!state.koRespawned && elapsed >= 1.0) {
      state.koRespawned = true;
      respawnPlayer();
    }
    if (state.koTimer <= 0) { state.ko = false; state.fade = 0; }
  }

  // 过关演出：淡黑 → STAGE CLEAR → 淡出（无 next_scene 时停在结算态）
  if (state.clearing) {
    state.clearT += dt;
    const t = state.clearT;
    state.fade = t < 0.4 ? t / 0.4
      : t < 1.0 ? 1
      : Math.max(0, 1 - (t - 1.0) / 0.5);
    if (t >= 1.5 && !state.clearDone) {
      state.clearDone = true;
      window.__stageClear = true;
      if (hud.objective) hud.objective.textContent = "STAGE CLEAR";
      playSfx("clear");
    }
    // 过关后按 ?next_scene= / scene.json next_scene 切到下一场景
    if (state.clearDone && nextScene && !nextDone) {
      nextT += dt;
      if (nextT >= 1.2) {
        nextDone = true;
        if (routeName) {
          switchRouteScene(nextScene);   // 路线：原地换场景，不重载整页
        } else {
          const q = new URLSearchParams(location.search);
          q.set("scene", nextScene); q.delete("next_scene");
          turnPage(q);
        }
      }
    }
  }

  if (state.switching) return;
  commands.sample();
  if (flight) return flyFrame(dt);
  const crouchDown=commands.active("down") && !(keys.KeyW||keys.ArrowUp);
  const otherInput=attacking() || jumping() || guardHeld() || commands.active("dodge") ||
    castQueued || rageQueued || keys.KeyB || keys.KeyV;
  techniques.items?.input(crouchDown,direction(),otherInput);
  if (state.grounded) state.secondJump=false;
  actionAudio?.contact(state.x,state.y,state.grounded);
  const invisible=inventory?.effectsLeft[395];
  if (powers && (powers.accelerated || powers.delay || powers.pow<powers.g.powMax)) powers.recover(levelStats().level,difficulty);
  const comboActive=state.name.startsWith("ATTACK");
  const busy = state.clearing || state.ko || state.name === "HURT" ||
    (comboActive && !normal.canCancel(anim.frame));
  const remaining=comboActive ? normal.cancel-anim.frame : Infinity;
  commands.afterSwing(remaining,WINDOWS.inputWait,castQueued);
  if (commands.pressed("jump")) state.jumpHeld=false;
  const jumpNow = jumping();
  // One physical hold that started a drop must not also charge a warp,
  // chain jump, glide or other airborne move on the way down.
  if (!jumpNow || commands.pressed("jump")) state.dropHeld=false;

  let transition="";
  if (rage) {
    const previous=rage.phase;
    const free=!busy && state.grounded && !techniques.name && !planting;
    transition=rageQueued && free && !previous?rage.toggle():rage.step(free);
    if (rageQueued && transition && transition!==previous) InputMode.rumble("rage");
    rageQueued=false;
    physics=techniques.p=rage.physics(basePhysics);
    if (transition) {
      if (transition!==previous) {
        struck.clear();
        state.name=transition;
        state.combo=0;
      }
    } else if (previous) state.name="IDLE";
  }
  const cast=castQueued;
  // A shortcut hit just before recovery may fire on the first free tick.
  if (!(remaining>0 && remaining<WINDOWS.inputWait && !commands.pressed("attack") &&
      !commands.pressed("dodge") && !commands.pressed("jump"))) castQueued=false;
  const chosen=cast===true?powers?.current:cast;
  if (cast && !transition && !busy && !techniques.name && chosen!=null) {
    const result=powers.use(state.grounded,chosen);
    if (result.error) announce(result.error);
    else if (techniques.castSkill(result)) {
      currentRating()?.record(9);
      delete inventory.effectsLeft[395];
      if (!actionAudio) playSfx("attack",1,!state.grounded);
    }
  }
  const axes=commands.axes(direction(),vertical());
  let special=transition || techniques.action({absorb:!!keys.KeyV,emit:!!keys.KeyB && powers?.phozons>0,attack:!!attacking(),jump:!!jumpNow && !state.dropHeld,dodge:commands.active("dodge"),
    canCancel:comboActive && !busy,fresh:commands.edges,tapped:commands.pressed("attack") && !commands.held("attack"),
    dir:axes.dir,down:axes.vertical<0,up:axes.vertical>0,sprint:!!runDir});
  if (!special && !busy && crouchDown && !otherInput && !direction() && state.grounded &&
      techniques.items && !techniques.name && ["WALK","RUN","IDLE"].includes(state.name)) {
    techniques.items.crouch();
    special=true;
  }
  const attackEdge=consumeAttackPress();
  // An explicit command takes precedence over the automatic repeat of
  // a held attack. A fresh attack still works from a held guard.
  const repeat=attacking() && !guardHeld() && !(jumpNow && !state.jumpHeld);
  const startAttack=techniques.shortSwing || ((attackEdge || repeat) && !techniques.aiming && !techniques.dashUsed);
  const dropping=!special && !busy && jumpNow && !state.jumpHeld && axes.vertical<0 && onPlatform();
  if (dropping) {
    state.dropHeld=true;
    state.grounded=false;
    state.airSpeed=0;
    state.launched=false;
    state.vy=0;
    enterState("JUMP");
  } else if (!special && comboActive && !state.clearing && !state.ko &&
             state.combo<comboSize()-1 && normal.request(anim.frame,attackEdge,startAttack)) {
    startCombo(state.combo+1);
  } else if (!special && !busy && (!comboActive || guardHeld() || axes.dir || (jumpNow && !state.jumpHeld))) {
    if (startAttack && !comboActive) startCombo();
    else if (!state.grounded) {
      if (jumpNow && !state.jumpHeld && !state.secondJump) beginJump();
      else if (!guarding()) enterState("JUMP");
    }
    else if (state.name !== "JUMP") {
      if (jumpNow && !state.jumpHeld && state.grounded) beginJump();
      else if (!guarding()) enterState(locomotion());
    }
  }
  state.jumpHeld = jumpNow;

  const dir = state.clearing ? 0 : direction();
  const xBefore = state.x, yBefore=state.y;
  let gaitScale=1;
  if (special) techniques.move(dt,axes.dir,axes.vertical>0,axes.vertical<0);
  else if (state.name==="GUARD" && !state.grounded && state.launched) state.x+=state.airVX*60*dt;
  else if (state.name==="JUMP") {
    if (dir) state.facing=dir;
    if (state.launched) {
      const cap=state.airCap??physics.JUMP_START_MINSPD_X;
      state.airVX=Math.max(-cap,Math.min(cap,state.airVX+dir*physics.JUMP_ADD_SPD_X));
      state.x+=state.airVX*60*dt;
    } else if (dir) state.x+=dir*(state.airSpeed||WALK_SPEED)*dt;
  } else if (dir && ["WALK","RUN"].includes(state.name)) {
    state.facing=dir;
    const t=state.name==="RUN"?Math.min(1,Math.max(0,
      (state.runTime++ - physics.MOVEBOOST_START_TIME)/physics.MOVEBOOST_MAX_RATE_TIME)):0;
    const boost=1+t*(physics.MOVEBOOST_MAX_RATE-1);
    gaitScale=(1+t*(physics.MOVEBOOST_MAX_RATE_ANM-1))/boost;
    const belt=state.name!=="WALK"?1:1+(inventory?.bonus(4)||0)/100;
    state.x+=dir*footwork.speed(WALK_SPEED,physics.MOVE_SPD_MAX*60)*boost*belt*dt*multiplier("SPRI")*multiplier("ACCE");
  } else if (state.name.startsWith("ATTACK")) {
    state.x+=normal.delta(anim.frame+1,state.facing,axes.dir)*60*dt;
  }
  // Resolve side faces at the requested height, before the floor query.
  // A falling actor can touch an inclined wall without horizontal input.
  if (enemies.length) spaceBodies(state,xBefore,enemies,
    canPress(state,techniques) && !invisible,terrainNow?.slide);
  const wantedX=state.x, prevY=state.y;
  if (state.grounded) {
    state.x=movePlayerX(xBefore,wantedX,yBefore);
    state.groundVX=(state.x-xBefore)/(dt*60);
    const s = groundSupport(state.x, state.y + (terrainNow ? 11 : 0.1));
    if (s >= state.y - (groundAtX ? 14 : 0.01)) {
      state.y = terrainNow ? Math.min(state.y+14,s) : s;
      state.vy = 0;
    }
    else {
      // Keep horizontal momentum when stepping off an edge.
      state.launched=false;
      state.airSpeed = Math.abs(state.x - xBefore) / dt;
      state.grounded = false;
      state.vy = 0;
    }
  }
  if (!state.grounded) {
    if (!techniques.weightless) {
      const gravity=state.name.startsWith("ATTACK") && normal.gravity ? normal.gravity[state.vy>0?0:1]
        : state.name==="GUARD" ? (state.vy>0?physics.GUARD_RISE_GRV:physics.GUARD_FALL_GRV)
        : (state.vy>0?physics.JUMP_RISE_GRV:physics.JUMP_FALL_GRV);
      state.vy-=gravity*3600*dt;
    }
    if (techniques.flying && state.vy>0) {
      const roomAbove=Math.max(0,(state.flightTop??440)-state.y);
      state.vy=Math.min(state.vy,roomAbove/dt);
    }
    state.y += state.vy * dt;
    state.x=movePlayerX(xBefore,wantedX,yBefore);
    if (state.vy <= 0) {
      const s = groundSupport(state.x, prevY,dropping);
      if (state.y <= s) {
        state.y = terrainNow ? Math.min(prevY+14,s) : s;
        const landingX=movePlayerX(xBefore,wantedX,yBefore);
        if (landingX!==state.x) {
          state.x=landingX;
          state.y=Math.min(prevY+14,groundSupport(landingX,prevY,dropping));
        }
        state.vy = 0; state.grounded = true;
        actionAudio?.contact(state.x,state.y,true);
        if (techniques.name) {
          if (actionAudio) actionAudio.land(); else playSfx("land");
          techniques.landing();
        } else if (state.name==="GUARD") {
          if (!actionAudio) playSfx("land");
          else if (!anim.anims[anim.animName==="AIR_GUARD_END"?"GUARD_LAND_END":"GUARD_LAND"]) actionAudio.land();
          landGuard(anim,state,exitGuard);
        } else if (state.name === "JUMP" || anim.animName.startsWith("AIR_")) {
          if (!actionAudio) playSfx("land");
          state.combo = 0;
          enterState(locomotion());
          if (state.name === "IDLE") playLead("LAND","IDLE");
          if (anim.animName!=="LAND") actionAudio?.land();
        }
      }
    }
  }

  if (!state.grounded && ["IDLE","WALK","RUN"].includes(state.name)) enterState("JUMP");
  if (state.name === "JUMP") {
    if (state.vy <= 0) {anim.onEnd=null;anim.play("FALL");}
    else if (anim.animName === "JUMP" && anim.frame >= Math.min(8,anim.anim.frames-1)) anim.play("RISE");
  }
  anim.setFlip(state.facing);
  actionAudio?.contact(state.x,state.y,state.grounded);
  footwork.update(dt * 60, Math.abs(state.x - xBefore)*gaitScale);
  if (state.name.startsWith("ATTACK") && anim.frame>=normal.end) finishCombo();
  if (techniques.victim) techniques.positionVictim();

  if (planting) {
    const {action,discard,slots}=planting,plantingNow=techniques.name===action;
    if (!plantingNow || anim.frame>=garden.mark(discard).release) {
      garden.releaseHand();
      if (plantingNow) garden.start(slots,state,discard);
      planting=null;
    } else garden.hold(slots[0],state,anim.frame,discard);
  }

  // FMBS hit windows can be just one frame long. Never infer them from clip progress.
  if (state.name.startsWith("ATTACK") || techniques.name || rage?.flash) {
    if (charId === "mercedes" && (!techniques.name || techniques.firing) && !state.hitDone) {
      state.hitDone = true;
      if (powers) {
        const price=powers.powerCost(techniques.name.startsWith("LOW_SHOT")?powers.g.mercedes.lowShot:powers.g.mercedes.shot);
        if (powers.pow>=price) {
          powers.pow-=price;
          fireBolt();
        }
      } else fireBolt();
    } else {
      const chain=state.name.startsWith("ATTACK")?normal.chain:null;
      const active=playerBoxes("hit");
      if (chain && !active.length) struck.clear();
      for (const box of active) resolveStrike(box,state.x,struck,meleeRate(),chain);
    }
  }
  updateBolts();
  ice?.update(resolveStrike);
  rapid?.update(resolveStrike);
  if (lights && !state.ko) {
    const floating=lights.lights.length;
    lights.step(state.x,heroY(),techniques.name==="V_IDLE",state.facing,anim.anim.segs[anim.segIndex].phozonPoints,garden);
    if (floating && !lights.lights.length) storeRoom();
  }
  if (noticeTicks && !--noticeTicks) $("find").hidden=true;
  garden?.step();
  kitchen?.step(state);
  itemBox?.actor.update(1);
  const picked=lootRoom?.step(state,crouchDown && !otherInput && !state.ko && state.grounded &&
    (!techniques.items || techniques.items.crouching || ["IDLE","WALK","RUN"].includes(state.name)));
  // A landing can put the player in pickup range after the command check.
  if (picked && techniques.items) {
    if (!techniques.name) techniques.items.crouch();
    techniques.items.picked=true;
  }
  if (interlude) updateCourse();

  // 场景出生里带延迟的条目到点生成
  for (let i = pendingSpawns.length - 1; i >= 0; i--) {
    const p = pendingSpawns[i];
    p.delay -= dt;
    if (p.delay < 1e-8) {
      pendingSpawns.splice(i, 1);
      waveSpawnNow(p);
    }
  }

  // 波次清场：本波全部生成且死光后，间隔 0.9s 推进下一波
  for (let i = enemies.length - 1; i >= 0; i--) {
    const e = enemies[i];
    if (e.removeAt === undefined) continue;
    e.removeAt -= dt;
    if (e.removeAt <= 0) {
      e.anim.dispose();
      enemies.splice(i, 1);
      if (enemy === e) enemy = enemies[0] || null;
    }
  }
  if (waveState && !waveState.drill && !waveState.done && !waveState.failed) {
    if (waveState.field) {
      const locked=battleLocked(waveState);
      updateField();
      if (locked!==battleLocked(waveState)) setMusicScene({...room,battle:battleLocked(waveState)});
    } else if (waveState.timer > 0) {
      waveState.timer -= dt;
      if (waveState.timer <= 0) {
        const next = waveState.groups.findIndex((g,i) => i > waveState.index && g?.length);
        if (waveState.groups[next] && waveState.groups[next].length) startWave(next);
        else waveState.done = true;
      }
    } else if (!waveState.advancing && waveState.alive === 0 && waveState.pending === 0) {
      const next = waveState.groups.findIndex((g,i) => i > waveState.index && g?.length);
      if (waveState.groups[next] && waveState.groups[next].length) {
        waveState.advancing = true; waveState.timer = 0.9;
      } else waveState.done = true;
    }
    if (waveState.done && room && !waveState.field) setMusicScene({...room,battle:false});
  }

  awardRoom();
  // 场景目标/出口触发
  checkObjective();

  // 敌人 AI（包夹上限：同时 ATTACK 的不超过 MAX_ATTACKERS）+ 远程投射物
  let attackers = enemies.filter(e => e.state === "ATTACK").length;
  const pb = playerBodyBox();
  for (const e of enemies) {
    if (e.held) continue;
    const wasAttacking = e.state === "ATTACK";
    e.update(dt, state.x, !state.clearing && (wasAttacking || attackers < MAX_ATTACKERS),state.y);
    if (!wasAttacking && e.state === "ATTACK") { attackers++; playSfx("enemyAttack",e.kind); }
    if (e.consumeShot()) fireProjectile(e);
    const ebox = e.activeAttackBox();
    if (ebox) {
      if (!(pb.x2 < ebox.x1 || pb.x1 > ebox.x2 || pb.y2 < ebox.y1 || pb.y1 > ebox.y2)) {
        e.hitDone = true;
        receiveHit(e);
      }
    }
  }

  // 投射物：飞行、命中/出界后播 BREAK
  for (let i = projectiles.length - 1; i >= 0; i--) {
    const p = projectiles[i];
    const done = p.update(dt);
    if (p.alive) {
      const pbox = p.box();
      if (!(pb.x2 < pbox.x1 || pb.x1 > pbox.x2 || pb.y2 < pbox.y1 || pb.y1 > pbox.y2)) {
        receiveHit(p.owner,p);
        p.burst();
        targets.burst(p.x, p.y);
      } else if (p.x < state.bounds.x1 - 300 || p.x > state.bounds.x2 + 300) {
        p.burst();
        targets.burst(p.x, p.y);
      } else {
        const blk = projectileBlocked(p);
        if (blk) {
          p.burst();
          targets.burst(p.x, p.y);
          if (blk.prop) blk.prop.takeHit(pbox);
        }
      }
    }
    if (done) { p.anim.dispose(); projectiles.splice(i, 1); }
  }

  anim.group.position.set(state.x, heroY(), 0);
  if (prefs.fixedCamera && campaign && !waveState?.showResult && !restaurantView && !flight) {
    tracking=null;
    state.camX=clampCamX(state.x);
    state.camY=playerCameraY();
  } else if (playCamera()) {
    const cam=tracking??=resetCamera(state);
    followCamera(cam,state,{mercedes:charId==="mercedes",enemies,
      zoom:zoom/Math.min(innerWidth/800,innerHeight/448),support:terrainNow?.support});
    state.camX=clampCamX(cam.x);
    state.camY=clampCamY(cam.y);
  } else {
    tracking=null;
    const lead = campaign && room?.exit && enemies.find(e=>e.boss && e.hp>0);
    const look = waveState?.showResult ? .18*state.viewW*Math.min(1,waveState.age/110) : lead ? Math.max(-state.viewW*.19, Math.min(state.viewW*.19,(lead.x-state.x)*.5)) : 0;
    state.camX=clampCamX(state.camX+(state.x+look-state.camX)*Math.min(1,dt*6));
    state.camY+=(playerCameraY()-state.camY)*Math.min(1,dt*6);
  }
  // Keep the actor on screen during rapid swings and long falls. In the
  // practice arena a fixed camera used to clip even a single jump.
  if (!state.grounded) {
    const low=state.y+230-state.halfH,high=state.y+state.halfH-64;
    state.camY=Math.max(low,Math.min(high,state.camY));
  }
  if (fixedCamera()?.inset) {
    if (state.grounded) state.camY=Math.min(state.camY,state.y+156);
    state.camY=clampCamY(state.camY);
  }
  else if (campaign && state.grounded && state.vertical && !room?.exit) {
    // Apply the bounds to the smoothed camera too, including on downhill runs.
    const bottom=state.vertical.bottom+state.halfH;
    state.camY=Math.min(state.y+156,Math.max(state.camY,bottom));
  }
  if (restaurantView) frameRestaurant(1,true);
  // 震屏：衰减正弦偏移（确定性，不依赖随机数）
  if (state.shakeT > 0) {
    state.shakeT = Math.max(0, state.shakeT - dt);
    const amp = state.shakeAmp * (state.shakeDur > 0 ? state.shakeT / state.shakeDur : 0);
    const n = window.__dbg.steps;
    camera.position.x = state.camX + Math.sin(n * 1.9) * amp;
    camera.position.y = state.camY + Math.sin(n * 2.7) * amp * 0.6;
  } else {
    camera.position.x = state.camX;
    camera.position.y = state.camY;
  }
  state.flash = Math.max(0, state.flash - dt * 3.5);
  if (fadeEl) fadeEl.style.opacity = state.fade;
  if (flashEl) flashEl.style.opacity = state.flash;
  world.update(state.camX, state.x,state.camY);
  projectShadows();
  if (sceneObj) sceneObj.update(state.camX, dt, state.camY, state.viewW,state);
  for (const actor of residents) {
    const dx = state.x-actor.group.position.x;
    actor.group.visible = Math.abs(state.camX-actor.group.position.x)<state.viewW/2+240;
    if (actor.group.visible) {
      if (!actor.group.userData.side && Math.abs(dx)>32) actor.setFlip(Math.sign(dx)*actor.group.userData.forward);
      actor.update(dt*60);
    }
  }
  if (campaign) {
    updateActions();
    ambient?.step(state);
    const hole=markers.find(d=>d.fall && !d.retryFall);
    if (hole && !state.ko && !state.switching && !transit && !story &&
        !battleLocked(waveState) &&
        reachesFall(hole.fall,state.x,state.y,sceneObj?.framing?.loop ? state.bounds.x2-state.bounds.x1 : 0)) {
      enterDoor(hole);
    }
  }
  targets.update(dt);
  for (const p of props) p.update(dt);
  // Resolve attacks on the final active frame before expiring the buff.
  if (inventory && (inventory.tickEffects() || (invisible && !inventory.effectsLeft[395]))) storeRoom();
  techniques.items?.step();
  itemEffects?.update(dt);
  window.__game_x = state.x;
}

function projectShadows() {
  if (flight) return;
  // Screen-space ellipse at the support below each actor. In particular a
  // hero on a bridge must not cast an oval through the bridge on the road.
  const floor=(x,y)=>terrainNow ? terrainNow.support(x,y+2,false) :
    groundAtX ? groundAtX(x) : groundSupport(x,y)+GROUND_Y;
  const place=(mesh,x,y,size=1)=>{
    const h=floor(x,y), slope=(floor(x+6,h)-floor(x-6,h))/12;
    const lift=Math.max(0,y-h);
    mesh.position.set(x,h-2,0);
    mesh.rotation.z=Math.abs(slope)<.9 ? Math.atan(slope) : 0;
    mesh.scale.set(size*(1.04+lift/620),.61*size,1);
    mesh.material.opacity=Math.max(0,1-lift/275);
  };
  place(world.shadow,state.x,state.y);
  let i=0;
  for (const e of enemies) {
    if (!e.anim.group.visible || e.hp<=0 || Math.abs(e.x-state.camX)>state.viewW/2+150) continue;
    place(world.actorShadow(i++),e.x,e.y,e.boss?1.5:.82);
  }
  for (const actor of residents) {
    if (actor.group.visible) {
      const p=actor.group.position;
      place(world.actorShadow(i++),p.x,p.y,.86);
    }
  }
  if (itemBox) place(world.actorShadow(i++),itemBox.x,itemBox.y,.85);
  world.hideShadowsFrom(i);
}

// One paint path for the 3D canvas: postfx owns the quality switch and falls
// back to a direct draw for eco / after dispose.
function paint() {
  // eco：level=0 时连 update/setHaze 都不调用，渲染路径与 v2.0 完全一致。
  if (atmosphere && atmosphere.level > 0) {
    atmosphere.update({
      cameraX: camera.position.x, cameraY: camera.position.y,
      viewW: state.viewW, viewH: state.viewH,
      // 章节 family（如 "1_Valentine"）来自 routes.json；debug 房没有 room 时
      // atmosphere 内部按 sceneId 前缀兜底。
      family: room?.chapter, sceneId: sceneObj?.id,
      layers: sceneObj?.layers,
      charId,
      hero: {
        x: anim?.group?.position.x ?? state.x,
        y: anim?.group?.position.y ?? heroY(),
        attack: !!attacking(),
      },
      sources: atmosphereSources(),
    });
    postfx.setHaze(atmosphere.haze());
  }
  postfx.render(scene, camera);
}

// 只收集当前场景真实存在、且位置能从运行时对象取到的发光源：
// phozon 晶体、技能 burst、Mercedes 箭/冰/连射。火把与场景静态灯在 2D OSB
// 里没有独立对象，明确不伪造（docs/137 v2.1）。
function atmosphereSources() {
  const out = [];
  for (const f of lights?.fx ?? []) {
    const p = f?.group?.position;
    if (p) out.push({kind: "skill", x: p.x, y: p.y});
  }
  for (const b of arrows?.live ?? []) {
    const p = b?.actor?.group?.position;
    if (p) out.push({kind: "shot", x: p.x, y: p.y});
  }
  for (const b of ice?.active ?? []) {
    const p = b?.actor?.group?.position;
    if (p) out.push({kind: "shot", x: p.x, y: p.y});
  }
  for (const b of rapid?.active ?? []) {
    const p = b?.actor?.group?.position;
    if (p) out.push({kind: "shot", x: p.x, y: p.y});
  }
  for (const l of lights?.lights ?? []) {
    const p = l?.actor?.group?.position;
    if (p) out.push({kind: "phozon", x: p.x, y: p.y});
  }
  return out;
}

function render() {
  if (campaign && !story && !flight) positionMarkers();
  // Keep the interlude help out of the jump arc. Ordinary story cards
  // already have an authored lower band and are handled separately.
  if (interlude) $("lesson").classList.toggle("air-hint",!state.grounded);
  const hideGates=flight || story || dining || exitsLocked();
  drawGateLights?.(hideGates ? [] : dormantLight ? [...markers,dormantLight] : markers,sceneObj?.id,window.__dbg.steps);
  paint();
  const r=currentRating();
  if (!library) drawHud({hero:charId, state,rage,body:rage?playerBodyBox:null, maxHp:MAX_HP, powers,level:levelStats()?.level,enemies, markers:flight?[]:markers,
    pose:anim?.anim?.object, poseFrame:anim?.frame,
    chapter:campaign && !sideTrip && !interlude && !ragnarok
      ? {route:chapterRoute,node:routeStep,visited,won,checkpoints:points,inventory,revealed:!!inventory?.maps[room.chapter]} : null,
    signs:flight || story || dining ? null : markers,
    loop:sceneObj?.framing?.loop,blocked:exitsLocked(),
    live:r && {...r.result(state.hp,MAX_HP),elapsed:r.elapsed,hits:r.hits,chainLeft:r.chainLeft,chainAge:r.chainAge},
    final:waveState?.showResult && waveState.result,age:waveState?.age,
    score:targets?.score, sceneId:sceneObj?.id, motion:sceneObj?.motion});
  // hud.js published the painted HP / PP / crest rectangles during that draw;
  // place the diegetic taps against the fresh boxes.
  placeHudEntries();
  if (campaign && !guideLabels && !library && !story && !flight && !dining) positionAction();
}

// 只预热即将到达的场景，节省流量模式下跳过。
async function prefetchScene(id) {
  if (!id || navigator.connection?.saveData || library) return;
  try {
    const epoch = roomEpoch;
    const dir = await sceneDirOf(id);
    if (epoch===roomEpoch && !state.switching && !portrait && !document.hidden) prepareScene(dir,V);
  } catch (e) { /* 预热失败不影响主流程 */ }
}

// Actor data, textures and hitboxes in each pack use the same timeline.
async function loadManifest() {
  const manifest = await fetchJSON("../../data/web/foes/manifest.json"+V);
  if (!manifest.characters?.length || !manifest.byClass) throw Error("敌方角色清单不完整");
  if (ragnarok) {
    const end=await fetchJSON("../../data/web/finale/manifest.json"+V);
    if (end.schema!=="odin-sphere-port/finale@1") throw Error("終焉資料缺失");
    return bossBook=end;
  }
  if (campaign) {
    const extra=await fetchJSON("../../data/web/extra/manifest.json"+V);
    if (extra.schema!=="odin-sphere-port/foes@1") throw Error("缺少追加敌方角色清单");
    manifest.characters.push(...extra.characters);
    manifest.additional=extra.byClass;
  }
  bossBook = manifest;
  return manifest;
}

async function loadChar(dir,atlas=null) {
  const base = "../../data/web/" + dir + "/";
  const [data,hitbox,steps,extra,powerPack,phozonPack,gardenPack,shopPack,itemPack] = await Promise.all([
    fetchJSON(base + dir.split("/").pop() + ".json" + V),
    /^(heroes|foes|finale|extra|loot|powers|mix|cooking|garden|shops|village)\//.test(dir) ? fetchJSON(base+"hitbox.json"+V) : null,
    dir.startsWith("heroes/") && !library ?
      fetchJSON("../../data/web/footwork/"+charId+".json"+V,1).catch(()=>null) : null,
    dir.startsWith("heroes/") && !library ?
      fetchJSON("../../data/web/techniques/"+charId+".json"+V,1).catch(()=>null) : null,
    campaign && dir.startsWith("heroes/")?
      fetchJSON("../../data/web/powers/"+charId+".json"+V):null,
    campaign && dir.startsWith("heroes/")?
      fetchJSON("../../data/web/phozons/"+charId+".json"+V):null,
    campaign && dir.startsWith("heroes/")?
      fetchJSON("../../data/web/garden/"+charId+".json"+V):null,
    campaign && dir.startsWith("heroes/")?
      fetchJSON("../../data/web/shops/"+charId+".json"+V):null,
    campaign && dir.startsWith("heroes/")?
      fetchJSON("../../data/web/item-actions/"+charId+".json"+V,1).catch(()=>null):null,
  ]);
  if (itemPack) {
    if (itemPack.schema!=="odin-sphere-port/item-actions@1" || itemPack.src!==data.src || !itemPack.use)
      throw Error("道具動作資料錯誤");
    Object.assign(data.anims,itemPack.anims);
    Object.assign(hitbox.actions,itemPack.actions);
    if (extra?.berserk) Object.assign(extra.berserk.aliases,itemPack.aliases);
  }
  if (shopPack) {
    if (shopPack.schema!=="odin-sphere-port/shop-actions@1" || shopPack.src!==data.src)
      throw Error("交談動作資料錯誤");
    Object.assign(data.anims,shopPack.anims);
    Object.assign(hitbox.actions,shopPack.actions);
  }
  if (gardenPack) {
    if (gardenPack.schema!=="odin-sphere-port/garden-actions@1" || gardenPack.src!==data.src)
      throw Error("種植動作資料錯誤");
    Object.assign(data.anims,gardenPack.anims);
    Object.assign(hitbox.actions,gardenPack.actions);
  }
  if (phozonPack) {
    if (phozonPack.schema!=="odin-sphere-port/phozon-actions@1" || phozonPack.src!==data.src)
      throw Error("魔素动作资料错误");
    for (const [key,points] of Object.entries(phozonPack.basePoints))
      data.anims[key].segs.forEach((seg,i)=>{seg.phozonPoints=points[i];});
    Object.assign(data.anims,phozonPack.anims);
    Object.assign(hitbox.actions,phozonPack.actions);
  }
  if (powerPack) {
    if (powerPack.schema!=="odin-sphere-port/powers@1" || powerPack.src!==data.src)
      throw Error("魔晶技能资料错误");
    Object.assign(data.anims,powerPack.anims);
    Object.assign(hitbox.actions,powerPack.actions);
  }
  if (extra?.schema==="odin-sphere-port/techniques@1" && extra.src===data.src) {
    Object.assign(data.anims,extra.anims);
    Object.assign(hitbox.actions,extra.actions);
  }
  if (steps?.schema === "odin-sphere-port/footwork@1" && steps.src === data.src) {
    Object.assign(data.anims,steps.anims);
    Object.assign(hitbox.actions,steps.actions);
  }

  if (atlas) return {data,textures:(await atlas).textures,shared:true};
  const texs = await Promise.all(data.textures.map(async t => {
    if (!t) return null;
    const tex = await new THREE.TextureLoader().loadAsync(base + t.file + V);
    tex.flipY = false;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearMipMapLinearFilter;
    tex.generateMipmaps = true;
    return tex;
  }));
  return { data, textures: texs, hitbox, itemPack, powers:powerPack?.powers, berserk:extra?.src===data.src?extra.berserk:null, warp:extra?.src===data.src ? extra?.warp : null };
}

async function loadProjectileAssets() {
  if (projectileAssets) return projectileAssets;
  const base = "../../data/web/projectiles/fire_shot/";
  const data = await fetchJSON(base + "fire_shot.json" + V);
  const textures = await Promise.all(data.textures.map(async t => {
    if (!t) return null;
    const tex = await new THREE.TextureLoader().loadAsync(base + t.file + V);
    tex.flipY = false;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.LinearFilter;
    return tex;
  }));
  projectileAssets = { data, textures };
  return projectileAssets;
}

let projectilePromise;
async function spawnEnemy(kind, x, height = 0, epoch = roomEpoch) {
  const pick = charManifest?.characters?.find(c => c.id === kind);
  if (!pick) throw new Error("unknown foe: " + kind);
  const ch = await (foeCache[kind] ||= loadChar(pick.dir)
    .catch(err => { if (epoch===roomEpoch) delete foeCache[kind]; throw err; }));
  const ranged = RANGED_KINDS.has(kind);
  if (ranged) await (projectilePromise ||= loadProjectileAssets()
    .catch(err => { projectilePromise = null; throw err; }));
  if (epoch !== roomEpoch) return null;

  const e = new Enemy(ch.data, ch.textures, scene, x, 10, {
    size:kind.startsWith("extra_")?pick.idleRect:null,
    kind, ranged, height, boss:pick.role==="boss" ? pick : null, bounds:campaign ? state.bounds : null, hitbox: ch.hitbox, groundAt: (px, py) => campaign ? groundAtX(px) : groundSupport(px, py),
    ai: enemyAI?.byKind?.[kind]||null,
  });
  e.name = kind;
  e.anim.group.name = "enemy:" + kind;
  enemies.push(e);
  if (!enemy) enemy = e;
  return e;
}

// 敌人投射物撞物件/其他敌人/台面：返回 {kind,prop?}，无则 null
function projectileBlocked(p) {
  const pbox = p.box();
  const hit = b => !(pbox.x2 < b.x1 || pbox.x1 > b.x2 || pbox.y2 < b.y1 || pbox.y1 > b.y2);
  for (const prop of props) {
    if (prop.state === "IDLE" && hit(prop.hitbox())) return { kind: "prop", prop };
  }
  for (const e of enemies) {
    if (e !== p.owner && e.state !== "DEAD" && hit(e.hitbox())) return { kind: "enemy" };
  }
  for (const pl of state.platforms) {
    if (p.x >= pl.x1 && p.x <= pl.x2 &&
        Math.abs(p.y - (GROUND_Y + pl.top)) <= 20) return { kind: "platform" };
  }
  return null;
}

function fireProjectile(e) {
  if (!projectileAssets) return;
  const x = e.x + e.facing * 55, y = GROUND_Y + e.y + 40;
  projectiles.push(new Projectile(projectileAssets.data, projectileAssets.textures,
    scene, x, y, e.facing, 260, e));
}

// scene@2 草案：spawns[] 的 kind/name 先按 manifest 角色 id 映射；class_id 未解的先跳过
function spawnKindOf(sp) {
  const cand = sp.kind || sp.name || "";
  const chars = (charManifest && charManifest.characters) || [];
  const hit = chars.find(c => c.id === cand ||
    c.id.toLowerCase() === String(cand).toLowerCase());
  return hit ? hit.id : null;
}

// y 默认按 scene 数据 y（向下为正）；space:"height" 时直接是离地高度
function sceneSpawnHeight(sp, groundY) {
  if (sp.space === "height") return sp.y || 0;
  return Math.max(0, groundY - (sp.y ?? groundY));
}

function waveSpawnNow(entry) {
  const wave = waveState;
  spawnEnemy(entry.kind, entry.x, entry.y)
    .then(e => {
      if (!e || wave !== waveState) return;
      if (entry.stats) {
        e.stats=entry.stats;
        e.hp=e.maxHp=e.stats.maxHp;
        // classKey is only known once the spawn entry carries stats; prefer
        // it over the kind lookup from the constructor.
        const ai=enemyAI?.byClass?.[entry.stats.classKey];
        if (ai) e.applyExtractedAI(ai);
      }
      if (entry.airborne) {
        e.airborne=true;
        e.groundAt=null;
      }
      if (!entry.airborne && (entry.fixedFloor || plan?.doors.some(d=>d.fall))) {
        const map=terrainNow;
        e.groundAt=(x,y)=>map.support(x,y+12);
      }
      e.waveIndex = entry.waveIndex;
      e.ordinal=entry.ordinal;
      wave.pending--; wave.alive++;
    })
    .catch(err => {
      if (wave !== waveState) return;
      console.warn("spawn failed:", err);
      wave.pending--;
      wave.failed = true;
      if (room) setMusicScene({...room,battle:false});
    });
}

function queueEntry(entry) {
  waveState.pending++;
  if (entry.delay>0) pendingSpawns.push(entry);
  else waveSpawnNow(entry);
}

function updateField() {
  waveState.field.step(state.x,inventory.opened,waveState,queueEntry);
}

function startWave(index) {
  const entries = waveState.groups[index] || [];
  waveState.index = index;
  waveState.alive = 0;
  waveState.pending = 0;
  waveState.timer = 0;
  waveState.advancing = false;
  for (const entry of entries) queueEntry(entry);
}

function queueSceneSpawns(spawns, groundY,rule,drill=false) {
  const field=rule && rule.mode!=="battle";
  const groups = [];
  let queued = 0;
  for (const sp of spawns) {
    const kind = spawnKindOf(sp);
    if (!kind && campaign) throw Error("缺少敌人资源 · "+sp.kind);
    if (!kind) continue;
    if (sp.optional) {
      spawnEnemy(kind,sp.x,sp.y).then(e=>{if (e) e.waveIndex=-1;})
        .catch(error=>console.warn(kind,error));
      continue;
    }
    const waveIndex = Number.isInteger(sp.wave) ? sp.wave : 0;
    const entry = { kind, airborne:sp.airborne, fixedFloor:sp.fixedFloor, ordinal:room?.oeb && room.oeb+"#"+queued, x: sp.x, y: sceneSpawnHeight(sp, groundY),
                    stats:sp.classKey?enemyStats(growth,sp.classKey,sp.level,tutorial?"NORMAL":difficulty):null,
                    delay: (sp.delay_frames || 0) / 60, waveIndex };
    queued++;
    if (field && inventory.fieldKills.has(entry.ordinal)) continue;
    (groups[waveIndex] || (groups[waveIndex] = [])).push(entry);
  }
  if (!groups.length) { waveState = null; return 0; }
  waveState = { groups, index: -1, alive: 0, pending: 0, timer: 0,reward:0,
                advancing: false, done: false };
  if (drill) {waveState.drill=true;return queued;}
  if (field) {
    waveState.field=new FieldGroups(rule,groups,state.x);
    updateField();
    return queued;
  }
  let first = 0;
  while (first < groups.length && !groups[first]) first++;
  startWave(first);
  return queued;
}

// 把场景数据写进运行时状态（bounds/平台/目标/出口/玩家出生）
function applySceneData(obj) {
  actionAudio?.enter(obj);
  if (campaign) setViewport(0);
  const b = obj.bounds;
  state.bounds = { x1: b.x1, x2: b.x2 };
  state.vertical = (b.y_top !== undefined && b.y_bottom !== undefined)
    ? { top: -b.y_top, bottom: -b.y_bottom } : null;
  // 平台 top 用场景数据坐标（y 向下为正，负值在地面之上）→ 运行时取反为高度
  state.platforms = (obj.data.platforms || []).map(p => ({
    x1: p.x1, x2: p.x2, top: -p.top,
  }));
  // Keep sustained flight inside the artwork, allowing room to clear
  // supported ledges above the view rectangle (e.g. Area57_13).
  const tops=obj.motion?.floors.flatMap(([x,y,u,v],i)=>
    (obj.motion.floorTypes[i]&3)<2 && u>x ? [-y,-v] : []) ?? state.platforms.map(p=>p.top);
  state.flightTop=Math.max((state.vertical?.top??640)-200,
    ...tops.map(h=>h+200));
  const sd = obj.data;
  groundAtX = null;
  if (playMode && obj.motion) {
    groundAtX = terrain(obj.motion, state.bounds).ground;
    state.platforms = [];
  }
  if (world) {
    world.ground.visible = world.rim.visible = !obj.motion;
    world.sky.visible = !obj.motion;
  }
  state.objective = sd.objective
    ? (typeof sd.objective === "string" ? { text: sd.objective } : sd.objective)
    : null;
  const rr = routes && routes.chars[routeName];
  if (!state.objective && rr) {
    state.objective = { text: `关卡 ${routeStep + 1}/${rr.scenes.length}：向右走到出口`, done: false };
  }
  state.objectiveDone = false;
  state.exits = Array.isArray(sd.exits) ? sd.exits : [];
  const gy = obj.groundY ?? 0;
  if (sd.player_spawn) {
    const ps = sd.player_spawn;
    state.x = clampPlayerX(ps.x);
    state.y = ps.space === "height" ? (ps.y || 0) : Math.max(0, gy - (ps.y ?? gy));
    state.vy = 0; state.grounded = true;
  }
  state.x = clampPlayerX(state.x);
  if (groundAtX) state.y = groundAtX(state.x);
  state.spawn = {x:state.x, y:state.y};
  tracking=null;
  state.camX = clampCamX(state.x);
  state.camY = playerCameraY();
}

// The source idle frame is not consistently right-facing. Merchant hand
// anchors also encode the resource direction. See docs/41.
const npcLeftFacing=new Set(["npc_melvin01_npc","npc_elfhunter_npc","npc_elfhunter_npc_1",
  "npc_warrior_npc","npc_mercedes_npc","npc_scapeghost","npc_scapeghost_1","npc_penitente_npc",
  "npc_valentineking01_npc","npc_sorsal_npc","npc_meril01","npc_milis01","npc_creutz01_npc",
  "npc_goblin_npc"]);

// Event-bound idle rigs are presentation only. No collision, faction or
// combat eligibility is inferred from the character name or sprite.
async function addResidents() {
  if (!events.length) return;
  try {
    npcManifest ||= await fetchJSON("../../data/web/npcs/manifest.json"+V);
  } catch (e) { console.warn("NPCs:",e.message); return; }
  const rigs = new Map();
  const placements=events.flatMap(event=>(npcManifest.groups?.[event.id]||[null])
    .map(member=>({event,member})));
  await Promise.all(placements.map(async ({event,member})=>{
    const id = member?.id || event.store?.rig || npcManifest.byEvent[event.id];
    const spec = id && npcManifest.characters.find(c=>c.id===id);
    if (!spec) return;
    try {
      if (!rigs.has(id)) rigs.set(id,loadChar(spec.dir));
      const ch = await rigs.get(id);
      const actor = new AnimPlayer(ch.data,ch.textures,-500);
      actor.group.name="npc:"+id;
      actor.play("IDLE");
      const x=member?.x??clampPlayerX(event.x);
      const y=member?terrainNow.support(x,-member.y+100):storeFloor(event.store,x);
      const [,top,,bottom] = spec.idleRect;
      const ratio = Math.min(1,210/Math.max(1,bottom-top));
      actor.group.scale.set(ratio,ratio,1);
      actor.group.position.set(x,y+2,0);
      actor.group.userData.event=event.id;
      actor.group.userData.origin=actor.group.position.clone();
      actor.group.userData.payment=spec.payment;
      actor.group.userData.speaker=member?.name??event.trigger;
      actor.group.userData.side=member?.face;
      actor.group.userData.forward=spec.payment ? Math.sign(spec.payment[0]) : npcLeftFacing.has(id) ? -1:1;
      actor.setFlip((member?.face??(state.x<x ? -1:1))*actor.group.userData.forward);
      actor.update(0);
      scene.add(actor.group);
      residents.push(actor);
    } catch (e) { console.warn("NPC preview unavailable",id,e.message); }
  }));
}

function clearRoom() {
  techniques?.items?.clear();
  stopFlight();
  if (restaurantView) {restaurantView=null;setViewport(0);}
  garden?.dispose();garden=null;planting=null;
  if (kitchen?.service) {
    dining=fastMeal=false;
    document.body.classList.remove("dining");
    $("eatFast").hidden=true;
    anim.group.visible=true;
    setViewport(0);
  }
  kitchen?.dispose();kitchen=null;
  itemBox?.actor.dispose();itemBox=null;
  itemEffects?.clear();
  lootRoom?.dispose();lootRoom=null;
  lights?.clear();
  $("find").hidden=true;noticeTicks=0;
  ++roomEpoch;
  const npcTextures=new Set(residents.flatMap(actor=>actor.textures));
  for (const actor of residents) actor.dispose();
  for (const tex of npcTextures) tex?.dispose();
  residents.length=0;
  ambient?.dispose();
  ambient=null;
  // A campaign needs only the current cast. Dispose old boss atlases as well
  // as finished wave actors, including loads which finish after a transition.
  for (const [kind,entry] of Object.entries(foeCache)) {
    delete foeCache[kind];
    Promise.resolve(entry).then(ch=>ch.textures.forEach(tex=>tex?.dispose()),()=>{});
  }
  clearBolts();
  for (const list of [enemies,projectiles,props]) {
    for (const e of list) e.anim.dispose();
    list.length = 0;
  }
  enemy = null;
  pendingSpawns.length = 0;
  waveState = null;
  hideStory();
  markers = []; available = []; dormantLight=null;
  $("markers").replaceChildren();
  $("actions").replaceChildren();
  for (const p of targets.parts) { p.life = 0; p.mesh.visible = false; }
}

function marker(data,label,run) {
  const el = document.createElement("span");
  el.classList.toggle("main",!!data.preferred);
  const sign=!!data.event || !!data.checkpoint || data.portalType<=2 && (!data.finish || tutorial && !!data.portalId);
  if (sign) el.dataset.sign="";
  if (data.fall) el.style.display="none";
  el.textContent = label;
  $("markers").append(el);
  markers.push({...data,anchorX:data.x,x:clampPlayerX(data.x), label, el, run, sign,start:window.__dbg.steps});
}

function positionMarkers() {
  let lastX = -Infinity;
  for (const m of markers) {
    const x = innerWidth/2 + (m.x-state.camX)*zoom;
    m.el.hidden = x < -10 || x > innerWidth+10 || (!!m.event && Math.abs(m.height-state.y)>100);
    if (m.el.hidden) continue;
    const y = innerHeight/2 + (state.camY-(m.height??groundAtX?.(m.x)??0)-202)*zoom;
    m.el.style.left = Math.max(52,Math.min(innerWidth-52,x))+"px";
    m.el.style.top = (Math.min(innerHeight-144,Math.max(innerWidth<600?100:88,y)) + (Math.abs(lastX-x)<100?38:0))+"px";
    lastX = x;
  }
}

function updateActions() {
  if (flight || waveState?.showResult) {
    if (available.length) {available=[];paintActions();}
    hud.objective.textContent="";
    return;
  }
  const locked = exitsLocked();
  // Door selection handles vertical transit explicitly. Conversation
  // requires the player to stand near the actual speaker, also in height.
  const near = markers.filter(m=>m.event?.switch ? !state.ko && atSwitch(m.event,state) :
      (!m.fall || m.retryFall) && (m.checkpoint ? Math.abs(m.anchorX-state.x)<=150 : Math.abs(m.x-state.x)<interactDistance(m.store)) && !state.ko &&
      (!(m.store || m.id==="item-box") || state.grounded && !locked) &&
      (!m.checkpoint || state.grounded && m.height-state.y>=-150 && m.height-state.y<=100) &&
      (m.event ? Math.abs(m.height-state.y)<=100 : !locked))
    .sort((a,b)=>Number(!!b.preferred)-Number(!!a.preferred) || Math.abs(a.x-state.x)-Math.abs(b.x-state.x));
  if (!locked && !state.ko && kitchen?.near(state) && (!kitchen.lesson || courseStage==="chef")) {
    // Screen-space taps need the bell/talk anchor; the keyboard path ignores it.
    Object.assign(kitchen.action,{x:kitchen.x,height:kitchen.y});
    near.unshift(kitchen.action);
  }
  const chest=lootRoom?.lockAt(state);
  if (chest && !state.ko) {
    chest.action??={lock:true,id:chest.key,label:"開啟",run:()=>lootRoom.open(chest)};
    Object.assign(chest.action,{x:chest.x,height:chest.y});
    near.unshift(chest.action);
  }
  if (available.length!==near.length || near.some((m,i)=>available[i]!==m)) {
    available = near;
    selectedAction = 0;
    paintActions();
  }
  const door = markers.find(m=>m.preferred);
  let hint = interlude?(interlude.stage==="PSYPHER"?"魔晶技能":interlude.stage==="MAURY_COOKING"?"外燴餐廳":"調合魔藥"):room.home ? "据点 · 暂停菜单可返回章节" :
    plan.remaining == null ? "据点支路 · 经据点返回章节" : "探索房间";
  if (door) hint = Math.abs(door.x-state.x)<115 ? door.label :
    (door.x>state.x?"向右 → ":"← 向左 ") + door.label;
  if (markers.some(m=>m.event && Math.abs(m.x-state.x)<115 && state.y-m.height>100))
    hint = "交谈对象在下层 · 下穿平台";
  const task=plan.advice?.task;
  if (room.village) hint=door?.label||room.label;
  if (plan.advice?.blocked) hint="請從世界地圖返回本章入口，尋找其他通路";
  else if (task) hint=(task.kind==="shop"?"向商人購買":"打開寶箱，按 ↓ 拾取")+"　"+inventory.item(task.id).name;
  const local=available[selectedAction];
  if (local?.gate && local.lock) hint=gateMessage(local.gate,inventory,locks.messages);
  if (!waveState?.failed && (waveState?.drill || lessonGate && !battleLocked(waveState))) {
    hint=$("lesson").hidden?"教學導覽":$("lesson").textContent;
  } else if (locked) {
    const foes = enemies.filter(e=>e.hp>0);
    const closest = foes.sort((a,b)=>Math.abs(a.x-state.x)-Math.abs(b.x-state.x))[0];
    const dir = !closest ? "" : Math.abs(closest.x-state.x)>=80 ? (closest.x>state.x?" →":" ←") :
      state.y-closest.y>85 ? " · 向下穿台" : "";
    const boss = foes.find(e=>e.boss);
    hint = waveState.failed ? "敌人加载失败，请暂停重试" :
      boss ? "章末战 · "+boss.hp+" / "+boss.maxHp+dir :
      "清除敌人 · 第 "+(waveState.index+1)+" 波　剩 "+(waveState.alive+waveState.pending)+dir;
  }
  const text = message || (ragnarok?"終焉　":tutorial?"序章　":"第 "+(plan.index+1)+" 章　")+hint;
  hud.objective.classList.toggle("urgent",!!(message || waveState?.failed || interlude ||
    plan.advice?.blocked || task || local?.lock));
  if (state.objective.text !== text) {
    state.objective.text = text;
    hud.objective.textContent = text;
  }
}

// ---- v1.6 native touch UX ----------------------------------------------
// Any modal/overlay hides the floating stick and every combat key. The
// confirmation dialog is the case v1.5 got wrong: 挡 sat on top of 否.
function uiOverlayOpen() {
  return !!(library || originalTitle || titleUI || readingArchive || padCardOpen || paused || story ||
    viewingDrama || portrait || choicePanel || dining || complete || failedLoad ||
    transit || state.switching || state.ko || waveState?.showResult);
}

// v2.3: single-colour gold line icons instead of colourful system emoji, so
// the capsule lane shares the clasp/medallion's etched-gold language. The
// strings are static markup rendered through innerHTML by context-actions.js;
// no user text ever goes through that path.
const ctxGlyph=body=>'<svg class="ctx-glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" '
  +'stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">'+body+'</svg>';
const CONTEXT_ICON=Object.freeze({
  talk: ctxGlyph('<path d="M3.5 5.5h17V17H9.2L4.5 21V5.5z"/><path d="M7 9.5h10M7 13h6.5"/>'),
  pickup: ctxGlyph('<path d="M11 3l1.5 5L18 9.5 13 11l-2 5-2-5-5-1.5L9.5 8z"/><path d="M18 15.5l.7 2.3 2.3.7-2.3.7-.7 2.3-.7-2.3-2.3-.7 2.3-.7z"/>'),
  door: ctxGlyph('<path d="M6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16"/><path d="M4 21h16"/><circle cx="15" cy="12" r=".9"/>'),
  map: ctxGlyph('<path d="M3.5 5.5l5.5-2 6 2 5.5-2v15l-5.5 2-6-2-5.5 2z"/><path d="M9 3.5v15M15 5.5v15"/>'),
  dine: ctxGlyph('<path d="M8 3v6.5a2 2 0 0 0 4 0V3"/><path d="M10 9.5V21"/><path d="M16.5 3v18"/><path d="M16.5 3c-2.2 1.2-2.2 5.3 0 6.5"/>'),
  shop: ctxGlyph('<path d="M5.5 8.5h13L20 21H4z"/><path d="M9 8.5V6.5a3 3 0 0 1 6 0v2"/>'),
  chest: ctxGlyph('<path d="M3.5 10h17v10.5h-17z"/><path d="M3.5 10l2-4.5h13l2 4.5"/><path d="M12 10v4.5"/><path d="M9.5 14.5h5"/>'),
  checkpoint: ctxGlyph('<path d="M12 2.5l3 9.5-3 9.5-3-9.5z"/><circle cx="12" cy="12" r="1.4"/>'),
  target: ctxGlyph('<path d="M12 3.5l8.5 8.5-8.5 8.5L3.5 12z"/><path d="M12 7.5v9M7.5 12h9"/>'),
  heal: ctxGlyph('<path d="M12 20.5S4.5 16 4.5 10.7A4.2 4.2 0 0 1 12 7.9a4.2 4.2 0 0 1 7.5 2.8C19.5 16 12 20.5 12 20.5z"/><path d="M12 11v5M9.5 13.5h5"/>'),
});

function markerKind(m) {
  if (m.checkpoint) return "checkpoint";
  if (m.store) return "shop";
  if (m.event) return "talk";
  const id=String(m.id??"");
  if (m.world || m.finish || m.direct || id.startsWith("PORTAL")) return "map";
  if (m.lock || id==="item-box") return "chest";
  return "door";
}

function targetPos(x,height) {
  const h=Number.isFinite(height) ? height : (groundAtX?.(x)??0);
  return {x:innerWidth/2+(x-state.camX)*zoom,
    y:innerHeight/2+(state.camY-h-202)*zoom};
}

// Convert the current room's interactable entities to screen targets. The
// keyboard `available` list already decides what is in range, so taps never
// reach a distant NPC. Chests and drops are added from the loot room.
function availableTargets() {
  if (!campaign || library || !room || flight || uiOverlayOpen()) return [];
  const list=[];
  const push=(kind,label,icon,x,height,run,priority)=>{
    const p=targetPos(x,height);
    if (!Number.isFinite(p.x)||!Number.isFinite(p.y)) return;
    if (p.x<-80||p.x>innerWidth+80||p.y<-80||p.y>innerHeight+80) return;
    list.push({id:kind+"#"+list.length,label,icon:CONTEXT_ICON[kind]??icon,x:p.x,y:p.y,
      r:Math.max(44,Math.min(92,innerWidth*.055)),kind,priority,run});
  };
  for (const [i,m] of available.entries()) {
    if (typeof m.run!=="function") continue;
    const kind=markerKind(m);
    push(kind,m.label,CONTEXT_ICON[kind],m.x,m.height,()=>m.run(),100-i);
  }
  for (const o of lootRoom?.objects||[]) {
    if (o.opened || o.spec?.locked) continue;
    if (Math.abs(o.x-state.x)>140 || Math.abs((o.y??0)-state.y)>110) continue;
    push("chest",o.spec?.kind==="chest"?"寶箱":"調查",CONTEXT_ICON.chest,o.x,o.y,
      ()=>lootRoom.open(o,o.x>state.x?1:-1),40);
  }
  for (const d of lootRoom?.drops||[]) {
    if (!d.drop?.count || d.age<36) continue;
    if (Math.abs(d.x-state.x)>100 || Math.abs((d.y??0)-state.y)>100) continue;
    push("pickup","拾取",CONTEXT_ICON.pickup,d.x,d.y,()=>lootRoom.step(state,true),30);
  }
  return list;
}

let lastWorldTap={x:-9999,y:-9999,at:0};
function worldTap(x,y) {
  if (!campaign || library || !window.__ready || uiOverlayOpen()) return false;
  const now=performance.now();
  // The floating stick and the world canvas can both report one finger tap
  // (the pad listens at document level). Keep the first hit only.
  if (now-lastWorldTap.at<420 && Math.hypot(x-lastWorldTap.x,y-lastWorldTap.y)<6) return false;
  const hit=hitTestWorldTargets(x,y,availableTargets(),{w:innerWidth,h:innerHeight});
  if (!hit) return false;
  lastWorldTap={x,y,at:now};
  touchUI.ripple(x,y,hit.kind);
  playSfx("select");
  hit.run?.();
  return true;
}

// ---- v1.7 contextual HUD model -------------------------------------------
// Combat is a live-state fact, not a room-name table: an authored battle lock
// or any living foe shows the combat arc; villages/hubs/rest rooms and
// cleared platforming rooms unload 挡/闪/技 (docs/135 rev 1.7).
const CONTEXT_PLANT_REACH = 260; // world px, same order as the capsule reach
function combatLive() {
  if (flight) return false;
  if (battleLocked(waveState)) return true;
  if (waveState?.groups?.length && !waveState.done) return true;
  return enemies.some(e => e && e.hp > 0 && e.state !== "DEAD");
}
function gardenReach() {
  if (!garden) return null;
  const plant = garden.target(state.x);
  if (!plant || plant.done) return null;
  return Math.abs(plant.x - state.x) <= CONTEXT_PLANT_REACH ? plant : null;
}
function healCandidate() {
  if (!inventory) return null;
  let potion = null;
  for (const key of Object.keys(inventory.carried || {})) {
    if (!(inventory.carried[key] > 0)) continue;
    const item = inventory.item(key);
    if (!item?.effect?.hp || item.effect.potion) continue;
    const hp = Math.floor(item.effect.hp * multiplier("CURE"));
    const iconSrc = item.icon ? "../../data/web/" + item.icon + V : null;
    if (edible(item)) return { slot: key, name: item.name, hp, kind: item.kind, iconSrc };
    if (item.kind === "potion" && !potion) potion = { slot: key, name: item.name, hp, kind: item.kind, iconSrc };
  }
  return potion;
}
function healPill(open) {
  if (open || flight || !campaign || !inventory) return null;
  if (paused || story || viewingDrama || choicePanel || state.ko) return null;
  if (!combatLive()) return null;
  // 35% is the emergency threshold copied from SKILL §1.3; the pill must
  // vanish the moment HP is restored or the fight ends.
  if (state.hp * 100 >= MAX_HP * 35) return null;
  const food = healCandidate();
  if (!food) return null;
  return {
    label: food.name + " +" + food.hp + "HP",
    icon: CONTEXT_ICON.heal,
    iconSrc: food.iconSrc,
    run() {
      const now = healCandidate();
      const item = now && inventory.item(now.slot);
      if (!item) return;
      const result = useItems([item]);
      if (typeof result === "string") announce(result);
    },
  };
}
function skillSlotModel() {
  if (!powers?.current) return null;
  const row = powers.cost(powers.current);
  if (!row) return null;
  const name = powers.skills.get(powers.current)?.name ?? "";
  // Two short rows fit inside a 44–52px ball: "PP12" / "30%".
  const cost = row.usesPP ? "PP" + row.pp
    : Math.trunc(row.powRaw / (powers.g.powMax || 1) * 100) + "%";
  const ready = row.usesPP ? powers.pp >= row.pp : Math.trunc(powers.pow) >= row.powRaw;
  return { name: (name || "技").slice(0, 2), cost, ready };
}

// Called from render(). Cached signatures keep DOM writes out of the frame
// loop while camera motion still updates hit-test coordinates.
let contextSignature="";
let lastOverlay=null,lastCombatSignature="";
function syncTouchUI() {
  const open=uiOverlayOpen();
  // The diegetic HUD taps live inside #hud, but a confirmation prompt has no
  // render() tick, so their visibility is also settled here every frame.
  placeHudEntries();
  // These APIs rebuild geometry / capsules; only call them on a real change.
  if (open!==lastOverlay) {
    lastOverlay=open;
    touchPad?.setOverlaySuspended(open);
    touchUI.setOverlaySuspended(open);
    // The minimap hot corner must not open a map behind a dialog.
    const mini=document.getElementById("minimapButton");
    if (mini) {
      if (open) { mini.hidden=true; mini.style.pointerEvents="none"; }
      else if (mini.style.pointerEvents==="none") mini.style.pointerEvents="";
    }
  }
  const combatOn=!open && combatLive();
  const canEmit=!open && (powers?.phozons??0)>0 && !!gardenReach();
  const combat={
    // One merged phozon slot; emit wins over absorb when both apply.
    canAbsorb: !open && !!lights?.lights.length,
    canEmit,
    canRage: !open && !!rage && (rage.full || rage.active),
    combat: combatOn,
    skill: combatOn ? skillSlotModel() : null,
  };
  const heal=healPill(open);
  const combatSignature=[combat.canAbsorb,combat.canEmit,combat.canRage,combat.combat,
    combat.skill?combat.skill.name+"|"+combat.skill.cost+"|"+combat.skill.ready:"",
    heal?heal.label:"",Math.round(state.hp)].join("|");
  if (combatSignature!==lastCombatSignature) {
    lastCombatSignature=combatSignature;
    touchPad?.setContextualCombat(combat);
    touchUI.setHeal(heal);
  }
  const touchMode=matchMedia("(any-pointer:coarse)").matches || navigator.maxTouchPoints>0;
  const targets=(open || !campaign || flight || !touchMode) ? [] : availableTargets();
  // On a finger UI the floating capsules replace the centred static prompt;
  // showing both mirrored the same door in v1.6 acceptance screenshot 05.
  const actions=$("actions");
  if (actions) {
    if (open || flight || waveState?.showResult || (touchMode && targets.length > 0)) actions.hidden=true;
    else if (available.length) actions.hidden=false;
  }
  if (open || !campaign || flight) {
    if (contextSignature) { contextSignature=""; touchUI.setTargets([]); }
    return;
  }
  const signature=targets.map(t=>t.id+":"+Math.round(t.x)+":"+Math.round(t.y)).join("|");
  if (signature!==contextSignature) { contextSignature=signature; touchUI.setTargets(targets); }
}
// Read-only diagnostics for the v1.6 native-UX acceptance.
window.__uxDebug=()=>({open:uiOverlayOpen(),choice:!!choicePanel,paused,story:!!story,
  drama:viewingDrama,pad:touchPad?.suspended??null,frames:window.__dbg.frames,available:available.length});

function refreshAdvice() {
  const next=plan.advice=routeAdvice(chapterRoute,charId,routeStep,locks,inventory);
  let changed=false;
  for (const m of markers) {
    if (!Number.isInteger(m.target) || m.finish) continue;
    const on=m.target===next.target;
    const locked=!!(m.gate && !inventory.gates[m.gate.flag]);
    const label=m.prefix+(locked?inventory.item(m.gate.id).name+" ×"+m.gate.count:
      on?"前往章末"+(next.remaining>1?" · "+next.remaining:""):
      m.id===arrival?"原路返回":"岔路 "+m.id.replace("PORTAL",""));
    if (m.label===label && m.preferred===on && m.lock===locked) continue;
    changed=true;
    Object.assign(m,{preferred:on,lock:locked,label});
    m.el.classList.toggle("main",on);
    m.el.textContent=label;
  }
  if (changed) {
    nextScene=chapterRoute.scenes[next.target]?.id || null;
    paintActions();
  }
}
function chooseGateItem(gate) {
  const {messages}=locks;
  const ids=locks.routes[charId][plan.index+1].keys;
  if (!inventory.keys && !ids.some(id=>inventory.carried[id])) {
    playSfx("cancel");
    announce(messages[747]||gateMessage(gate,inventory,messages));return;
  }
  clearInput();
  playSfx("menu");
  choicePanel=itemRing(inventory,V,item=>{
    if (item.id!==gate.id) return messages[748];
    if (inventory.carried[item.id]<gate.count) return messages[749].replace("%s",item.name);
    if (!inventory.openGate(gate,item.id,saveTrade)) return "存檔失敗，鑰匙已保留。";
    playSfx("open");
    return true;
  },()=>{
    choicePanel=null;
    clearInput();last=performance.now();acc=0;
    updateActions();render();
  },{gate,ids});
}

function enterDoor(door) {
  if (choicePanel || dining || portrait || viewingDrama || paused || state.switching || state.ko || story || exitsLocked()) return;
  if (transit) return;
  if (door.gate && !inventory.gates[door.gate.flag]) return chooseGateItem(door.gate);
  const native=portalScenes?.[room.id.toLowerCase()]?.[door.portalId||door.id];
  if (door.flags===2 || door.flags===3 || native?.warp) playCue("ON_MEMORY_0858");
  if (door.height!=null && Math.abs(door.height-state.y)>100) {
    const dy = door.height-state.y;
    transit={door,fromX:state.x,fromY:state.y,elapsed:0,duration:Math.min(3,0.3+Math.abs(dy)/840)};
    clearInput();
    enterState("JUMP");
    state.vy=0;
    hud.objective.textContent=dy>0 ? "正在前往上层" : "正在前往下层";
    $("actions").hidden=true;
    world.shadow.visible=false;
    return;
  }
  through(door);
}

function progressChapter(){return revisit?.selected||plan.index+1;}
function chapterHome(chapter) {
  const id=chapterRoute.chapters[chapter-1].chapter;
  return chapterRoute.scenes.findIndex(s=>s.chapter===id && s.home);
}
function toHome(chapter,first=false,journey={}) {
  const n=chapterHome(chapter),home=chapterRoute.scenes[n];
  const worldDoor=!first && home.portals.find(p=>p.flags===1);
  return switchRoom(n,worldDoor?.id||village.world.spawn[charId][n],null,first?{chapterChange:chapter}:journey);
}
async function beginField(chapter,journey) {
  const {first,spawn}=village.world;
  const regular=chapterRoute.chapters[chapter-1].start;
  const start=first[charId][chapter]??regular;
  if (qs.get("cinema")==="1") {
    await chapterOut();
    await watchDrama(null,chapter,"start");
  }
  // Keep the HomePoint checkpoint intact until the next scene actually loads.
  return switchRoom(start,spawn[charId][start],null,{...journey,chapterChange:0});
}
function resetField() {
  // Reset transient battles. Persistent reward flags, the map, chests,
  // dropped purchases and planted crops survive a visit to the atlas.
  for (const n of won) if (chapterRoute.scenes[n]?.chapter===room.chapter) won.delete(n);
}
function resumeStory(journey) {
  const record=revisit;
  return switchRoom(record.node,record.arrival,null,{...journey,revisit:undefined,away:record.away});
}

async function travel(door) {
  if (choicePanel || state.switching || !village) return;
  if (sideTrip?.gate) return switchRoom(routeStep,sideTrip.gate,null,{departure:door});
  clearInput();
  const chapter=progressChapter(),route=chapterRoute;
  const reset=(restoreMusic=true)=>{
    choicePanel=null;
    clearInput();last=performance.now();acc=0;
    if (restoreMusic) setMusicScene({...room,battle:false});
    render();
  };
  const answer=id=>new Promise(resolve=>{
    choicePanel=askTravel(village.messages[id],ok=>{reset();resolve(ok);});
  });
  const trip=(gate,journey)=>switchRoom(routeStep,arrival,{node:village.start,arrival:village.entrance,gate},journey);
  if (door.direct) {
    const gate=village.gates[charId].find(g=>g.node===routeStep && g.portal===door.id);
    if (!gate || !gate.home && !await answer(133)) return;
    return trip(door.id,{reset:!gate.home,departure:door});
  }
  if (!sideTrip && !door.finish && !await answer(130)) return;
  const anchor=revisit||{node:routeStep,arrival,away,chapter:room.chapter};
  const highest=parseInt(anchor.chapter);
  const origin=selected=>route.chapters[selected-1].start;
  choicePanel={key(){}};
  try {
    choicePanel=await openWorldMap(renderer,V,village,charId,chapter,highest,(target,selected)=>{
      reset(target==="back");
      if (target==="back") return;
      const journey={reset:!sideTrip && plan.remaining!=null};
      const home=route.scenes.findIndex(s=>s.chapter===route.chapters[selected-1].chapter && s.home);
      const replay=destination=>destination===highest?undefined:{...anchor,selected};
      if (target==="home" || target==="town" && village.homes[charId].includes(home)) {
        journey.revisit=replay(selected);
        journey.away=selected===highest && guide(route,anchor.node).remaining!=null?
          {node:anchor.node,arrival:anchor.arrival}:selected===highest?anchor.away:undefined;
        return toHome(selected,false,journey);
      }
      if (target==="town") {
        journey.revisit=replay(selected);
        if (selected===plan.index+1) return trip(undefined,journey);
        const base=opening===selected?home:origin(selected);
        return switchRoom(base,village.world.spawn[charId][base],{node:village.start,arrival:village.entrance},journey);
      }
      const destination=village.world.chapters[charId].findIndex((row,i)=>i>0 && i<=selected && row[target.round-1]===2);
      if (destination<1) return;
      if (destination===highest) {
        if (opening===destination) return beginField(destination,journey);
        if (revisit) return resumeStory(journey);
        if (plan.advice?.blocked) return switchRoom(origin(destination),village.world.spawn[charId][origin(destination)],null,journey);
        if (plan.remaining!=null) return switchRoom(routeStep,arrival,null,journey);
        const back=route.scenes[away?.node]?.chapter===room.chapter?away:null;
        return switchRoom(back?.node??plan.chapter.start,back?.arrival,null,journey);
      }
      return switchRoom(origin(destination),undefined,null,{...journey,revisit:replay(destination)});
    });
    setMusicScene({worldMap:true});
  } catch(e) {reset();console.warn("world map",e);announce("地圖讀取失敗，請重試");}
}

async function through(door) {
  if (door.world || door.direct || revisit && door.finish) return travel(door);
  if (door.town) return switchRoom(routeStep,arrival,{...sideTrip,node:door.target,arrival:door.targetPortal},{departure:door});
  if (ragnarok && door.finish) {
    if (viewingDrama || !won.has(0)) return;
    await chapterOut();
    await watchDrama(null,0,"finale",finaleQueue(flow,choices,"after"));
    if (!finishBattle(choices)) {await wipe(null,false);message="終焉進度無法記錄";return;}
    if (choices.length<5) {
      return turnPage("?menu=0&boot=0&attic=5&select=1");
    }
    await watchDrama(null,0,"finale",finaleQueue(flow,choices,"ending"));
    const success=choices.every((hero,n)=>hero===flow.finale.prophecy[n]);
    storeFinale({won:[]});
    return turnPage("?menu=0&boot=0&attic="+(success?"6":"5"));
  }
  if (tutorial && door.finish) {
    if (choicePanel || viewingDrama || !canLeave()) return;
    if (routeName==="gwen") await askDifficulty();
    await chapterOut();
    if (qs.get("cinema")==="1") {
      await watchDrama(null,1,"afterTutorial");
      if (!reading) await watchDrama(null,1,"start");
    }
    return turnPage(new URLSearchParams({...cardParams,campaign:routeName,chapter:1,cinema:"1",graduate:"1",...(reading?{reading:"1"}:{})}));
  }
  if (door.finish && qs.get("cinema")==="1") {
    await chapterOut();
    await watchDrama(null,plan.index+1,reading?"outro":"end");
  }
  if (reading && door.finish && door.target!=null) return toHome(plan.index+2,true);
  if (door.finish && door.target == null) {
    complete = true;
    storeRoom();
    if (reading && saved) {
      return turnPage("?menu=0&boot=0&attic="+(Object.keys(heroes).indexOf(charId)+1));
    }
    showPause(true);
    if (covered) await wipe(null,false);
  } else return switchRoom(door.target,door.targetPortal,null,door.finish?{}:{departure:door});
}

function syncFrame() {
  anim.setFlip(state.facing);
  anim.update(0);
  anim.group.position.set(state.x, heroY(),0);
  if (library) positionPreview();
  camera.position.set(state.camX,state.camY,0);
  sceneObj?.update(state.camX,0,state.camY,state.viewW,state);
  world.update(state.camX,state.x);
  projectShadows();
  render();
}

// A foreign box is visible only once all five character books have opened
// the sixth. Check the raw save again before writing a shared transfer.
function shopBoxes() {
  const own={id:charId,name:heroes[charId]};
  const list=[own];
  const ids=Object.keys(heroes);
  const cleared=seenScenes();
  if (!ids.every(id=>readSave(id,graph.chars[id])?.complete ||
    cleared.has(flow.books[id].chapters.at(-1).end.at(-1)))) return list;
  for (const id of ids) {
    if (id===charId) continue;
    const key="odin.room.1."+id;
    const {raw,save:prior,status}=inspectSave(id,graph.chars[id]);
    if (status!=="ok") continue; // foreign slots may only be repaired by their own book
    if (prior?.inventory) list.push({id,name:heroes[id],key,raw,contents:{...prior.inventory.box}});
  }
  return list;
}
function saveTrade() {storeRoom();return saved;}
function persistTransfer(entry,next) {
  if (!next) return saveTrade();
  try {
    if (localStorage.getItem(entry.key)!==entry.raw) return false;
    const data=JSON.parse(entry.raw);
    data.inventory.box=next;
    const raw=JSON.stringify(data);
    localStorage.setItem(entry.key,raw);
    if (saveTrade()) {
      entry.raw=raw;
      return true;
    }
    localStorage.setItem(entry.key,entry.raw);
  } catch {return false;}
  return false;
}

// Vendor parameters in the class table at 0x818e4628, see docs/87.
const vendorRange=v=>v.classId===35?130:v.classId===36?165:150;
const interactDistance=v=>v?40+vendorRange(v):115;
// Preserve the OEB level when a walkable platform and the road overlap.
function storeFloor(spec,x) {
  return spec ? terrainNow.support(x,-spec.y) : groundAtX(x);
}
let itemBox;
async function placeItemBox(spec) {
  const x=clampPlayerX(spec.x),y=storeFloor(spec,x);
  const object=await lootRoom.spawn(spec.dir,spec.idle,x,y,-490);
  itemBox={...object,spec};
  marker({id:"item-box",x,height:y,event:true},"道具箱",()=>startShop(null,null));
}

function stopRetreat() {
  if (anim.animName==="WALK_BACK") {anim.onEnd=null;anim.play("IDLE");}
}

// 0x811a5f52 chooses the destination, 0x81335424 limits the walking
// speed by this hero's authored WALK_BACK duration. The merchant stays put.
function startRetreat(store,actor) {
  const x=actor.group.position.x,y=actor.group.position.y-2;
  const direction=-state.facing;
  const support=u=>terrainNow.support(u,y+100);
  const target=clampPlayerX(x+direction*.9*(60+.8*vendorRange(store)));
  const distance=Math.abs(target-state.x);
  enterState("IDLE");
  const motion=anim.anims.WALK_BACK;
  const walk=distance>=30 && Math.abs(support(target)-y)<100;
  const until=Math.min(motion.endFrame??motion.frames,charId==="velvet"?37:Infinity);
  if (walk) {
    anim.onEnd=()=>anim.play("IDLE");
    anim.play("WALK_BACK",{loop:false,restart:true});
  }
  let speed=.3,time=0;
  return {direction,stand:walk?target:state.x,support,move(n) {
    if (!walk || time>=motion.frames || anim.animName!=="WALK_BACK") return;
    while (n>0 && time<motion.frames) {
      const step=Math.min(n,1-time%1);
      if (Number.isInteger(time)) speed=time<until ? Math.min(speed+.8,distance/motion.frames) : Math.max(0,speed-3);
      const u=state.x+Math.sign(target-state.x)*Math.min(Math.abs(target-state.x),step*speed);
      const height=support(u);
      if (Math.abs(height-y)>=100) {stopRetreat();return;}
      state.x=u;state.y=height;
      time+=step;n-=step;
    }
    anim.group.position.set(state.x,heroY(),0);
  }};
}
function vendorDialogue(n) {
  story.retreat.move(n);
  story.partner.update(n);
  anim.update(n);
  projectShadows();
}
function startShop(store,actor,retreat) {
  const crate=itemBox;
  if (choicePanel || !inventory || !lootRoom || !state.grounded || story || state.switching ||
      state.ko || paused || portrait || transit || battleLocked(waveState)) return;
  const x=store?clampPlayerX(store.x):crate.x;
  const y=storeFloor(store||crate.spec,x);
  if (Math.abs(x-state.x)>=interactDistance(store) || Math.abs(y-state.y)>100) return;
  clearInput();
  const epoch=roomEpoch;
  const hold=choicePanel={key(code){
    if (["Escape","KeyK"].includes(code)) {stopRetreat();choicePanel=null;}
  }};
  loadShopUI(V).then(assets=>{
    if (epoch!==roomEpoch || choicePanel!==hold) return;
    let boxes;
    try {boxes=shopBoxes();} catch {boxes=[{id:charId,name:heroes[charId]}];}
    const {direction,stand,support}=retreat??{direction:Math.sign(state.x-x)||-state.facing,stand:state.x};
    const anchor=actor?.group.userData.payment;
    const scale=actor?.group.scale.y??1;
    enterState("IDLE");state.facing=-direction;anim.setFlip(-direction);
    const fromX=state.camX,fromY=state.camY;
    const focus=(x+stand)/2;
    const drops=new Map();
    let time=0;
    const ctx={
      hero:charId,bag:inventory,store,actor,crate,boxes,hasBox:!!crate,oeb:room.oeb,
      discount:skill("CHAR"),save:saveTrade,
      persistBox:(index,next)=>persistTransfer(boxes[index],next),
      ground:()=>lootRoom.drops.filter(d=>d.drop.count).length,
      landing(_,speed) {
        const start=clampPlayerX(x+direction*Math.abs(anchor[0])*scale);
        const first=actor.group.position.y-anchor[1]*scale;
        const vx=direction*(speed+Math.random()*2);
        let dx=start,dy=first,vy=inventory.source.prices.drop.y+Math.random()*2;
        const path=[];
        let contact;
        // Resolve and persist the landing before charging. The transient
        // animation follows the same path, including the first bounce.
        for (let f=1;f<=120;f++) {
          const next=clampPlayerX(dx+(contact?0:vx));
          if (Math.abs(support(next)-y)<100) dx=next;
          const floor=support(dx)+20;
          dy+=vy;vy-=.7;
          if (dy<=floor && vy<0) {
            dy=floor;
            contact??=f;
            vy*=-.5;
          }
          path.push([dx,dy]);
          if (dy===floor && vy<=1) break;
        }
        const point=[dx,support(dx)];
        drops.set(point,{path,contact});
        return point;
      },
      deliver(rows) {
        for (const d of rows) lootRoom.placeDrop(d,...d.where,0,drops.get(d.where));
        drops.clear();
      },
      animate(n) {
        time+=n;
        const k=Math.min(1,time/18);
        retreat?.move(n);
        state.camX=clampCamX(fromX+(focus+(store?160:0)-fromX)*k);
        state.camY=clampCamY(fromY+(state.y+115-fromY)*k);
        camera.position.set(state.camX,state.camY,0);
        sceneObj.update(state.camX,n/60,state.camY,state.viewW,state);
        actor?.update(n);
        crate?.actor.update(n);
        anim.update(n);
        projectShadows();
        render();
      },
      finish(purchased) {
        stopRetreat();
        if (actor) {
          actor.group.position.copy(actor.group.userData.origin);
          vendorPose(actor,purchased ? "PAYMENT_A_IDLE_C|PAYMENT_A_IDLE_E|PAYMENT_IDLE_A|PAYMENT_IDLE_D|PAYMENT_IDLE"
            : "SHOW_A_IDLE_C|SHOW_A_IDLE_E|SHOW_A_IDLE_A|SHOW_IDLE_D|SHOW_IDLE|RETURN","IDLE");
        }
        if (crate && crate.actor.animName!==crate.spec.idle)
          vendorPose(crate.actor,crate.spec.close,crate.spec.idle);
        choicePanel=null;
        last=performance.now();acc=0;clearInput();
        // Let the regular follow camera ease back from the shop position.
        camera.position.set(state.camX,state.camY,0);
        sceneObj.update(state.camX,0,state.camY,state.viewW,state);
        projectShadows();updateActions();render();
      }
    };
    choicePanel=new Shop(ctx,assets);
  }).catch(e=>{
    if (choicePanel!==hold) return;
    stopRetreat();
    console.warn("shop",e.message);
    choicePanel=null;announce("商店載入失敗，請再試一次。");
  });
}

async function enterRestaurant(service) {
  const source=inventory.source;
  [source.dishes,source.villageArt]=await Promise.all([
    source.dishes||fetchJSON("../../data/web/village/dishes.json"+V),
    source.villageArt||fetchJSON("../../data/web/village/art.json"+V)
  ]);
  if (source.dishes.schema!=="odin-sphere-port/village-dishes@1" ||
      source.villageArt.schema!=="odin-sphere-port/village-art@1") throw Error("餐廳資料錯誤");
  kitchen=new DiningRoom(scene,inventory,charId,loadChar,{
    support:terrainNow.support,audio:actionAudio,boost:()=>skill("GOUR"),
    start(){
      dining=true;
      fastMeal=false;
      document.body.classList.add("dining");
      $("eatFast").hidden=false;
      setViewport(0);
      frameRestaurant(0);
    },
    walk(dx,seated) {
      anim.group.visible=!seated;
      if (seated) return;
      state.facing=dx<0?-1:1;
      anim.play("WALK");
      anim.setFlip(state.facing);
      anim.group.position.set(state.x,heroY(),0);
      actionAudio?.contact(state.x,state.y,true);
      anim.update(1);
    },
    panel(value) {
      choicePanel=value;
      if (value) value.frame=delta=>{
        for (const actor of kitchen.actors) if (actor.group.visible) actor.update(delta);
        sceneObj.update(state.camX,delta/60,state.camY,state.viewW,state);
        projectShadows();
        render();
      };
      $("eatFast").hidden=!!value;
      clearInput();last=performance.now();acc=0;
    },
    commit(meal) {
      const {hp,energized}=state,pow=powers.pow,oldMax=MAX_HP;
      if (!meal.takeout) {
        refreshHealth(meal.heal);
        powers.add(growth.gauges.powEat);
        state.energized=skill("ENER");
      }
      if (saveTrade()) return true;
      Object.assign(state,{hp,energized});powers.pow=pow;MAX_HP=oldMax;
      setHud();
      return false;
    },
    async exit() {
      const previous=kitchen;
      await through(plan.doors[0]);
      if (previous===kitchen) location.reload();
    }
  },service,progressChapter());
  await kitchen.enter(V,sceneObj,state);
}

async function placeKitchen(unit) {
  const lesson=interlude?.stage==="MAURY_COOKING";
  const font=await (fontPromise ||= loadFont(V).catch(e=>{fontPromise=null;throw e;}));
  kitchen=new Kitchen(scene,inventory,charId,unit,terrainNow.support(unit.x,-unit.y),lesson && interlude,loadChar,{
    audio:actionAudio,save:storeRoom,support:terrainNow.support,
    canTalk:()=>!state.switching && !paused && !story && !choicePanel && !techniques.name && !dining &&
      !state.ko && !state.name.startsWith("ATTACK") && kitchen.near(state) &&
      (!lesson || !courses.has(interlude.tutorialIndex) && !!inventory.carried[212] && !!inventory.archive[130]),
    speak(entries,after){
      clearInput();
      enterState("IDLE");
      state.facing=state.x>kitchen.x?-1:1;
      restaurantView={x:state.camX,y:state.camY,offset:state.facing>0?90:-70,elapsed:0,amount:0};
      setViewport(0);
      anim.setFlip(state.facing);
      story={entries,font,index:0,after};
      narrate(entries[0].voice);
      drawStory();
    },
    panel(value){
      choicePanel=value;
      clearInput();last=performance.now();acc=0;
    },
    start(){
      dining=true;
      fastMeal=false;
      document.body.classList.add("dining");
      $("eatFast").hidden=false;
    },
    walk(dx,seated) {
      if (seated) {anim.group.visible=false;return;}
      state.facing=dx<0?-1:1;
      anim.play("WALK");
      anim.setFlip(state.facing);
      anim.group.position.set(state.x,heroY(),0);
      anim.update(1);
    },
    finish(id) {
      if (lesson) inventory.extra=0;
      const meal=finishMeal(inventory,id,skill("GOUR"));
      frameRestaurant(0,true);
      dining=fastMeal=false;
      document.body.classList.remove("dining");
      $("eatFast").hidden=true;
      clearInput();
      state.y=terrainNow.support(state.x,state.y+12);
      anim.group.position.set(state.x,heroY(),0);
      anim.group.visible=true;
      anim.setFlip(state.facing=1);
      anim.play("IDLE");
      if (!meal) return;
      if (meal.takeout) announce(meal.name,inventory.item(kitchen.recipe.item).icon);
      else {
        refreshHealth(meal.heal);
        powers.add(growth.gauges.powEat);
        state.energized=skill("ENER");
        announce(meal.name+(prefs.exp?"　EXP +"+meal.xp:"")+"　HP MAX +"+meal.maxHp+(meal.unlock?"　"+meal.unlock:""));
        if (lesson && id===693) {courses.add(interlude.tutorialIndex);courseTimer=0;}
      }
      narrate(kitchen.data.dialogue[meal.unlock?1039:1043].voice);
      storeRoom();
    }
  });
  await kitchen.enter(V);
  if (lesson && checkpoint?.inLesson===interlude.tutorialIndex && checkpoint.chefHere) kitchen.summon(true);
}
$("eatFast").onpointerdown=e=>{e.target.setPointerCapture(e.pointerId);fastMeal=true;};
$("eatFast").onlostpointercapture=()=>{fastMeal=false;};

// The lesson task precedes the OEB battle. Its practice enemies do not belong
// to an OEB wave and cannot pay kill XP or settle the room on their own.
let lessonGate=false,lessonSave={},rage,arrowClock=0;
function exitsLocked(){return lessonGate || battleLocked(waveState);}
function startLesson() {
  const first=charId==="gwen" && routeStep===3;
  const rules=first?flow.valkyrieLesson:flow.bookLessons[charId]?.[routeStep]?.rules||{};
  const wave=waveState;
  const loading=new Set();
  const hasDrop=id=>{
    const match=d=>d?.id===id && d.count>0;
    return lootRoom.drops.some(m=>match(m.drop)) || inventory.pending.some(match) ||
      !!inventory.chests[room.oeb]?.drops.some(match) ||
      garden.rows.some(p=>!p.done && match(p.drop));
  };
  const has=id=>loading.has(id) || enemies.some(e=>e.lessonClass===id && e.hp>0);
  const spawn=(id,variant,side=0,height=0)=>{
    if (!wave?.drill || has(id)) return;
    const key=id+":"+variant;
    // The original variants use their own HP tables with the base family rig.
    const kind=bossBook.additional[key]||bossBook.additional[id+":0"];
    const stats=enemyStats(growth,key,levels.rooms[room.oeb]?.level||1,"NORMAL");
    if (!kind || !stats) throw Error("教學角色資料缺失 "+key);
    const distance=rules.distance??rules.spawnDistance;
    if (!side) side=Math.random()<.5?-1:1;
    if (Math.abs(clampPlayerX(state.x+distance*side)-state.x)<distance/2) side=-side;
    const x=clampPlayerX(state.x+distance*side);
    const target=clampPlayerX(state.x+(rules.target??rules.approachDistance)*side);
    loading.add(id);
    spawnEnemy(kind,x,groundAtX(x)+height).then(e=>{
      if (!e) return;
      if (wave!==waveState || !wave.drill) {
        e.anim.dispose();
        const i=enemies.indexOf(e);
        if (i>=0) enemies.splice(i,1);
        if (enemy===e) enemy=enemies[0];
        return;
      }
      Object.assign(e,{lessonClass:id,lessonTarget:target,waveIndex:-1,stats,hp:stats.maxHp,maxHp:stats.maxHp});
    }).catch(error=>{
      console.warn("教學角色讀取失敗",error);
      if (wave===waveState) wave.failed=true;
    }).finally(()=>loading.delete(id));
  };
  const battle=()=>{
    if (!wave?.drill) return;
    for (let i=enemies.length-1;i>=0;i--) {
      const e=enemies[i];
      if (!e.lessonClass) continue;
      e.anim.dispose();enemies.splice(i,1);
      if (enemy===e) enemy=enemies[0];
    }
    wave.drill=false;
    startWave(wave.groups.findIndex(group=>group?.length));
    setMusicScene({...room,battle:true});
  };
  const api={
    state,room,inventory,powers,garden,rage,rules,spawn,has,battle,hasDrop,
    clip:()=>state.name==="GUARD" ? "GUARD" : anim.animName||"",won:()=>won.has(routeStep),
    locked:()=>lessonGate,pending:()=>loading.size,
    resetArrow:()=>{arrowClock=0;},
    charged:()=>charId==="mercedes" && arrowClock>=physics.NORMALSHOT_CHARGE_TIME,
    seed:()=>!!(lessonSave.seed || inventory.carried[1]),
    ate:()=>lessonSave.ate===true,lights:()=>lights.lights.length,
    restoreSeed(){
      if (inventory.carried[1] || inventory.carried[8] || hasDrop(1) || hasDrop(8) ||
          garden.rows.some(p=>p.seed===1 && !p.done && !p.drop)) return;
      if (inventory.pickup({id:1,count:1})) {lessonSave.seed=true;storeRoom();}
    },
    restoreLights(n){
      const missing=Math.max(0,rules.phozons-powers.phozons-lights.lights.length);
      if (missing>0) lights.scatter(state.x,heroY()+90,Math.min(n,missing),null);
    },
    unlock(){lessonGate=false;lessonSave.complete=true;storeRoom();}
  };
  lessonGate=first && !lessonSave.complete;
  if (!first || !lessonSave.complete) teaching=teach($("lesson"),flow,charId,routeStep,V,api);
}



async function prepareRoom() {
  const route = routes.chars[routeName];
  const base=route.scenes[routeStep];
  const current = interlude||townScene(village,charId,base,sideTrip,routeStep)||base;
  const matches = graph?.chars[routeName]?.scenes.filter(
    s=>s.chapter===current.chapter && s.id.toLowerCase()===current.id.toLowerCase()) || [];
  room = campaign ? current : matches.length===1 ? matches[0] : current;
  roomSpawns = [];
  state.facing = 1;
  if (campaign) {
    let profile=sceneObj.motion;
    if (charId==="mercedes" && room.typeRaw===3 && room.portals.some(d=>d.id==="PORTAL_CLEAR")) {
      flightBook??=await readFlight("flight-stages.json");
      const special=flightBook.stages[routeStep];
      const group=special?.groups.find(g=>g.name==="ST_CLEAR0");
      if (group && special.oeb===room.oeb) {
        showFlightGroups(sceneObj,special,false);
        // Normal exploration and the reward platform use the local clear
        // group. Long looping stretches belong only to the flight simulation.
        const local=rows=>rows.slice(group.floorFrom,group.floorTo);
        profile={floors:local(profile.floors),floorTypes:local(profile.floorTypes)};
        state.bounds={x1:0,x2:flightBook.clear.right};
      }
    }
    const entries=!room.village && !interlude && !explore && profile===sceneObj.motion ?
      (tutorial ? arrivalTable.tutorials : arrivalTable?.entries)?.[charId][routeStep] : null;
    const t = terrain(profile,state.bounds,room.portals,entries);
    terrainNow = t;
    // v1.6 dropped the dedicated pickup key; the open pad has no #drop.
    { const key=$("drop"); if (key) key.hidden=false; }
    groundAtX = t.ground;
    state.bounds = t.bounds;
    plan = guide(route,routeStep);
    if (interlude) plan.doors=[];
    else if (room.village) plan.doors=townDoors(room,village);
    else if (village) {
      for (const p of room.portals) {
        if (p.target!=null) continue;
        if (p.flags===1) plan.doors.push({...p,world:true});
        if (p.flags===2) plan.doors.push({...p,direct:true});
      }
      if (plan.remaining==null) {
        const world=plan.doors.find(d=>d.world) || plan.doors.find(d=>
          route.scenes[d.target]?.portals.some(p=>p.flags===1));
        if (world) world.preferred=true;
      }
    }
    if (locks && !explore && !room.village && !interlude && plan.remaining>0) {
      const oneWay=locks.appearOnly[charId][routeStep];
      const advice=plan.advice=routeAdvice(route,charId,routeStep,locks,inventory);
      plan.doors=plan.doors.filter(d=>!oneWay?.includes(d.id));
      for (const d of plan.doors) if (Number.isInteger(d.target)) {
        d.gate=locks.doors[charId][routeStep]?.[d.id];
        d.preferred=d.target===advice.target;
      }
    }
    if (tutorial && entries) {
      // Tutorial.orb keeps the reverse edges for arrival coordinates. An
      // AppearOnly end does not create an interaction or a second placard.
      plan.doors=plan.doors.filter(d=>!entries[d.id]?.only);
      for (const d of plan.doors) {
        const key=d.finish ? room.portals.find(p=>p.flags===4)?.id : d.id;
        if (!entries[key]) continue;
        d.portalType=entries[key].type;
        if (d.finish) d.portalId=key;
      }
    }
    for (const door of plan.doors) {
      door.height=t.doorHeight(door);
      if (door.portalType===3 && entries?.[door.id] && Number.isInteger(door.target)) door.fall=entries[door.id];
      door.x=t.portalX(door);
      const target=Number.isInteger(door.target) && !door.finish && !door.town && route.scenes[door.target];
      const stats=target && levels.rooms[target.oeb];
      if (stats) door.destination={
        rest:target.levelRaw===3,mid:target.levelRaw===1,boss:target.levelRaw===2,
        battle:stats.loopStage && !won.has(door.target) && !explore,
        stars:target.typeRaw+1,level:stats.level
      };
    }
    let origin = (interlude && room.portals[0]) || room.portals.find(p=>p.id===(sideTrip?.arrival??arrival)) ||
      (tutorial && room.portals.find(p=>p.target===(routeStep===0?null:routeStep-1))) ||
      room.portals.find(p=>p.flags===1);
    // An unconnected debug start may point at the catch floor below the
    // stage. Prefer an actual threshold on a visible platform in that case.
    const stage=sceneObj.data.stage;
    if (!origin && stage && stage.floor_y-groundAtX(state.x)>stage.rect[3]) {
      origin=room.portals.find(p=>{
        const h=t.doorHeight(p);
        return h!=null && stage.floor_y-h<=stage.rect[3];
      });
    }
    // A solitary flags=4 portal is the EXIT. The script supplies no
    // entrance portal for these lessons. Choose the opposite supported
    // stretch of ground until the exact authored player spawn is known.
    if ((tutorial || ragnarok) && room.portals.length===1 && room.portals[0].flags===4) {
      const {x1,x2}=state.bounds,exit=t.portalX(room.portals[0]);
      state.x=exit>(x1+x2)/2?x1+155:x2-155;
      origin=null;
    }
    state.x = clampPlayerX(origin ? t.portalX(origin) : state.x);
    // Give a fresh chapter entrance room for a full pose. Preserve the
    // exact portal and floor for transfers and checkpoint restores.
    const startPortal=tutorial && !arrival && origin && entries?.[origin.id]?.type===1;
    if (!startPortal && !sideTrip && !arrival && !checkpoint && routeStep===plan.chapter.start && origin) {
      const margin=Math.min(155,(state.bounds.x2-state.bounds.x1)*.2);
      const inside=Math.max(state.bounds.x1+margin,Math.min(state.x,state.bounds.x2-margin));
      if (Math.abs(groundAtX(inside)-groundAtX(state.x))<55) state.x=inside;
    }
    const at = origin && t.doorHeight(origin);
    state.y = at==null ? groundAtX(state.x) : t.support(state.x,at+42);
    // Apply a real transfer only to its named port, not to a guessed
    // cold-start position. A type-4 arrival begins in free fall.
    const row=origin && (startPortal || origin.id===arrival) && entries?.[origin.id];
    if (row && row.type!==3) {
      const pose=entryPose(row,clampPlayerX);
      state.x=pose.x;
      state.y=pose.y;
      state.facing=pose.facing;
      state.grounded=!pose.airborne;
      state.launched=state.secondJump=false;
      state.vy=state.airSpeed=state.groundVX=state.airVX=0;
      if (pose.airborne) enterState("JUMP");
    }
    tracking=null;
    state.spawn = {x:state.x,y:state.y,airborne:!state.grounded,facing:state.facing};
    state.camX = clampCamX(state.x);
    state.camY = playerCameraY();
    state.objective = {text:""};
    state.exits = [];
    const next = plan.doors.find(d=>d.preferred);
    if (next?.finish && !Number.isFinite(next.x)) {
      next.x = state.x < (state.bounds.x1+state.bounds.x2)/2 ? state.bounds.x2 : state.bounds.x1;
    }
    nextScene = route.scenes[next?.target]?.id || null;
    if (!row && next && next.x < state.x) state.facing = -1;
    for (const door of plan.doors) {
      const label = door.finish && revisit ? "世界地圖" : door.world ? (sideTrip?.gate?"原路返回":"世界地圖") :
        door.direct ? "噗卡族的隱密地底城鎮" :
        door.town ? village.scenes[door.target].label :
        ragnarok ? "下一场" : tutorial ? (door.finish?"結束教學":door.preferred?"下一個舞台":"返回") :
        door.finish ? (nextScene ? "前往下一章":"完成旅程") :
        route.scenes[door.target]?.home ? "返回据点" :
        room.home && route.scenes[door.target]?.id==="Area36" ? "咖啡馆" :
        room.home && route.scenes[door.target]?.id==="Area37" ? "餐厅" :
        room.home && door.preferred ? "前往世界地圖" :
        room.home ? "据点支路 "+door.id.replace("PORTAL","") :
        door.preferred ? "前往章末" + (plan.remaining>1?" · "+plan.remaining:"") :
        door.id===arrival ? "原路返回" : "岔路 "+door.id.replace("PORTAL","");
      const high = door.height!=null && door.height-groundAtX(clampPlayerX(door.x))>100;
      door.prefix=high?"上层 · ":"";
      marker(door,door.prefix+label,()=>enterDoor(door));
    }
    if (plan.advice) refreshAdvice();
    if (!room.village && !won.has(routeStep) && !explore) {
      const end = clampPlayerX(next?.x ?? state.bounds.x2);
      // Dynamic ground units stand on the walkable bridge, not the
      // invisible catch plane under it (Volkenon Area58_13).
      const shaft=plan.doors.find(d=>d.fall);
      const surface=shaft ? x=>t.support(x,Infinity) : groundAtX;
      roomSpawns = encounter(room, state.x, end, surface,state.bounds,bossBook.byClass,bossBook.additional,levels.rooms[room.oeb]);
      if (room.exit && !roomSpawns.some(e=>e.kind.startsWith("boss_"))) {
        throw Error("缺少章末角色 · "+room.stage);
      }
    }
    if (!room.village) visited.add(routeStep);
    points=pointTable && !room.village && !interlude && plan.remaining!=null ?
      activePoints(pointTable.entries[charId],route,room.chapter,visited) : new Set();
    const entry=!room.village && !interlude && pointTable?.entries[charId][routeStep];
    if (entry) {
      const p=room.portals.find(q=>q.id===entry.id && q.flags===3);
      if (p && !points.has(routeStep)) {
        dormantLight={...p,anchorX:t.portalX(p),start:window.__dbg.steps,dormant:true};
      } else if (p) marker({...p,x:t.portalX(p),height:t.doorHeight(p)??-p.y,checkpoint:true},
        pointTable.messages[815].replace("@#(22)",""),()=>{
          if (paused || story || transit || state.switching || state.ko || battleLocked(waveState)) return;
          showPause(true,true);
          pointMenu?.key("KeyP");
        });
    }
  } else {
    nextScene = route.scenes[routeStep+1]?.id || null;
    state.objective = {text:"场景回放 "+(routeStep+1)+"/"+route.scenes.length+" · 向右至出口"};
    // Never combine OEB records from multiple chapters or ambiguous rooms.
    roomSpawns = (room.spawns || []).map(sp=>({...sp,y:groundAtX?.(sp.x)??0,space:"height"}));
  }
  teaching?.dispose();
  teaching=null;lessonGate=false;arrowClock=0;
  delete $("lesson").dataset.lesson;delete $("lesson").dataset.phase;
  $("lesson").hidden=true;
  $("lesson").classList.remove("story-lesson","lesson-intro","long-lesson","air-hint");
  delete $("lesson").dataset.message;
  if (interlude) {
    courseStage=null;courseTimer=0;
    updateCourse();
  }
  if (inventory && !ragnarok) {
    lootRoom=new LootRoom(inventory,loadChar,scene,storeRoom,announce,terrainNow.support);
    lootRoom.pickupCues=techniques.items?.pack.pickup;
    // The original class-7 box is beyond the end of the scrolling map.
    // Keep its contents available alongside the rank box on the local
    // platform, one box-width closer to PORTAL_CLEAR.
    const gate=charId==="mercedes" && flightBook?.stages[routeStep]?.oeb===room.oeb && room.portals.find(p=>p.id==="PORTAL_CLEAR");
    const localRoom=gate ? {...room,units:room.units.map(u=>u.classId===7?
      {...u,x:gate.x+flightBook.clear.chest[0]+160,y:gate.y-flightBook.clear.chest[1]}:u)} : room;
    const sources=!interlude && !room.village && locks?.sources[charId][routeStep];
    await lootRoom.enter(localRoom,state.bounds,sources||[]);
    if (!interlude && inventory.source.garden.rules) {
      gardenSheet??=await loadChar(inventory.source.garden.dir);
      garden=new Garden(lootRoom,gardenSheet,room.oeb,charId,lights,difficulties.indexOf(difficulty));
      await garden.restore();
      garden.wildRoses(room,levels.rooms[room.oeb]?.level||1);
    }
    const bell=room.units?.find(u=>!u.npc && u.classId===16 && u.variant===0);
    if (bell) await placeKitchen(bell);
    const service=village?.scenes.find(node=>node.id===room.id && node.service);
    if (service) await enterRestaurant(service);
  }
  const rule=!interlude && !room.village && battleTable?.rooms[room.oeb];
  const drill=tutorial && !won.has(routeStep) && !explore && roomSpawns.length>0;
  queueSceneSpawns(roomSpawns,sceneObj.groundY,rule,drill);
  if (campaign && !explore && !tutorial && !interlude && !ragnarok &&
      charId==="mercedes" && room.typeRaw===3 && !won.has(routeStep)) {
    flightBook??=await readFlight("flight-stages.json");
    if (flightBook.stages[routeStep]?.oeb===room.oeb) await startFlight();
  }
  const pay=inventory?.source.battlePay;
  if (waveState && !waveState.field && !ragnarok && pay?.byOeb[room.oeb]!=null) {
    waveState.rating=new BattleRating(pay,room.oeb,tutorial || interlude?0:progressChapter(),
      tutorial?1:difficulties.indexOf(difficulty));
  } else if (lootRoom && inventory.chests[room.oeb]) {
    await lootRoom.showReward(room.oeb,actionAudio);
  }
  if (tutorial && !explore) startLesson();
  setMusicScene({...room,battle:battleLocked(waveState) && !waveState?.drill});
  events = interlude?[]:await sceneEvents(room);
  if (campaign) {
    const shops=lootRoom && !interlude ? inventory.source.shops : null;
    const stores=room.village?townStores(shops.extra,room.oeb,progressChapter()):shops?.rooms[room.oeb]||[];
    const box=shops?.boxes[room.oeb];
    if (stores.length || box) loadShopUI(V).catch(()=>{});
    for (const event of events)
      event.store=stores.find(v=>v.event===event.id && v.trigger===event.trigger);
    await addResidents();
    if (box) await placeItemBox(box);
    const passing=[];
    for (const event of events) {
      event.switch=npcManifest?.switches?.[event.id];
      if (event.switch?.auto) {
        try {passing.push(await readDialogue(event.table,event));}
        catch (e) {console.warn("passing dialogue:",e.message);}
        continue;
      }
      const x = clampPlayerX(event.x);
      const {store}=event;
      marker({id:event.id,x,height:storeFloor(store,x),event,store},store?"商人":"交谈",()=>openStory(event.table,event,store));
    }
    if (passing.length) ambient=overhear($("notices"),passing,storyText,V,projectSpeaker);
    updateActions();
    storeRoom();
  } else if (!qs.get("story") && events.length) {
    const nearest = events.slice().sort((a,b)=>Math.abs(a.x-state.x)-Math.abs(b.x-state.x))[0];
    await openStory(nearest.table,nearest);
  }
  setHud();
}

// Keep the old world rendered during OUT, then hold black until syncFrame
// has rendered the new one. The two ends can have different portal types.
let covered=false;
async function wipe(type,out) {
  if (out && covered) return;
  await portalWipe(type,out,{version:V,instant:window.__frozen});
  covered=out;
}
async function chapterOut() {
  state.switching=true;
  clearInput();
  try {await wipe(null,true);}
  finally {state.switching=false;}
}
async function turnPage(search) {
  await chapterOut();
  const target=new URL(location.href);
  target.search=search;
  try {sessionStorage.setItem("odin.page",target.href);} catch {}
  state.switching=true;
  // A document restored from the browser back/forward cache still owns
  // its old DOM, including the black layer it left under the movie.
  addEventListener("pageshow",async e=>{
    if (!e.persisted) return;
    try {await wipe(null,false);}
    finally {state.switching=false;last=performance.now();acc=0;}
  },{once:true});
  location.search=target.search;
}
async function switchRoom(step,via,trip,journey={}) {
  if (state.switching) return;
  if (transit) { transit=null; $("actions").hidden=false; world.shadow.visible=true; }
  const base=routes.chars[routeName].scenes[step];
  const requested=trip?townScene(village,charId,base,trip,step):base;
  if (!requested) return;
  const insertion=insertedLesson(requested,inventory?.source);
  const dest=insertion||requested;
  // prepareRoom records this visit before the player can move or take damage.
  const {chapterChange}=journey;
  const nextRevisit=Object.hasOwn(journey,"revisit")?journey.revisit:revisit;
  const firstBoss = campaign && !nextRevisit && dest.exit && !visited.has(step) && qs.get("cinema")==="1";
  const door=journey.departure;
  const portal=!!door || journey.checkpoint;
  const from=portal ? (door?.portalType??0) : null;
  const entry=trip?.arrival??via;
  const lessonEntry=tutorial ? arrivalTable?.tutorials[charId][step]?.[entry] : undefined;
  const to=portal && !insertion ? (lessonEntry?.type??dest.portals.find(p=>p.id===entry)?.portalType??0) : null;
  state.switching = true;
  carryWalk=!!door && !insertion && !firstBoss && !trip && !sideTrip && !door.fall;
  clearInput(carryWalk);
  const closing=wipe(from,true);
  message = "";
  let obj;
  try {
    const dir = await sceneDirOf(dest.id);
    for (let i=0; i<3; i++) {
      try { obj = await loadScene(dir,V); break; }
      catch (err) { if (i===2) throw err; await new Promise(r=>setTimeout(r,300)); }
    }
    if (campaign && !obj.motion) throw Error("缺少地面数据 · "+obj.id);
    if (obj.id.toLowerCase() !== dest.id.toLowerCase()) throw Error("场景标识不一致");
  } catch (e) {
    console.warn("route switch failed:",e);
    obj?.dispose();
    if (state.name==="JUMP") { state.grounded=false; state.vy=0; }
    await closing;
    state.fade = 0; $("fade").style.opacity = 0;
    await wipe(from,false);
    carryWalk=false;
    state.switching = false;
    last=performance.now();acc=0;
    if (campaign) {
      if (room) setMusicScene({...room,battle:battleLocked(waveState)});
      const hole=markers.find(d=>d.fall && d.target===step);
      if (hole) hole.retryFall=true;
      message = "切换失败，请再次互动";
      updateActions();
    } else {
      state.clearDone = state.clearing = true; state.clearT = 1.5;
      nextDone = false; nextT = 0;
    }
    return;
  }
  try {
    await closing;
    clearRoom();
    scene.remove(sceneObj.root);
    sceneObj.dispose();
    sceneObj = obj;
    scene.add(obj.root);
    window.__sceneLoaded = obj.id+":"+obj.layers.length;
    // Leave the current chapter, victories and return point untouched while
    // the destination is being fetched. A failed fetch can be retried in place.
    if (journey.reset) resetField();
    revisit=nextRevisit;
    if (Object.hasOwn(journey,"away")) away=journey.away;
    if (chapterChange!=null) {
      opening=chapterChange||undefined;
      away=revisit=undefined;
      if (!opening) {
        // The original records the normal entrance even in the two chapters
        // that load FirstRoundStart instead of the regular entrance.
        const regular=chapterRoute.chapters.find(c=>c.chapter===dest.chapter).start;
        visited.add(regular);
      }
    }
    routeStep = step;
    sideTrip=trip??undefined;
    interlude=insertion;
    arrival = via;
    techniques.reset();
    Object.assign(state,{clearing:false,clearT:0,clearDone:false,objectiveDone:false,
      fade:0,flash:0,shakeT:0,name:"",combo:0,jumpHeld:false,dropHeld:false,
      vy:0,grounded:true,invuln:0.8});
    if (campaign && !insertion && !trip && room.chapter!=="Tutorial" && (room.chapter !== dest.chapter || dest.home)) state.hp = MAX_HP;
    enterState("IDLE");
    nextDone = false; nextT = 0;
    window.__stageClear = false;
    applySceneData(obj);
    await prepareRoom();
    if (!campaign) {
      const q = new URLSearchParams(location.search);
      q.set("step",String(routeStep));
      q.set("scene",obj.id);
      replaceURL(location.pathname+"?"+q);
    }
    clearInput(carryWalk);
    syncFrame();
    $("fade").style.opacity = $("flash").style.opacity = 0;
    if (firstBoss) {
      state.switching=false;
      await watchDrama(null,plan.index+1,"boss");
      state.switching=true;
    }
    await wipe(to,false);
  } catch (error) {
    showLoadError(error);
    return;
  } finally {
    carryWalk=false;
    state.switching = false;
    last=performance.now();acc=0;
    interp?.reset();
  }
  setTimeout(()=>prefetchScene(nextScene),400);
}

function switchRouteScene() { return switchRoom(routeStep+1); }


async function init() {
  const routeNow = await routeScene();
  const soundReady=configureAudio(charId,qs.get("bgm"),V);
  const soundClips=library?[]:Promise.all(["action-audio","surfaces"].map(name=>
    fetchJSON("../../data/web/"+name+".json"+V,1).catch(()=>null)));
  if (originalTitle) {
    showLibrary();
    titleUI=await titleScreen({renderer,version:V,graph,flow,
      choose:i=>$("heroes").children[i].click(), start:startBook,
      resume:training=>{
        if (training) location.search=new URLSearchParams({campaign:charId,tutorial:"1",resume:"1",cinema:"1",reading:"1"});
        else $("continue").click();
      }, theatre:(button,ids,ending=false)=>watchDrama(button,0,ending?"finale":"start",ids)});
    titleUI.frame(performance.now());
    $("loading").classList.add("hide");
    window.__ready=true;
    return;
  }
  const movement=await fetchJSON("../../data/web/movement.json"+V);
  [growth,attackRates]=await Promise.all(["manifest","attack-rates"].map(name=>
    fetchJSON("../../data/web/growth/"+name+".json"+V)));
  if (attackRates.schema!=="odin-sphere-port/attack-rates@1" || !attackRates.heroes[charId])
    throw Error("攻擊資料缺失 · probe_attack_rates.py");
  if (growth.schema!=="odin-sphere-port/growth@1" || !growth.heroes[charId])
    throw Error("成长资料缺失，请运行 tools/bake_growth.py");
  if (movement.schema!=="odin-sphere-port/movement@1" || movement.fps!==60 || !movement.heroes[charId])
    throw Error("移动参数缺失，请运行 tools/probe_movement.py");
  basePhysics=physics={...movement.player,...movement.heroes[charId],...movement.native?.[charId]};
  // Extracted enemy AI table (PATCH1 DbReg). Optional: a missing data pack
  // keeps the web defaults, marked in Enemy.aiSource.
  enemyAI=await fetchJSON("../../data/web/enemy-ai.json"+V,1).catch(()=>null);
  if (enemyAI?.schema==="odin-sphere-port/enemy-ai@1") {
    enemyAI.byKind={}; enemyAI.byClass={};
    for (const row of enemyAI.entries||[]) {
      if (row.kind && !enemyAI.byKind[row.kind]) enemyAI.byKind[row.kind]=row;
      if (row.classKey) enemyAI.byClass[row.classKey]=row;
    }
  } else enemyAI=null;
  const hero = await loadChar("heroes/" + charId).catch(e => {
    throw Error("主角动作包加载失败，请检查 tools/bake_heroes.py 的输出。"+e.message);
  });
  const {data,textures} = hero;
  playerHitbox = hero.hitbox;
  document.title = "Odin Sphere Port — " + charId;

  anim = new AnimPlayer(data, textures, 400);   // 玩家总在敌人之上
  if (charId==="oswald" && hero.berserk) {
    rage=new Berserk(hero.berserk,anim,hero.hitbox,{
      tutorial:()=>tutorial && !!waveState?.drill,
      rank:id=>powers?.ranks[id] || Number(!!abilities?.learned.has(id))
    });
    // v1.6 shows 狂 only through setContextualCombat({canRage}).
  }
  footwork = new Footwork(charId,anim,playSfx);
  const [audioSheet,surfaces]=await soundClips;
  if (audioSheet?.schema==="odin-sphere-port/action-audio@1") {
    const hook=()=>{
      if (!actionAudio && audioStatus().loaded) {
        actionAudio=new ActionAudio(audioSheet,charId,surfaces);
        actionAudio.rage=rage;
        actionAudio.enter(sceneObj);
        actionAudio.attach(anim);
        actionAudio.warm();
      }
    };
    hook();
    soundReady.then(hook);
  }
  if (hero.powers?.[6]?.projectile) ice=new SkillShots(await loadChar(hero.powers[6].projectile.dir),scene);
  if (charId==="mercedes") {
    const effects=await loadChar(hero.powers?.[45]?.rapid?.dir??"powers/rapid");
    const sound=(id,event)=>actionAudio?.shot?.(id,event);
    rapid=new SkillShots(effects,scene,sound);
    arrows=new MercedesShots(effects,scene,sound);
  }
  techniques=new Techniques(anim,state,charId,{
    rage,hitboxes:hero.hitbox.actions,chain:hero.hitbox.actions.CHAIN_JUMP,learned:id=>abilities?.learned.has(id),
    get warp(){return rage?.active?{...hero.warp,...hero.warp.berserk}:hero.warp;},
    grabPoint(){
      const entry=playerHitbox.actions[anim.animName]?.segs[anim.segIndex];
      const point=entry?.boxes.find(b=>b.flags===16)?.poly[3];
      return point && [state.x+state.facing*point[0],heroY()-point[1]];
    },
    newHit:()=>struck.clear(),
    connected:()=>struck.size>0,
    emit(t) {
      const config=lights.config;
      if (t>config.emitStart && t%config.emitInterval===0)
        lights.emit(state.x,heroY(),state.facing,anim.anim.segs[anim.segIndex].phozonPoints);
    },
    volley(p) {
      const seg=playerHitbox.actions[anim.animName].segs[anim.segIndex];
      const port=seg.boxes.find(b=>b.flags===p.flag);
      if (!port) return;
      const [x,y]=port.poly[p.vertex];
      rapid.flash(p,state.x+state.facing*x,heroY()-y,state.facing);
    },
    shoot:(shot,index,count)=>ice.shoot(shot,index,count,state.x,heroY()+90,state.facing,enemies),
    multiplier,
    enter(name) {
      enterState(name);
      state.hitDone=false;
      struck.clear();
      state.combo=0;
      if (actionAudio) return;
      if (name.includes("DODGE")) playSfx("dash");
      else if (name==="CHAIN_JUMP") playSfx("jump");
      else if (name.includes("ATTACK") || name==="SLIDE" || /^CHARGE[23]?$/.test(name))
        playSfx("attack",1,!state.grounded);
    },
    exit(){enterState(locomotion());},
  },physics);
  if (hero.itemPack) {
    techniques.items=new ItemMotion(hero.itemPack,techniques,applyItem,heroY,releaseItem);
    warmCues([...Object.values(hero.itemPack.pickup),"ON_MEMORY_0625"]);
  }
  // THROW/DUMP potions (docs/133). The runtime owns transient meshes only;
  // every effect is bounded by the documented frame count or a marked web
  // duration and disposed on expiry or room switch.
  itemEffects=new ItemEffects(scene,{
    enemies:()=>enemies,
    strike:effectHit,
    status:(e,s)=>e.applyEffect?.(s),
    heal:n=>refreshHealth(n,false),
    phozons:(x,y,n)=>lights?.scatter(x,y,n,"potion"),
    flash:v=>flashScreen(v),
    shake:(a,d)=>shake(a,d),
    ground:floorWorld,
    bounds:()=>state.bounds,
    viewW:()=>state.viewW,
    cameraX:()=>state.camX,
    spawnRig:(dir,clip,x,y)=>lootRoom?.spawn(dir,clip,x,y,460),
    shatter:()=>playSfx("break"),
  });
  anim.group.name = "player";
  scene.add(anim.group);
  anim.play("IDLE", { loop: true });

  world = new World(scene);

  // 场景背景：优先 kind9 整关场景（data/web/scenes/stage_manifest.json），缺失则用程序化天幕
  const loot=campaign?await fetchJSON("../../data/web/loot/manifest.json"+V):null;
  if (loot) {
    [loot.mix,loot.cooking,loot.transmute,loot.garden,loot.pallet,loot.prices,loot.shops,loot.battlePay]=await Promise.all(
      ["mix/manifest","cooking/manifest","transmute","garden/manifest","seed-pallet/manifest","shops/prices","shops/stock","village/rewards"].map(k=>fetchJSON("../../data/web/"+k+".json"+V)));
    if (loot.battlePay.schema!=="odin-sphere-port/battle-pay@1") throw Error("戰鬥評價資料錯誤");
    if (loot.prices.schema!=="odin-sphere-port/prices@1" || loot.shops.schema!=="odin-sphere-port/shops@1")
      throw Error("商店資料錯誤");
    if (loot.garden.schema!=="odin-sphere-port/garden@1" || loot.pallet.schema!=="odin-sphere-port/seed-pallet@1")
      throw Error("種植資料錯誤");
    if (loot.cooking.schema!=="odin-sphere-port/cooking@1") throw Error("料理资料错误");
    if (loot.mix.schema!=="odin-sphere-port/mix@1") throw Error("调合资料错误");
    Object.assign(loot.items,loot.mix.itemOverrides,loot.cooking.itemOverrides);
    if (loot.transmute.schema!=="odin-sphere-port/transmute@1") throw Error("变换资料错误");
  }
  if (tutorial && checkpoint?.lesson) lessonSave={...checkpoint.lesson};
  if (Array.isArray(checkpoint?.courses)) courses=new Set(checkpoint.courses);
  if (campaign) interlude=insertedLesson(routeNow,loot);
  const sceneId = library ? "Area04_09" : interlude?interlude.id:routeNow ? routeNow.id : (qs.get("scene") || "area04_a04");
  setMusicScene({library,id:sceneId});
  if (sceneId !== "none") {
    try {
      const sceneDir = await sceneDirOf(sceneId);
      // 整场景重试：纹理取数也可能被瞬时重置，失败一次不退回程序化天幕
      for (let i = 0; i < 3 && !sceneObj; i++) {
        try { sceneObj = await loadScene(sceneDir, V); }
        catch (e) { if (i === 2) throw e; await new Promise(r => setTimeout(r, 300)); }
      }
      scene.add(sceneObj.root);
      // 场景 rig 的 data y=0 即地面线（ground_y 字段），不做纵向平移
      sceneObj.root.position.y = 0;
      console.log("scene loaded:", sceneObj.id, sceneObj.layers.length, "layers");
      window.__sceneLoaded = sceneObj.id + ":" + sceneObj.layers.length;
    } catch (e) {
      if (playMode) throw e;
      console.log("scene fallback to procedural sky:", e.message);
      sceneObj = null;
    }
  }
  if (campaign && !sceneObj?.motion) throw Error("缺少地面数据，请先运行 stage_motion.py");
  if (sceneObj) applySceneData(sceneObj);
  targets = new Targets(scene);
  targets.onScore = s => hud.score.textContent = String(s);
  if (campaign) {
    if (!tutorial && !checkpoint && qs.get("graduate")==="1")
      graduationSlot=inspectSave(charId,tutorialRoute(flow,charId));
    if (graduationSlot?.status==="read_error" || graduationSlot?.status==="corrupt")
      throw Error("无法安全读取教学进度，未覆盖原档。请检查浏览器存储后重试。");
    const transfer=graduationSlot?.save;
    levels=await fetchJSON("../../data/web/levels.json"+V);
    if (levels.schema!=="odin-sphere-port/levels@1")
      throw Error("关卡等级缺失，请运行 tools/bake_levels.py");
    const record=ragnarok?readSave(charId,graph.chars[charId]):checkpoint || transfer;
    if (Number.isSafeInteger(record?.playFrames)) savedFrames=record.playFrames;
    if (loot?.schema==="odin-sphere-port/loot@1") {
      inventory=new Inventory(loot,record?.inventory);
      if (locks && checkpoint && !checkpoint.inventory?.gates)
        migrateGates(chapterRoute,charId,locks,inventory,visited);
      abilities=new Abilities(growth.heroes[charId],()=>{
        return progressAt(growth,charId,inventory.xp).ap;
      },record?.inventory?.learned);
      powers=new Powers(growth,charId,hero.powers,inventory,abilities,record?.inventory?.powers);
      const [lightSheet,config]=await Promise.all([loadChar("phozons"),
        fetchJSON("../../data/web/phozons/manifest.json"+V)]);
      if (config.schema!=="odin-sphere-port/phozons@1") throw Error("魔素资料错误");
      powers.phozons=Math.min(powers.phozons,config.capacity);
      lights=new Phozons(lightSheet,config,scene,powers,(source,planted)=>{
        if (!waveState?.done && !waveState?.field && typeof source==="string" && source.startsWith(room.oeb+"#"))
          powers.claimed[source]=(powers.claimed[source]||0)+1;
        if (planted) return;
        if (source==null) {
          powers.phozons=Math.min(config.capacity,powers.phozons+1);
          powers.accelerated=growth.gauges.phozonTicks;
        } else {
          const heal=powers.absorb(MAX_HP,tutorial?"NORMAL":difficulty,state.hp,config.capacity);
          if (flight) powers.add(powers.g.powMax*flightBook.params.SHOT_SHOOTINGSTAGE_POW_RECOVER/100);
          if (heal && state.hp<MAX_HP) refreshHealth(heal);
        }
      });
      const listKey=$("listKey"); if (listKey) listKey.hidden=false;
      const skillKey=$("skillKey"); if (skillKey) skillKey.hidden=powers.current==null;
      MAX_HP=levelStats().maxHp;
      state.hp=MAX_HP;
      const ringKey=$("ringKey"); if (ringKey) ringKey.hidden=false;
    } else throw Error("道具清单缺失，请重建 loot 后继续");
  }
  if (Number.isSafeInteger(checkpoint?.score) && checkpoint.score>=0) targets.score=checkpoint.score;
  if (Number.isInteger(checkpoint?.hp) && checkpoint.hp>=1) {
    const oldLimit=3+(inventory?.foodHP||0);
    state.hp=Math.min(MAX_HP,checkpoint.healthVersion===2?checkpoint.hp:Math.ceil(MAX_HP*checkpoint.hp/oldLimit));
  }
  const manifest = library || (campaign && explore) ? null : await loadManifest();
  charManifest = manifest;
  if (playMode) {
    targets.items.length = 0;
    targets.group.visible = false;
    await prepareRoom();
  } else {
    nextScene = qs.get("next_scene") || sceneObj?.data.next_scene || null;
  }
  if (library) {
    targets.group.visible = false;
    showLibrary();
  }

  if (qs.get("browse") === "1") {
    try {
      browseList = await stageScenes();
      if (!browseList.length) {
        const m = await (await fetch("../../data/web/scenes/manifest.json" + V,
          { cache: "no-store" })).json();
        browseList = m.scenes || [];
      }
      const dir = await sceneDirOf(sceneId);
      browseIndex = browseList.findIndex(s => s.dir === dir || s.id === sceneId);
      if (browseIndex < 0) browseIndex = 0;
    } catch (e) { console.warn("browse list failed:", e); }
  }
  if (qs.get("story")) await openStory(qs.get("story"));
  const preview = browseList || (sceneObj?.motion && qs.has("scene") && !qs.has("practice") && !qs.has("foes"));
  if (preview) {
    targets.items.length = 0;
    targets.group.visible = false;
  }
  if (!playMode && !library && !preview) {

  if (sceneObj && Array.isArray(sceneObj.data.spawns) && sceneObj.data.spawns.length) {
    // 有场景出生数据时按数据放置；未映射的 class/name 跳过并在 console 里可见
    const queued = queueSceneSpawns(sceneObj.data.spawns, sceneObj.groundY ?? 0);
    console.log("scene spawns:", queued + "/" + sceneObj.data.spawns.length);
  } else {
    await spawnEnemy("elfknight",-180);
    enemy.anim.group.name = "enemy";
  }

  // 可击碎物件（Beehive）：从 props manifest 取，失败不影响主流程
  try {
    const pm = await (await fetch("../../data/web/props/manifest.json" + V,
      { cache: "no-store" })).json();
    const pick = (pm.props || []).find(p => p.id === "Beehive") || (pm.props || [])[0];
    if (pick) {
      const base = "../../data/web/props/" + pick.id + "/";
      const pdata = await (await fetch(base + pick.id + ".json" + V,
        { cache: "no-store" })).json();
      const ptex = [];
      for (const t of pdata.textures) {
        if (!t) { ptex.push(null); continue; }
        const tx = await new THREE.TextureLoader().loadAsync(base + t.file + V);
        tx.flipY = false; tx.colorSpace = THREE.SRGBColorSpace;
        tx.magFilter = THREE.LinearFilter;
        ptex.push(tx);
      }
      for (const px of [-420, -60]) props.push(new Prop(pdata, ptex, scene, px, 0));
      console.log("props loaded:", pick.id, props.length);
    }
  } catch (e) { console.log("props skipped:", e.message); }

  // 可选：?foes=full 演示包夹/投射物；?foes=all 把全部已烘焙敌人排成训练场
  const foeMode = qs.get("foes");
  if (foeMode === "full") {
    try {
      await spawnEnemy("salamander", 100);
      await spawnEnemy("elfknight", 40);
      console.log("foes spawned:", enemies.map(e => e.kind).join(","));
    } catch (e) { console.warn("foes spawn failed:", e); }
  } else if (foeMode === "all") {
    const kinds = charManifest.characters.filter(c => c.role === "enemy").map(c => c.id);
    await Promise.all(kinds.map((k, i) => spawnEnemy(k, 180 + (i % 7) * 90, (i >= 7 ? 60 : 0))));
    console.log("foes spawned:", enemies.map(e => e.kind).join(","));
  }

  }
  window.__scene = scene;   // 调试用
  $("hero").textContent = heroes[charId];
  setHud();
  resize();
  syncFrame();
  if (complete) showPause(true);

  document.getElementById("loading")?.classList.add("hide");
  setTimeout(() => prefetchScene(nextScene), 1200);   // 预热下一关纹理
  applyBookTheme(charId);
  interp = createInterp({
    sample: interpSample,
    apply: interpApply,
    stepHz: 60,
    // The loop gates per-frame with the live preset (eco skips idle frames).
    skipIdleRender: false,
  });
  interp.reset();
  window.__ready = true;
}

let last = performance.now(), acc = 0;
let interp = null; // created after launch(); logic stays 60Hz, render may be 90/120Hz.
window.__frozen = false;
window.__dbg = { frames: 0, steps: 0 };

// Snapshot only numbers/plain objects. The interpolator never owns gameplay
// state; it lerps render transforms between two deterministic 60Hz steps.
function interpSample() {
  const shots = [];
  for (const b of arrows?.live || []) shots.push({x:b.actor.group.position.x,y:b.actor.group.position.y});
  for (const b of ice?.active || []) if (b.actor) shots.push({x:b.actor.group.position.x,y:b.actor.group.position.y});
  for (const b of rapid?.active || []) if (b.actor) shots.push({x:b.actor.group.position.x,y:b.actor.group.position.y});
  return {
    cam:{x:camera.position.x,y:camera.position.y},
    hero:anim?.group ? {x:anim.group.position.x,y:anim.group.position.y} : {x:state.x,y:0},
    foes:enemies.map(e=>({x:e.anim.group.position.x,y:e.anim.group.position.y})),
    shots,
  };
}

function interpApply(prev, curr, alpha) {
  const mix = (a,b) => a + (b - a) * alpha;
  camera.position.x = mix(prev.cam.x,curr.cam.x);
  camera.position.y = mix(prev.cam.y,curr.cam.y);
  if (anim?.group) {
    anim.group.position.x = mix(prev.hero.x,curr.hero.x);
    anim.group.position.y = mix(prev.hero.y,curr.hero.y);
  }
  const n = Math.min(prev.foes.length,curr.foes.length,enemies.length);
  for (let i=0;i<n;i++) {
    const g = enemies[i].anim.group;
    g.position.x = mix(prev.foes[i].x,curr.foes[i].x);
    g.position.y = mix(prev.foes[i].y,curr.foes[i].y);
  }
  // Projectiles are short-lived arrays; a spawn/die between two steps changes
  // the length. Snap that one frame instead of pairing unrelated actors.
  if (prev.shots.length === curr.shots.length) {
    const live = [];
    for (const b of arrows?.live || []) live.push(b);
    for (const b of ice?.active || []) if (b.actor) live.push(b);
    for (const b of rapid?.active || []) if (b.actor) live.push(b);
    if (live.length === curr.shots.length)
      for (let i=0;i<live.length;i++) {
        live[i].actor.group.position.x = mix(prev.shots[i].x,curr.shots[i].x);
        live[i].actor.group.position.y = mix(prev.shots[i].y,curr.shots[i].y);
      }
  }
  // Parallax is camera-driven; re-place layers at the interpolated camera
  // without advancing their frame clocks (dt = 0).
  if (campaign && sceneObj && !flight && !story)
    sceneObj.update(camera.position.x,0,camera.position.y,state.viewW,state);
}

function frame() {
  requestAnimationFrame(frame);
  const now = performance.now();   // 不用 rAF 参数：某些环境时间戳会滞后
  if (!window.__ready) { last = now; return; }
  window.__dbg.frames++;
  pollPad();
  // Run before the modal early-returns below: a confirmation prompt has no
  // frame() callback, so render() never runs while it is open.
  syncTouchUI();
  if (padCardOpen || portrait || viewingDrama || choicePanel) {
    if (viewingDrama || choicePanel) ambient?.stop();
    if (choicePanel?.frame && !portrait && !viewingDrama && !document.hidden && !window.__frozen)
      choicePanel.frame(Math.min(6,(now-last)*.06));
    last=now;return;
  }
  if (titleUI) {
    if (!document.hidden && !window.__frozen) titleUI.frame(now);
    last=now;
    return;
  }
  if (campaign && story && !paused && !document.hidden) {
    followVoice();
    if (story.after && kitchen) {
      const n=Math.min(6,(now-last)*.06);
      if (!window.__frozen) {
        frameRestaurant(n);
        sceneObj?.update(state.camX,n/60,state.camY,state.viewW,state);
      }
      kitchen.chef.update(n);
      anim.update(n);
      render();
    } else if (story.retreat) {
      if (!window.__frozen) {
        vendorDialogue(Math.min(6,(now-last)*.06));
        render();
      }
    } else if (story.group) {
      if (!window.__frozen) {
        const ticks=Math.min(6,(now-last)*.06);
        for (const actor of story.group) actor.update(ticks);
        anim.update(ticks);
        render();
      }
    } else if (story.partner) {
      const group=story.partner.group, dt=Math.min(0.1,(now-last)/1000);
      const x=group.position.x+(story.stand-group.position.x)*(1-Math.exp(-14*dt));
      group.position.set(x,storeFloor(story.store,x)+2,0);
      story.partner.update(dt*60);
      anim.update(dt*60);
      render();
    }
  }
  if (window.__frozen || paused || complete || document.hidden || state.switching || (campaign && story)) {
    last = now; return;
  }
  let dt = (now - last) / 1000;
  last = now;
  if (dt > 0.25) dt = 0.25;
  acc += dt;
  let n = 0;
  while (acc >= 1 / 60 && n < 15) {
    step(1 / 60);
    interp?.capture();
    acc -= 1 / 60;
    n++;
  }
  if (n === 15) acc = 0;
  const preset = qualityPreset();
  if (interp && preset.interp) interp.beforeRender(acc);
  // eco: a display refresh with no logic step would repaint an identical
  // frame. Skip it to save battery; every real change still runs a step.
  if (n === 0 && preset.skipIdleRender && window.__ready && !window.__frozen) {
    last = now;
    return;
  }
  render();
}

// 确定性测试钩子（CDP / 自动化）
window.__test = {
  setKey(code, v) { setControl(code,!!v,"test"); },
  // Input mode + rumble probes for the control tests (docs/135).
  inputMode: () => InputMode.current(),
  inputLabel: action => InputMode.label(action),
  rumble: kind => InputMode.rumble(kind),
  setPref: (k, v) => setPreference(k, v),
  touchPad: () => touchPad && touchPad.state,
  motion() {
    const visible = anim.slots.filter(s=>s.mesh.visible), clip = anim.anim;
    return {name:anim.animName,invulnerable:!!techniques?.invulnerable, object:clip.object, frame:anim.frame, frames:clip.frames,material:actionAudio?.material,
      segment:anim.segIndex, layers:visible.length, counts:clip.segs[anim.segIndex].counts,
      hidden:visible.filter(s=>s.mesh.material.opacity===0).length,
      hit:playerBoxes("hit").length, bolts:arrows?.live.length??0,ice:ice?.active.length||0, rapid:rapid?.active.filter(b=>!b.stationary).length||0, runDir, viewingDrama};
  },
  audio: audioStatus,
  stream: sceneStats,
  freeze(v) { window.__frozen = v; acc = 0; },
  // Test-only: cycle scene geometry/textures in one page for leak checks.
  switchStep(step) { return campaign && chapterRoute ? switchRoom(step, arrival) : false; },
  memory() {
    const m=performance.memory;
    return {...renderer.info.memory, heap:m?m.usedJSHeapSize:null};
  },
  place(x, y = 0) {
    tracking=null;
    state.x = clampPlayerX(x);
    state.y = y; state.vy = state.airSpeed = 0;
    state.grounded = y <= groundSupport(state.x, y + 0.1) + 0.01;
    state.camX = clampCamX(state.x);
    interp?.reset();
  },
  // 测试用：与 scene.json 平台同契约（top 为场景数据 y，负值在地面之上）
  setPlatforms(list) {
    state.platforms = (list || []).map(p => ({ x1: p.x1, x2: p.x2, top: -p.top }));
    return state.platforms.length;
  },
  animFade() { return { fade: anim.fade, ghosts: anim.ghostGroup.children.length, matched: anim.morphCount() }; },
  fx() {
    return {
      fade: state.fade, flash: state.flash, shake: state.shakeT,
      ko: state.ko,
      particles: targets.parts.filter(p => p.life > 0).length,
    };
  },
  sfx() { return {...sfxStats(),...actionAudio?.counts}; },
  purchases() {
    return lootRoom?.drops.filter(m=>m.toss && m.drop.count).map(m=>({
      id:m.drop.id,x:m.x,y:m.y,age:m.age,contact:m.toss.contact,position:m.actor?.group.position.toArray()
    }));
  },
  shop() {
    return choicePanel instanceof Shop ? {mode:choicePanel.mode,discount:choicePanel.ctx.discount,
      pose:choicePanel.ctx.actor?.animName,box:itemBox?.actor.animName,rows:choicePanel.rows.map(r=>[r.item.id,r.price]),
      worn:!!choicePanel.current?.worn,boxes:choicePanel.ctx.boxes.map(b=>b.id)} : null;
  },
  inventory() {
    return inventory && {...bagState(),stats:levelStats(),kitchen:kitchen && {x:kitchen.x,y:kitchen.y,seatX:kitchen.seatX,seatY:kitchen.seatY,phase:kitchen.phase,service:kitchen.service,chef:kitchen.chef?.animName,frame:kitchen.time,bite:kitchen.bite,pose:kitchen.player?.animName,dish:kitchen.dish?.animName},plant:lootRoom?.plant && {phase:lootRoom.plant.phase,x:lootRoom.plant.obj.x,y:lootRoom.plant.obj.y},floating:lights?.lights.length,accelerated:powers?.accelerated,capacity:inventory.capacity,debris:lootRoom?.debris.length,objects:lootRoom?.objects.map(
      ({key,spec,x,y,opened,actor,reward,wait,candle,fading})=>({key,kind:spec.kind,x,y,opened,locked:spec.locked,clip:actor?.animName,reward:reward?.rank,wait,candle:candle?.frame,fading}))};
  },
  stageInfo() {
    return sceneObj && {layers:sceneObj.layers.length,extra:sceneObj.extraTracks,
      actorAt:sceneObj.motion?.actorAt, mainStart:sceneObj.motion?.mainStart, animated:sceneObj.animLayers.length};
  },
  renderInfo() { return { ...renderer.info.render, ...renderer.info.memory }; },
  // v2.0 wiring probes: quality preset, postfx target ledger, interp alpha.
  quality(name) {
    if (name) setQuality(name);
    return {name:getQuality(), preset:{...qualityPreset()}};
  },
  postfxInfo() { return postfx.info(); },
  // v2.1 atmosphere probes: counts + toggle for same-location A/B.
  atmosphereInfo() { return atmosphere.info(); },
  atmosphere(on) { atmosphere.setEnabled(on !== false); return atmosphere.info(); },
  atmosphereSources() { return atmosphereSources(); },
  interpState() { return interp?.state() ?? null; },
  bounds() { return { ...state.bounds }; },
  sceneAnim() {
    const a = sceneObj && sceneObj.animLayers;
    return a ? { layers: a.length, idx: a.slice(0, 4).map(x => x.anim.idx),
      times: a.slice(0, 4).map(x => x.anim.times.length),
      moved: a.filter(x => x.anim.idx !== 0).length } : null;
  },
  wins() {return [...won];},
  checkpoints() {return {active:[...points],selected:pointMenu?.selected??null};},
  onPlatform,
  itemMotion() { return techniques?.items?.snapshot()??null; },
  potion() { return itemEffects?.snapshot()??null; },
  // Test-only: seed inventory and run the same useItems path as the ring.
  giveItem(id, grade = 0, count = 1) {
    if (!inventory) return null;
    const key = grade ? String(id) + "@" + grade : String(id);
    if (!inventory.item(key)) return null;
    inventory.carried[key] = (inventory.carried[key] || 0) + count;
    return inventory.carried[key];
  },
  useItem(id, grade = 0) {
    const key = grade ? String(id) + "@" + grade : String(id);
    const item = inventory?.item(key);
    if (!item) return "缺少道具";
    return useItems([item]);
  },
  // Test-only: one pacified foe at a fixed offset for potion effect checks.
  async itemTarget(kind = "extra_elfknight", x = 150) {
    for (const e of enemies) e.anim.dispose();
    enemies.length = 0; enemy = null; roomEpoch++; waveState = null; pendingSpawns.length = 0;
    state.facing = 1;   // deterministic throw direction; test-only
    const e = await spawnEnemy(kind, x, 0);
    if (e) { e.cool = 1e9; e.ai = {...e.ai, attackRange: 0, chaseSpeed: 0}; }
    return e ? {kind: e.kind, x: e.x, hp: e.hp, maxHp: e.maxHp} : null;
  },
  groundItems() {
    return lootRoom?.drops.filter(d=>d.drop.count).map(d=>({id:d.drop.id,x:d.x,y:d.y,age:d.age,visible:!!d.actor}));
  },
  route() {
    return routeName ? { name: routeName, step: routeStep, next: nextScene,
      scene: sceneObj ? sceneObj.id : null, chapter:room?.chapter, stage:room?.stage,
      village:sideTrip,revisit,opening,interlude:interlude?.tutorialIndex,courseStage,arrival,residents:residents.map(n=>n.group.name),
      mode:campaign ? "campaign":"linear", complete, paused, transit:!!transit, switching:state.switching,
      advice:plan?.advice,
      actions:markers.map(({id,x,height,target,preferred,finish,gate,lock,fall}) =>
        ({id,x,height,target,preferred,finish,gate,lock,fall})),
      total: routes && routes.chars[routeName] ? routes.chars[routeName].scenes.length : 0 }
      : null;
  },
  objective() {
    return {
      text: state.objective ? (state.objective.text || "") : null,
      done: state.objectiveDone,
      clearing: state.clearing,
      clearDone: state.clearDone,
      exits: state.exits.map(e => ({ x1: e.x1, x2: e.x2 })),
      vertical: state.vertical ? { ...state.vertical } : null,
      spawns: playMode ? roomSpawns.length : sceneObj?.data.spawns?.length || 0,
      pending: pendingSpawns.length,
    };
  },
  flight() { return flight?.snapshot()??null; },
  rating() {
    const r=waveState?.rating;
    if (!r) return null;
    return {hits:r.hits,elapsed:r.elapsed,limit:r.limit,final:!!waveState.result,
      showing:!!waveState.showResult,age:waveState.age,
      ...(waveState.result||r.result(state.hp,MAX_HP))};
  },
  rage(){return rage?{ratio:rage.ratio,value:rage.value,max:rage.max,active:rage.active,phase:rage.phase,clip:rage.clip(anim.animName),grabbing:!!techniques?.victim,speed:physics.MOVE_SPD_MAX}:null;},
  // Test-only: accumulate through the real gauge path until full, so the
  // v1.7 `狂` slot can be checked without a 40-second boss fight.
  fillRage(){if(!rage)return null;let n=0;while(!rage.full&&n<4000){rage.hit();n++;}return {...this.rage(),fills:n};},
  lesson(){return teaching?.status()??null;},
  wave() {
    return waveState ? { index: waveState.index, alive: waveState.alive,
      pending: waveState.pending, done: waveState.done, failed: !!waveState.failed,
      ...(waveState.drill?{drill:true}:{}),
      ...(waveState.field?{field:true,locked:battleLocked(waveState)}:{}) } : null;
  },
  setSpawns(list) {
    for (const e of enemies) e.anim.dispose();
    enemies.length = 0; enemy = null; roomEpoch++; waveState = null; pendingSpawns.length = 0;
    pendingSpawns.length = 0; waveState = null;
    return queueSceneSpawns(list || [], 0);
  },
  killEnemy(i = 0) {
    const e = enemies[i];
    if (!e) return null;
    e.hp = 1;
    const res = e.takeHit({ x1: e.x - 200, x2: e.x + 200, y1: -9999, y2: 9999 }, e.x - 1);
    if (res === "kill") onEnemyKilled(e);
    return res;
  },
  projectileBlock(x, y) {
    const blk = projectileBlocked({ x, y, owner: null,
      box: () => ({ x1: x - 18, x2: x + 18, y1: y - 18, y2: y + 18 }) });
    return blk ? blk.kind : null;
  },
  hitbox() {
    return {
      player: playerHitbox ? Object.keys(playerHitbox.actions) : null,
      attack: attackHitbox(),
      body: playerBodyBox(),
      enemy: enemy ? { data: !!enemy.hitboxData, hurt: enemy.hitbox(),
        attack: enemy.state === "ATTACK" ? enemy.attackBox() : null } : null,
    };
  },
  ambient() {return ambient?.snapshot()??null;},
  story() {
    return story ? { table: story.table, count: story.entries.length,
      index: story.index, text: story.entries[story.index].text } : null;
  },
  spawnEnemy(kind, x, height = 0) {
    return spawnEnemy(kind, x, height).then(() => enemies.length);
  },
  clearEnemies() {
    for (const e of enemies) e.anim.dispose();
    enemies.length = 0; enemy = null; roomEpoch++; waveState = null; pendingSpawns.length = 0;
    return 0;
  },
  clearProjectiles() {
    clearBolts();
    for (const p of projectiles) p.anim.dispose();
    projectiles.length = 0;
    return 0;
  },
  clearProps() {
    for (const p of props) p.anim.dispose();
    props.length = 0;
    return 0;
  },
  shots() {
    return {charge:arrowClock,live:arrows?.live.map(b=>({id:b.id,clip:b.actor.animName,age:b.age,
      angle:b.angle,speed:b.speed,rate:b.rate,x:b.actor.group.position.x,y:b.actor.group.position.y}))??[],
      effects:arrows?.effects.map(a=>a.animName)??[]};
  },
  advance(n, draw = true) {
    const panel=choicePanel;
    if (panel?.frame && !portrait) panel.frame(n);
    else if (story?.retreat && !portrait) vendorDialogue(n);
    else if (story?.group && !portrait) {
      for (const actor of story.group) actor.update(n);
      anim.update(n);
    }
    if (titleUI) {
      if (!portrait && !viewingDrama) titleUI.frame(performance.now(),n);
      return {state:document.querySelector(".game-stage").dataset.page};
    }
    if (!panel) for (let i = 0; i < n; i++) step(1 / 60);
    if (draw && !panel?.world) render();
    return {
      state: state.name, x: state.x, facing: state.facing,
      score: targets.score, progress: anim.progress, hp: state.hp,
      y: state.y, vy: state.vy, grounded: state.grounded, camX: state.camX,
      camY: state.camY, objectiveDone: state.objectiveDone,
      clearDone: state.clearDone,
      enemy: enemy ? { x: enemy.x, y: enemy.y, state: enemy.state, hp: enemy.hp, kind: enemy.kind } : null,
      enemies: enemies.map(e => ({ kind: e.kind, x: e.x, y: e.y, state: e.state, hp: e.hp,
        maxHp:e.maxHp,level:e.stats?.level,contact:contactDistance(e,state.y),
        attackRange:e.ai?.attackRange,cooldown:e.ai?.cooldown,aiSource:e.aiSource })),
      projectiles: projectiles.length,
    };
  },
  maxAttackers(n) {
    let max = 0;
    for (let i = 0; i < n; i++) {
      step(1 / 60);
      max = Math.max(max, enemies.filter(e => e.state === "ATTACK").length);
    }
    render();
    return max;
  },
  maxProjectiles(n) {
    let max = 0;
    for (let i = 0; i < n; i++) { step(1 / 60); max = Math.max(max, projectiles.length); }
    render();
    return max;
  },
  reset() {
    rage?.reset();
    techniques?.reset();
    state.groundVX=state.airVX=state.runTime=0;
    state.launched=false;
    state.name = "";
    state.x = clampPlayerX(state.spawn?.x ?? -600);
    state.clearing = state.clearDone = nextDone = window.__stageClear = false;
    state.clearT = nextT = 0;
    tracking=null;
    state.camX = clampCamX(state.x);
    state.objectiveDone = false;
    pendingSpawns.length = 0;
    state.facing = state.spawn?.facing??1; state.hitDone = false; state.combo = 0;
    state.hp = MAX_HP; state.invuln = state.airSpeed = 0;
    state.y = state.spawn?.y ?? 0; state.vy = 0; state.grounded = !state.spawn?.airborne; state.jumpHeld = state.dropHeld = false;
    state.camY=playerCameraY();
    sceneObj?.animReset?.();
    state.ko = false; state.koTimer = 0; state.koRespawned = false;
    state.fade = 0; state.flash = 0;
    state.shakeT = 0; state.shakeAmp = 0; state.shakeDur = 0;
    camera.position.y = state.camY;
    if (fadeEl) fadeEl.style.opacity = 0;
    if (flashEl) flashEl.style.opacity = 0;
    clearInput();
    clearBolts();
    targets.reset?.();
    for (const p of props) {
      p.state = "IDLE"; p.hp = 1; p.timer = 0;
      p.anim.group.visible = true; p.play("IDLE", true);
    }
    // 清掉测试/演示中额外生成的敌人与投射物，恢复默认单敌人基线
    for (let i = projectiles.length - 1; i >= 0; i--) projectiles[i].anim.dispose();
    projectiles.length = 0;
    while (enemies.length > 1) enemies.pop().anim.dispose();
    for (const e of enemies) {
      e.x = e.spawnX; e.facing = -1; e.hp = e.maxHp;
      e.y = e.spawnY; e.vy = 0;
      e.cool = 0; e.iframe = 0; e.kbv = 0; e.patrolDir = 1;
      e.state = ""; e.anim.group.visible = true;
      e.setState("IDLE");
    }
    setHud();
    enterState(state.spawn?.airborne?"JUMP":"IDLE");
  },
};

addEventListener("resize", resize);
touchScreen.addEventListener("change",resize);
checkRotation();
async function launch() {
  if (portrait) await new Promise(resolve => { resumeLaunch=resolve; });
  resumeLaunch = null;
  let openingPage=false;
  try {
    openingPage=sessionStorage.getItem("odin.page")===location.href;
    sessionStorage.removeItem("odin.page");
  } catch {}
  if (openingPage) {
    await portalWipe(null,true,{instant:true});
    state.switching=true;
  }
  await init();
  if (openingPage) {
    await wipe(null,false);
    state.switching=false;
    last=performance.now();acc=0;
  }
}
function showLoadError(error) {
  clearWipe();covered=false;
  failedLoad = true;
  console.error(error);
  paused = true;
  clearInput();
  pauseAudio(true);
  const el = $("loading");
  el.classList.remove("hide");
  el.textContent = "加载失败 · " + error.message;
  actionButton(el,"重试",()=>location.reload());
  if (campaign && !explore) actionButton(el,"改为自由探索",()=>{
    const q = new URLSearchParams(location.search);
    q.set("mode","explore");
    q.set("node",String(routeStep));
    q.delete("resume");
    location.search=q;
  });
  const a = document.createElement("a");
  a.href="./"; a.textContent="返回书架";
  el.append(a);
}
launch().then(() => requestAnimationFrame(frame)).catch(showLoadError);
