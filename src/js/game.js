// Gwen 可玩垂直切片
// ←/→ 或 A/D 行走　J/Z/X 三段连击　空格 跳跃　K/Shift 格挡
// 敌人接近会挥击：被打掉血会硬直（KNOCKBACK），血量归零短暂倒下后重生。
// 逻辑固定 60fps 步长（累加器 + 真实时钟），渲染跟随 rAF。

import * as THREE from "../vendor/three.module.js";
import { AnimPlayer } from "./anim-player.js";
import { World, GROUND_Y } from "./world.js";
import { boxesAt, hurtBoxes, union } from "./hitbox.js";
import { Targets } from "./targets.js";
import { Enemy } from "./enemy.js";
import { loadScene } from "./scene-loader.js";
import { Prop } from "./props.js";
import { Projectile } from "./projectile.js";
import { play as playSfx, unlockAudio, sfxStats } from "./sfx.js";
import { loadFont, drawText, wrapLines } from "./font.js";

const qs = new URLSearchParams(location.search);
let charId = qs.get("char") || qs.get("route") || "gwen";  // ?char=cornelius|mercedes|oswald|velvet
let DATA = "../../data/web/" + charId + "/";
const MANIFEST = "../../data/web/manifest.json";
const STAGE_MANIFEST = "../../data/web/scenes/stage_manifest.json";
const ROUTES = "../../data/web/scenes/routes.json";
const V = "?v=" + (qs.get("v") || "20261212");   // 数据版本：管线重烘焙后升级；临时绕缓存用 ?v=xxx

// 本地服务/浏览器偶发连接重置：取数重试（最终仍失败才抛出）
async function fetchJSON(url, tries = 3) {
  for (let i = 0; ; i++) {
    try { return await (await fetch(url, { cache: "no-store" })).json(); }
    catch (e) {
      if (i >= tries - 1) throw e;
      await new Promise(r => setTimeout(r, 120 * (i + 1)));
    }
  }
}
const ZOOM = 1.6;
const MAX_HP = 3;

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -1000, 1000);

const hud = {
  score: document.getElementById("score"),
  state: document.getElementById("state"),
  hp: document.getElementById("hp"),
  objective: document.getElementById("objective"),
};
const fadeEl = document.getElementById("fade");
const flashEl = document.getElementById("flash");

const keys = {};
window.__keys = keys;
addEventListener("keydown", e => {
  unlockAudio();
  keys[e.code] = true;
  if (story && !e.repeat && e.code === "KeyT") {
    if (story.index >= story.entries.length - 1) { hideStory(); return; }
    story.index++;
    drawStory();
    return;
  }
  if (browseList && !e.repeat && (e.code === "KeyQ" || e.code === "KeyE")) {    browseIndex = Math.max(0, Math.min(browseList.length - 1,
      browseIndex + (e.code === "KeyE" ? 1 : -1)));
    const q = new URLSearchParams(location.search);
    q.set("scene", browseList[browseIndex].dir); q.set("browse", "1");
    location.search = q.toString();
    return;
  }
  if (["ArrowLeft", "ArrowRight", "KeyA", "KeyD", "KeyJ", "KeyZ", "KeyX",
       "KeyK", "Space", "ShiftLeft"].includes(e.code)) e.preventDefault();
});
addEventListener("keyup", e => { keys[e.code] = false; });
addEventListener("blur", () => { for (const k in keys) keys[k] = false; });
addEventListener("pointerdown", unlockAudio);
// 触屏按钮：按下/抬起直接映射到键盘状态（pointer capture 支持多指）
for (const btn of document.querySelectorAll("#touch .tbtn")) {
  const code = btn.dataset.key;
  btn.addEventListener("pointerdown", e => {
    e.preventDefault(); unlockAudio();
    keys[code] = true; try { btn.setPointerCapture(e.pointerId); } catch (x) {}
  });
  const up = e => { keys[code] = false; };
  btn.addEventListener("pointerup", up);
  btn.addEventListener("pointercancel", up);
}

