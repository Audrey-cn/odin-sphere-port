// v1.6 contextual interaction layer (docs/135 rev 1.6).
//
// Wave 2 wires this from game.js:
//   const context = createContextActions({onActivate: t => interactWith(t)});
//   context.setTargets([{id,label,icon,x,y,r,kind,priority}, ...]);
//
// Two thin capsules sit at the right-middle-upper edge (below the touch top
// bar, clear of the minimap column). They are hints for world entities —
// "💬 交談", "✨ 拾取 ×N", "🚪 進入區域", "🗺️ 世界地圖", "🍽️ 點餐", "🛒 商店".
//
// This module owns no game state: it renders targets it is given, reports
// activation, hit-tests screen taps against those targets, and paints short
// click ripples. All DOM lives outside #touch so it never steals canvas
// input; the containers are pointer-events:none, capsules re-enable clicks.

const ACTIONS_ID = "contextActions";
const FX_ID = "contextFx";
const MAX_CAPSULES = 2;
// Deliberately separate the visual family from the action/interaction kind.
// A chest and a pickup use the same cut gem, never the same callback.
function stamp(kind) {
  if (kind==="pickup" || kind==="chest") return "gem";
  if (kind==="talk" || kind==="shop" || kind==="dine") return "voice";
  return "gate";
}

const isFiniteNumber = v => typeof v === "number" && Number.isFinite(v);

function ensureLayer(id, className) {
  let el = document.getElementById(id);
  if (!el) {
    el = document.createElement("div");
    el.id = id;
    el.className = className;
    document.body.append(el);
  }
  return el;
}

// v2.3: icons may be static inline SVG line art (gold, single colour) or a
// plain glyph. Only the caller-authored static markup path uses innerHTML;
// labels remain textContent and are never parsed as markup.
function paintIcon(el, value) {
  const svg = String(value ?? "\u25c6");
  if (svg.startsWith("<svg")) {
    el.innerHTML = svg;
    el.classList.add("ctx-svg");
  } else {
    el.textContent = svg;
  }
}

function reducedMotion() {
  try { return matchMedia("(prefers-reduced-motion: reduce)").matches; } catch { return false; }
}

// Keep the two most urgent/nearest targets. Priority wins; distance is the
// tie-breaker so the capsules describe what the player is standing next to.
function pickTargets(targets, viewport) {
  const cx = viewport.w / 2, cy = viewport.h / 2;
  return [...targets]
    .filter(t => t && isFiniteNumber(t.x) && isFiniteNumber(t.y))
    .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) ||
      Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy))
    .slice(0, MAX_CAPSULES);
}

