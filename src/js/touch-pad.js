// v2.0 grimoire touch layer (docs/136 §5, direction A "Grimoire Filigree").
//
// v2.0 keeps every v1.7 id/dataset/geometry contract and swaps the plain
// v1.7 glass discs for inline-SVG filigree: an antique-bronze double ring,
// four cardinal diamond tips, wing/wind/crest relics and a real Psypher
// crystal cut from the skill-ring atlas. No image files are added; the only
// external art is the existing `data/web/skill-ring/atlas.webp` frame and
// (optionally) a loot icon the heal capsule may receive from game.js.
// Five hero palettes live in book-theme.js and tint the same art through
// --book-accent / --book-glow / --book-deep.
//
// Two thumb zones:
//  * Left: an invisible floating stick. Press anywhere in the left 45% of the
//    viewport (above the bottom action strip) and a soft ring + knob appear
//    under the finger; drag emits ArrowLeft/Right/Up/Down, release fades it.
//    `state.stickMode="fixed"` keeps the legacy visible pad + four keys.
//  * Right: one big `攻` and a compact arc of `跳`/`闪`/`挡`. Three contextual
//    slots live outside that arc and each has zero footprint when inactive:
//      - `phozonKey` (44–52px): ONE merged slot. Floating Phozons → purple
//        `吸` (KeyV); a sapling in reach while holding Phozons → gold-green
//        `灌` (KeyB); neither → fully hidden.
//      - `skillKey`: the equipped shortcut psypher skill (KeyC) with its
//        name + PP cost; muted when PP is short. Combat rooms only.
//      - `rageKey` (48px): pulsing `狂` above the arc only at a full gauge.
//    Safe zones (villages, rest rooms, rooms without a live enemy) unload
//    `挡`/`闪`/`skillKey` so the hand-drawn art stays unobstructed.
//  * Top-right: a light column of `物` / `術` / `⏸`. The minimap is anchored
//    above `#ringKey` by hud.js, so ring stays the lowest item of this column.
//
// Every keyed control still carries `.tbtn[data-key]` with the same logical
// codes as the keyboard, so gameplay, lessons and menus need no second path.
//
// Storage `odin.touchpad.1` is backward compatible: old `preset`, `size`,
// `opacity`, `custom` coordinates survive; a missing stickMode now means
// "float" (v1.5 defaulted to fixed), while an explicitly saved "fixed"
// stays fixed so existing users keep their visible pad.

import {applyBookTheme} from "./book-theme.js";

const STORE = "odin.touchpad.1";
const DIRS = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];
const PRESETS = ["fan", "compact", "left"];

const defaults = () => ({
  preset: "fan",
  size: 1,
  opacity: 0.9,
  stickMode: "float", // v1.6 default; "fixed" keeps the visible pad
  custom: {},
});

function readStore() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE));
    if (!saved || typeof saved !== "object") return defaults();
    const out = defaults();
    if (PRESETS.includes(saved.preset)) out.preset = saved.preset;
    if (Number.isFinite(saved.size)) out.size = Math.max(0.65, Math.min(1.5, saved.size));
    if (Number.isFinite(saved.opacity)) out.opacity = Math.max(0.25, Math.min(1, saved.opacity));
    // Migration: only an explicit old "fixed" is honoured, anything else
    // (including a missing key) becomes the new float default.
    if (saved.stickMode === "fixed") out.stickMode = "fixed";
    if (saved.custom && typeof saved.custom === "object") {
      for (const [id, p] of Object.entries(saved.custom)) {
        if (Number.isFinite(p?.x) && Number.isFinite(p?.y)) out.custom[id] = { x: p.x, y: p.y };
      }
    }
    return out;
  } catch { return defaults(); }
}