let anim, world, targets, enemy, sceneObj;
const props = [];
const enemies = [];          // enemy 恒为 enemies[0]（默认 ElfKnight）
const projectiles = [];
const pendingSpawns = [];     // scene spawns 里带 delay 的条目
const foeCache = {};         // kind -> {data,textures}
let projectileAssets = null;
let charManifest = null;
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
  routeName = qs.get("route");
  if (!routeName) return null;
  if (!routes) {
    try { routes = await fetchJSON(ROUTES + V); }
    catch (e) { console.warn("routes missing:", e.message); return null; }
  }
  const r = routes.chars && routes.chars[routeName];
  if (!r) return null;
  routeCode = r.code;
  routeStep = Math.max(0, parseInt(qs.get("step") || "0", 10) || 0);
  return r.scenes[routeStep] || null;
}
let story = null;            // ?story=msgsheet/DramaMsg_GWE4：T 键翻页的字幕
let nextScene = null;        // ?next_scene=<dir>：过关后自动切场景
let nextT = 0;
let nextDone = false;
let playerHitbox = null;     // data/web/gwen/hitbox.json
let waveState = null;        // 场景 spawns 的波次状态（无 spawns 场景为 null）
const MAX_ATTACKERS = 2;     // 包夹上限：同时处于 ATTACK 的敌人数量
// 远程敌人：攻击段发射投射物（其余走近战）
const RANGED_KINDS = new Set(["salamander", "mage", "geist", "gargoyle", "elfhunter"]);
const state = {
  name: "IDLE", facing: 1, x: -600, camX: -600, camY: 90,
  hitDone: false, combo: 0, queued: false,
  hp: MAX_HP, invuln: 0,
  y: 0, vy: 0, grounded: true, jumpHeld: false,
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
const WALK_SPEED = 165;
const GRAVITY = 2400;        // px/s²
const JUMP_V = 600;          // px/s → 顶点 75px、滞空 0.5s（30 帧）
const BOUNDS_MARGIN = 40;    // 玩家中心离场景边缘的最小距离

async function loadTex(t) {
  const tex = await new THREE.TextureLoader().loadAsync(DATA + t.file + V);
  tex.flipY = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipMapLinearFilter;
  tex.generateMipmaps = true;
  return tex;
}

function resize() {
  renderer.setSize(innerWidth, innerHeight);
  camera.left = -innerWidth / 2 / ZOOM;
  camera.right = innerWidth / 2 / ZOOM;
  camera.top = innerHeight / 2 / ZOOM;
  camera.bottom = -innerHeight / 2 / ZOOM;
  camera.position.y = state.camY;   // 抬高取景：地面带下移，场景多露一点
  camera.updateProjectionMatrix();
  state.viewW = innerWidth / ZOOM;
  state.viewH = innerHeight / ZOOM;
  state.halfH = state.viewH / 2;
  state.camY = clampCamY(GROUND_Y + state.y + 120);
  drawStory();
}

// 字幕：SD_Font 图集逐格绘制（docs/29），缺字用系统字体兜底；控制码 @w(6) 等不显示
const storyText = t => String(t || "").replace(/@[A-Za-z]+(?:\([^)]*\))?/g, "");
function drawStory() {
  const c = document.getElementById("story");
  if (!story || !c) return;
  const scale = 1.25, pad = 16;
  const lh = story.font.map.metrics.line_height * scale;
  const maxW = Math.min(innerWidth * 0.92, 900) - pad * 2;
  const lines = wrapLines(story.font, storyText(story.entries[story.index].text), maxW, scale);
  c.style.display = "block";
  c.width = Math.ceil(maxW + pad * 2);
  c.height = Math.ceil(lines.length * lh + pad * 2);
  const ctx = c.getContext("2d");
  ctx.clearRect(0, 0, c.width, c.height);
  lines.forEach((ln, i) => drawText(ctx, story.font, ln, pad, pad + i * lh, scale));
  ctx.fillStyle = "#9fe8ff99";
  ctx.font = "12px system-ui";
  ctx.textAlign = "right";
  ctx.fillText(`${story.index + 1}/${story.entries.length}  T`, c.width - pad, c.height - 4);
}

function hideStory() {
  const c = document.getElementById("story");
  if (c) c.style.display = "none";
  story = null;
}

// 路线章首字幕：RE 繁中 msgsheet/DramaMsg_<角色码><章号>（docs/29）
async function loadChapterStory(chapter) {
  const n = parseInt(String(chapter), 10);
  if (!(n >= 1) || !routeCode) return;
  const table = `msgsheet/DramaMsg_${routeCode}${n}`;
  try {
    const idx = await fetchJSON("../../data/web/text/text_index.json" + V);
    const hit = (idx.tables || []).find(t => t.table === table);
    const file = hit ? hit.file : table;
    const t = await fetchJSON("../../data/web/text/" + file + V);
    story = { table: t.table, entries: t.entries, index: 0, font: await loadFont(V) };
    console.log("chapter story:", table, t.entries.length);
    drawStory();
  } catch (e) { console.warn("chapter story skipped:", e.message); }
}

const moving = () => keys.ArrowLeft || keys.ArrowRight || keys.KeyA || keys.KeyD;
const attacking = () => keys.KeyJ || keys.KeyZ || keys.KeyX;
const jumping = () => keys.Space;
const guarding = () => keys.KeyK || keys.ShiftLeft;

const ATTACK_NAMES = ["ATTACK", "ATTACK2", "ATTACK3"];
const ATTACK_RANGE = 130;

function clampPlayerX(x) {
  const b = state.bounds, m = BOUNDS_MARGIN;
  const lo = b.x1 + m, hi = b.x2 - m;
  return lo <= hi ? Math.max(lo, Math.min(hi, x)) : (b.x1 + b.x2) / 2;
}

// 当前 x 处可站立的最高面（脚底高度，相对地面）；prevY 防止从下方穿过单向平台
function groundSupport(x, prevY) {
  let s = 0;
  for (const p of state.platforms) {
    if (x >= p.x1 && x <= p.x2 && prevY >= p.top - 0.5 && p.top > s) s = p.top;
  }
  return s;
}