export function createContextActions({ onActivate, viewport } = {}) {
  const view = viewport || (() => ({ w: innerWidth, h: innerHeight }));
  const root = ensureLayer(ACTIONS_ID, "context-actions");
  const fx = ensureLayer(FX_ID, "context-fx");
  let targets = [];
  let suspended = false;
  // v1.7 emergency heal pill: {label, icon, iconSrc, run}. It lives in the
  // same lane as the world capsules but is authored by game.js, never by a
  // world entity, so it does not consume one of the two entity slots.
  // v2.0: `iconSrc` may carry a real fruit icon (e.g. the loot atlas webp);
  // when absent the emoji in `icon` is the fallback.
  let heal = null;
  // v2.0 dirty diff: the rAF sync may hand us the same capsule model every
  // frame while only coordinates move. Keep the rendered signature and swap
  // live callbacks without rebuilding DOM when nothing visible changed.
  let lastRenderKey = null;
  let liveTargets = [];
  let liveHeal = null;
  const liveById = new Map();
  const ripples = new Set();
  function clearRipples() {
    for (const remove of ripples) remove();
  }

  const renderKey = picked => [picked.map(t =>
    [t.id ?? "", t.label ?? "", t.icon ?? "", t.kind ?? ""].join("~")).join("|"),
    heal ? [heal.label ?? "", heal.icon ?? "", heal.iconSrc ?? ""].join("~") : ""].join("|H|");

  function render() {
    if (suspended) {
      lastRenderKey = null;
      liveTargets = [];
      liveHeal = null;
      liveById.clear();
      if (root.hidden !== true) root.hidden = true;
      return;
    }
    const picked = pickTargets(targets, view());
    const key = renderKey(picked);
    liveTargets = picked;
    liveHeal = heal;
    liveById.clear();
    for (const t of picked) liveById.set(String(t.id ?? ""), t);
    if (key === lastRenderKey) return;
    lastRenderKey = key;
    root.replaceChildren();
    if (!picked.length && !heal) {
      if (root.hidden !== true) root.hidden = true;
      return;
    }
    if (root.hidden !== false) root.hidden = false;
    if (heal) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ctx-action heal";
      btn.dataset.kind = "heal";
      btn.dataset.stamp = "wax";
      btn.setAttribute("aria-label", String(heal.label ?? "救急"));
      if (heal.iconSrc) {
        const icon = document.createElement("img");
        icon.className = "ctx-icon ctx-img";
        icon.src = String(heal.iconSrc);
        icon.alt = "";
        icon.decoding = "async";
        icon.draggable = false;
        btn.append(icon);
      } else {
        const icon = document.createElement("span");
        icon.className = "ctx-icon";
        paintIcon(icon, heal.icon);
        btn.append(icon);
      }
      const label = document.createElement("span");
      label.className = "ctx-label";
      label.textContent = String(heal.label ?? "");
      btn.append(label);
      btn.addEventListener("click", e => {
        e.preventDefault();
        e.stopPropagation();
        ripple(e.clientX, e.clientY, "heal");
        liveHeal?.run?.();
      });
      root.append(btn);
    }
    for (const target of picked) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ctx-action";
      btn.dataset.target = String(target.id ?? "");
      btn.dataset.kind = String(target.kind ?? "");
      btn.dataset.stamp = stamp(target.kind);
      btn.setAttribute("aria-label", String(target.label ?? target.kind ?? "互动"));
      const icon = document.createElement("span");
      icon.className = "ctx-icon";
      paintIcon(icon, target.icon);
      const label = document.createElement("span");
      label.className = "ctx-label";
      label.textContent = String(target.label ?? "");
      btn.append(icon, label);
      btn.addEventListener("click", e => {
        e.preventDefault();
        e.stopPropagation();
        const id = String(target.id ?? "");
        const current = liveById.get(id) || target;
        ripple(e.clientX, e.clientY, current.kind);
        onActivate?.(current);
      });
      root.append(btn);
    }
  }

  function setTargets(list) {
    targets = Array.isArray(list) ? list.filter(t => t && isFiniteNumber(t.x) && isFiniteNumber(t.y)) : [];
    render();
  }

  function setHeal(pill) {
    heal = pill && typeof pill === "object" && pill.label ? pill : null;
    render();
  }

  function setOverlaySuspended(on) {
    suspended = !!on;
    if (suspended) clearRipples();
    // render() owns the hide + signature reset, so a resumed overlay always
    // rebuilds even when the model looks unchanged.
    render();
  }

  function ripple(x, y, kind) {
    if (!isFiniteNumber(x) || !isFiniteNumber(y) || reducedMotion()) return;
    const dot = document.createElement("span");
    dot.className = "ctx-ripple";
    if (kind) dot.dataset.kind = String(kind);
    dot.style.left = Math.round(x) + "px";
    dot.style.top = Math.round(y) + "px";
    fx.append(dot);
    const remove = () => {
      clearTimeout(timeout);
      dot.removeEventListener("animationend",remove);
      ripples.delete(remove);
      dot.remove();
    };
    ripples.add(remove);
    dot.addEventListener("animationend",remove,{once:true});
    const timeout=setTimeout(remove,450);
  }

  function dispose() {
    clearRipples();
    if (typeof window!=="undefined" && window.__contextActions===api) delete window.__contextActions;
    root.replaceChildren();
    root.remove();
    fx.remove();
    targets = [];
    heal = null;
    suspended = false;
    lastRenderKey = null;
    liveTargets = [];
    liveHeal = null;
    liveById.clear();
  }

  const api = { setTargets, setHeal, setOverlaySuspended, dispose, root, ripple };
  // Diagnostics only (same pattern as window.__touchPad): lets QA drive a
  // pill with a real loot icon without touching game.js.
  if (typeof window !== "undefined") window.__contextActions = api;
  return api;
}

// Screen-space hit test for world taps. The radius is widened to 28px so a
// finger does not have to hit a small sprite exactly. `viewport` clips taps
// outside the rendered area. Overlaps resolve by priority, then distance.
export function hitTestWorldTargets(clientX, clientY, targets, viewport) {
  if (!isFiniteNumber(clientX) || !isFiniteNumber(clientY)) return null;
  const vp = viewport || { w: innerWidth, h: innerHeight };
  if (clientX < 0 || clientY < 0 || clientX > vp.w || clientY > vp.h) return null;
  let best = null;
  let bestPriority = -Infinity;
  let bestDistance = Infinity;
  for (const target of targets || []) {
    if (!target || !isFiniteNumber(target.x) || !isFiniteNumber(target.y)) continue;
    const radius = Math.max(isFiniteNumber(target.r) ? target.r : 0, 28);
    const distance = Math.hypot(clientX - target.x, clientY - target.y);
    if (distance > radius) continue;
    const priority = isFiniteNumber(target.priority) ? target.priority : 0;
    if (priority > bestPriority || (priority === bestPriority && distance < bestDistance)) {
      best = target;
      bestPriority = priority;
      bestDistance = distance;
    }
  }
  return best;
}

export const CONTEXT_ICONS = Object.freeze({
  talk: "💬", pickup: "✨", door: "🚪", map: "🗺️", dine: "🍽️", shop: "🛒",
});
