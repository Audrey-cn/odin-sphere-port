#!/usr/bin/env node
// v2.0 性能引擎基准：同一战斗房、同敌人数，比较 before/after。
//
// 用法（默认 CDP 19327，若被主会话占用则用 ODIN_CDP=http://127.0.0.1:19328）：
//   node tools/bench_v20_perf.mjs --label=before
//   node tools/bench_v20_perf.mjs --label=after --rooms=4
//   ODIN_CDP=http://127.0.0.1:19328 ODIN_ORIGIN=http://127.0.0.1:8765 node tools/bench_v20_perf.mjs --label=after
//
// 场景：?foes=full 先出 2 名训练敌，再 spawn 8 个 extra_elfknight，合计 10 名，
// 与基线 artifacts/logs/bench_v20_baseline.log 的 foes=10 对齐。
// 采样 300 个真实 rAF 帧（逻辑不冻结）；指标：
//   - renderer.info.calls / triangles（逐帧均值与末帧）
//   - CDP Performance.getMetrics 的 ScriptDuration / TaskDuration 差值
//   - rAF 帧间隔 avg / P95 / max
//   - textures / geometries / JS heap
// 输出 artifacts/logs/bench_v20_<label>_<stamp>.json，并打印摘要。
//
// 本脚本只读 __test 现有钩子，不 import anim-player / render-interp，
// 因此 --label=before 可在未合入新模块的树上直接跑。
// 浏览器由调用者启动；脚本不杀任何进程。

