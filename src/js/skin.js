// v2.2 香草社原版魔素星环印章 · runtime skin extraction.
//
// The HUD medallions reuse art that already ships in the game data:
// `data/web/menu/SKILL_COMMON/0.webp` (1024x1024 RGBA, the file the original
// SKILL screen draws from). Nothing new is committed: the atlas is decoded
// once, cropped on an offscreen canvas and exposed to CSS as blob URLs.
//
// Rects are the exact alpha-component bounds measured on the shipped atlas
// (logs: v2.2 RUN). They are therefore evidence, not eyeballed values:
//   * PSYPHER engraved seal ring  (201,392)-(298,489)  98x98, 360° closed
//   * crossed swords              (913,241)-(966,292)  54x52
//   * gothic wing                 (431,126)-(491,224)  61x99
//   * knight shield               (116,198)-(197,289)  82x92
//   * chest                       (836,129)-(889,174)  54x46
//   * open grimoire               (832,451)-(896,495)  65x45
//   * magic auras (113x113 each): gold (359,1), emerald (244,1),
//     cyan (201,126), crimson (316,126)
//
// The four aura rings sit on an opaque black square in the atlas. Their black
// is keyed to real alpha (luminance ramp + original alpha) so the glow can be
// composited over any painted background instead of punching a black box.
// The engraving ring already has a transparent centre; no keying is applied,
// which keeps the silver filigree's soft anti-aliasing intact.
//
// Hero → aura follows the original game's designation (the one the brief
// names): Gwen cyan, Cornelius gold, Mercedes emerald, Velvet and Oswald
// crimson.
export const AURA_BY_HERO = Object.freeze({
  gwen: "cyan",
  cornelius: "gold",
  mercedes: "emerald",
  velvet: "crimson",
  oswald: "crimson",
});

const PARTS = Object.freeze({
  ring: [200, 391, 100, 100],
  swords: [911, 239, 58, 56],
  wing: [430, 125, 63, 101],
  shield: [115, 197, 84, 94],
  chest: [834, 127, 57, 49],
  book: [830, 449, 68, 48],
});
const AURAS = Object.freeze({
  gold: [359, 1, 113, 113],
  emerald: [244, 1, 113, 113],
  cyan: [201, 126, 113, 113],
  crimson: [316, 126, 113, 113],
});

// The atlas path follows import.meta.url so the page can sit under any mount.
const ATLAS = new URL("../../data/web/menu/SKILL_COMMON/0.webp", import.meta.url);

let cacheKey = null;
let cachePromise = null;
let activeUrls = [];
function release(urls) {
  for (const url of urls) URL.revokeObjectURL(url);
  urls.length = 0;
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(Error("skin atlas: " + src));
    image.src = src;
  });
}

// The atlas is lossy WebP: cells carry a faint low-alpha haze around the art
// (visible as a grey square over a dark scene). Drop alpha below `floor` for
// every crop; the engraving's real edge pixels sit well above it.
// `key` additionally keys the aura's opaque black square to transparency.
const ALPHA_FLOOR = 48;
function keyBlack(ctx, w, h, key) {
  const data = ctx.getImageData(0, 0, w, h).data;
  const lo = 10, hi = 74;
  // The aura cells are fully opaque squares: without a circular mask their
  // corners and cell edges survive keying as a faint frame. Fade everything
  // past the glow ring's radius so the medallion reads as a pure halo.
  const cx = w / 2, cy = h / 2, rOut = Math.min(w, h) / 2 - 0.5, rIn = rOut - 4;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      let a = data[i + 3];
      if (key) {
        const lum = Math.max(data[i], data[i + 1], data[i + 2]);
        const ramp = lum <= lo ? 0 : lum >= hi ? 1 : (lum - lo) / (hi - lo);
        const d = Math.hypot(x - cx, y - cy);
        const mask = d <= rIn ? 1 : d >= rOut ? 0 : (rOut - d) / (rOut - rIn);
        a = a * ramp * mask;
      }
      data[i + 3] = a < ALPHA_FLOOR ? 0 : a;
    }
  }
  ctx.putImageData(new ImageData(data, w, h), 0, 0);
}

function urlOf(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (!blob) { reject(Error("skin crop encode")); return; }
      try { resolve(URL.createObjectURL(blob)); }
      catch (e) { reject(e); }
    }, "image/png");
  });
}

// Crop one rect; `key` enables the aura black→alpha pass. Returns a blob URL
// sized exactly to the rect so <img>/background sized with object-fit:contain
// never has to guess a padding.
async function crop(atlas, [sx, sy, sw, sh], key = false) {
  const canvas = document.createElement("canvas");
  canvas.width = sw;
  canvas.height = sh;
  const ctx = canvas.getContext("2d", {willReadFrequently: true});
  ctx.drawImage(atlas, sx, sy, sw, sh, 0, 0, sw, sh);
  keyBlack(ctx, sw, sh, key);
  return urlOf(canvas);
}

/**
 * Decode the shipped SKILL_COMMON atlas once and return the seal art.
 * `version` is appended as `?v=` so a rebuilt data tree cannot serve stale
 * crops. Concurrent callers share one promise; a different version reloads.
 */
export async function loadSealSkin(version = null) {
  const src = ATLAS.href + (version ? "?v=" + encodeURIComponent(version) : "");
  if (cachePromise && cacheKey === src) return cachePromise;
  cacheKey = src;
  const urls = [];
  // A slow, superseded crop must neither publish its URLs nor invalidate
  // the new promise. Keep the last usable set until a replacement is ready.
  const request = loadImage(src).then(async atlas => {
    const parts = {}, aura = {};
    for (const [rects, target, glow] of [[PARTS,parts,false],[AURAS,aura,true]]) {
      for (const [name,rect] of Object.entries(rects)) {
        if (cachePromise !== request) { release(urls); return null; }
        target[name] = await crop(atlas,rect,glow);
        urls.push(target[name]);
      }
    }
    if (cachePromise !== request) { release(urls); return null; }
    release(activeUrls);
    activeUrls = urls;
    return Object.freeze({...parts, aura: Object.freeze(aura), source: src});
  }).catch(error => {
    release(urls);
    if (cachePromise === request) {
      cachePromise = null;
      cacheKey = null;
      console.warn("皮膚圖集未載入", error);
    }
    return null;
  });
  cachePromise = request;
  return request;
}

export function clearSealSkin() {
  cachePromise = null;
  cacheKey = null;
  release(activeUrls);
}

/** Attach the crop URLs as CSS custom properties on a root element. */
export function applySealSkin(root, skin, hero = null) {
  if (!root || !skin) return false;
  const set = (name, url) => { if (url) root.style.setProperty(name, `url("${url}")`); };
  set("--skin-ring", skin.ring);
  set("--skin-swords", skin.swords);
  set("--skin-wing", skin.wing);
  set("--skin-shield", skin.shield);
  set("--skin-chest", skin.chest);
  set("--skin-book", skin.book);
  return true;
}

/** Pick one hero's aura and write it to `--skin-aura`. */
export function applySealAura(root, skin, hero = null) {
  if (!root || !skin) return false;
  const name = AURA_BY_HERO[String(hero ?? "").toLowerCase()] ?? AURA_BY_HERO.gwen;
  const url = skin.aura[name];
  if (url) root.style.setProperty("--skin-aura", `url("${url}")`);
  root.dataset.sealAura = name;
  return name;
}
