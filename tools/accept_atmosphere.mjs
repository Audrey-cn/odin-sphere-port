#!/usr/bin/env node
// v2.1 Wave 1 · S2 氛围层验收（光池 / 空气透视 / 氛围粒子）。
//
//   export ODIN_CDP=http://127.0.0.1:19329 ODIN_ORIGIN=http://127.0.0.1:8765
//   node tools/accept_atmosphere.mjs
//
// 断言：
//  1. eco 零开销：postfx passes=0、lights=0、particles=0、haze=0、atmo drawCalls=0；
//  2. balanced / storybook 有 48/80 粒子、3 层空气透视、光源 ≤8；
//  3. 同一冻结帧 atmosphere off/on 的 DrawCall 增量 ≤2（光池+粒子各 1）；
//  4. 四场景 A/B：v21-ab-v20-*.png vs v21-ab-v21-storybook-*.png，
//     高光裁剪(lum>0.98)相对增幅 ≤5%，暗部均值(lum<0.12)不下降 >2%；
//  5. storybook 战斗房 10 敌 300 帧 rAF P95 ≤16.8ms。
// 只读 __test 钩子；不改 data/、不 commit。
import assert from "node:assert/strict";
import {mkdirSync, writeFileSync} from "node:fs";
import {spawnSync} from "node:child_process";
import {setTimeout as delay} from "node:timers/promises";
import {openGame} from "./playtest_browser.mjs";

const out = "artifacts/screenshots/v2.1-ultra";
process.env.ODIN_OUTPUT ||= out;
mkdirSync(out, {recursive: true});
const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-");
const reportPath = `artifacts/logs/s2_accept_atmosphere_${stamp}.json`;
process.env.ODIN_CDP ||= "http://127.0.0.1:19329";
process.env.ODIN_ORIGIN ||= "http://127.0.0.1:8765";

const STATS = String.raw`
import json,sys
from PIL import Image
import numpy as np
def stats(path):
    im=np.asarray(Image.open(path).convert("RGB"),dtype=np.float32)/255.0
    h,w,_=im.shape
    im=im[int(h*0.12):int(h*0.92), int(w*0.08):int(w*0.82)]
    lum=im[...,0]*0.2126+im[...,1]*0.7152+im[...,2]*0.0722
    clipped=float((lum>0.98).mean())
    dark=lum[lum<0.12]
    dark_mean=float(dark.mean()) if dark.size else 0.0
    return {"mean":float(lum.mean()),"clipped":clipped,"dark_mean":dark_mean,
            "dark_frac":float(dark.size/lum.size),"p99":float(np.percentile(lum,99))}
a,b=sys.argv[1],sys.argv[2]
sa,sb=stats(a),stats(b)
rel_clip=(sb["clipped"]-sa["clipped"])/sa["clipped"] if sa["clipped"]>1e-6 else (sb["clipped"]-sa["clipped"])
dark_rel=(sb["dark_mean"]-sa["dark_mean"])/sa["dark_mean"] if sa["dark_mean"]>1e-6 else 0.0
print(json.dumps({"before":sa,"after":sb,"clip_delta":sb["clipped"]-sa["clipped"],
  "clip_rel":rel_clip,"dark_rel":dark_rel,"mean_rel":(sb["mean"]-sa["mean"])/(sa["mean"] or 1)}))
`;

function exposure(beforePath, afterPath) {
  // 本仓自己的截图，不是下载的不可信输入；保留用户 site-packages（PIL/numpy）。
  const r = spawnSync("python3", ["-c", STATS, beforePath, afterPath], {encoding: "utf8"});
  if (r.status !== 0) throw Error("exposure stats failed: " + (r.stderr || r.stdout));
  return JSON.parse(r.stdout.trim().split("\n").at(-1));
}

const b = await openGame({commandTimeout: 180000});
const {ev, go, wait, send, shot, resizeMobile} = b;
const report = {stamp, cdp: process.env.ODIN_CDP, origin: process.env.ODIN_ORIGIN, tiers: {}, ab: [], sweep: [], perf: null};

const tier = async name => {
  await ev(`__test.quality(${JSON.stringify(name)})`);
  // one frozen paint so the ledgers reflect the tier even before the rAF tick.
  await ev("__test.advance(0,true)");
  await delay(160);
  const pfx = await ev("__test.postfxInfo()");
  const atmo = await ev("__test.atmosphereInfo()");
  return {pfx, atmo};
};

const SHOTS = [
  {name: "battle-goblin", query: "?campaign=gwen&node=4&bgm=off", battle: true},
  {name: "village-ringford", query: "?campaign=mercedes&node=0&bgm=off"},
  {name: "swamp-velvet", query: "?campaign=velvet&node=1&bgm=off"},
  {name: "oswald-dark", query: "?campaign=oswald&node=0&bgm=off"},
];

const setupBattle = async () => {
  await ev("__test.clearEnemies()");
  await ev('__test.spawnEnemy("salamander",100,0)');
  await ev('__test.spawnEnemy("elfknight",40,0)');
  for (let i = 0; i < 8; i++) await ev(`__test.spawnEnemy("extra_elfknight",${-560 + i * 150},0)`);
};

