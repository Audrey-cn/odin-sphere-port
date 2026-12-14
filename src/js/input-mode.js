// Unified input-mode state (docs/135). One running session can switch between
// a keyboard, a finger and a controller without reloading. The mode that
// produced the last real input owns every on-screen prompt: HUD, pause help,
// lesson notices and the centred action buttons.
import {actionKey, preferences} from "./settings.js";

export const MODES = Object.freeze(["keyboard", "touch", "gamepad"]);

// On-screen labels for the touch pad. These are the same characters that are
// painted on the buttons, never keyboard letters.
const touchLabels = {
  attack: "攻", jump: "跳", guard: "挡", dodge: "闪", absorb: "吸", emit: "放",
  bag: "物", map: "地圖", list: "術", skill: "技", rage: "狂",
  pageLeft: "左", pageRight: "右", interact: "互動", pause: "暂停", drop: "降",
};

// Standard Gamepad mapping as read by pollPad(): 0 A, 1 B, 2 X, 3 Y, 4 LB,
// 5 RB, 6 LT, 7 RT, 8 Back, 9 Start, 10 L3, 11 R3.
export const padButtons = Object.freeze({
  jump: {index: 0, glyph: "A"},
  guard: {index: 1, glyph: "B"},
  attack: {index: 2, glyph: "X"},
  interact: {index: 3, glyph: "Y"},
  bag: {index: 4, glyph: "LB"},
  dodge: {index: 5, glyph: "RB"},
  list: {index: 6, glyph: "LT"},
  skill: {index: 7, glyph: "RT"},
  map: {index: 8, glyph: "Back"},
  pause: {index: 9, glyph: "Start"},
  absorb: {index: 10, glyph: "L3"},
  emit: {index: 11, glyph: "R3"},
});

// The original controller uses R + triangle for berserk. Keep the chord
// visible instead of pretending it is a single button.
export const PAD_RAGE_CHORD = "RB + Y";

const listeners = new Set();
let mode = preferences.inputMode === "touch" ? "touch" : "keyboard";

function applyBody() {
  const body = document.body;
  if (!body) return;
  body.classList.toggle("input-touch", mode === "touch");
  body.classList.toggle("input-pad", mode === "gamepad");
  body.classList.toggle("input-keys", mode === "keyboard");
}

export const current = () => mode;
export const isPad = () => mode === "gamepad";

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// Called from the three input paths with a real, user-produced source.
// Repeats of the same mode are cheap and must not redraw the UI.
export function note(source) {
  if (!MODES.includes(source) || source === mode) return false;
  mode = source;
  try { localStorage.setItem("odin.inputMode", source); } catch {}
  applyBody();
  for (const fn of listeners) {
    try { fn(mode); } catch (e) { console.error("input-mode listener", e); }
  }
  return true;
}

/**
 * v2.3: one glyph for a hint that must follow the live input mode — keycap
 * letter on keyboard, gamepad button on controller, Chinese touch label on a
 * finger UI (the caller may hide it entirely). `keyboard` is the authored
 * keycap letter, e.g. "F" or actionKey("dodge").
 */
export function modeKey(action, keyboard) {
  if (mode === "gamepad") return padButtons[action]?.glyph ?? keyboard;
  if (mode === "touch") return touchLabels[action] ?? keyboard;
  return keyboard;
}

export function label(action, limit = mode) {
  if (limit === "touch") return touchLabels[action] ?? action;
  if (limit === "gamepad") return padButtons[action]?.glyph ?? actionActionFallback(action);
  return keycap(action);
}
function keycap(action) {
  const key = actionKey(action);
  return key === "Space" ? "空格" : key;
}
function actionActionFallback(action) {
  if (action === "rage") return PAD_RAGE_CHORD;
  if (action === "pageLeft") return "LB";
  if (action === "pageRight") return "RB";
  return keycap(action);
}