function beginJump() {
  state.vy = JUMP_V;
  state.grounded = false;
  state.name = "";
  enterState("JUMP");
}

function clampCamX(x) {
  const b = state.bounds, half = state.viewW / 2;
  if (b.x2 - b.x1 <= state.viewW) return (b.x1 + b.x2) / 2;
  return Math.max(b.x1 + half, Math.min(b.x2 - half, x));
}

// 纵向跟随：保留 90 的原始取景偏移（脚底 +120），夹在场景可視范围里
function clampCamY(y) {
  const v = state.vertical;
  if (!v) return 90;
  const half = state.halfH || 225;
  if (v.top - v.bottom <= half * 2) return (v.top + v.bottom) / 2;
  return Math.max(v.bottom + half, Math.min(v.top - half, y));
}

// 场景目标/出口：exits 用 scene 数据 x；可选的 y1/y2 为 scene 数据 y（向下为正）
function checkObjective() {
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
  for (const k in keys) keys[k] = false;   // 锁定输入，停在出口
  setHud();
  flashScreen(0.25);
}

function shake(amp, dur) {
  state.shakeAmp = Math.max(state.shakeAmp, amp);
  state.shakeDur = Math.max(state.shakeDur, dur);
  state.shakeT = Math.max(state.shakeT, dur);
}

function flashScreen(v) { state.flash = Math.max(state.flash, v); }

// 玩家 K.O.：2s 演出——0.35s 淡黑 → 1.0s 时重生（黑屏中）→ 1.3s 起淡出
function startKO() {
  state.ko = true;
  state.koTimer = 2.0;
  state.koRespawned = false;
  state.hp = 0;
  state.invuln = 999;
  state.combo = 0; state.queued = false;
  state.name = "KO";
  anim.play("HURT", { loop: false });
  anim.onEnd = null;
  setHud();
  hud.state.textContent = "K.O.";
  shake(10, 0.5);
  flashScreen(0.5);
  playSfx("ko");
}

function respawnPlayer() {
  state.hp = MAX_HP;
  state.x = clampPlayerX(-600);
  state.y = 0; state.vy = 0; state.grounded = true;
  state.camX = clampCamX(state.x);
  state.camY = clampCamY(GROUND_Y + 120);
  state.invuln = 1.2;
  state.combo = 0; state.queued = false;
  state.name = "";
  setHud();
  enterState("IDLE");
}

function setHud() {
  hud.state.textContent = state.name;
  hud.hp.textContent = "♥".repeat(Math.max(0, state.hp)) + "♡".repeat(MAX_HP - Math.max(0, state.hp));
  if (hud.objective) {
    const o = state.objective;
    hud.objective.textContent = o ? (state.objectiveDone ? "已完成" : o.text || "—")
      : browseList ? `场景 ${browseIndex + 1}/${browseList.length}：${browseList[browseIndex].id}（Q/E 切换）`
      : "—";
  }
}

function enterState(name) {
  if (state.name === name) return;
  state.name = name;
  state.hitDone = false;
  hud.state.textContent = name;
  anim.onEnd = null;   // 防上一段动画的收尾回调串线

  if (name === "IDLE") anim.play("IDLE", { loop: true });
  else if (name === "WALK") anim.play("WALK", { loop: true });
  else if (name === "GUARD") anim.play(anim.anims.GUARD ? "GUARD" : "IDLE", { loop: true });
  else if (name === "HURT") {
    anim.play("HURT", { loop: false });
    anim.onEnd = () => {
      if (state.name !== "HURT") return;
      state.name = "";
      enterState(moving() ? "WALK" : "IDLE");
    };
  } else if (name === "JUMP") {
    anim.play("JUMP", { loop: false });   // 12 帧姿态播完即定格，落地由物理判定
  } else if (name.startsWith("ATTACK")) {
    anim.play(name, { loop: false });
    anim.onEnd = () => {
      if (state.name !== name) return;
      state.name = "";
      if (state.queued && state.combo < ATTACK_NAMES.length) {
        state.queued = false;
        enterState(ATTACK_NAMES[state.combo]);
      } else {
        state.combo = 0;
        state.queued = false;
        enterState(moving() ? "WALK" : "IDLE");
      }
    };
  }
}

function startCombo() {
  state.combo = 0;
  state.queued = false;
  enterState(ATTACK_NAMES[0]);
}

function playerBoxes(role) {
  if (!playerHitbox || !anim.anim) return [];
  return boxesAt(playerHitbox, state.name, anim.segIndex,
    anim.anim.segs[anim.segIndex], role, state.x, GROUND_Y + state.y, state.facing);
}

function attackHitbox() {
  const u = union(playerBoxes("hit"));
  if (u) return u;
  const y1 = GROUND_Y + state.y, y2 = y1 + 185;
  return state.facing > 0
    ? { x1: state.x - 10, x2: state.x + ATTACK_RANGE, y1, y2 }
    : { x1: state.x - ATTACK_RANGE, x2: state.x + 10, y1, y2 };
}

