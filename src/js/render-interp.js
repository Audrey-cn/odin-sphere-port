// 60Hz 确定性逻辑 + 90/120Hz 渲染插值（纯模块，不 import 游戏状态）
// -----------------------------------------------------------------------------
// 主会话接线说明（本文件只提供模块，不修改 game.js）：
//
//   1) 在相机、主角、敌人、抛射物、视差层都已创建之后：
//
//        import { createInterp } from "./render-interp.js";
//
//        const interp = createInterp({
//          // 只返回可复制的数字/数组/普通对象；建议扁平结构，避免每步深拷贝大对象。
//          sample: () => ({
//            cam: { x: camera.position.x, y: camera.position.y },
//            hero: { x: anim.group.position.x, y: anim.group.position.y, flip: anim.group.scale.x },
//            foes: enemies.map(e => ({ x: e.anim.group.position.x, y: e.anim.group.position.y })),
//            shots: arrows ? arrows.live.map(b => ({ x: b.actor.group.position.x, y: b.actor.group.position.y })) : [],
//            parallax: parallaxLayers.map(f => f.group.position.x),
//          }),
//          // prev/curr 是前后两个逻辑步的快照；alpha ∈ [0,1)。这里只写渲染坐标。
//          apply: (prev, curr, alpha) => {
//            const mix = (a, b) => a + (b - a) * alpha;
//            camera.position.x = mix(prev.cam.x, curr.cam.x);
//            ...
//          },
//          stepHz: 60,
//          skipIdleRender: true,   // 至少 1 个逻辑步或 reset() 后才重绘本帧
//        });
//
//   2) 固定步循环（逻辑、判定、连招帧率仍是 60Hz）：
//
//        acc += Math.min(dt, 0.1);
//        while (acc >= 1 / 60) {
//          step(1 / 60);      // 现有 step 不变
//          interp.capture();  // 每逻辑步一次，快照 world
//          acc -= 1 / 60;
//        }
//
//   3) 渲染（90/120Hz 下每帧只插值，不推进逻辑）：
//
//        if (interp.beforeRender(acc)) render();
//
//      beforeRender 内部：alpha = clamp(acc*60, 0, 1) → apply(prev, curr, alpha)。
//      未发生逻辑步时 skipIdleRender 返回 false，避免空转重绘；不想跳过就传 false。
//
//   4) 传送 / 切房 / 动作瞬移（位置突变量子化）：
//
//        anim.group.position.set(...); camera.position.set(...);
//        interp.reset();      // prev = curr = 当前采样，下一帧不拖影
//
//      reset() 也可传显式快照：interp.reset(customSnapshot)。
//
//   5) 只影响渲染坐标：不要用 alpha 参与碰撞、伤害、连招帧计数或音频触发。
//
// 说明：插值器不持有 Three.js 对象，也不做 DOM 操作；sample 的返回值必须可深拷贝。
// -----------------------------------------------------------------------------

export const DEFAULT_STEP_HZ = 60;

function cloneSnapshot(value) {
  if (Array.isArray(value)) return value.map(cloneSnapshot);
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value)) out[key] = cloneSnapshot(value[key]);
    return out;
  }
  return value;   // number / string / boolean / null
}

/**
 * createInterp({ sample, apply, stepHz = 60, skipIdleRender = false })
 *
 * 返回：
 *   capture()              每逻辑步调用，滚动 prev←curr、curr←sample()
 *   alpha(acc)             clamp(acc*stepHz, 0, 1)
 *   apply(alpha)           调用注入的 apply(prev, curr, alpha)
 *   beforeRender(acc)      计算 alpha + apply；skipIdleRender 决定是否重绘，返回 bool
 *   reset(snapshot?)       清空历史快照（传送/切房/动作瞬移后调用），避免拖影
 *   state()                只读诊断（steps / alpha / alphaReady）
 */
export function createInterp({
  sample,
  apply,
  stepHz = DEFAULT_STEP_HZ,
  skipIdleRender = false,
} = {}) {
  if (typeof sample !== "function" || typeof apply !== "function")
    throw Error("createInterp requires sample() and apply(prev, curr, alpha)");

  let prev = cloneSnapshot(sample());
  let curr = cloneSnapshot(prev);
  let steps = 0;          // 自上次渲染以来的逻辑步数
  let lastAlpha = null;   // 上次渲染用的 alpha，仅用于诊断
  let dirty = true;       // reset 后强推一帧

  const alphaOf = acc => {
    const value = acc * stepHz;
    return value <= 0 ? 0 : value >= 1 ? 1 : value;
  };

  return {
    capture() {
      prev = curr;
      curr = cloneSnapshot(sample());
      steps++;
    },

    alpha: alphaOf,

    apply(alpha) {
      apply(prev, curr, alpha >= 1 ? 1 : alpha <= 0 ? 0 : alpha);
      lastAlpha = alpha;
    },

    beforeRender(acc = 1 / stepHz) {
      const alpha = alphaOf(acc);
      if (skipIdleRender && steps === 0 && !dirty) return false;
      apply(prev, curr, alpha);
      lastAlpha = alpha;
      steps = 0;
      dirty = false;
      return true;
    },

    // 传送 / 切房：把前后快照都对齐到当前世界，避免上一帧位置残留造成拖影。
    reset(snapshot) {
      const now = cloneSnapshot(snapshot === undefined ? sample() : snapshot);
      prev = now;
      curr = cloneSnapshot(now);
      steps = 0;
      lastAlpha = null;
      dirty = true;
    },

    state() {
      return { steps, alpha: lastAlpha, alphaReady: lastAlpha !== null, stepHz };
    },
  };
}