// Rewrite an instruction string into the current mode's vocabulary.
// Keyboard keeps the authored keycaps unchanged.
export function hintText(text, limit = mode) {
  if (limit === "keyboard" || !text) return text;
  if (limit === "gamepad") {
    const acts = ["attack", "jump", "guard", "dodge", "absorb", "emit", "bag",
      "map", "list", "skill", "pageLeft", "pageRight"];
    let out = text;
    for (const action of acts) {
      const key = keycap(action);
      if (key && key.length > 1) out = out.replaceAll(key, label(action, "gamepad"));
      else out = out.replace(new RegExp(`\\b${key}\\b`, "g"), label(action, "gamepad"));
    }
    return out.replaceAll(" F ", " Y ").replaceAll("\nF", "\nY")
      .replaceAll("↓", "▼").replaceAll("↑", "▲")
      .replaceAll("方向键或 WASD", "左摇杆").replaceAll("A D 移动", "左摇杆 移动");
  }
  const map = [["attack", "攻"], ["jump", "跳"], ["guard", "挡"], ["dodge", "闪"],
    ["absorb", "吸"], ["emit", "放"], ["bag", "物"], ["map", "地圖"], ["list", "術"],
    ["skill", "技"], ["pageLeft", "左"], ["pageRight", "右"]];
  let out = text;
  for (const [action, text2] of map) out = out.replaceAll(keycap(action), text2);
  return out.replaceAll("↓", "降").replaceAll("↑", "跃")
    .replaceAll(" F ", " 互動 ").replaceAll("\nF", "\n互動");
}

// Physical rising edges, not sampled held levels. Preserve latches across
// menus so that a held Start cannot also resume the lower pause screen.
export function padEdgeTracker() {
  let previous=0;
  return (pad,pan=false,enabled=true,simpleMap=false)=>{
    let buttons=0;
    for (let i=0;i<16;i++) if (pad?.buttons[i]?.pressed) buttons|=1<<i;
    const axis=(i,dead)=>pad?.axes[i]>dead?1:pad?.axes[i]<-dead?2:0;
    buttons|=axis(0,.32)<<16 | axis(1,.55)<<18;
    // Latch both interpretations even while their sheet is inactive. A
    // held map stick is not a second input on entering or leaving the map.
    buttons|=axis(2,.22)<<20 | axis(3,.22)<<22;
    if (pad && Math.hypot(pad.axes[2]||0,pad.axes[3]||0)>.55) buttons|=1<<24;
    const mask=0xfffff | (pan?0xf00000:0) | (simpleMap?1<<24:0);
    if (enabled && (buttons & ~previous & mask)) note("gamepad");
    previous=buttons;
  };
}

// B: only the top sheet is interactive. Restore only siblings we changed,
// including the original focus, so a nested card never revives a lower one.
export function modalScope(dialog,exception=null) {
  const previous=document.activeElement;
  const siblings=[...document.body.children].filter(el=>el!==dialog && el!==exception && !el.inert);
  for (const el of siblings) el.inert=true;
  function move(delta) {
    const controls=[...dialog.querySelectorAll("button:not(:disabled),summary,input:not(:disabled),select:not(:disabled),a[href]")]
      .filter(el=>el.getClientRects().length && getComputedStyle(el).visibility!=="hidden");
    if (!controls.length) return;
    const i=controls.indexOf(document.activeElement);
    controls[i<0?0:(i+delta+controls.length)%controls.length].focus();
  }
  dialog.tabIndex=-1;
  dialog.focus({preventScroll:true});
  move(0);
  return {move,release(){
    for (const el of siblings) el.inert=false;
    if (previous?.isConnected) previous.focus({preventScroll:true});
  }};
}

// ---- Controller rumble -------------------------------------------------
// Play one of four authored feedback patterns on the active controller.
// Unsupported pads (Safari, mocked tests) stay silent; the call never throws.
const patterns = {
  hit: {duration: 90, strong: 0.45, weak: 0.8},     // landed a blow
  block: {duration: 130, strong: 0.7, weak: 0.25},  // guard absorbed a hit
  rage: {duration: 420, strong: 0.9, weak: 0.55},   // berserk activation
  hurt: {duration: 200, strong: 0.85, weak: 0.2},   // player took damage
};
let lastRumble = 0;

export function rumble(kind) {
  if (!preferences.vibration) return false;
  const pattern = patterns[kind];
  if (!pattern) return false;
  const pad = Array.from(navigator.getGamepads?.() || []).find(Boolean);
  const actuator = pad?.vibrationActuator;
  if (!actuator?.playEffect) return false;
  // Two hits inside one frame are one impulse.
  const now = performance.now();
  if (now - lastRumble < 45) return false;
  lastRumble = now;
  const scale = Math.max(0, Math.min(100, preferences.padStrength ?? 60)) / 100;
  try {
    actuator.playEffect("dual-rumble", {
      startDelay: 0,
      duration: pattern.duration,
      strongMagnitude: pattern.strong * scale,
      weakMagnitude: pattern.weak * scale,
    });
  } catch { return false; }
  return true;
}

// Resume the stored mode once the DOM exists (body classes drive CSS).
if (typeof document !== "undefined") {
  if (document.body) applyBody();
  else addEventListener("DOMContentLoaded", applyBody, {once: true});
}
export const setMode = source => note(source);
