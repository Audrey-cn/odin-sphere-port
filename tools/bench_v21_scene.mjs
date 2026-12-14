#!/usr/bin/env node
// v2.1 静态场景合批基准：4 个房间、873×393 DPR2.75、storybook、冻结帧。
// 采集 renderer.info.render.calls 与场景 graph（mesh/material/renderOrder/band）。
//
//   ODIN_CDP=http://127.0.0.1:19328 ODIN_ORIGIN=http://127.0.0.1:8765 \
//     node tools/bench_v21_scene.mjs --tag=before [--frames=120]
//
// 输出 artifacts/logs/bench_v21_<tag>_<stamp>.json
import {mkdirSync, writeFileSync} from "node:fs";
import {setTimeout as delay} from "node:timers/promises";
import {openGame} from "./playtest_browser.mjs";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const hit = args.find(a => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const tag = opt("tag", "before");
const frames = Number(opt("frames", "120"));
const quality = opt("quality", "storybook");

const ROOMS = [
  {name: "battle", query: "?campaign=gwen&node=4&bgm=off", foes: true},
  {name: "village", query: "?campaign=mercedes&node=0&bgm=off"},
  {name: "swamp", query: "?campaign=velvet&node=1&bgm=off"},
  {name: "oswald", query: "?campaign=oswald&node=0&bgm=off"},
];

// Compact, deterministic scene-graph census from the ?quaddbg=1 export.
const CENSUS = `(() => {
  const s = globalThis.__sceneDebug;
  if (!s) return null;
  const meshes = [];
  s.root.traverse(o => { if (o.isMesh) meshes.push(o); });
  const matKey = m => (m.map ? m.map.uuid : "solid") + "|" + m.blending;
  const counts = {};
  for (const m of meshes) counts[matKey(m.material)] = (counts[matKey(m.material)] || 0) + 1;
  // layer rows carry the live parallax band and the meshes they own.
  const bands = s.layers.map(row => ({
    name: row.group.name.replace("scene:", ""),
    index: row.index, k: row.k, ky: row.ky, period: row.period || 0,
    sky: !!row.sky, anim: !!row.anim,
    meshes: row.group.children.filter(c => c.isMesh).length,
    orders: row.group.children.filter(c => c.isMesh).map(c => c.renderOrder),
    materials: row.group.children.filter(c => c.isMesh).map(c => matKey(c.material)),
  }));
  return {
    meshes: meshes.length,
    distinctMaterials: Object.keys(counts).length,
    materialDraws: Object.entries(counts).sort((a,b)=>b[1]-a[1]),
    triangles: s.root.children.reduce((n,c)=>n, 0),
    layers: s.layers.length,
    animated: s.animLayers.length,
    bands,
  };
})()`;

const b = await openGame({commandTimeout: 120000});
const {ev, go, wait} = b;
const report = {
  tag, quality, frames, cdp: process.env.ODIN_CDP,
  origin: process.env.ODIN_ORIGIN, shots: [], tool: "bench_v21_scene",
  time: new Date().toISOString(),
};

try {
  await b.resizeMobile(873, 393, 2.75, true);
  for (const spec of ROOMS) {
    const base = spec.query + "&quaddbg=1";
    await go(base);
    await wait("window.__ready", 30000);
    await delay(600);
    if (spec.foes) {
      await ev("__test.clearEnemies()");
      await ev('__test.spawnEnemy("salamander",100,0)');
      await ev('__test.spawnEnemy("elfknight",40,0)');
      for (let i = 0; i < 8; i++) await ev(`__test.spawnEnemy("elfknight",${-560 + i * 150},0)`);
      await delay(400);
    }
    await ev("__test.freeze(true)");
    await ev("__test.advance(20, false)");
    await ev(`__test.quality(${JSON.stringify(quality)})`);
    await delay(180);
    // warm one frame, then sample N draws without advancing logic.
    await ev("__test.advance(0, true)");
    await delay(120);
    const calls = [];
    for (let i = 0; i < frames; i++) {
      await ev("__test.advance(0, true)");
      calls.push(Number(await ev("__test.renderInfo().calls")));
    }
    const info = await ev("JSON.stringify(__test.renderInfo())");
    const c = await ev(CENSUS)?.catch(() => null);
    const census = typeof c === "string" ? JSON.parse(c) : c;
    const row = {
      name: spec.name,
      query: base,
      calls: {
        min: Math.min(...calls), max: Math.max(...calls),
        avg: Math.round(calls.reduce((a, v) => a + v, 0) / calls.length * 100) / 100,
        last: calls.at(-1), samples: calls.length,
      },
      render: JSON.parse(info),
      census,
    };
    report.shots.push(row);
    console.log(`[bench] ${spec.name} calls min/avg/max=${row.calls.min}/${row.calls.avg}/${row.calls.max}` +
      (census ? ` meshes=${census.meshes} mats=${census.distinctMaterials} layers=${census.layers}` : " census=null"));
  }
  const battle = report.shots.find(s => s.name === "battle");
  report.battleCalls = battle?.calls.avg ?? null;
  report.targetMet = typeof report.battleCalls === "number" && report.battleCalls < 55;
} catch (error) {
  console.error("[bench] ERROR:", error.message);
  report.error = error.message;
  process.exitCode = 1;
} finally {
  mkdirSync("artifacts/logs", {recursive: true});
  const stamp = tag + "_" + new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "-");
  const path = `artifacts/logs/bench_v21_${stamp}.json`;
  writeFileSync(path, JSON.stringify(report, null, 1));
  console.log(`[bench] wrote ${path} targetMet=${report.targetMet}`);
  await b.close();
}
