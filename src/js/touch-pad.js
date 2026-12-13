// Right-thumb fan touch layout with a draggable layout editor (docs/135).
// The run-time keeps the same logical codes as the keyboard (Arrow*, Space,
// KeyJ …) so gameplay, lessons and menus need no second input path.
//
// Layout model:
//  * positions are computed from the smaller viewport edge so a 393px-tall
//    phone and a 720px-tall window stay usable;
//  * a user edit is stored as a normalised centre (0..1 of the viewport) in
//    localStorage `odin.touchpad.1`, so rotations and resizes do not scatter
//    the layout;
//  * presets (fan / compact / left) only change the derived defaults.

const STORE = "odin.touchpad.1";
const DIRS = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];

const defaults = () => ({
  preset: "fan",
  size: 1,
  opacity: 0.92,
  stickMode: "fixed", // "fixed" | "float"
  custom: {},
});

function readStore() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE));
    if (!saved || typeof saved !== "object") return defaults();
    const out = defaults();
    if (["fan", "compact", "left"].includes(saved.preset)) out.preset = saved.preset;
    if (Number.isFinite(saved.size)) out.size = Math.max(0.65, Math.min(1.5, saved.size));
    if (Number.isFinite(saved.opacity)) out.opacity = Math.max(0.25, Math.min(1, saved.opacity));
    if (saved.stickMode === "float") out.stickMode = "float";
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

// Buttons that carry gameplay codes. Edge utilities are listed separately.
const FAN = [
  { id: "jumpKey", code: "Space", label: "跳", angle: 180 },
  { id: "guardKey", code: "KeyK", label: "挡", angle: 210 },
  { id: "dodgeKey", code: "KeyL", label: "闪", angle: 240 },
  { id: "emitKey", code: "KeyB", label: "放", angle: 270 },
  { id: "absorbKey", code: "KeyV", label: "吸", angle: 300 },
];
const EDGE = [
  { id: "rageKey", code: "KeyR", label: "狂" },
  { id: "skillKey", code: "KeyC", label: "技" },
  { id: "ringKey", code: null, label: "物" },
  { id: "listKey", code: null, label: "術" },
];

