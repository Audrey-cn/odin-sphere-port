// 画质档位（v2.0 画质线）。
//
// 三档只描述“呈现策略”，不产生任何美术资产：贴图仍是 PSV 544p 原图，
// 锐利感来自 RCAS（postfx.js）与纹理各向异性（scene-loader.js）。
//
// 约定：
//  * 默认 balanced；localStorage 无档位/损坏/不可用时一律回落 balanced（向后兼容）。
//  * setQuality() 只改内存 + 持久化 + 通知订阅者；不刷新页面，也不直接碰 renderer。
//  * applyTo(renderer, postfx) 是唯一会碰 renderer 的入口；
//  * interp / skipIdleRender 由游戏循环消费，本模块只存值，不在这里执行。

const STORAGE_KEY = "odin.quality.1";

function frozenPreset(preset) {
  return Object.freeze({
    ...preset,
    // bloom/vignette 是开关；*Strength 是低强度数值（0 = 关闭），便于场景微调。
    bloomStrength: preset.bloom ? (preset.bloomStrength ?? 0.12) : 0,
    vignetteStrength: preset.vignette ? (preset.vignetteStrength ?? 0.1) : 0,
  });
}

export const QUALITY_PRESETS = Object.freeze({
  // 省电/弱机：不跑后处理，1.25x 渲染上限，不插值，空闲不重绘。
  eco: frozenPreset({
    postfx: false,
    rcas: false,
    rcasStrength: 0,
    bloom: false,
    bloomStrength: 0,
    bloomThreshold: 0.5,
    vignette: false,
    vignetteStrength: 0,
    dprMax: 1.25,
    interp: false,
    skipIdleRender: true,
    // v2.1 氛围层：0=完全关闭（光池/粒子/空气透视都不创建更新）。
    atmosphere: 0,
  }),
  // 默认：轻 RCAS + 极低暖色 bloom，1.5x 渲染上限，120Hz 插值。
  balanced: frozenPreset({
    postfx: true,
    rcas: true,
    rcasStrength: 0.45,
    bloom: true,
    bloomStrength: 0.1,
    bloomThreshold: 0.5,
    vignette: false,
    vignetteStrength: 0,
    dprMax: 1.5,
    interp: true,
    skipIdleRender: false,
    // v2.1 氛围层：1=轻量（48 粒子 + 0.7 强度光池 + 0.6 空气透视）。
    atmosphere: 1,
  }),
  // 绘本/大屏：更锐的 RCAS + 更明显但仍克制的暖色 bloom + 极轻暗角，2.0x。
  storybook: frozenPreset({
    postfx: true,
    rcas: true,
    rcasStrength: 0.6,
    bloom: true,
    bloomStrength: 0.2,
    bloomThreshold: 0.42,
    vignette: true,
    vignetteStrength: 0.1,
    dprMax: 2.0,
    interp: true,
    skipIdleRender: false,
    // v2.1 氛围层：2=完整（80 粒子 + 全强度光池 + 空气透视）。
    atmosphere: 2,
  }),
});

export const QUALITY_NAMES = Object.freeze(Object.keys(QUALITY_PRESETS));
export const DEFAULT_QUALITY = "balanced";

function readStored() {
  try {
    const value = globalThis.localStorage?.getItem(STORAGE_KEY);
    return QUALITY_PRESETS[value] ? value : null;
  } catch {
    return null; // Safari 私密模式 / 禁止存储
  }
}

let current = readStored() ?? DEFAULT_QUALITY;
const listeners = new Set();

/**
 * 当前档位名："eco" | "balanced" | "storybook"。
 * 无存档、存档非法、localStorage 抛错都回落 balanced。
 */
export function getQuality() {
  return current;
}

/** 当前档位的完整参数（冻结对象；不要原地修改）。 */
export function getPreset(name = current) {
  return QUALITY_PRESETS[name] ?? QUALITY_PRESETS[DEFAULT_QUALITY];
}

/**
 * 切换档位并持久化。
 * @param {string} name
 * @returns {object} 新档位参数（冻结对象）
 */
export function setQuality(name) {
  if (!QUALITY_PRESETS[name]) throw new TypeError("unknown quality: " + name);
  if (name === current) return getPreset();
  current = name;
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, name);
  } catch {
    // 存储失败不影响本次热切换；下次启动回落 balanced。
  }
  const preset = getPreset();
  for (const fn of listeners) {
    try {
      fn(preset, name);
    } catch (error) {
      // 订阅者异常不能打断渲染/切换；留一条警告便于取证。
      globalThis.console?.warn?.("quality subscriber failed", error);
    }
  }
  return preset;
}

/**
 * 订阅档位变化。不会立即回调；启动时请自行 applyTo 一次。
 * @param {(preset:object, name:string)=>void} fn
 * @returns {() => void} 取消订阅
 */
export function subscribe(fn) {
  if (typeof fn !== "function") throw new TypeError("subscribe expects a function");
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * 把档位应用到渲染器与后处理。
 *
 * @param {import("../vendor/three.module.js").WebGLRenderer} renderer
 * @param {ReturnType<typeof import("./postfx.js").createPostFX> | null} postfx
 * @param {{dprScale?:number}} [opts]
 *   dprScale: 额外的渲染倍率乘子（默认 1）；一般不要 >1。
 * @returns {object} 应用的档位
 */
export function applyTo(renderer, postfx, opts = {}) {
  const preset = getPreset();
  if (renderer?.setPixelRatio) {
    const base = globalThis.devicePixelRatio || 1;
    const scale = Number.isFinite(opts.dprScale) ? opts.dprScale : 1;
    renderer.setPixelRatio(Math.max(0.5, Math.min(base, preset.dprMax) * scale));
  }
  postfx?.setQuality?.(preset);
  return preset;
}
