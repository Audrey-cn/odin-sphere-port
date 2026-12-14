// v2.2 grimoire touch layer — 香草社原版魔素星環印章 (docs/139, direction B).
//
// v2.2 replaces the v2.0 plain glass discs with the game's own art: a 360°
// engraved PSYPHER seal ring, one of the four original glowing auras (chosen
// per hero), a dark crystal core and hand-painted motifs (crossed swords,
// gothic wing, knight shield, chest, open grimoire). Every piece is cropped
// once at runtime from the shipped `data/web/menu/SKILL_COMMON/0.webp` by
// skin.js and served as page-scoped blob URLs — no image is added to the repo.
// The aura's opaque black cell is keyed to real alpha with a circular mask.
//
// Two thumb zones:
//  * Left: an invisible floating stick. Press anywhere in the left 45% of the
//    viewport (above the bottom action strip) and a soft ring + knob appear
//    under the finger; drag emits ArrowLeft/Right/Up/Down, release fades it.
//    `state.stickMode="fixed"` keeps the legacy visible pad + four keys.
//    Diegetic HUD entries (LV clasp, HP bar, PP crystal) are excluded so a
//    press on them is a click, not a stick grab.
//  * Right: one big crossed-swords seal and a compact arc of `跳` (wing) plus
//    the merged `閃/擋` shield seal. Three contextual slots live outside that
//    arc and each has zero footprint when inactive:
//      - `phozonKey` (44–52px): ONE merged slot. Floating Phozons → purple
//        `吸` (KeyV); a sapling in reach while holding Phozons → gold-green
//        `灌` (KeyB); neither → fully hidden.
//      - `skillKey`: the equipped shortcut psypher skill (KeyC) with its
//        name + PP cost; muted when PP is short. Combat rooms only.
//      - `rageKey` (48px): pulsing `狂` above the arc only at a full gauge.
//    Safe zones (villages, rest rooms, rooms without a live enemy) unload the
//    merged seal and `skillKey` so the hand-drawn art stays unobstructed.
//  * Bottom edge: the chest (#ringKey) and open-grimoire (#listKey) cameos,
//    42–44 px, left of the shield. The top-right corner is now free for the
//    original minimap; the ⚙ gear and the 物/術 circles are gone.
//
// The merged seal is the only v2.2 input fusion: a release before 180 ms is
// the invulnerable evade (KeyL), holding past 180 ms raises the guard (KeyK)
// until release. The threshold is a web touch affordance (B); keyboard and
// gamepad keep the two original buttons.
//
// Every keyed control still carries `.tbtn[data-key]` with the same logical
// codes as the keyboard, so gameplay, lessons and menus need no second path.
//
// Storage `odin.touchpad.1` is backward compatible: old `preset`, `size`,
// `opacity`, `custom` coordinates survive; a missing stickMode now means
// "float" (v1.5 defaulted to fixed), while an explicitly saved "fixed"
// stays fixed so existing users keep their visible pad.

import {applyBookTheme} from "./book-theme.js";
import {applySealSkin, applySealAura, loadSealSkin} from "./skin.js";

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
// 跳 sits almost straight above (282°) for the upward thumb flick and the
// merged 閃/擋 seal sits on the left (185°). v2.2 fuses the two defensive
// keys: a tap under 180 ms is the invulnerable evade, a longer hold raises
// the shield and releasing it drops the guard (brief §一.4).
const FAN = [
  { id: "jumpKey", code: "Space", label: "跳", angle: 282, aria: "跳跃", seal: "wing" },
  { id: "evadeKey", code: null, label: "閃/擋", angle: 185, aria: "轻点回避，长按格挡", seal: "shield" },
];
// Contextual slots (v1.7), each hidden with zero footprint until the game
// offers it. `kind` picks the physical size and accent colour.
const CONTEXTUAL = [
  { id: "phozonKey", code: "KeyV", label: "吸", aria: "魔素：吸收或釋放", kind: "phozon" },
  { id: "skillKey", code: "KeyC", label: "技", aria: "快捷魔晶技能", kind: "skill" },
  { id: "rageKey", code: "KeyR", label: "狂", aria: "狂暴化", kind: "rage" },
];
// v2.2 bottom-edge micro cameos (chest = item ring, open grimoire = skill
// ring). They keep the v1.6 ids so existing callers, saves and probes still
// resolve; only the anchor moved from the top-right column to the bottom
// edge, clear of the original minimap and of the right thumb arc.
const BADGES = [
  { id: "listKey", aria: "魔晶技能列表", kind: "list", seal: "book" },
  { id: "ringKey", aria: "道具环", kind: "ring", seal: "chest" },
];

