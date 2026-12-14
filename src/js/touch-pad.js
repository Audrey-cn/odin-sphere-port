// v1.6 native-mobile touch layer (docs/135 §2, rev 1.6).
//
// Two thumb zones:
//  * Left: an invisible floating stick. Press anywhere in the left 45% of the
//    viewport (above the bottom action strip) and a soft ring + knob appear
//    under the finger; drag emits ArrowLeft/Right/Up/Down, release fades it.
//    `state.stickMode="fixed"` keeps the legacy visible pad + four keys.
//  * Right: only four combat keys — a big `攻` and a compact arc of
//    `跳`/`闪`/`挡`. `吸`/`放`/`狂` are contextual (`setContextualCombat`),
//    hidden until the room offers them. No drop/interaction key.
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

// Persistent combat keys, compact arc above the big attack key.
const FAN = [
  { id: "jumpKey", code: "Space", label: "跳", angle: 195, aria: "跳跃" },
  { id: "dodgeKey", code: "KeyL", label: "闪", angle: 235, aria: "回避" },
  { id: "guardKey", code: "KeyK", label: "挡", angle: 272, aria: "格挡" },
];
// Contextual powers: hidden by default, revealed by setContextualCombat().
const CONTEXTUAL = [
  { id: "absorbKey", code: "KeyV", label: "吸", angle: 190, aria: "吸收魔素", flag: "canAbsorb" },
  { id: "emitKey", code: "KeyB", label: "放", angle: 220, aria: "释放魔素", flag: "canEmit" },
  { id: "rageKey", code: "KeyR", label: "狂", angle: 250, aria: "狂暴化", flag: "canRage" },
];
// Top-right light pair, left to right: listKey, ringKey. ringKey is the
// minimap anchor in hud.js (the map is drawn just above its top edge), so
// both sit as one horizontal pair below the minimap and below the native
// #pause. v1.6 does not render a pause button here: the engine HUD already
// owns #pause; onPause stays accepted for API compatibility.
const TOPBAR = [
  { id: "listKey", label: "術", aria: "魔晶技能列表", kind: "list" },
  { id: "ringKey", label: "物", aria: "道具环", kind: "ring" },
];

export function mountTouchPad({
  onKey,
  accept,
  onSettings,
  onBag,
  onPowers,
  onPause,
  onWorldTap,
  viewport = () => ({ w: innerWidth, h: innerHeight }),
} = {}) {
  const root = document.getElementById("touch");
  if (!root) return null;
  let state = readStore();
  let editing = false;
  let drag = null;
  let suspended = false;
  let contextual = { canAbsorb: false, canEmit: false, canRage: false };
  let lastWorldTap = null;
  const keyIn = (code, down, id, cancelled) => onKey?.(code, down, id, cancelled);

  // 1. Build the controls once. Ids are the contract used by tools and game.js.
  root.replaceChildren();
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
  attack.textContent = "攻";
  attack.setAttribute("aria-label", "攻击");
  root.append(attack);

  const nodes = new Map([["attackKey", attack]]);
  for (const def of FAN) {
    const b = document.createElement("button");
    b.className = "tbtn fan";
    b.id = def.id;
    b.dataset.key = def.code;
    b.textContent = def.label;
    b.setAttribute("aria-label", def.aria);
    root.append(b);
    nodes.set(def.id, b);
  }
  for (const def of CONTEXTUAL) {
    const b = document.createElement("button");
    b.className = "tbtn ctx";
    b.id = def.id;
    b.dataset.key = def.code;
    b.textContent = def.label;
    b.setAttribute("aria-label", def.aria);
    b.hidden = true;
    b.style.pointerEvents = "none";
    root.append(b);
    nodes.set(def.id, b);
  }
  for (const def of TOPBAR) {
    const b = document.createElement("button");
    b.className = "tbtn top";
    b.id = def.id;
    b.textContent = def.label;
    b.setAttribute("aria-label", def.aria);
    root.append(b);
    nodes.set(def.id, b);
  }

  // 2. Geometry ----------------------------------------------------------
  // All distances derive from the short viewport edge, so a 393px phone and
  // a 720px desktop window both stay reachable without overlap.
  function geometry() {
    const { w, h } = viewport();
    const m = Math.min(w, h);
    const scale = state.size * (state.preset === "compact" ? 0.9 : 1);
    const primary = clamp(m * 0.135, 44, 66) * scale;
    const small = clamp(m * 0.088, 28, 40) * scale;
    const ctxSize = clamp(m * 0.062, 24, 32) * scale;
    const topSize = clamp(m * 0.082, 26, 36) * scale;
    const gap = clamp(m * 0.02, 6, 12);
    const inset = clamp(m * 0.018, 5, 14);
    const attackX = w - inset - primary * 0.58;
    const attackY = h - inset - primary * 0.58;
    const radius = primary * 1.55;
    const ctxRadius = primary * 2.18;
    const stickR = clamp(m * 0.17, 62, 120) * scale;
    const stickSize = stickR * 2;
    const g = {
      w, h, m, primary, small, ctxSize, topSize, gap, inset, radius, ctxRadius,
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
    // Contextual keys sit further out on the same arc, above/outside combat.
    for (const def of CONTEXTUAL) {
      const a = def.angle * Math.PI / 180;
      let x = g.attack.x + Math.cos(a) * ctxRadius;
      let y = g.attack.y + Math.sin(a) * ctxRadius;
      if (mirror) x = w - x;
      g.ctx.push({ id: def.id, x, y, size: ctxSize });
    }
    // Top-right horizontal pair. It sits below the native #pause and below
    // the minimap, whose bottom edge hud.js pins 4px above #ringKey's top.
    // One shared row keeps both icons out of the map's right-side drawing.
    const pairCenter = Math.max(topSize / 2 + 92, h * 0.315);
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
    el.style.fontSize = Math.round(size * (el.classList.contains("top") ? 0.42 : 0.34)) + "px";
    el.style.opacity = state.opacity;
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
    const code = btn.dataset.key;
    btn.onpointerdown = e => {
      e.preventDefault();
      if (editing) { startDrag(btn, e); return; }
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

  function setContextualCombat(patch) {
    if (!patch || typeof patch !== "object") return;
    for (const def of CONTEXTUAL) {
      if (typeof patch[def.flag] === "boolean") contextual[def.flag] = patch[def.flag];
    }
    for (const def of CONTEXTUAL) {
      const el = nodes.get(def.id);
      el.hidden = !contextual[def.flag];
      el.style.pointerEvents = el.hidden ? "none" : "";
    }
    layout();
  }

  // 8. Boot / API --------------------------------------------------------
  syncStickVisibility();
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
    get contextual() { return { ...contextual }; },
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
    // Kept for compatibility with the existing settings card; the gear entry
    // itself is gone in v1.6 (the pause menu owns 操作設定).
    onSettings,
  };
  window.__touchPad = api;
  return api;
}