function writeStore(state) {
  try { localStorage.setItem(STORE, JSON.stringify(state)); } catch {}
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// Guarded DOM writers for the v2.0 dirty diff: an unchanged model must issue
// zero DOM, zero style and zero layout work from the rAF sync path.
const setClass = (el, name, on) => {
  if (el.classList.contains(name) !== !!on) el.classList.toggle(name, on);
};
const setHidden = (el, on) => { if (el.hidden !== !!on) el.hidden = !!on; };
const setText = (el, text) => {
  if (el && el.textContent !== String(text)) el.textContent = String(text);
};
const setKey = (el, key) => { if (el.dataset.key !== key) el.dataset.key = key; };
const setAria = (el, label) => {
  if (el.getAttribute("aria-label") !== label) el.setAttribute("aria-label", label);
};
const skillKeyOf = slot => slot ? slot.name + "|" + slot.cost + "|" + slot.ready : "-";

// Persistent combat keys, ergonomic arc around the big attack key:
// 跳 sits almost straight above (282°) for the upward thumb flick, 闪 on the
// upper-left diagonal (225°) and 挡 on the left (185°).
const FAN = [
  { id: "jumpKey", code: "Space", label: "跳", angle: 282, aria: "跳跃" },
  { id: "dodgeKey", code: "KeyL", label: "闪", angle: 225, aria: "回避" },
  { id: "guardKey", code: "KeyK", label: "挡", angle: 185, aria: "格挡" },
];
// Contextual slots (v1.7), each hidden with zero footprint until the game
// offers it. `kind` picks the physical size and accent colour.
const CONTEXTUAL = [
  { id: "phozonKey", code: "KeyV", label: "吸", angle: 180, aria: "魔素：吸收或釋放", kind: "phozon" },
  { id: "skillKey", code: "KeyC", label: "技", angle: 225, aria: "快捷魔晶技能", kind: "skill" },
  { id: "rageKey", code: "KeyR", label: "狂", angle: 270, aria: "狂暴化", kind: "rage" },
];
// Top-right light row: listKey, ringKey, then the settings seal. ringKey is
// the minimap anchor in hud.js (the map is drawn just above its top edge),
// so the row stays below the minimap and below the native #pause. v2.0
// restores the gear because the 操作設定 card (and its 畫質 switch) needs a
// visible entry; v1.6 had removed it.
const TOPBAR = [
  { id: "listKey", label: "術", aria: "魔晶技能列表", kind: "list" },
  { id: "ringKey", label: "物", aria: "道具环", kind: "ring" },
  { id: "settingsKey", label: "⚙", aria: "畫質與按鍵設定", kind: "settings" },
];

// Inline filigree art. Every path uses a 0..100 square and is stretched to
// the button box; all strokes are hairline so the disc still feathers into
// the painted background. Colours stay antique bronze except the skill ring,
// which takes the active hero crystal accent from --book-accent.
const ART = Object.freeze({
  attack: `<circle cx="50" cy="50" r="47.5" fill="none" stroke="rgba(240,212,146,.74)" stroke-width="1.2"/>
    <circle cx="50" cy="50" r="42.5" fill="none" stroke="rgba(232,199,126,.4)" stroke-width=".7"/>
    <polygon points="50,1 53.2,6 50,10 46.8,6" fill="rgba(252,232,180,.92)"/>
    <polygon points="50,99 53.2,94 50,90 46.8,94" fill="rgba(252,232,180,.86)"/>
    <polygon points="1,50 6,46.8 10,50 6,53.2" fill="rgba(252,232,180,.8)"/>
    <polygon points="99,50 94,46.8 90,50 94,53.2" fill="rgba(252,232,180,.8)"/>
    <path d="M33 74 L72 35 M62 31 L75 31 L75 44" fill="none" stroke="rgba(255,230,180,.3)" stroke-width="1.6" stroke-linecap="round"/>`,
  jumpKey: `<circle cx="50" cy="50" r="46" fill="none" stroke="rgba(238,208,150,.62)" stroke-width="1.1"/>
    <path d="M28 57 Q40 38 50 33 Q60 38 72 57 M36 63 Q50 47 64 63 M44 69 Q50 59 56 69" fill="none" stroke="rgba(252,236,204,.38)" stroke-width="1.3" stroke-linecap="round"/>`,
  dodgeKey: `<circle cx="50" cy="50" r="46" fill="none" stroke="rgba(238,208,150,.56)" stroke-width="1.1"/>
    <path d="M27 43 Q50 39 73 43 M31 53 Q52 49 75 53 M37 63 Q54 59 69 63" fill="none" stroke="rgba(186,230,255,.36)" stroke-width="1.3" stroke-linecap="round"/>`,
  guardKey: `<circle cx="50" cy="50" r="46" fill="none" stroke="rgba(238,208,150,.56)" stroke-width="1.1"/>
    <path d="M50 27 L66 33 V51 Q66 63 50 71 Q34 63 34 51 V33 Z" fill="none" stroke="rgba(246,220,172,.4)" stroke-width="1.4"/>
    <path d="M50 36 V62" fill="none" stroke="rgba(246,220,172,.26)" stroke-width="1"/>`,
  skill: `<circle cx="50" cy="50" r="46" fill="none" stroke="var(--book-accent,#8fd8ff)" stroke-opacity=".62" stroke-width="1.2"/>
    <circle cx="50" cy="50" r="40.5" fill="none" stroke="var(--book-accent,#8fd8ff)" stroke-opacity=".24" stroke-width=".8" stroke-dasharray="3.5 3"/>`,
  rage: `<circle cx="50" cy="50" r="46" fill="none" stroke="rgba(255,212,118,.8)" stroke-width="1.4"/>
    <circle cx="50" cy="50" r="40" fill="none" stroke="rgba(255,152,72,.5)" stroke-width="1" stroke-dasharray="5 3"/>`,
  phozonAbsorb: `<circle cx="50" cy="50" r="45" fill="none" stroke="rgba(214,170,255,.68)" stroke-width="1.2"/>
    <polygon points="50,8 55,45 92,50 55,55 50,92 45,55 8,50 45,45" fill="rgba(200,156,255,.22)" stroke="rgba(226,198,255,.62)" stroke-width=".8"/>`,
  phozonEmit: `<circle cx="50" cy="50" r="45" fill="none" stroke="rgba(166,228,128,.62)" stroke-width="1.2"/>
    <path d="M50 78 V46 M50 58 Q37 51 32 62 M50 53 Q63 45 69 56 M50 64 Q39 65 34 74 M50 69 Q61 70 66 79" fill="none" stroke="rgba(218,248,180,.46)" stroke-width="1.4" stroke-linecap="round"/>`,
  top: `<circle cx="50" cy="50" r="44" fill="none" stroke="rgba(234,202,130,.56)" stroke-width="1"/>
    <circle cx="50" cy="50" r="38.5" fill="none" stroke="rgba(234,202,130,.28)" stroke-width=".8" stroke-dasharray="2.6 3.4"/>`,
});

function art(body, cls = "") {
  return '<svg class="book-art' + (cls ? " " + cls : "")
    + '" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" focusable="false">'
    + body + "</svg>";
}

export function mountTouchPad({
  onKey,
  accept,
  onSettings,
  onBag,
  onPowers,
  onPause,
  onWorldTap,
  hero = null,
  viewport = () => ({ w: innerWidth, h: innerHeight }),
} = {}) {
  const root = document.getElementById("touch");
  if (!root) return null;
  let state = readStore();
  let editing = false;
  let drag = null;
  let suspended = false;
  let contextual = { canAbsorb: false, canEmit: false, canRage: false };
  let skillSlot = null; // {name, pp, ready} from game.js
  let combatOn = true; // safe zones flip this off (挡/闪/技 unloaded)
  let lastWorldTap = null;
  const keyIn = (code, down, id, cancelled) => onKey?.(code, down, id, cancelled);

  // 1. Build the controls once. Ids are the contract used by tools and game.js.
  root.replaceChildren();
  // v2.0 crystal palette + atlas URL. The atlas path follows import.meta.url,
  // so the page can sit under any mount; the page owns the data version.
  applyBookTheme(hero);
  function setAtlasVersion(version) {
    try {
      const atlas = new URL("../../data/web/skill-ring/atlas.webp", import.meta.url);
      if (version) atlas.searchParams.set("v", String(version));
      root.style.setProperty("--book-atlas", 'url("' + atlas.href + '")');
    } catch {}
  }
  setAtlasVersion(typeof location !== "undefined"
    ? new URLSearchParams(location.search).get("v") : null);
  root.classList.toggle("float-stick", state.stickMode === "float");

  const stick = document.createElement("div");
  stick.className = "pad-stick";
  stick.id = "stick";
  stick.innerHTML = `<div class="stick-ring"></div><div class="stick-knob" id="stickKnob"></div>`;
  root.append(stick);

  const dirs = new Map();
  const dirOffsets = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
  for (const code of DIRS) {
    const b = document.createElement("button");
    b.className = "tbtn dir";
    b.dataset.key = code;
    b.id = code === "ArrowDown" ? "downKey" : code === "ArrowUp" ? "upKey"
      : code === "ArrowLeft" ? "leftKey" : "rightKey";
    b.textContent = { ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "◀", ArrowRight: "▶" }[code];
    b.setAttribute("aria-label", { ArrowUp: "向上", ArrowLeft: "向左", ArrowRight: "向右", ArrowDown: "向下" }[code]);
    stick.append(b);
    dirs.set(code, b);
  }

  const attack = document.createElement("button");
  attack.className = "tbtn attack";
  attack.id = "attackKey";
  attack.dataset.key = "KeyJ";
  attack.innerHTML = art(ART.attack) + '<span class="book-label">攻</span>';
  attack.setAttribute("aria-label", "攻击");
  root.append(attack);

  const nodes = new Map([["attackKey", attack]]);
  for (const def of FAN) {
    const b = document.createElement("button");
    b.className = "tbtn fan";
    b.id = def.id;
    b.dataset.key = def.code;
    b.innerHTML = art(ART[def.id]) + '<span class="book-label">' + def.label + "</span>";
    b.setAttribute("aria-label", def.aria);
    root.append(b);
    nodes.set(def.id, b);
  }
  for (const def of CONTEXTUAL) {
    const b = document.createElement("button");
    b.className = "tbtn ctx " + def.kind;
    b.id = def.id;
    b.dataset.key = def.code;
    b.dataset.kind = def.kind;
    if (def.kind === "skill") {
      // v2.0: the real Psypher crystal cut from the skill-ring atlas replaces
      // the v1.7 ✦ sigil. Two stacked rows stay: short name above, cost below.
      b.innerHTML = art(ART.skill) + '<span class="skill-top">'
        + '<span class="skill-gem" aria-hidden="true"></span>'
        + '<span class="skill-abbr">技</span></span><span class="skill-cost"></span>';
    } else if (def.kind === "phozon") {
      // One merged slot with two art layers; applyHud swaps them and only
      // rewrites the text node of `.phozon-label`, so the SVG never dies.
      b.innerHTML = art(ART.phozonAbsorb, "art-absorb")
        + art(ART.phozonEmit, "art-emit")
        + '<span class="phozon-label">' + def.label + "</span>";
    } else {
      b.innerHTML = art(ART.rage) + '<span class="book-label">' + def.label + "</span>";
    }
    b.setAttribute("aria-label", def.aria);
    // `hidden` alone loses to `.tbtn{display:grid}`, so `.is-hidden` is the
    // authoritative hide; the attribute stays in sync because hud-map.js picks
    // the minimap anchor from `#rageKey.hidden`.
    b.hidden = true;
    b.classList.add("is-hidden");
    root.append(b);
    nodes.set(def.id, b);
  }
  for (const def of TOPBAR) {
    const b = document.createElement("button");
    b.className = "tbtn top";
    b.id = def.id;
    b.innerHTML = art(ART.top) + '<span class="book-label">' + def.label + "</span>";
    b.setAttribute("aria-label", def.aria);
    root.append(b);
    nodes.set(def.id, b);
  }
  const phozonLabel = nodes.get("phozonKey").querySelector(".phozon-label");
  const skillAbbr = nodes.get("skillKey").querySelector(".skill-abbr");
  const skillCost = nodes.get("skillKey").querySelector(".skill-cost");

  // 2. Geometry ----------------------------------------------------------
  // All distances derive from the short viewport edge, so a 393px phone and
  // a 720px desktop window both stay reachable without overlap.
  function geometry() {
    const { w, h } = viewport();
    const m = Math.min(w, h);
    const scale = state.size * (state.preset === "compact" ? 0.9 : 1);
    // Physical touch floor (SKILL §1.6): primary clamp(58,14.5vmin,72), the
    // compact arc and contextual slots clamp(44,10–10.5vmin,52–54), rage 48.
    // `state.size` may enlarge these but never shrink below the thumb floor.
    const primary = Math.max(58, clamp(m * 0.145, 58, 72) * scale);
    const small = Math.max(44, clamp(m * 0.105, 44, 54) * scale);
    const ctxSize = Math.max(44, clamp(m * 0.10, 44, 52) * scale);
    const rageSize = Math.max(44, Math.min(48, clamp(m * 0.10, 44, 48) * scale));
    const topSize = clamp(m * 0.082, 26, 36) * scale;
    const gap = clamp(m * 0.02, 6, 12);
    const inset = clamp(m * 0.018, 5, 14);
    // The primary key keeps a comfortable thumb shelf from the physical
    // corner: right clamp(26,5vw,44), bottom clamp(22,6vh,38), instead of
    // hugging the rounded glass edge where accidental touches happen.
    const marginR = clamp(w * 0.05, 26, 44);
    const marginB = clamp(h * 0.06, 22, 38);
    const attackX = w - marginR - primary / 2;
    const attackY = h - marginB - primary / 2;
    const radius = primary * 1.55;
    const ctxRadius = primary * 2.6;
    const stickR = clamp(m * 0.17, 62, 120) * scale;
    const stickSize = stickR * 2;
    // Top-right horizontal pair. It sits below the native #pause and below
    // the minimap, whose bottom edge hud.js pins 4px above #ringKey's top.
    const pairCenter = Math.max(topSize / 2 + 92, h * 0.315);
    const topBottom = pairCenter + topSize / 2;
    // `狂` must clear the guard key and the top icon row at every scale.
    const rageRadius = Math.min(primary * 2.6,
      Math.max(radius + 20, attackY - topBottom - rageSize / 2 - 10));
    const g = {
      w, h, m, primary, small, ctxSize, rageSize, topSize, gap, inset,
      radius, ctxRadius,
      attack: { x: attackX, y: attackY, size: primary },
      stickSize, stickR,
      stick: { x: inset + stickSize / 2, y: h - inset - stickSize / 2 },
      fan: [], ctx: [], top: [],
    };
    const mirror = state.preset === "left";
    if (mirror) g.attack.x = w - attackX;
    // Compact arc: jump at 195°, dodge 235°, guard 272° around attack.
    for (const def of FAN) {
      const a = def.angle * Math.PI / 180;
      let x = g.attack.x + Math.cos(a) * radius;
      let y = g.attack.y + Math.sin(a) * radius;
      if (mirror) x = w - x;
      g.fan.push({ id: def.id, x, y, size: small });
    }
    // Contextual slots sit outside the combat arc: `吸/灌` left, `技`
    // between jump and dodge, `狂` above guard. Each keeps its own angle so
    // the 44px+ circles never touch at the reference viewports.
    const ctxRadiusFor = def => def.kind === "rage" ? rageRadius : ctxRadius;
    for (const def of CONTEXTUAL) {
      const a = def.angle * Math.PI / 180;
      const r = ctxRadiusFor(def);
      let x = g.attack.x + Math.cos(a) * r;
      let y = g.attack.y + Math.sin(a) * r;
      if (mirror) x = w - x;
      const size = def.kind === "rage" ? rageSize : ctxSize;
      x = clamp(x, size / 2 + 6, w - size / 2 - 6);
      y = clamp(y, size / 2 + 6, h - size / 2 - 6);
      g.ctx.push({ id: def.id, kind: def.kind, x, y, size });
    }
    const pairX = w - inset - topSize / 2;
    const pairStep = topSize + gap;
    TOPBAR.forEach((def, i) => {
      g.top.push({ id: def.id, x: pairX - i * pairStep, y: pairCenter, size: topSize });
    });
    return g;
  }

  function place(el, x, y, size) {
    el.style.left = Math.round(x) + "px";
    el.style.top = Math.round(y) + "px";
    el.style.width = Math.round(size) + "px";
    el.style.height = Math.round(size) + "px";
    const ratio = el.classList.contains("top") ? 0.42
      : el.classList.contains("skill") ? 0.26
      : el.classList.contains("rage") ? 0.38
      : el.classList.contains("ctx") ? 0.34 : 0.34;
    el.style.fontSize = Math.round(size * ratio) + "px";
    // v1.7 绘本隐融: the pad sits at 0.55–0.65 by default so it melts into the
    // painted background; the press state (CSS !important) is the only
    // moment it brightens. User opacity still scales the whole layer.
    el.style.opacity = state.opacity * (el.classList.contains("top") ? 0.78 : 0.68);
  }

  function layout() {
    const g = geometry();
    // Fixed pad only: a visible floating pad is positioned by the touch itself.
    if (!stickActive) {
      const dirSize = Math.round(g.stickSize * 0.30);
      const off = g.stickSize * 0.335;
      stick.style.left = Math.round(g.stick.x) + "px";
      stick.style.top = Math.round(g.stick.y) + "px";
      stick.style.width = stick.style.height = Math.round(g.stickSize) + "px";
      stick.style.opacity = state.opacity;
      for (const [code, el] of dirs) {
        const [ux, uy] = dirOffsets[code];
        el.style.left = "calc(50% + " + Math.round(ux * off) + "px)";
        el.style.top = "calc(50% + " + Math.round(uy * off) + "px)";
        el.style.width = el.style.height = Math.round(dirSize) + "px";
        el.style.fontSize = Math.round(dirSize * 0.32) + "px";
      }
    }
    const put = (id, el, x, y, size) => {
      const c = state.custom[id];
      if (c) { x = c.x * g.w; y = c.y * g.h; }
      place(el, x, y, size);
    };
    put("attackKey", attack, g.attack.x, g.attack.y, g.attack.size);
    for (const item of g.fan) put(item.id, nodes.get(item.id), item.x, item.y, item.size);
    for (const item of g.ctx) put(item.id, nodes.get(item.id), item.x, item.y, item.size);
    for (const item of g.top) {
      const el = nodes.get(item.id);
      place(el, item.x, item.y, item.size);
    }
  }

  // 3. Key routing -------------------------------------------------------
  const held = new Map(); // pointerId -> {code}
  function pressKey(pointerId, code, el) {
    if (suspended || editing) return false;
    if (!accept?.(code)) return false;
    held.set(pointerId, { code, el });
    el?.classList.add("pressed");
    keyIn(code, true, pointerId);
    return true;
  }
  function releaseKey(pointerId, cancelled = false) {
    const rec = held.get(pointerId);
    if (!rec) return;
    held.delete(pointerId);
    rec.el?.classList.remove("pressed");
    keyIn(rec.code, false, pointerId, cancelled);
  }

  for (const [id, btn] of nodes) {
    if (TOPBAR.some(def => def.id === id)) continue; // top bar uses callbacks
    btn.onpointerdown = e => {
      e.preventDefault();
      if (editing) { startDrag(btn, e); return; }
      // The phozon slot swaps KeyV/KeyB at runtime; read the code at press.
      const code = btn.dataset.key;
      if (btn.classList.contains("is-hidden") || btn.classList.contains("combat-off")) return;
      if (!pressKey(e.pointerId, code, btn)) return;
      try { btn.setPointerCapture(e.pointerId); } catch {}
    };
    const up = e => {
      if (editing) return;
      releaseKey(e.pointerId, e.type !== "pointerup");
    };
    btn.onpointerup = btn.onpointercancel = btn.onlostpointercapture = up;
  }

  // 4. Top-right pair callbacks -----------------------------------------
  nodes.get("ringKey").onclick = e => { e.preventDefault(); onBag?.(); };
  nodes.get("listKey").onclick = e => { e.preventDefault(); onPowers?.(); };
  nodes.get("settingsKey").onclick = e => { e.preventDefault(); onSettings?.(); };
  // onPause remains part of the public options for compatibility, but v1.6
  // renders no pause key: the engine HUD's #pause is the single pause entry.

  // 5. Floating stick (left thumb) --------------------------------------
  let floatId = null;
  let floatOrigin = null; // clamped screen centre {x,y,r}
  let floatMoved = false;
  let floatStart = 0;
  let floatPressed = false; // did accept() pass?
  let stickActive = false;
  const origin = new Map(); // fixed-mode drag origin
  const activeDirs = new Map(); // pointerId -> Set(code)

  function emitDirs(pointerId, dx, dy, radius) {
    const dead = Math.max(10, radius * 0.18);
    const want = new Set();
    if (dx < -dead) want.add("ArrowLeft");
    if (dx > dead) want.add("ArrowRight");
    if (dy < -dead) want.add("ArrowUp");
    if (dy > dead) want.add("ArrowDown");
    const have = activeDirs.get(pointerId) || new Set();
    for (const code of have) if (!want.has(code)) keyIn(code, false, pointerId);
    for (const code of want) if (!have.has(code)) keyIn(code, true, pointerId);
    activeDirs.set(pointerId, want);
  }
  function releaseDirs(pointerId) {
    for (const code of activeDirs.get(pointerId) || []) keyIn(code, false, pointerId);
    activeDirs.delete(pointerId);
  }
  function moveKnob(dx, dy) {
    const knob = document.getElementById("stickKnob");
    if (knob) knob.style.transform = `translate(${dx}px,${dy}px)`;
  }

  function rootVisible() {
    if (suspended) return false;
    const cs = getComputedStyle(root);
    return cs.display !== "none" && cs.visibility !== "hidden";
  }

  function isControlTarget(target) {
    return !!target?.closest?.(
      ".pad-stick,button,a,input,select,textarea,#actions,#hud,#overlay,#library,#story,#shop,#itemRing,#padSettings,.context-actions"
    );
  }

  function startFloat(e) {
    if (strokeSkip(e)) return false;
    if (state.stickMode !== "float") return false; // fixed pad handles itself
    const { w, h } = viewport();
    // Left 45%, below the top icon strip, above the bottom action strip.
    if (e.clientX > w * 0.45) return false;
    if (e.clientY < Math.max(48, h * 0.11)) return false;
    if (e.clientY > h - Math.max(96, h * 0.16)) return false;
    if (!rootVisible() || editing || floatId !== null || drag) return false;
    if (!accept?.("ArrowRight")) return false;
    const at = {
      pointerId: e.pointerId, startX: e.clientX, startY: e.clientY,
      startAt: performance.now(), moved: false,
    };
    const g = geometry();
    const r = g.stickR;
    const cx = clamp(e.clientX, r + 4, w - r - 4);
    const cy = clamp(e.clientY, r + 4, h - r - 4);
    floatId = e.pointerId;
    floatOrigin = { x: cx, y: cy, r, startX: at.startX, startY: at.startY, startAt: at.startAt };
    floatMoved = false;
    floatPressed = true;
    stickActive = true;
    stick.hidden = false;
    stick.classList.remove("fading");
    stick.classList.add("active");
    stick.style.left = Math.round(cx) + "px";
    stick.style.top = Math.round(cy) + "px";
    stick.style.width = stick.style.height = Math.round(r * 2) + "px";
    stick.style.opacity = Math.min(0.7, state.opacity);
    moveKnob(0, 0);
    return true;
  }

  function strokeSkip(e) {
    if (e.pointerType === "mouse" && e.buttons === 0) return true;
    return false;
  }

  function moveFloat(e) {
    if (e.pointerId !== floatId || !floatOrigin) return;
    const dx = e.clientX - floatOrigin.startX;
    const dy = e.clientY - floatOrigin.startY;
    if (Math.hypot(dx, dy) > 8) floatMoved = true;
    const r = floatOrigin.r;
    const len = Math.hypot(dx, dy) || 1;
    const k = Math.min(1, len / r);
    moveKnob(dx / len * k * r * 0.42, dy / len * k * r * 0.42);
    emitDirs(e.pointerId, dx, dy, r);
  }

  function endFloat(e, cancelled) {
    if (e.pointerId !== floatId || !floatOrigin) return;
    const o = floatOrigin;
    releaseDirs(e.pointerId);
    floatId = null;
    floatOrigin = null;
    moveKnob(0, 0);
    stick.classList.remove("active");
    stick.classList.add("fading");
    setTimeout(() => {
      if (!stickActive || floatId !== null) return;
      stick.classList.remove("fading");
      if (state.stickMode === "float") stick.hidden = true;
      else layout();
      stickActive = false;
    }, 190);
    // A short, nearly still tap inside the zone is a world tap, not a drag.
    const dt = performance.now() - o.startAt;
    if (!cancelled && floatPressed && !floatMoved && dt < 280) {
      // game.js also promotes short canvas taps to worldTap(). When that path
      // already hit an entity it paints a ripple synchronously (its listener
      // runs on the canvas before this window-level release), so skip the
      // second activation instead of opening the same door twice.
      const ripple = document.getElementById("contextFx");
      const alreadyActivated = !!(ripple && [...ripple.children].some(el => {
        const x = parseFloat(el.style.left), y = parseFloat(el.style.top);
        return Math.abs(x - o.startX) <= 2 && Math.abs(y - o.startY) <= 2;
      }));
      lastWorldTap = { x: o.startX, y: o.startY, at: Date.now(), consumed: !!onWorldTap && !alreadyActivated,
        deduped: alreadyActivated };
      if (!alreadyActivated) onWorldTap?.(o.startX, o.startY);
    }
    floatPressed = false;
  }

  addEventListener("pointerdown", e => {
    if (startFloat(e)) { try { e.preventDefault(); } catch {} }
  }, { passive: false });
  addEventListener("pointermove", e => { if (floatId !== null) moveFloat(e); });
  addEventListener("pointerup", e => { if (floatId !== null) endFloat(e, false); });
  addEventListener("pointercancel", e => { if (floatId !== null) endFloat(e, true); });

  // Fixed pad: drag background (not a direction key) and world-tap the pad.
  let padTap = null;
  stick.onpointerdown = e => {
    if (e.target.closest(".tbtn")) return;
    if (editing) return;
    if (state.stickMode === "float") return; // hidden pad owns no input
    if (!accept?.("ArrowRight")) return;
    if (!rootVisible()) return;
    e.preventDefault();
    origin.set(e.pointerId, { x: e.clientX, y: e.clientY });
    padTap = { id: e.pointerId, at: performance.now(), moved: false, x: e.clientX, y: e.clientY };
    activeDirs.set(e.pointerId, new Set());
    try { stick.setPointerCapture(e.pointerId); } catch {}
    moveKnob(0, 0);
  };
  stick.onpointermove = e => {
    const o = origin.get(e.pointerId);
    if (!o) return;
    const dx = e.clientX - o.x, dy = e.clientY - o.y;
    if (Math.hypot(dx, dy) > 8 && padTap) padTap.moved = true;
    const r = stick.getBoundingClientRect().width / 2;
    const len = Math.hypot(dx, dy) || 1;
    const k = Math.min(1, len / r);
    moveKnob(dx / len * k * r * 0.42, dy / len * k * r * 0.42);
    emitDirs(e.pointerId, dx, dy, r);
  };
  const releaseStick = e => {
    if (!origin.has(e.pointerId)) return;
    releaseDirs(e.pointerId);
    origin.delete(e.pointerId);
    moveKnob(0, 0);
    const tap = padTap;
    padTap = null;
    if (tap && tap.id === e.pointerId && !tap.moved && performance.now() - tap.at < 280) {
      lastWorldTap = { x: tap.x, y: tap.y, at: Date.now(), consumed: !!onWorldTap };
      onWorldTap?.(tap.x, tap.y);
    }
  };
  stick.onpointerup = stick.onpointercancel = stick.onlostpointercapture = e => releaseStick(e);

  // 6. Layout editor -----------------------------------------------------
  function startDrag(el, e) {
    e.preventDefault();
    const r = el.getBoundingClientRect();
    const rect = root.getBoundingClientRect();
    drag = { el, id: el.id, dx: e.clientX - (r.x + r.width / 2), dy: e.clientY - (r.y + r.height / 2), rect };
    try { el.setPointerCapture(e.pointerId); } catch {}
    el.classList.add("dragging");
  }
  addEventListener("pointermove", e => {
    if (!drag || !editing) return;
    const { w, h } = viewport();
    const x = clamp((e.clientX - drag.rect.left - drag.dx) / w, 0.02, 0.98);
    const y = clamp((e.clientY - drag.rect.top - drag.dy) / h, 0.02, 0.98);
    state.custom[drag.id] = { x, y };
    drag.el.style.left = Math.round(x * w) + "px";
    drag.el.style.top = Math.round(y * h) + "px";
  });
  function endDrag() {
    if (!drag) return;
    drag.el.classList.remove("dragging");
    drag = null;
    writeStore(state);
  }
  addEventListener("pointerup", endDrag);
  addEventListener("pointercancel", endDrag);

  function applyPreset(name) {
    if (name === "reset") {
      state = defaults();
    } else if (PRESETS.includes(name)) {
      state.preset = name;
      state.custom = {};
    }
    writeStore(state);
    root.classList.toggle("float-stick", state.stickMode === "float");
    syncStickVisibility();
    layout();
  }

  function setEdit(on) {
    editing = !!on;
    root.classList.toggle("editing", editing);
    if (!editing) endDrag();
    for (const el of root.querySelectorAll(".tbtn")) el.classList.toggle("editable", editing);
  }

  // 7. Stick visibility, suspension and contextual combat ----------------
  function syncStickVisibility() {
    const float = state.stickMode === "float";
    root.classList.toggle("float-stick", float);
    if (float) {
      stick.hidden = !stickActive;
      for (const el of dirs.values()) el.hidden = true;
    } else {
      stick.hidden = false;
      for (const el of dirs.values()) el.hidden = false;
      layout();
    }
  }

  function releaseAll() {
    for (const pointerId of [...held.keys()]) releaseKey(pointerId, true);
    for (const pointerId of [...origin.keys()]) releaseDirs(pointerId);
    for (const pointerId of [...activeDirs.keys()]) releaseDirs(pointerId);
    origin.clear();
    padTap = null;
    if (floatId !== null) {
      releaseDirs(floatId);
      floatId = null;
      floatOrigin = null;
      floatMoved = false;
      floatPressed = false;
    }
    for (const el of root.querySelectorAll(".tbtn")) el.classList.remove("pressed");
    moveKnob(0, 0);
    stick.classList.remove("active");
    stickActive = false;
    if (state.stickMode === "float") stick.hidden = true;
  }

  function setOverlaySuspended(on) {
    suspended = !!on;
    root.classList.toggle("pad-suspended", suspended);
    root.setAttribute("aria-hidden", String(suspended));
    if (suspended) {
      setEdit(false);
      releaseAll();
    } else {
      syncStickVisibility();
      layout();
    }
  }

  // v2.0 dirty diff. `setContextualCombat` and `applyHud` keep a signature of
  // the visible model; an unchanged model returns before any classList,
  // attribute, text, style or layout write. game.js may keep its own call
  // cadence — this guard is local and does not touch syncTouchUI.
  let lastContextKey = null;
  let lastHudKey = null;

  function setContextualCombat(patch) {
    if (!patch || typeof patch !== "object") return;
    if (typeof patch.canAbsorb === "boolean") contextual.canAbsorb = patch.canAbsorb;
    if (typeof patch.canEmit === "boolean") contextual.canEmit = patch.canEmit;
    if (typeof patch.canRage === "boolean") contextual.canRage = patch.canRage;
    if (typeof patch.combat === "boolean") combatOn = patch.combat;
    if (patch.skill !== undefined) skillSlot = patch.skill;
    const sign = [contextual.canAbsorb, contextual.canEmit, contextual.canRage,
      combatOn, skillKeyOf(skillSlot)].join("|");
    if (sign === lastContextKey) return;
    lastContextKey = sign;
    applyHud();
  }

  // One merged `吸/灌` slot: a sapling in reach wins while the player still
  // holds Phozons; otherwise floating Phozons offer `吸`; neither → hidden.
  function applyHud() {
    const phozon = contextual.canEmit ? "emit" : contextual.canAbsorb ? "absorb" : null;
    const skill = combatOn && !!skillSlot ? skillSlot : null;
    // Only visibility / label / readiness drive the DOM here; geometry was
    // positioned once by layout() at boot and only moves on resize/preset.
    // So a stable model performs zero writes and never triggers layout.
    const sign = [phozon || "", contextual.canRage, combatOn, skillKeyOf(skill)].join("|");
    if (sign === lastHudKey) return;
    lastHudKey = sign;

    const phozonEl = nodes.get("phozonKey");
    setClass(phozonEl, "is-hidden", !phozon);
    setHidden(phozonEl, !phozon); // hud-map.js anchors the minimap on these
    setClass(phozonEl, "emit", phozon === "emit");
    setClass(phozonEl, "absorb", phozon === "absorb");
    if (phozon) {
      setKey(phozonEl, phozon === "emit" ? "KeyB" : "KeyV");
      setText(phozonLabel, phozon === "emit" ? "灌" : "吸");
      setAria(phozonEl, phozon === "emit" ? "注入魔素到幼苗" : "吸收魔素");
    }

    const rageEl = nodes.get("rageKey");
    setClass(rageEl, "is-hidden", !contextual.canRage);
    setHidden(rageEl, !contextual.canRage);

    // Combat-only keys: `挡`/`闪` fade out cleanly in safe zones; `攻`/`跳`
    // always stay so the player can still break props and climb.
    for (const id of ["guardKey", "dodgeKey"]) {
      setClass(nodes.get(id), "combat-off", !combatOn);
    }
    const skillEl = nodes.get("skillKey");
    setClass(skillEl, "is-hidden", !skill);
    setHidden(skillEl, !skill);
    setClass(skillEl, "combat-off", !skill);
    if (skill) {
      setText(skillAbbr, skill.name);
      setText(skillCost, skill.cost);
      setClass(skillEl, "muted", !skill.ready);
      setAria(skillEl, "快捷技能 " + skill.name + " " + skill.cost);
    }
  }

  // 8. Boot / API --------------------------------------------------------
  syncStickVisibility();
  applyHud();
  layout();
  addEventListener("resize", () => {
    if (floatId !== null) endFloat({ pointerId: floatId }, true);
    layout();
  });

  const api = {
    layout, setEdit, applyPreset,
    get state() { return JSON.parse(JSON.stringify(state)); },
    get editing() { return editing; },
    get suspended() { return suspended; },
    get contextual() {
      return { ...contextual, combat: combatOn, skill: skillSlot && { ...skillSlot } };
    },
    get lastWorldTap() { return lastWorldTap ? { ...lastWorldTap } : null; },
    get pressed() { return [...held.values()].map(r => r.code); },
    setSize(v) { state.size = Math.max(0.65, Math.min(1.5, v)); writeStore(state); layout(); },
    setOpacity(v) { state.opacity = Math.max(0.25, Math.min(1, v)); writeStore(state); layout(); },
    setFloat(on) {
      state.stickMode = on ? "float" : "fixed";
      if (on && stickActive && floatId === null) releaseAll();
      writeStore(state);
      syncStickVisibility();
      layout();
    },
    reset() { applyPreset("reset"); syncStickVisibility(); },
    setOverlaySuspended,
    setContextualCombat,
    // v2.0 crystal palette entry for game.js hero switches.
    setBookTheme: applyBookTheme,
    setAtlasVersion,
    // Kept for compatibility with the existing settings card; the gear entry
    // itself is gone in v1.6 (the pause menu owns 操作設定).
    onSettings,
  };
  window.__touchPad = api;
  return api;
}