// Inline filigree art. Every path uses a 0..100 square and is stretched to
// Inline filigree art for the contextual slots. Every path uses a 0..100
// square and is stretched to the button box. The combat medallions no longer
// use SVG: their rings and motifs are the shipped Vanillaware crops, so only
// the skill / Phozon / rage slots keep vector chrome.
const ART = Object.freeze({
  skill: `<circle cx="50" cy="50" r="46" fill="none" stroke="var(--book-accent,#8fd8ff)" stroke-opacity=".62" stroke-width="1.2"/>
    <circle cx="50" cy="50" r="40.5" fill="none" stroke="var(--book-accent,#8fd8ff)" stroke-opacity=".24" stroke-width=".8" stroke-dasharray="3.5 3"/>`,
  rage: `<circle cx="50" cy="50" r="46" fill="none" stroke="rgba(255,212,118,.8)" stroke-width="1.4"/>
    <circle cx="50" cy="50" r="40" fill="none" stroke="rgba(255,152,72,.5)" stroke-width="1" stroke-dasharray="5 3"/>`,
  phozonAbsorb: `<circle cx="50" cy="50" r="45" fill="none" stroke="rgba(214,170,255,.68)" stroke-width="1.2"/>
    <polygon points="50,8 55,45 92,50 55,55 50,92 45,55 8,50 45,45" fill="rgba(200,156,255,.22)" stroke="rgba(226,198,255,.62)" stroke-width=".8"/>`,
  phozonEmit: `<circle cx="50" cy="50" r="45" fill="none" stroke="rgba(166,228,128,.62)" stroke-width="1.2"/>
    <path d="M50 78 V46 M50 58 Q37 51 32 62 M50 53 Q63 45 69 56 M50 64 Q39 65 34 74 M50 69 Q61 70 66 79" fill="none" stroke="rgba(218,248,180,.46)" stroke-width="1.4" stroke-linecap="round"/>`,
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
  let editing = false, editSnapshot, storedSnapshot;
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

  // v2.2 魔素星環印章: decode the shipped SKILL_COMMON atlas once and crop
  // every medallion on a canvas (skin.js). No new image is committed; the
  // blob URLs live only for this page load. The aura follows the hero the
  // brief names (Gwen cyan / Cornelius gold / Mercedes emerald / Velvet and
  // Oswald crimson).
  let sealSkin = null, sealHero = hero;
  const pageVersion = typeof location !== "undefined"
    ? new URLSearchParams(location.search).get("v") : null;
  function paintSealArt() {
    if (!sealSkin) return;
    applySealSkin(root, sealSkin, sealHero);
    applySealAura(root, sealSkin, sealHero);
    for (const img of root.querySelectorAll("img.seal-motif")) {
      const url = sealSkin[img.dataset.motif];
      if (url && img.src !== url) img.src = url;
      img.hidden = !url;
    }
    for (const img of root.querySelectorAll("img.seal-ring")) {
      if (img.src !== sealSkin.ring) img.src = sealSkin.ring;
      img.hidden = false;
    }
    paintAura();
    root.classList.add("has-seals");
  }
  function paintAura() {
    if (!sealSkin) return;
    applySealAura(root, sealSkin, sealHero);
    const aura = root.style.getPropertyValue("--skin-aura");
    for (const el of root.querySelectorAll(".seal-aura")) {
      if (aura) el.style.backgroundImage = aura;
      el.hidden = !aura;
    }
  }
  loadSealSkin(pageVersion).then(skin => {
    sealSkin = skin;
    paintSealArt();
    layout();
  });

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

  // `seal` buttons carry the v2.2 Vanillaware medallion layers: a glowing
  // magic aura behind a 360° engraved PSYPHER ring, a dark crystal core and a
  // hand-painted motif. Art URLs are filled asynchronously from skin.js; until
  // they arrive the CSS core disc alone keeps the target visible and hittable.
  // The aura is a span with a background, not an <img>: a src-less <img> is
  // still a replaced element and Chrome paints an empty placeholder frame
  // around its box, which showed over the painted scene.
  function sealBody(motif, rune = "") {
    return '<span class="seal-core"></span>'
      + '<span class="seal-aura" aria-hidden="true"></span>'
      + '<img class="seal-ring" alt="" aria-hidden="true" decoding="async" hidden>'
      + '<img class="seal-motif" data-motif="' + motif + '" alt="" aria-hidden="true" decoding="async" hidden>'
      + (rune ? '<span class="shield-edge" aria-hidden="true"></span><span class="seal-rune">' + rune + "</span>" : "");
  }

  const attack = document.createElement("button");
  attack.className = "tbtn seal attack";
  attack.id = "attackKey";
  attack.dataset.key = "KeyJ";
  attack.innerHTML = sealBody("swords");
  attack.setAttribute("aria-label", "攻击");
  root.append(attack);

  const nodes = new Map([["attackKey", attack]]);
  for (const def of FAN) {
    const b = document.createElement("button");
    b.className = "tbtn seal fan";
    b.id = def.id;
    if (def.code) b.dataset.key = def.code;
    b.dataset.seal = def.seal;
    b.innerHTML = sealBody(def.seal, def.id === "evadeKey" ? "閃/擋" : "");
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
  for (const def of BADGES) {
    const b = document.createElement("button");
    b.className = "tbtn badge " + def.kind;
    b.id = def.id;
    b.dataset.seal = def.seal;
    b.innerHTML = '<img class="seal-motif" data-motif="' + def.seal
      + '" alt="" aria-hidden="true" decoding="async">';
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
    // B: leave two thumb rows below the map even on a short landscape.
    // This fits the viewport without rewriting the saved size preference.
    const scale = Math.min(state.size * (state.preset === "compact" ? 0.9 : 1), Math.max(1, m/320));
    // Physical touch floor (SKILL §1.6): primary clamp(58,14.5vmin,72), the
    // compact arc and contextual slots clamp(44,10–10.5vmin,52–54), rage 48.
    // `state.size` may enlarge these but never shrink below the thumb floor.
    const primary = Math.max(58, clamp(m * 0.145, 58, 72) * scale);
    const small = Math.max(44, clamp(m * 0.105, 44, 54) * scale);
    const ctxSize = Math.max(44, clamp(m * 0.10, 44, 52) * scale);
    const rageSize = Math.max(44, Math.min(48, clamp(m * 0.10, 44, 48) * scale));
    // v2.2 bottom-edge cameos: 42–44 px so a right thumb can hit them blind.
    const badgeSize = Math.max(42, clamp(m * 0.10, 42, 44) * scale);
    const gap = clamp(m * 0.02, 6, 12);
    const inset = clamp(m * 0.018, 5, 14);
    // The primary key keeps a comfortable thumb shelf from the physical
    // corner: right clamp(26,5vw,44), bottom clamp(22,6vh,38), instead of
    // hugging the rounded glass edge where accidental touches happen.
    const marginR = clamp(w * 0.05, 26, 44);
    const marginB = clamp(h * 0.06, 22, 38);
    const attackX = w - marginR - primary / 2;
    const attackY = h - marginB - primary / 2;
    const radius = primary * 1.35;
    const stickR = clamp(m * 0.17, 62, 120) * scale;
    const stickSize = stickR * 2;
    // Solve once in right-handed coordinates. Mirroring an already mirrored
    // attack anchor used to put the shield outside the left preset viewport.
    const g = {
      w, h, primary, small, ctxSize, rageSize, badgeSize, gap, inset,
      attack: { x: attackX, y: attackY, size: primary },
      stickSize, stickR,
      stick: { x: inset + stickSize / 2, y: h - inset - stickSize / 2 },
      fan: [], ctx: [], badge: [],
    };
    const upperY=Math.max(h*.54+Math.max(ctxSize,small,rageSize)/2,
      attackY-radius);
    for (const def of FAN) {
      const a = def.angle * Math.PI / 180;
      const x = attackX + Math.cos(a) * radius;
      const y = def.id==="jumpKey"?upperY:attackY + Math.sin(a) * radius;
      g.fan.push({ id: def.id, x, y, size: small });
    }
    // The dynamic row aligns with the three stationary lower seals. No
    // phozon or rage slot steals a badge centre, even with all slots on.
    const pitch=Math.max(small,ctxSize,rageSize,badgeSize)+gap;
    const guardX=g.fan.find(item=>item.id==="evadeKey").x;
    const bookX=guardX-pitch, chestX=bookX-pitch;
    const badgeY=attackY+primary/2-badgeSize/2;
    g.badge.push({id:"listKey",x:bookX,y:badgeY,size:badgeSize},
      {id:"ringKey",x:chestX,y:badgeY,size:badgeSize});
    const columns={phozon:chestX,skill:bookX,rage:guardX};
    for (const def of CONTEXTUAL) {
      const size=def.kind==="rage"?rageSize:ctxSize;
      g.ctx.push({id:def.id,x:columns[def.kind],y:upperY,size});
    }
    g.lane=w-chestX+Math.max(ctxSize,badgeSize)/2+gap;
    g.laneWidth=chestX-Math.max(ctxSize,badgeSize)/2-stickSize-inset-gap*2;
    if (state.preset==="left")
      for (const point of [g.attack,g.stick,...g.fan,...g.ctx,...g.badge]) point.x=w-point.x;
    return g;
  }

  function place(el, x, y, size) {
    el.style.left = Math.round(x) + "px";
    el.style.top = Math.round(y) + "px";
    el.style.width = Math.round(size) + "px";
    el.style.height = Math.round(size) + "px";
    const ratio = el.classList.contains("badge") ? 0.36
      : el.classList.contains("skill") ? 0.26
      : el.classList.contains("rage") ? 0.38
      : el.classList.contains("ctx") ? 0.34 : 0.34;
    el.style.fontSize = Math.round(size * ratio) + "px";
    // v1.7 绘本隐融: the pad sits at 0.55–0.65 by default so it melts into the
    // painted background; the press state (CSS !important) is the only
    // moment it brightens. User opacity still scales the whole layer.
    // v2.2 medallions own hand-painted art, so they may sit a touch brighter
    // than the old glass discs while the bottom cameos stay subdued.
    el.style.opacity = state.opacity * (el.classList.contains("badge") ? 0.62 : 0.72);
  }

  // Keep the legacy thumb lane for presets. After a custom drag, reserve
  // the worst case (heal + two tags), using final, rounded hit bounds. Move
  // the strip up or fold to one row if a custom seal occupies its old lane.
  // Only layout/edit/rotation call this; camera movement never reads CSS.
  function capsuleLane(g,seals) {
    const css=document.body.style;
    let edge=Math.ceil(g.lane),width=Math.max(96,Math.floor(g.laneWidth)),floor=0,flow="column";
    if (seals) {
      const safe=getComputedStyle(root),left=state.preset==="left";
      const start=Math.ceil(parseFloat(left?safe.paddingLeft:safe.paddingRight));
      const end=g.w-Math.ceil(parseFloat(left?safe.paddingRight:safe.paddingLeft));
      const foot=Math.ceil(parseFloat(safe.paddingBottom));
      if (state.stickMode==="fixed") seals.push({a:g.w-g.stickSize-g.inset-g.gap,b:g.w,top:g.h-g.stickSize-g.inset-g.gap,bottom:g.h});
      seals.sort((a,b)=>a.a-b.a);
      const edgeHome=edge;
      let best=-Infinity;
      for (const cols of [1,3]) for (const bottom of [g.h-foot,...seals.map(s=>s.top)]) {
        const top=bottom-(cols===1?148:44);
        if (top<Math.max(64,g.h*.2)||bottom>g.h-foot) continue;
        let x=start;
        const consider=right=>{
          const cell=Math.floor((right-x-(cols-1)*8)/cols);
          if (cell<44) return;
          const w=Math.min(cell,180);
          const pos=clamp(edgeHome,x,right-cols*w-(cols-1)*8);
          const score=w-(g.h-bottom-foot)*.35-Math.abs(pos-edgeHome)*.10-(cols-1)*12;
          if (score<=best) return;
          best=score;edge=pos;width=w;floor=g.h-bottom;flow=cols===1?"column":"row";
        };
        for (const s of seals) {
          if (s.top>=bottom || s.bottom<=top) continue;
          consider(s.a);x=Math.max(x,s.b);
        }
        consider(end);
      }
    }
    css.setProperty("--pad-lane-edge",edge+"px");
    css.setProperty("--pad-lane-width",width+"px");
    css.setProperty("--pad-lane-floor",floor+"px");
    css.setProperty("--pad-lane-flow",flow);
  }

  function layout() {
    const g = geometry();
    root.classList.toggle("left-handed",state.preset==="left");
    const seals=Object.keys(state.custom).length?[]:null;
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
      const r=size/2+1;
      x=Math.round(clamp(c?c.x*g.w:x,r,g.w-r));
      y=Math.round(clamp(c?c.y*g.h:y,r,g.h-r));
      if (seals) {
        const u=state.preset==="left"?x:g.w-x;
        const d=Math.ceil(Math.round(size)/2+g.gap);
        seals.push({a:u-d,b:u+d,top:y-d,bottom:y+d});
      }
      place(el,x,y,size);
    };
    put("attackKey", attack, g.attack.x, g.attack.y, g.attack.size);
    for (const item of g.fan) put(item.id, nodes.get(item.id), item.x, item.y, item.size);
    for (const item of g.ctx) put(item.id, nodes.get(item.id), item.x, item.y, item.size);
    for (const item of g.badge) put(item.id, nodes.get(item.id), item.x, item.y, item.size);
    capsuleLane(g,seals);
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
    if (!btn.dataset.key) continue; // badges + merged seal use callbacks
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

  // v2.2 閃/擋合一 (brief §一.4): one seal, two authored actions. A release
  // before 180 ms is the invulnerable evade (KeyL); holding past 180 ms raises
  // the shield (KeyK) for as long as the finger stays down; release drops it.
  // The threshold is a web touch affordance (B), not an original timing: the
  // original controller has two separate buttons, which keyboard and gamepad
  // keep exactly as before.
  const EVADE_TAP_MS = 180;
  const evadeBtn = nodes.get("evadeKey");
  let evadeState = null;
  // One source of truth: the gesture's real routing decision. No separate
  // animation clock can finish a shield after an interrupted / rejected hold.
  function reflectGuard() {
    const held=!!evadeState?.guard;
    setClass(evadeBtn,"pressed",!!evadeState);
    setClass(evadeBtn,"guarding",held);
    evadeBtn.setAttribute("aria-pressed",String(held));
  }
  reflectGuard();
  function evGuardSource(id) { return "evade:" + id; }
  function evadePress(e) {
    e.preventDefault();
    if (editing) { startDrag(evadeBtn, e); return; }
    if (suspended) return;
    if (evadeBtn.classList.contains("is-hidden") || evadeBtn.classList.contains("combat-off")) return;
    if (evadeState) return;
    if (!accept?.("KeyL")) return;
    const st = {pointerId: e.pointerId, at:e.timeStamp, guard: false, timer: 0};
    evadeState = st;
    reflectGuard();
    st.timer = setTimeout(() => {
      if (evadeState !== st) return;
      // The hold has to pass the same routing gate as a real key press; a
      // modal that appeared during those 180 ms must not leave the shield up.
      if (suspended || !accept?.("KeyK",true)) {
        evadeState = null;
        reflectGuard();
        return;
      }
      st.guard = true;
      reflectGuard();
      keyIn("KeyK", true, evGuardSource(st.pointerId));
    }, Math.max(0,EVADE_TAP_MS-Math.max(0,performance.now()-st.at)));
    try { evadeBtn.setPointerCapture(e.pointerId); } catch {}
  }
  function evadeRelease(e, cancelled) {
    const st = evadeState;
    if (!st || st.pointerId !== e.pointerId) return;
    evadeState = null;
    clearTimeout(st.timer);
    reflectGuard();
    const source = evGuardSource(st.pointerId);
    // Pointer timestamps, not task queue order, determine the gesture.
    // Even if a throttled timer never ran, a complete guard press/release
    // is latched for one sample by Commands. A cancellation never dodges.
    const long=e.timeStamp-st.at>=EVADE_TAP_MS;
    if (st.guard) keyIn("KeyK",false,source,cancelled || !long);
    if (cancelled || suspended) return;
    if (long && st.guard) return;
    const key=long?"KeyK":"KeyL";
    if (!accept?.(key,true)) return;
    keyIn(key,true,source);
    keyIn(key,false,source,false);
  }
  function cancelEvade() {
    if (evadeState) evadeRelease(evadeState,true);
  }
  addEventListener("blur",releaseAll);
  document.addEventListener("visibilitychange",releaseAll);
  evadeBtn.onpointerdown = evadePress;
  evadeBtn.onpointerup = e => evadeRelease(e, false);
  evadeBtn.onpointercancel = e => evadeRelease(e, true);
  evadeBtn.onlostpointercapture = e => {
    if (evadeState && evadeState.pointerId === e.pointerId) evadeRelease(e, true);
  };

  // 4. Bottom-edge cameo callbacks --------------------------------------
  for (const [id,open] of [["ringKey",onBag],["listKey",onPowers]]) {
    const badge=nodes.get(id);
    badge.onpointerdown=e=>{ if (editing) startDrag(badge,e); };
    badge.onclick=e=>{ e.preventDefault(); if (!editing && !suspended) open?.(); };
  }
  // v2.2: the 物/術 corner row and its ⚙ gear are gone. Pause + settings share
  // the LV bookmark clasp owned by game.js; `onSettings`/`onPause` stay in the
  // public options for callers that still route through the pause overlay.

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
    // v2.2: the diegetic HUD entries (LV clasp, HP bar, PP crystal) live in
    // the left-thumb zone. A press on them must reach the button, not open the
    // floating stick and swallow the click via preventDefault.
    if (isControlTarget(e.target)) return false;
    const { w, h } = viewport();
    // Left 45%, below the top icon strip, above the bottom action strip.
    if ((state.preset==="left"?w-e.clientX:e.clientX) > w * 0.45) return false;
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
    stick.classList.toggle("touch-contact",e.pointerType==="touch");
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
    stick.classList.remove("active","touch-contact");
    stickActive = false;
    if (state.stickMode === "float") stick.hidden = true;
    else layout();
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
    drag = { el, pointerId:e.pointerId, size:r.width, id: el.id, dx: e.clientX - (r.x + r.width / 2), dy: e.clientY - (r.y + r.height / 2), rect };
    try { el.setPointerCapture(e.pointerId); } catch {}
    el.classList.add("dragging");
  }
  addEventListener("pointermove", e => {
    if (!drag || !editing || e.pointerId!==drag.pointerId) return;
    const { w, h } = viewport();
    const edge=drag.size/2+1;
    const x = clamp(e.clientX - drag.rect.left - drag.dx,edge,w-edge)/w;
    const y = clamp(e.clientY - drag.rect.top - drag.dy,edge,h-edge)/h;
    state.custom[drag.id] = { x, y };
    drag.el.style.left = Math.round(x * w) + "px";
    drag.el.style.top = Math.round(y * h) + "px";
  });
  function endDrag(e) {
    if (!drag || e && e.pointerId!==drag.pointerId) return;
    drag.el.classList.remove("dragging");
    drag = null;
    writeStore(state);
    layout();
  }
  addEventListener("pointerup", endDrag);
  addEventListener("pointercancel", endDrag);

  function applyPreset(name) {
    if (editing) endDrag();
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

  // B: drags must remain live-persisted for the existing touch contract.
  // Keep the exact pre-edit record (including absence) to undo a drag/reset.
  function setEdit(on, {cancel=false}={}) {
    if (on && !editing) {
      editSnapshot=JSON.parse(JSON.stringify(state));
      try { storedSnapshot=localStorage.getItem(STORE); } catch { storedSnapshot=undefined; }
    } else if (!on && editing) {
      endDrag();
      if (cancel) {
        state=editSnapshot;
        try {
          if (storedSnapshot===null) localStorage.removeItem(STORE);
          else localStorage.setItem(STORE,storedSnapshot??JSON.stringify(state));
        } catch { /* keep restored in-memory settings */ }
        syncStickVisibility();
        layout();
      }
      editSnapshot=storedSnapshot=undefined;
    }
    editing = !!on;
    root.classList.toggle("editing", editing);
    root.setAttribute("aria-hidden",String(suspended && !editing));
    if (editing) releaseAll();
    applyHud();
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
    cancelEvade();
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
    stick.classList.remove("active","touch-contact");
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
    if (typeof patch.combat === "boolean") {
      if (!patch.combat) cancelEvade();
      combatOn = patch.combat;
    }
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
    const phozon = editing ? "absorb" : contextual.canEmit ? "emit" : contextual.canAbsorb ? "absorb" : null;
    const skill = editing ? {name:"技",cost:"",ready:true} : combatOn && !!skillSlot ? skillSlot : null;
    const showRage=editing || contextual.canRage;
    // Only visibility / label / readiness drive the DOM here; geometry was
    // positioned once by layout() at boot and only moves on resize/preset.
    // So a stable model performs zero writes and never triggers layout.
    const sign = [editing,phozon || "", showRage, combatOn, skillKeyOf(skill)].join("|");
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
    setClass(rageEl, "is-hidden", !showRage);
    setHidden(rageEl, !showRage);

    // Combat-only keys: the merged 閃/擋 seal fades out cleanly in safe
    // zones; `攻`/`跳` always stay so the player can still break props and climb.
    for (const id of ["evadeKey"]) {
      setClass(nodes.get(id), "combat-off", !combatOn && !editing);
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
    layout, setEdit, applyPreset, cancelEvade,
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
      if (stickActive) releaseAll();
      writeStore(state);
      syncStickVisibility();
      layout();
    },
    reset() { applyPreset("reset"); syncStickVisibility(); },
    setOverlaySuspended,
    setContextualCombat,
    // v2.0 crystal palette + v2.2 aura entry for game.js hero switches.
    setBookTheme(heroId) {
      applyBookTheme(heroId);
      sealHero = heroId;
      paintAura();
    },
    setAtlasVersion,
    get sealSkin() { return sealSkin; },
    // Kept for compatibility: v2.2 removed the ⚙ gear, so the pause card's
    // 操作設定 entry is the only settings surface.
    onSettings,
  };
  window.__touchPad = api;
  return api;
}