export function mountTouchPad({ onKey, accept, onSettings, onBag, onPowers }) {
  const root = document.getElementById("touch");
  if (!root) return null;
  let state = readStore();
  let editing = false;
  let drag = null;

  // 1. Build the control elements once. The page keeps the ids used by the
  //    existing tools, and every keyed control keeps its data-key.
  root.replaceChildren();
  const stick = document.createElement("div");
  stick.className = "pad-stick";
  stick.id = "stick";
  stick.innerHTML = `<div class="stick-ring"></div><div class="stick-knob" id="stickKnob"></div>`;
  root.append(stick);

  const attack = document.createElement("button");
  attack.className = "tbtn attack";
  attack.id = "attackKey";
  attack.dataset.key = "KeyJ";
  attack.textContent = "攻";
  attack.setAttribute("aria-label", "攻击");
  root.append(attack);

  const nodes = new Map();
  for (const def of FAN) {
    const b = document.createElement("button");
    b.className = "tbtn fan";
    b.id = def.id;
    b.dataset.key = def.code;
    b.textContent = def.label;
    b.setAttribute("aria-label", { Space: "跳跃", KeyK: "格挡", KeyL: "回避", KeyV: "吸收魔素", KeyB: "释放魔素" }[def.code]);
    // Absorb/emit appear with the phozon powers, so start hidden.
    if (def.code === "KeyV" || def.code === "KeyB") b.hidden = true;
    root.append(b);
    nodes.set(def.id, b);
  }
  for (const def of EDGE) {
    const b = document.createElement("button");
    b.className = "tbtn edge";
    b.id = def.id;
    if (def.code) b.dataset.key = def.code;
    b.textContent = def.label;
    b.setAttribute("aria-label", { rageKey: "狂暴化", skillKey: "魔晶技能", ringKey: "道具環", listKey: "魔晶技能列表" }[def.id]);
    // Feature-gated controls keep the previous boot state: hidden until the
    // room actually offers them.
    b.hidden = true;
    root.append(b);
    nodes.set(def.id, b);
  }

  // Swing directions live inside the stick so the left thumb never leaves
  // its own zone. They stay real buttons: multi-touch taps keep working.
  const dirs = new Map();
  for (const code of DIRS) {
    const b = document.createElement("button");
    b.className = "tbtn dir";
    b.dataset.key = code;
    b.id = code === "ArrowDown" ? "drop" : "";
    b.textContent = { ArrowUp: "↑", ArrowLeft: "◀", ArrowRight: "▶", ArrowDown: "↓" }[code];
    b.setAttribute("aria-label", { ArrowUp: "向上", ArrowLeft: "向左", ArrowRight: "向右", ArrowDown: "向下或拾取" }[code]);
    if (code === "ArrowDown") b.hidden = true; // shown when pickup is offered
    stick.append(b);
    dirs.set(code, b);
  }

  const gear = document.createElement("button");
  gear.className = "tbtn gear";
  gear.id = "padKey";
  gear.textContent = "⚙";
  gear.setAttribute("aria-label", "操作設定");
  root.append(gear);

  // 2. Geometry ----------------------------------------------------------
  function geometry() {
    const w = innerWidth, h = innerHeight, m = Math.min(w, h);
    const scale = state.size * (state.preset === "compact" ? 0.86 : 1);
    const primary = clamp(m * 0.168, 42, 82) * scale;
    const small = clamp(m * 0.114, 34, 62) * scale;
    const pad = clamp(m * 0.42, 150, 270) * (state.preset === "compact" ? 0.92 : 1);
    const inset = clamp(m * 0.02, 5, 16);
    // Edge column owns the right border; the fan is an arc around the
    // attack key and must clear both the edge column and the pause button.
    const edgeX = w - small / 2 - inset;
    const radius = primary * 2.9;
    const attackX = edgeX - small / 2 - primary / 2 - radius * 0.5 - 4;
    const attackY = h - primary / 2 - inset * 1.6;
    const edgeY = Math.max(m * 0.205, primary * 1.18);
    const g = {
      w, h, m, primary, small, pad, padR: pad / 2, radius,
      attack: { x: attackX, y: attackY, size: primary },
      stick: { x: pad / 2 + inset, y: h - pad / 2 - inset * 1.6, size: pad },
      edges: [],
      fan: [],
    };
    const mirror = state.preset === "left";
    if (mirror) {
      g.attack.x = w - g.attack.x;
      g.stick.x = w - g.stick.x;
    }
    for (const def of FAN) {
      const a = def.angle * Math.PI / 180;
      let x = g.attack.x + Math.cos(a) * radius;
      let y = g.attack.y + Math.sin(a) * radius;
      if (mirror) x = w - x;
      g.fan.push({ id: def.id, x, y, size: primary });
    }
    const step = small + clamp(m * 0.018, 6, 13);
    for (const def of EDGE) {
      const x = mirror ? w - edgeX : edgeX;
      g.edges.push({ id: def.id, x, y: edgeY, size: small });
    }
    g.edgeStep = step;
    // The gear closes the column under the last edge button.
    g.gear = { x: mirror ? w - edgeX : edgeX, y: edgeY + EDGE.length * step };
    return g;
  }

  function place(el, x, y, size) {
    el.style.left = Math.round(x) + "px";
    el.style.top = Math.round(y) + "px";
    el.style.width = Math.round(size) + "px";
    el.style.height = Math.round(size) + "px";
    el.style.fontSize = Math.round(size * 0.3) + "px";
    el.style.opacity = state.opacity;
  }

  function layout() {
    const g = geometry();
    stick.style.left = Math.round(g.stick.x) + "px";
    stick.style.top = Math.round(g.stick.y) + "px";
    stick.style.width = Math.round(g.stick.size) + "px";
    stick.style.height = Math.round(g.stick.size) + "px";
    stick.style.opacity = state.opacity;
    const dirSize = Math.round(g.pad * 0.30);
    const off = g.pad * 0.335;
    // Direction buttons are children of the stick, so their offsets are
    // relative to it, never to the viewport.
    const at = { ArrowUp: [0, -off], ArrowDown: [0, off], ArrowLeft: [-off, 0], ArrowRight: [off, 0] };
    for (const [code, el] of dirs) {
      const [dx, dy] = at[code];
      el.style.left = "calc(50% + " + Math.round(dx) + "px)";
      el.style.top = "calc(50% + " + Math.round(dy) + "px)";
      el.style.width = el.style.height = Math.round(dirSize) + "px";
      el.style.fontSize = Math.round(dirSize * 0.3) + "px";
      el.style.opacity = state.opacity;
    }
    const custom = id => state.custom[id];
    const put = (id, el, x, y, size) => {
      const c = custom(id);
      if (c) { x = c.x * innerWidth; y = c.y * innerHeight; }
      place(el, x, y, size);
    };
    put("attackKey", attack, g.attack.x, g.attack.y, g.attack.size);
    for (const item of g.fan) put(item.id, nodes.get(item.id), item.x, item.y, item.size);
    g.edges.forEach((item, i) => put(item.id, nodes.get(item.id), item.x, item.y + i * g.edgeStep, item.size));
    place(gear, g.gear.x, g.gear.y, g.small);
  }

  // 3. Touch handling ----------------------------------------------------
  const keyed = [...root.querySelectorAll(".tbtn[data-key]")];
  for (const btn of keyed) {
    const code = btn.dataset.key;
    btn.onpointerdown = e => {
      e.preventDefault();
      if (editing) { startDrag(btn, e); return; }
      if (!accept(code)) return;
      onKey(code, true, e.pointerId);
      try { btn.setPointerCapture(e.pointerId); } catch {}
    };
    btn.onpointerup = btn.onpointercancel = btn.onlostpointercapture = e => {
      if (editing) return;
      onKey(code, false, e.pointerId, e.type !== "pointerup");
    };
  }

  // Analog thumb stick: drag anywhere on the pad (or its knob). The four
  // direction buttons keep discrete presses for exact single taps.
  const active = new Map();
  function emitDirs(pointerId, dx, dy) {
    const dead = stick.getBoundingClientRect().width * 0.12;
    const want = new Set();
    if (dx < -dead) want.add("ArrowLeft");
    if (dx > dead) want.add("ArrowRight");
    if (dy < -dead) want.add("ArrowUp");
    if (dy > dead) want.add("ArrowDown");
    const have = active.get(pointerId) || new Set();
    for (const code of have) if (!want.has(code)) onKey(code, false, pointerId);
    for (const code of want) if (!have.has(code)) onKey(code, true, pointerId);
    active.set(pointerId, want);
  }
  const origin = new Map();
  stick.onpointerdown = e => {
    if (e.target.closest(".tbtn")) return; // direction buttons own their taps
    e.preventDefault();
    if (!accept("ArrowRight")) return;
    origin.set(e.pointerId, { x: e.clientX, y: e.clientY });
    active.set(e.pointerId, new Set());
    try { stick.setPointerCapture(e.pointerId); } catch {}
    moveKnob(0, 0);
  };
  stick.onpointermove = e => {
    const o = origin.get(e.pointerId);
    if (!o) return;
    const dx = e.clientX - o.x, dy = e.clientY - o.y;
    const r = stick.getBoundingClientRect().width / 2;
    const len = Math.hypot(dx, dy) || 1;
    const k = Math.min(1, len / r);
    moveKnob(dx / len * k * r * 0.42, dy / len * k * r * 0.42);
    emitDirs(e.pointerId, dx, dy);
  };
  const releaseStick = e => {
    if (!origin.has(e.pointerId)) return;
    for (const code of active.get(e.pointerId) || []) onKey(code, false, e.pointerId);
    active.delete(e.pointerId);
    origin.delete(e.pointerId);
    moveKnob(0, 0);
  };
  stick.onpointerup = stick.onpointercancel = stick.onlostpointercapture = releaseStick;
  function moveKnob(dx, dy) {
    const knob = document.getElementById("stickKnob");
    if (knob) knob.style.transform = `translate(${dx}px,${dy}px)`;
  }

  // 4. Layout editor -----------------------------------------------------
  // The settings card lives in game.js (`#padSettings`); this module only
  // exposes the model it edits and the drag behaviour of the controls.
  function startDrag(el, e) {
    e.preventDefault();
    const r = el.getBoundingClientRect();
    const rect = root.getBoundingClientRect();
    drag = { el, id: el.id, dx: e.clientX - (r.x + r.width / 2), dy: e.clientY - (r.y + r.height / 2), rect };
    try { el.setPointerCapture(e.pointerId); } catch {}
    el.classList.add("dragging");
  }
  root.addEventListener("pointermove", e => {
    if (!drag || !editing) return;
    const x = clamp((e.clientX - drag.rect.left - drag.dx) / innerWidth, 0.02, 0.98);
    const y = clamp((e.clientY - drag.rect.top - drag.dy) / innerHeight, 0.02, 0.98);
    state.custom[drag.id] = { x, y };
    drag.el.style.left = Math.round(x * innerWidth) + "px";
    drag.el.style.top = Math.round(y * innerHeight) + "px";
  });
    const endDrag = () => {
    if (!drag) return;
    drag.el.classList.remove("dragging");
    drag = null;
    writeStore(state);
  };
  root.addEventListener("pointerup", endDrag);
  root.addEventListener("pointercancel", endDrag);

  function applyPreset(name) {
    if (name === "reset") {
      state = defaults();
      root.classList.remove("float-stick");
    } else {
      state.preset = name;
      state.custom = {};
    }
    writeStore(state);
    layout();
  }

  function setEdit(on) {
    editing = !!on;
    root.classList.toggle("editing", editing);
    if (!editing) endDrag();
    for (const el of root.querySelectorAll(".tbtn")) el.classList.toggle("editable", editing);
  }

  // Entry points: the gear inside the pad and the pause settings row.
  gear.onclick = e => {
    e.preventDefault();
    onSettings?.();
  };

  nodes.get("ringKey").onclick = onBag ?? null;
  nodes.get("listKey").onclick = onPowers ?? null;
  root.classList.toggle("float-stick", state.stickMode === "float");
  layout();
  addEventListener("resize", layout);

  const api = {
    layout, setEdit, applyPreset,
    get state() { return JSON.parse(JSON.stringify(state)); },
    get editing() { return editing; },
    setSize(v) { state.size = Math.max(0.65, Math.min(1.5, v)); writeStore(state); layout(); },
    setOpacity(v) { state.opacity = Math.max(0.25, Math.min(1, v)); writeStore(state); layout(); },
    setFloat(on) { state.stickMode = on ? "float" : "fixed"; root.classList.toggle("float-stick", on); writeStore(state); },
    reset() { applyPreset("reset"); },
  };
  window.__touchPad = api;
  return api;
}