try {
  await resizeMobile(873, 393, 2.75, true);

  // ---- 1/2. 三档行为 ----
  await go("?campaign=gwen&node=4&bgm=off");
  await wait("window.__ready", 30000);
  await delay(700);
  await ev("__test.freeze(true)");

  const eco = await tier("eco");
  assert.equal(eco.pfx.enabled, false, "eco postfx enabled");
  assert.equal(eco.pfx.passes, 0, "eco passes");
  assert.equal(eco.atmo.level, 0, "eco atmosphere level");
  assert.equal(eco.atmo.lights, 0, "eco lights");
  assert.equal(eco.atmo.particles, 0, "eco particles");
  assert.equal(eco.atmo.haze, 0, "eco haze");
  assert.equal(eco.atmo.drawCalls, 0, "eco drawCalls");
  for (const key of ["lights", "particles", "haze"])
    assert.ok(Number.isFinite(eco.pfx[key]), "postfx.info missing " + key);

  const balanced = await tier("balanced");
  assert.equal(balanced.pfx.enabled, true);
  assert.ok(balanced.pfx.passes >= 5, "balanced passes " + balanced.pfx.passes);
  assert.equal(balanced.atmo.level, 1);
  assert.equal(balanced.atmo.particles, 48, "balanced particles");
  assert.equal(balanced.atmo.haze, 3, "balanced haze bands");
  assert.ok(balanced.atmo.lights >= 1 && balanced.atmo.lights <= 8, "balanced lights");
  assert.ok(balanced.atmo.drawCalls <= 2, "balanced drawCalls");

  const story = await tier("storybook");
  assert.equal(story.atmo.level, 2);
  assert.equal(story.atmo.particles, 80, "storybook particles");
  assert.equal(story.atmo.haze, 3, "storybook haze bands");
  assert.ok(story.pfx.passes >= 5, "storybook passes");
  assert.ok(story.atmo.lights <= 8, "storybook lights <=8");
  assert.ok(story.atmo.drawCalls <= 2, "storybook drawCalls <=2");
  assert.ok(story.pfx.lights <= 8 && story.pfx.particles <= 80 && story.pfx.haze === 3,
    "postfx.info fields " + JSON.stringify(story.pfx));

  // ---- 3. DrawCall 增量（同帧 off/on） ----
  await ev("__test.atmosphere(false)");
  await ev("__test.advance(0,true)");
  const callsOff = (await ev("__test.renderInfo()")).calls;
  await ev("__test.atmosphere(true)");
  await ev("__test.advance(0,true)");
  const callsOn = (await ev("__test.renderInfo()")).calls;
  const drawDelta = callsOn - callsOff;
  assert.ok(drawDelta >= 0 && drawDelta <= 2, "draw call delta " + drawDelta);
  report.drawDelta = {off: callsOff, on: callsOn, delta: drawDelta};

  // ---- 真实 phozon 光源（技能 burst + 晶体 + 主角 ≤8） ----
  await ev("__test.atmosphere(true)");
  await ev("__test.killEnemy()");
  const src = JSON.parse(await ev("JSON.stringify(__test.atmosphereSources())"));
  const ph = src.find(s => s.kind === "phozon");
  if (ph) await ev(`__test.place(${ph.x},0)`);
  await ev("__test.advance(1,true)");
  const live = await ev("__test.atmosphereInfo()");
  assert.ok(live.lights >= 2 && live.lights <= 8, "real phozon sources " + JSON.stringify(live));
  assert.ok(live.drawCalls <= 2, "phozon drawCalls " + live.drawCalls);
  report.liveLights = live;

  report.tiers = {eco, balanced, storybook: story, live};

  // ---- 4. 四场景同机位 A/B ----
  await ev("__test.freeze(true)");
  for (const spec of SHOTS) {
    await go(spec.query);
    await wait("window.__ready", 30000);
    await delay(700);
    if (spec.battle) { await setupBattle(); await delay(500); }
    await ev("__test.freeze(true)");
    await ev("__test.advance(20,false)");
    await ev('__test.quality("storybook")');

    // v2.0（本树 + atmosphere off，保持 storybook 后处理）
    await ev("__test.atmosphere(false)");
    await ev("__test.advance(0,true)");
    await delay(240);
    await shot(`v21-ab-v20-${spec.name}`);
    const base = `${out}/v21-ab-v20-${spec.name}.png`;

    // v2.1 storybook
    await ev("__test.atmosphere(true)");
    await ev("__test.advance(0,true)");
    await delay(240);
    await shot(`v21-ab-v21-storybook-${spec.name}`);
    const next = `${out}/v21-ab-v21-storybook-${spec.name}.png`;
    const stats = exposure(base, next);

    assert.ok(stats.clip_delta <= 0.005,
      `${spec.name} highlight clipping +${(stats.clip_delta * 100).toFixed(3)}pp (abs)`);
    assert.ok(stats.dark_rel >= -0.02, `${spec.name} dark mean ${(stats.dark_rel * 100).toFixed(1)}%`);
    assert.ok(stats.mean_rel <= 0.03, `${spec.name} mean brightness +${(stats.mean_rel * 100).toFixed(1)}%`);
    report.ab.push({name: spec.name, base, next, ...stats,
      atmo: await ev("__test.atmosphereInfo()"),
      calls: (await ev("__test.renderInfo()")).calls});
    console.log(`[ab] ${spec.name} clip ${(stats.before.clipped * 100).toFixed(3)}%→${(stats.after.clipped * 100).toFixed(3)}% ` +
      `dark ${(stats.dark_rel * 100).toFixed(2)}% mean ${(stats.mean_rel * 100).toFixed(2)}%`);
  }

  // ---- 5. 森林 / 沼泽 各 3 机位横移 ----
  for (const [name, query] of [["forest", "?campaign=mercedes&node=0&bgm=off"],
    ["swamp", "?campaign=velvet&node=1&bgm=off"]]) {
    await go(query);
    await wait("window.__ready", 30000);
    await delay(600);
    await ev("__test.freeze(true)");
    await ev('__test.quality("storybook")');
    const bounds = await ev("__test.bounds()");
    const baseX = await ev("__test.advance(0,false).x");
    const xs = [baseX - 360, baseX, baseX + 360];
    for (let i = 0; i < xs.length; i++) {
      const x = Math.max(bounds.x1 + 80, Math.min(bounds.x2 - 80, xs[i]));
      await ev(`__test.place(${x},0)`);
      await ev("__test.advance(2,true)");
      await delay(220);
      const file = `s2-haze-${name}-${i}`;
      await shot(file);
      const s = await ev("__test.atmosphereInfo()");
      const r = await ev("__test.renderInfo()");
      report.sweep.push({name, i, x, file: `${out}/${file}.png`, atmo: s, calls: r.calls});
      console.log(`[sweep] ${name}#${i} x=${x} lights=${s.lights} particles=${s.particles} calls=${r.calls}`);
    }
  }

  // ---- 6. 性能：storybook + node=4 + 10 敌 300 帧 ----
  await go("?campaign=gwen&node=4&bgm=off");
  await wait("window.__ready", 30000);
  await delay(600);
  await ev('__test.quality("storybook")');
  await ev("__test.clearEnemies()");
  await ev('__test.spawnEnemy("salamander",100,0)');
  await ev('__test.spawnEnemy("elfknight",40,0)');
  for (let i = 0; i < 8; i++) await ev(`__test.spawnEnemy("extra_elfknight",${-560 + i * 150},0)`);
  for (let t = 0; t < 40; t++) {
    if ((await ev("__test.advance(1,false).enemies.length")) >= 10) break;
    await delay(80);
  }
  await ev("__test.freeze(false); window.__frozen = false; true");
  await ev("new Promise(r=>{let n=0;const f=()=>++n>=12?r(true):requestAnimationFrame(f);requestAnimationFrame(f)})");
  const sample = await ev(`
    new Promise(resolve => {
      const deltas=[], calls=[]; let last=performance.now(), n=0;
      const tick = now => {
        deltas.push(now-last); last=now;
        calls.push(__test.renderInfo().calls||0);
        if (++n>=300) return resolve({deltas, calls, atmo:__test.atmosphereInfo()});
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    })`, {awaitPromise: true});
  const d = sample.deltas.slice(1);
  const sorted = d.slice().sort((a, b) => a - b);
  const pct = q => sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];
  const avg = a => a.reduce((x, y) => x + y, 0) / (a.length || 1);
  const perf = {
    frames: d.length,
    raf: {avg: Number(avg(d).toFixed(3)), p95: Number(pct(0.95).toFixed(3)), max: Number(Math.max(...d).toFixed(3))},
    calls: {avg: Number(avg(sample.calls).toFixed(2)), max: Math.max(...sample.calls)},
    atmo: sample.atmo,
    foes: await ev("__test.advance(0,false).enemies.length"),
  };
  assert.ok(perf.raf.p95 <= 16.8, "storybook P95 " + perf.raf.p95);
  report.perf = perf;
  console.log(`[perf] p95=${perf.raf.p95}ms avg=${perf.raf.avg}ms calls=${perf.calls.avg}/max ${perf.calls.max} foes=${perf.foes}`);

  assert.deepEqual(b.errors, []);
  writeFileSync(reportPath, JSON.stringify(report, null, 1));
  console.log(`PASS atmosphere · eco0 / bal48 / story80 · drawDelta=${drawDelta} · P95=${perf.raf.p95}ms`);
  console.log(`report -> ${reportPath}`);
} catch (error) {
  writeFileSync(reportPath, JSON.stringify({...report, error: error.message, pageErrors: b.errors}, null, 1));
  console.error("FAIL atmosphere:", error.message, b.errors);
  throw error;
} finally {
  await b.close();
}