function playerBodyBox() {
  if (!playerHitbox || !anim.anim) return {
    x1: state.x - 40, x2: state.x + 40,
    y1: GROUND_Y + state.y, y2: GROUND_Y + state.y + 180,
  };
  const u = union(hurtBoxes(playerHitbox, state.name, anim.segIndex,
    anim.anim.segs[anim.segIndex], state.x, GROUND_Y + state.y, state.facing));
  if (u) return u;
  return { x1: state.x - 40, x2: state.x + 40,
           y1: GROUND_Y + state.y, y2: GROUND_Y + state.y + 180 };
}

function hurtPlayer() {
  if (state.clearing) return;
  if (state.invuln > 0 || state.name === "HURT" || state.ko) return;
  state.hp -= 1;
  state.invuln = 1.1;
  playSfx("hurt");
  shake(6, 0.3);
  flashScreen(0.18);
  if (state.hp <= 0) { startKO(); return; }
  setHud();
  state.name = "";
  enterState("HURT");
}

// 波次敌人死亡记账（玩家攻击与测试钩子共用）
function onEnemyKilled(e) {
  if (e.waveIndex !== undefined && waveState) {
    waveState.alive = Math.max(0, waveState.alive - 1);
    e.removeAt = Math.max(1.2, (e.anims.DIE ? e.anims.DIE.frames / 60 : 0) + 0.2);
  }
}

