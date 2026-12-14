#!/usr/bin/env node
// v2.1 campaign-room performance gate: same room / same enemy count / same DPR.
//
//   node tools/v21_bench_room.mjs --label=before --query='?campaign=gwen&node=4&bgm=off'
//   node tools/v21_bench_room.mjs --label=after  --query='?campaign=gwen&node=4&bgm=off'
//
// Unlike bench_v20_perf.mjs (which uses the ?foes=full debug room), this one
// measures the production campaign room referenced by docs/137.
import {mkdirSync, writeFileSync} from "node:fs";
import {setTimeout as delay} from "node:timers/promises";
import {openGame} from "./playtest_browser.mjs";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const hit = args.find(a => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const label = opt("label", "unlabeled");
const query = opt("query", "?campaign=gwen&node=4&bgm=off");
const extras = Math.max(0, Number(opt("extra", "8")) || 8);
const frames = Math.max(60, Number(opt("frames", "300")) || 300);
const out = opt("out", "artifacts/logs");
process.env.ODIN_CDP ||= "http://127.0.0.1:19327";
process.env.ODIN_ORIGIN ||= "http://127.0.0.1:8765";

const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-");
const pct = (v, q) => { const s = v.slice().sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))]; };
const avg = v => v.reduce((a, b) => a + b, 0) / (v.length || 1);
const round = (v, n = 3) => Number(v.toFixed(n));

const samplePage = n => `
new Promise(resolve => {
  const deltas=[], calls=[], triangles=[];
  let last=performance.now(), i=0;
  const startSteps=window.__dbg.steps;
  const tick=now=>{
    deltas.push(now-last); last=now;
    const info=__test.renderInfo();
    calls.push(info.calls); triangles.push(info.triangles);
    if(++i>=${n}){ resolve({deltas,calls,triangles,stepsDelta:window.__dbg.steps-startSteps,
      mem:__test.memory()}); return; }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})`;

const metrics = r => Object.fromEntries((r?.metrics || []).map(({name, value}) => [name, value]));

const b = await openGame({commandTimeout: 180000});
const {ev, go, send} = b;
let result = null;
try {
  await go(query);
  await ev("__test.clearEnemies()");
  await ev('__test.spawnEnemy("salamander",100,0)');
  await ev('__test.spawnEnemy("elfknight",40,0)');
  for (let i = 0; i < extras; i++) await ev(`__test.spawnEnemy("elfknight",${-560 + i * 150},0)`);
  for (let t = 0; t < 40; t++) {
    const n = await ev("__test.advance(1,false).enemies.length");
    if (n >= 2 + extras) break;
    await delay(100);
  }
  const foes = await ev("__test.advance(0,false).enemies.length");
  await send("Performance.enable");
  await ev("__test.freeze(false); window.__frozen=false; true");
  await ev("new Promise(r=>{let n=0;const f=()=>++n>=10?r(true):requestAnimationFrame(f);requestAnimationFrame(f)})");
  const before = metrics(await send("Performance.getMetrics"));
  const s = await ev(samplePage(frames), {awaitPromise: true});
  const after = metrics(await send("Performance.getMetrics"));
  const d = s.deltas.slice(1);
  result = {
    label, stamp, query, foes, frames: s.deltas.length,
    scriptMsPerFrame: round((after.ScriptDuration - before.ScriptDuration) * 1000 / s.deltas.length),
    taskMsPerFrame: round((after.TaskDuration - before.TaskDuration) * 1000 / s.deltas.length),
    raf: {avg: round(avg(d)), p95: round(pct(d, 0.95)), max: round(Math.max(...d))},
    calls: {avg: round(avg(s.calls)), max: Math.max(...s.calls), end: s.calls.at(-1)},
    triangles: s.triangles.at(-1),
    memory: s.mem,
    quality: await ev("JSON.stringify(__test.quality())").catch(() => null),
  };
  mkdirSync(out, {recursive: true});
  const path = `${out}/v21_bench_${label}_${stamp}.json`;
  writeFileSync(path, JSON.stringify(result, null, 1));
  console.log(`[v21-bench ${label}] ${query} foes=${foes} frames=${result.frames}`);
  console.log(`  calls avg/max/end = ${result.calls.avg}/${result.calls.max}/${result.calls.end}`);
  console.log(`  script/task ms = ${result.scriptMsPerFrame}/${result.taskMsPerFrame}`);
  console.log(`  rAF avg/P95/max = ${result.raf.avg}/${result.raf.p95}/${result.raf.max}`);
  console.log(`  memory = ${JSON.stringify(result.memory)}`);
  console.log(`  JSON -> ${path}`);
} catch (e) {
  console.error("[v21-bench] ERROR:", e.message);
  process.exitCode = 1;
} finally {
  await b.close();
}