import {mkdirSync, writeFileSync} from "node:fs";
import {setTimeout as delay} from "node:timers/promises";
import {openGame} from "./playtest_browser.mjs";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const hit = args.find(a => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const label = opt("label", "unlabeled");
const rooms = Math.max(1, Number(opt("rooms", "1")) || 1);
const frames = Math.max(1, Number(opt("frames", "300")) || 300);
const extras = Math.max(0, Number(opt("extra", "8")) || 8);
// 主会话默认 CDP 端口 19327；本 agent 若借用 19328，用环境变量覆盖。
process.env.ODIN_CDP ||= "http://127.0.0.1:19327";
process.env.ODIN_ORIGIN ||= "http://127.0.0.1:8765";
const OUT = "artifacts/logs";
const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-");

const pct = (values, q) => {
  const sorted = values.slice().sort((a, b) => a - b);
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return sorted[i];
};
const avg = values => values.reduce((a, b) => a + b, 0) / (values.length || 1);
const round = (v, n = 3) => Number(v.toFixed(n));

// 逐帧采样：真实 rAF 循环，记录帧间隔、renderer.info 与 __dbg 增量。
const samplePage = ({frameCount}) => `
new Promise(resolve => {
  const deltas = [], calls = [], triangles = [], steps = [];
  let last = performance.now(), n = 0;
  const startSteps = window.__dbg.steps, startFrames = window.__dbg.frames;
  const tick = now => {
    deltas.push(now - last); last = now;
    const info = __test.renderInfo ? __test.renderInfo() : {};
    const mem = __test.memory ? __test.memory() : {};
    calls.push(info.calls ?? 0); triangles.push(info.triangles ?? 0);
    steps.push(window.__dbg.steps);
    if (++n >= ${frameCount}) {
      resolve({
        deltas, calls, triangles,
        stepsDelta: window.__dbg.steps - startSteps,
        framesDelta: window.__dbg.frames - startFrames,
        callsEnd: info.calls ?? 0, trianglesEnd: info.triangles ?? 0,
        textures: mem.textures ?? null, geometries: mem.geometries ?? null, heap: mem.heap ?? null,
        motion: __test.motion ? __test.motion() : null,
        wave: __test.wave ? __test.wave() : null,
        foes: __test.advance ? __test.advance(0, false).enemies.length : null,
      });
      return;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})`;

const metricsOf = result => {
  const out = {};
  for (const {name, value} of result?.metrics || []) out[name] = value;
  return out;
};

async function measure(browser) {
  const {send, ev, go} = browser;
  await go("?foes=full");
  // ?foes=full 自带 1 名默认 elfknight + 2 名演示敌；先清空，稳定重建 2 + 8 = 10，
  // 与基线 foes=10 对齐。非 campaign 调试模式只加载 foes 清单，extra_elfknight
  // 会报 unknown foe，此时退回同名布局的 elfknight，仍保持 32 槽位量级。
  await ev("__test.clearEnemies()");
  await ev(`__test.spawnEnemy("salamander", 100, 0)`);
  await ev(`__test.spawnEnemy("elfknight", 40, 0)`);
  let spawnKind = "extra_elfknight";
  for (let i = 0; i < extras; i++) {
    if (spawnKind === "extra_elfknight") {
      try {
        await ev(`__test.spawnEnemy("extra_elfknight", ${-560 + i * 150}, 0)`);
        continue;
      } catch {
        spawnKind = "elfknight";
        console.warn("[bench] extra_elfknight unavailable in debug mode; using elfknight");
      }
    }
    await ev(`__test.spawnEnemy("elfknight", ${-560 + i * 150}, 0)`);
  }
  for (let t = 0; t < 40; t++) {
    const n = await ev("__test.advance(1, false).enemies.length");
    if (n >= 2 + extras) break;
    await delay(100);
  }
  const foes = await ev("__test.advance(0, false).enemies.length");

  await send("Performance.enable");
  await ev("__test.freeze(false); window.__frozen = false; true");
  // 丢弃首个 rAF 的 loading 抖动：先空转 10 帧再正式计数。
  await ev("new Promise(r=>{let n=0;const f=()=>++n>=10?r(true):requestAnimationFrame(f);requestAnimationFrame(f)})");
  const before = metricsOf(await send("Performance.getMetrics"));
  const sample = await ev(samplePage({frameCount: frames}), {awaitPromise: true});
  const after = metricsOf(await send("Performance.getMetrics"));

  const scriptDelta = (after.ScriptDuration ?? 0) - (before.ScriptDuration ?? 0);
  const taskDelta = (after.TaskDuration ?? 0) - (before.TaskDuration ?? 0);
  const d = sample.deltas.slice(1);   // 去掉首帧（含 Promise 启动）
  return {
    foes,
    spawnKind,
    frames: sample.deltas.length,
    scriptMsPerFrame: round(scriptDelta * 1000 / sample.deltas.length),
    taskMsPerFrame: round(taskDelta * 1000 / sample.deltas.length),
    raf: {avg: round(avg(d)), p95: round(pct(d, 0.95)), max: round(Math.max(...d))},
    info: {
      calls: {avg: round(avg(sample.calls)), max: Math.max(...sample.calls), end: sample.callsEnd},
      triangles: {avg: round(avg(sample.triangles)), end: sample.trianglesEnd},
      textures: sample.textures,
      geometries: sample.geometries,
    },
    heap: sample.heap,
    steps: sample.stepsDelta,
    dbg: {frames: sample.framesDelta, steps: sample.stepsDelta},
    motion: sample.motion,
    wave: sample.wave,
  };
}

let browser;
try {
  if (!["before", "after", "unlabeled"].includes(label)) {
    console.error(`[bench] --label must be before|after (got "${label}")`);
    process.exit(2);
  }
  // 300 帧采样在软件渲染下可能超过默认 45 s，单独放宽命令超时。
  browser = await openGame({commandTimeout: 180000});
  const passes = [];
  for (let i = 0; i < rooms; i++) {
    console.log(`[bench] room ${i + 1}/${rooms}: ?foes=full + ${extras} extra_elfknight`);
    passes.push(await measure(browser));
  }
  const primary = passes[0];
  const result = {
    label,
    stamp,
    origin: process.env.ODIN_ORIGIN || "http://127.0.0.1:8765",
    cdp: process.env.ODIN_CDP || "http://127.0.0.1:9222",
    rooms,
    framesPerRoom: frames,
    extras,
    primary,
    passes,
    notes: [
      "foes=full 的 2 名训练敌 + 8 追加敌 = 10，对齐基线 foes=10",
      `追加敌 kind=${primary.spawnKind}（debug 模式无 extra 清单时退回 elfknight）`,
      "renderer.info.calls 为逐帧均值；triangles 末帧值",
      "Script/TaskDuration 来自 CDP Performance.getMetrics 本窗口差值",
    ],
  };
  mkdirSync(OUT, {recursive: true});
  const path = `${OUT}/bench_v20_${label}_${stamp}.json`;
  writeFileSync(path, JSON.stringify(result, null, 1));
  console.log(`\n[bench ${label}] foes=${primary.foes} frames=${primary.frames}`);
  console.log(`  drawCalls avg/max/end = ${primary.info.calls.avg}/${primary.info.calls.max}/${primary.info.calls.end}`);
  console.log(`  triangles end = ${primary.info.triangles.end}`);
  console.log(`  script/task ms = ${primary.scriptMsPerFrame}/${primary.taskMsPerFrame}`);
  console.log(`  rAF avg/P95/max = ${primary.raf.avg}/${primary.raf.p95}/${primary.raf.max}`);
  console.log(`  textures/geometries/heap = ${primary.info.textures}/${primary.info.geometries}/${primary.heap}`);
  console.log(`  JSON -> ${path}`);
  // 摘要用同样的键名，方便主会话直接 diff before/after。
  if (rooms > 1) console.log(`  rooms=${rooms} drawCalls avg = ${avg(passes.map(p => p.info.calls.avg)).toFixed(1)}`);
} catch (error) {
  console.error(`[bench] ERROR: ${error.message}`);
  process.exitCode = 1;
} finally {
  try { await browser?.close(); } catch {}
}