function step(dt) {
  window.__dbg.steps++;
  state.invuln = Math.max(0, state.invuln - dt);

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
      playSfx("kill");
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
          location.search = q.toString();
        }
      }
    }
  }

  const busy = state.ko || state.name === "HURT" || state.name.startsWith("ATTACK");
  const jumpNow = jumping();

  // 输入 → 状态（JUMP 为滞空状态，落地前不响应其它切换）
  if (state.name !== "JUMP") {
    if (!busy) {
      if (attacking()) startCombo();
      else if (jumpNow && !state.jumpHeld && state.grounded) beginJump();
      else if (guarding()) enterState("GUARD");
      else if (moving()) enterState("WALK");
      else enterState("IDLE");
    } else if (state.name.startsWith("ATTACK") && attacking()) {
      // 连段：攻击中段再按可接下一段
      if (!state.queued && anim.progress > 0.45 &&
          state.combo < ATTACK_NAMES.length - 1) {
        state.queued = true;
        state.combo += 1;
      }
    }
  }
  state.jumpHeld = jumpNow;

  // 移动（攻击/受击/防御时不能走；滞空可小幅空中控制）
  let dir = 0;
  if (keys.ArrowLeft || keys.KeyA) dir -= 1;
  if (keys.ArrowRight || keys.KeyD) dir += 1;
  if ((state.name === "WALK" || state.name === "JUMP") && dir) {
    state.facing = dir;
    state.x += dir * WALK_SPEED * (state.name === "JUMP" ? 0.7 : 1) * dt;
  } else if (state.name.startsWith("ATTACK") && dir) {
    state.facing = dir;   // 攻击中可转向，不位移
  }
  state.x = clampPlayerX(state.x);

  // 垂直物理：地面/平台支撑 + 重力
  const prevY = state.y;
  if (state.grounded) {
    const s = groundSupport(state.x, state.y + 0.1);
    if (s >= state.y - 0.01) { state.y = s; state.vy = 0; }
    else { state.grounded = false; state.vy = 0; }   // 走下台阶/走出平台 → 开始下落
  }
  if (!state.grounded) {
    state.vy -= GRAVITY * dt;
    state.y += state.vy * dt;
    if (state.vy <= 0) {
      const s = groundSupport(state.x, prevY);
      if (state.y <= s) {
        state.y = s; state.vy = 0; state.grounded = true;
        if (state.name === "JUMP") {
          state.name = "";
          enterState(moving() ? "WALK" : "IDLE");
        }
      }
    }
  }

  anim.setFlip(state.facing);
  anim.update(dt * 60);

  // 玩家攻击判定：水晶 + 物件 + 所有敌人
  if (state.name.startsWith("ATTACK") && !state.hitDone) {
    const p = anim.progress;
    if (p >= 0.3 && p <= 0.72) {
      state.hitDone = true;
      const abox = attackHitbox();
      targets.hitCheck(abox);
      for (const p of props) {
        if (p.takeHit(abox)) {
          targets.score += 1;
          targets.onScore?.(targets.score);
        }
      }
      for (const e of enemies) {
        const r = e.takeHit(abox, state.x);
        if (r === "kill") {
          targets.score += 2; targets.onScore?.(targets.score);
          targets.burst(e.x, GROUND_Y + 90);
          targets.burst(e.x, GROUND_Y + 55);
          shake(5, 0.22);
          flashScreen(0.3);
          playSfx("kill");
          onEnemyKilled(e);
        } else if (r === "hit") {
          targets.score += 1; targets.onScore?.(targets.score);
          playSfx("hit");
        }
      }
    }
  }

  // 场景出生里带延迟的条目到点生成
  for (let i = pendingSpawns.length - 1; i >= 0; i--) {
    const p = pendingSpawns[i];
    p.delay -= dt;
    if (p.delay <= 0) {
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
      scene.remove(e.anim.group);
      enemies.splice(i, 1);
      if (enemy === e) enemy = enemies[0] || null;
    }
  }
  if (waveState && !waveState.done) {
    if (waveState.timer > 0) {
      waveState.timer -= dt;
      if (waveState.timer <= 0) {
        const next = waveState.index + 1;
        if (waveState.groups[next] && waveState.groups[next].length) startWave(next);
        else waveState.done = true;
      }
    } else if (!waveState.advancing && waveState.alive === 0 && waveState.pending === 0) {
      const next = waveState.index + 1;
      if (waveState.groups[next] && waveState.groups[next].length) {
        waveState.advancing = true; waveState.timer = 0.9;
      } else waveState.done = true;
    }
  }

  // 场景目标/出口触发
  checkObjective();

  // 敌人 AI（包夹上限：同时 ATTACK 的不超过 MAX_ATTACKERS）+ 远程投射物
  let attackers = enemies.filter(e => e.state === "ATTACK").length;
  const pb = playerBodyBox();
  for (const e of enemies) {
    const wasAttacking = e.state === "ATTACK";
    e.update(dt, state.x, !state.clearing && (wasAttacking || attackers < MAX_ATTACKERS));
    if (!wasAttacking && e.state === "ATTACK") attackers++;
    if (e.consumeShot()) fireProjectile(e);
    const ebox = e.activeAttackBox();
    if (ebox) {
      if (!(pb.x2 < ebox.x1 || pb.x1 > ebox.x2 || pb.y2 < ebox.y1 || pb.y1 > ebox.y2)) {
        if (state.name === "GUARD") {
          state.invuln = 0.4; playSfx("guard"); flashScreen(0.1);
        } else hurtPlayer();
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
        if (state.name === "GUARD") {
          state.invuln = 0.4; playSfx("guard"); flashScreen(0.1);
        } else hurtPlayer();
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
    if (done) { scene.remove(p.anim.group); projectiles.splice(i, 1); }
  }

  anim.group.position.set(state.x, GROUND_Y + 27 + state.y, 0);
  state.camX += (state.x - state.camX) * Math.min(1, dt * 6);
  state.camX = clampCamX(state.camX);
  const camTargetY = clampCamY(GROUND_Y + state.y + 120);
  state.camY += (camTargetY - state.camY) * Math.min(1, dt * 6);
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
  world.update(state.camX, state.x);
  if (sceneObj) sceneObj.update(state.camX, dt);
  targets.update(dt);
  for (const p of props) p.update(dt);
  window.__game_x = state.x;
}

function render() { renderer.render(scene, camera); }

// 下一关纹理预热：过关后整页重载，HTTP 缓存命中可缩短黑屏
async function prefetchScene(id) {
  if (!id) return;
  try {
    const base = "../../data/web/scenes/" + (await sceneDirOf(id)) + "/";
    const d = await fetchJSON(base + "scene.json" + V);
    await Promise.all((d.textures || []).filter(Boolean)
      .map(t => fetch(base + t.file + V).catch(() => {})));
  } catch (e) { /* 预热失败不影响主流程 */ }
}

// 从 manifest 取角色目录，构造绝对数据目录
async function loadManifest() {
  try {
    const m = await fetchJSON(MANIFEST + V);
    // 合并 docs/28 的增量角色清单（目录字段统一成 basename）
    try {
      const c = await fetchJSON("../../data/web/characters_manifest.json" + V);
      const have = new Set((m.characters || []).map(x => x.id));
      for (const ch of c.characters || []) {
        if (!have.has(ch.id)) m.characters.push({ ...ch, dir: String(ch.dir).split("/").pop() });
      }
    } catch (e) { /* 增量清单缺失时退回基础清单 */ }
    return m;
  } catch (e) { return null; }
}

async function loadChar(dir) {
  const base = "../../data/web/" + dir + "/";
  const data = await fetchJSON(base + dir + ".json" + V);
  let hitbox = null;
  try {
    const r = await fetch(base + "hitbox.json" + V, { cache: "no-store" });
    if (r.ok) hitbox = await r.json();
  } catch (e) { /* 无命中盒数据的角色走固定盒 fallback */ }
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
  return { data, textures: texs, hitbox };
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

async function spawnEnemy(kind, x, height = 0) {
  if (!foeCache[kind]) {
    const pick = charManifest && charManifest.characters &&
      charManifest.characters.find(c => c.id === kind);
    if (!pick) throw new Error("unknown foe: " + kind);
    foeCache[kind] = await loadChar(String(pick.dir).split("/").pop());
  }
  const ch = foeCache[kind];
  const ranged = RANGED_KINDS.has(kind);
  if (ranged) await loadProjectileAssets();
  const e = new Enemy(ch.data, ch.textures, scene, x, 10, {
    kind, ranged, height, hitbox: ch.hitbox, groundAt: (px, py) => groundSupport(px, py),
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
  const x = e.x + e.facing * 55, y = GROUND_Y + 40;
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
  spawnEnemy(entry.kind, entry.x, entry.y)
    .then(e => {
      e.waveIndex = entry.waveIndex;
      if (waveState) { waveState.pending--; waveState.alive++; }
    })
    .catch(e => {
      console.warn("spawn failed:", e);
      if (waveState) waveState.pending--;
    });
}

function startWave(index) {
  const entries = waveState.groups[index] || [];
  waveState.index = index;
  waveState.alive = 0;
  waveState.pending = 0;
  waveState.timer = 0;
  waveState.advancing = false;
  for (const entry of entries) {
    waveState.pending++;
    if (entry.delay > 0) pendingSpawns.push(entry);
    else waveSpawnNow(entry);
  }
}

function queueSceneSpawns(spawns, groundY) {
  const groups = [];
  let queued = 0;
  for (const sp of spawns) {
    const kind = spawnKindOf(sp);
    if (!kind) continue;
    const waveIndex = Number.isInteger(sp.wave) ? sp.wave : 0;
    const entry = { kind, x: sp.x, y: sceneSpawnHeight(sp, groundY),
                    delay: (sp.delay_frames || 0) / 60, waveIndex };
    (groups[waveIndex] || (groups[waveIndex] = [])).push(entry);
    queued++;
  }
  if (!queued) { waveState = null; return 0; }
  waveState = { groups, index: -1, alive: 0, pending: 0, timer: 0,
                advancing: false, done: false };
  let first = 0;
  while (first < groups.length && !groups[first]) first++;
  startWave(first);
  return queued;
}

// 把场景数据写进运行时状态（bounds/平台/目标/出口/玩家出生）
function applySceneData(obj) {
  const b = obj.bounds;
  state.bounds = { x1: b.x1, x2: b.x2 };
  state.vertical = (b.y_top !== undefined && b.y_bottom !== undefined)
    ? { top: -b.y_top, bottom: -b.y_bottom } : null;
  // 平台 top 用场景数据坐标（y 向下为正，负值在地面之上）→ 运行时取反为高度
  state.platforms = (obj.data.platforms || []).map(p => ({
    x1: p.x1, x2: p.x2, top: -p.top,
  }));
  const sd = obj.data;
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
  state.camX = clampCamX(state.x);
  state.camY = clampCamY(GROUND_Y + state.y + 120);
}

// 路线切关（不重载整页）：黑屏加载 → 换场景/清敌人/重排出生 → 更新 URL 与 HUD
async function switchRouteScene(id) {
  if (state.switching) return;
  state.switching = true;
  state.clearing = false;
  state.fade = 1;
  try {
    const dir = await sceneDirOf(id);
    let obj = null;
    for (let i = 0; i < 3 && !obj; i++) {
      try { obj = await loadScene(dir, V); }
      catch (e) { if (i === 2) throw e; await new Promise(r => setTimeout(r, 300)); }
    }
    scene.remove(sceneObj.root);
    sceneObj.dispose();
    sceneObj = obj;
    scene.add(obj.root);
    obj.root.position.y = 0;
    window.__sceneLoaded = obj.id + ":" + obj.layers.length;
    console.log("scene loaded:", obj.id, obj.layers.length, "layers");
    for (const e of enemies) scene.remove(e.anim.group);
    enemies.length = 0; enemy = null;
    for (const p of projectiles) scene.remove(p.anim.group);
    projectiles.length = 0;
    for (const p of props) scene.remove(p.anim.group);
    props.length = 0;
    pendingSpawns.length = 0; waveState = null;
    const rr = routes.chars[routeName];
    routeStep++;
    const nextE = rr.scenes[routeStep + 1];
    nextScene = nextE ? nextE.id : null;
    applySceneData(obj);
    if (obj.data.spawns && obj.data.spawns.length)
      queueSceneSpawns(obj.data.spawns, obj.groundY ?? 0);
    const prev = rr.scenes[routeStep - 1], curr = rr.scenes[routeStep];
    if (curr && prev && prev.chapter !== curr.chapter) loadChapterStory(curr.chapter);
    state.clearing = false; state.clearT = 0; state.clearDone = false;
    state.objectiveDone = false; state.fade = 0;
    nextDone = false; nextT = 0;
    window.__stageClear = false;
    const q = new URLSearchParams(location.search);
    q.set("route", routeName);
    q.set("step", String(routeStep));
    q.set("scene", obj.data.id || id);
    history.replaceState(null, "", location.pathname + "?" + q.toString());
    setTimeout(() => prefetchScene(nextScene), 400);
  } catch (e) {
    console.warn("route switch failed:", e);
    state.fade = 0;
    // 保留当前场景，回到过关态以便下一帧重试切关
    state.clearDone = true; state.clearing = true; state.clearT = 1.2;
    nextDone = false; nextT = 0;
  } finally {
    state.switching = false;
  }
}

async function init() {
  let data;
  try {
    data = await fetchJSON(DATA + charId + ".json" + V);
  } catch (e) {
    // 未知 ?char= 回退 Gwen，保证首屏可玩
    charId = "gwen"; DATA = "../../data/web/gwen/";
    data = await fetchJSON(DATA + "gwen.json" + V);
  }
  document.title = "Odin Sphere Port — " + charId;
  try {
    const r = await fetch(DATA + "hitbox.json" + V, { cache: "no-store" });
    if (r.ok) playerHitbox = await r.json();
  } catch (e) { console.log("player hitbox skipped:", e.message); }
  const textures = await Promise.all(data.textures.map(t => t ? loadTex(t) : null));

  anim = new AnimPlayer(data, textures, 200);   // 玩家总在敌人之上
  anim.group.name = "player";
  scene.add(anim.group);
  anim.play("IDLE", { loop: true });

  world = new World(scene);

  // 场景背景：优先 kind9 整关场景（data/web/scenes/stage_manifest.json），缺失则用程序化天幕
  const routeNow = await routeScene();
  const sceneId = routeNow ? routeNow.id : (qs.get("scene") || "area04_a04");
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
      console.log("scene fallback to procedural sky:", e.message);
      sceneObj = null;
    }
  }
  if (sceneObj) applySceneData(sceneObj);
  targets = new Targets(scene);
  targets.onScore = s => hud.score.textContent = String(s);
  let enemyData = data, enemyTexs = textures, enemyName = "gwen(镜像)";
  const manifest = await loadManifest();
  charManifest = manifest;
  const routeNext = routeName && routes && routes.chars[routeName]
    ? routes.chars[routeName].scenes[routeStep + 1] : undefined;
  nextScene = routeName ? (routeNext ? routeNext.id : null)
    : (qs.get("next_scene") || (sceneObj && sceneObj.data.next_scene) || null);
  // 路线进新章：显示该章 RE 繁中字幕（T 翻页，末页 T 关闭）
  if (!qs.get("story") && routeName && routes && routes.chars[routeName]) {
    const rr = routes.chars[routeName];
    const curr = rr.scenes[routeStep];
    const prev = routeStep > 0 ? rr.scenes[routeStep - 1] : null;
    if (curr && (!prev || prev.chapter !== curr.chapter)) await loadChapterStory(curr.chapter);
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
  const storyPath = qs.get("story");
  if (storyPath) {    try {
      const idx = await (await fetch("../../data/web/text/text_index.json" + V,
        { cache: "no-store" })).json();
      const hit = (idx.tables || []).find(t => t.table === storyPath);
      const file = hit ? hit.file : storyPath;
      const t = await (await fetch("../../data/web/text/" + file + V,
        { cache: "no-store" })).json();
      story = { table: t.table, entries: t.entries, index: 0, font: await loadFont(V) };
      drawStory();
    } catch (e) { console.warn("story load failed:", e); }
  }
  if (sceneObj && Array.isArray(sceneObj.data.spawns) && sceneObj.data.spawns.length) {
    // 有场景出生数据时按数据放置；未映射的 class/name 跳过并在 console 里可见
    const queued = queueSceneSpawns(sceneObj.data.spawns, sceneObj.groundY ?? 0);
    console.log("scene spawns:", queued + "/" + sceneObj.data.spawns.length);
  } else {
  const pick = manifest && manifest.characters &&
    (manifest.characters.find(c => c.id === "elfknight")
      || manifest.characters.find(c => c.id === "brigand")
      || manifest.characters[0]);
  let enemyHitbox = null;
  if (pick) {
    try {
      const ch = await loadChar(pick.dir);
      enemyData = ch.data; enemyTexs = ch.textures; enemyName = pick.id;
      enemyHitbox = ch.hitbox;
    } catch (e) { console.warn("enemy load failed, fallback:", e); }
  }
  enemy = new Enemy(enemyData, enemyTexs, scene, -180, 10, { kind: enemyName, hitbox: enemyHitbox });
  enemies.push(enemy);
  foeCache[enemyName] = { data: enemyData, textures: enemyTexs, hitbox: enemyHitbox };
  enemy.name = enemyName;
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

  window.__scene = scene;   // 调试用
  setHud();
  resize();
  addEventListener("resize", resize);
  document.getElementById("loading")?.classList.add("hide");
  setTimeout(() => prefetchScene(nextScene), 1200);   // 预热下一关纹理
  window.__ready = true;
}

let last = performance.now(), acc = 0;
window.__frozen = false;
window.__dbg = { frames: 0, steps: 0 };

function frame() {
  requestAnimationFrame(frame);
  const now = performance.now();   // 不用 rAF 参数：某些环境时间戳会滞后
  if (!window.__ready) { last = now; return; }
  window.__dbg.frames++;
  if (window.__frozen) { last = now; render(); return; }
  let dt = (now - last) / 1000;
  last = now;
  if (dt > 0.25) dt = 0.25;
  acc += dt;
  let n = 0;
  while (acc >= 1 / 60 && n < 15) {
    step(1 / 60);
    acc -= 1 / 60;
    n++;
  }
  if (n === 15) acc = 0;
  render();
}

// 确定性测试钩子（CDP / 自动化）
window.__test = {
  setKey(code, v) { keys[code] = v; },
  freeze(v) { window.__frozen = v; acc = 0; },
  place(x, y = 0) {
    state.x = clampPlayerX(x);
    state.y = y; state.vy = 0;
    state.grounded = y <= groundSupport(state.x, y + 0.1) + 0.01;
    state.camX = clampCamX(state.x);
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
  sfx() { return sfxStats(); },
  renderInfo() { return { ...renderer.info.render }; },
  bounds() { return { ...state.bounds }; },
  sceneAnim() {
    const a = sceneObj && sceneObj.animLayers;
    return a ? { layers: a.length, idx: a.slice(0, 4).map(x => x.anim.idx),
      times: a.slice(0, 4).map(x => x.anim.times.length),
      moved: a.filter(x => x.anim.idx !== 0).length } : null;
  },
  route() {
    return routeName ? { name: routeName, step: routeStep, next: nextScene,
      scene: sceneObj ? sceneObj.id : null,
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
      spawns: sceneObj && sceneObj.data.spawns ? sceneObj.data.spawns.length : 0,
      pending: pendingSpawns.length,
    };
  },
  wave() {
    return waveState ? { index: waveState.index, alive: waveState.alive,
      pending: waveState.pending, done: waveState.done } : null;
  },
  setSpawns(list) {
    for (const e of enemies) scene.remove(e.anim.group);
    enemies.length = 0; enemy = null;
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
  story() {
    return story ? { table: story.table, count: story.entries.length,
      index: story.index, text: story.entries[story.index].text } : null;
  },
  spawnEnemy(kind, x, height = 0) {
    return spawnEnemy(kind, x, height).then(() => enemies.length);
  },
  clearEnemies() {
    for (const e of enemies) scene.remove(e.anim.group);
    enemies.length = 0; enemy = null;
    return 0;
  },
  clearProjectiles() {
    for (const p of projectiles) scene.remove(p.anim.group);
    projectiles.length = 0;
    return 0;
  },
  clearProps() {
    for (const p of props) scene.remove(p.anim.group);
    props.length = 0;
    return 0;
  },
  advance(n) {
    for (let i = 0; i < n; i++) step(1 / 60);
    render();
    return {
      state: state.name, x: state.x, facing: state.facing,
      score: targets.score, progress: anim.progress, hp: state.hp,
      y: state.y, vy: state.vy, grounded: state.grounded, camX: state.camX,
      camY: state.camY, objectiveDone: state.objectiveDone,
      clearDone: state.clearDone,
      enemy: enemy ? { x: enemy.x, y: enemy.y, state: enemy.state, hp: enemy.hp, kind: enemy.kind } : null,
      enemies: enemies.map(e => ({ kind: e.kind, x: e.x, y: e.y, state: e.state, hp: e.hp })),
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
    state.name = "";
    state.x = clampPlayerX(-600);
    state.camX = clampCamX(state.x);
    state.camY = clampCamY(GROUND_Y + 120);
    state.objectiveDone = false;
    pendingSpawns.length = 0;
    state.facing = 1; state.hitDone = false; state.combo = 0;
    state.queued = false; state.hp = MAX_HP; state.invuln = 0;
    state.y = 0; state.vy = 0; state.grounded = true; state.jumpHeld = false;
    sceneObj?.animReset?.();
    state.ko = false; state.koTimer = 0; state.koRespawned = false;
    state.fade = 0; state.flash = 0;
    state.shakeT = 0; state.shakeAmp = 0; state.shakeDur = 0;
    camera.position.y = state.camY;
    if (fadeEl) fadeEl.style.opacity = 0;
    if (flashEl) flashEl.style.opacity = 0;
    for (const k of Object.keys(keys)) keys[k] = false;
    targets.reset?.();
    for (const p of props) {
      p.state = "IDLE"; p.hp = 1; p.timer = 0;
      p.anim.group.visible = true; p.play("IDLE", true);
    }
    // 清掉测试/演示中额外生成的敌人与投射物，恢复默认单敌人基线
    for (let i = projectiles.length - 1; i >= 0; i--) scene.remove(projectiles[i].anim.group);
    projectiles.length = 0;
    while (enemies.length > 1) scene.remove(enemies.pop().anim.group);
    for (const e of enemies) {
      e.x = e.spawnX; e.facing = -1; e.hp = e.maxHp;
      e.y = e.spawnY; e.vy = 0;
      e.cool = 0; e.iframe = 0; e.kbv = 0; e.patrolDir = 1;
      e.state = ""; e.anim.group.visible = true;
      e.setState("IDLE");
    }
    setHud();
    enterState("IDLE");
  },
};

init().then(() => requestAnimationFrame(frame)).catch(e => {
  console.error(e);
  const el = document.getElementById("loading");
  if (el) el.textContent = "加载失败：" + e.message;
});
