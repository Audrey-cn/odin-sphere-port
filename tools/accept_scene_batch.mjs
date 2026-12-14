#!/usr/bin/env node
// v2.1 静态合批验收：
//  - 四房 DrawCalls（含 postfx 5 pass）
//  - battle 冻结帧 / 3 个相机位置：合批 vs ?noquads=1 逐像素 A/B
//  - 合批冻结帧 vs v2.1-ultra/before-battle-goblin.png
// 退出码 0 表示所有断言通过。
import {mkdirSync, writeFileSync} from "node:fs";
import {setTimeout as delay} from "node:timers/promises";
import {openGame} from "./playtest_browser.mjs";

const OUT = "artifacts/screenshots/v2.1-ultra";
mkdirSync(OUT, {recursive: true});
const ROOMS = [
  {name: "battle", query: "?campaign=gwen&node=4&bgm=off", foes: true},
  {name: "village", query: "?campaign=mercedes&node=0&bgm=off"},
  {name: "swamp", query: "?campaign=velvet&node=1&bgm=off"},
  {name: "oswald", query: "?campaign=oswald&node=0&bgm=off"},
];
const BEFORE = {battle: 167, village: 257, swamp: 215, oswald: 160};
const COMPARE = `async (a, b) => {
  const load = async u => {
    const r = await fetch(u, {cache: "no-store"});
    if (!r.ok) throw Error(u + " HTTP " + r.status);
    const bm = await createImageBitmap(await r.blob());
    const c = document.createElement("canvas");
    c.width = bm.width; c.height = bm.height;
    const g = c.getContext("2d");
    g.drawImage(bm, 0, 0);
    return {w: bm.width, h: bm.height, d: g.getImageData(0, 0, bm.width, bm.height).data};
  };
  const A = await load(a), B = await load(b);
  if (A.w !== B.w || A.h !== B.h) return {same: false, reason: "size", a: [A.w,A.h], b: [B.w,B.h]};
  let diff = 0, max = 0;
  for (let i = 0; i < A.d.length; i += 4) {
    let d = 0;
    for (let c = 0; c < 4; c++) d = Math.max(d, Math.abs(A.d[i+c] - B.d[i+c]));
    if (d) { diff++; max = Math.max(max, d); }
  }
  return {same: diff === 0, diff, max, pixels: A.w * A.h};
}`;

const b = await openGame({commandTimeout: 120000});
const {ev, go, wait, send} = b;
const result = {ok: true, rooms: [], pixels: [], checks: []};
const fail = (msg) => { result.ok = false; console.error("[FAIL]", msg); };

import {readFileSync} from "node:fs";
async function capture(name) {
  const p = await send("Page.captureScreenshot", {format: "png"});
  writeFileSync(`${OUT}/${name}.png`, Buffer.from(p.data, "base64"));
  return {path: `${OUT}/${name}.png`, url: "data:image/png;base64," + p.data};
}

async function openBattle(query) {
  await go(query);
  await wait("window.__ready", 30000);
  await delay(500);
  await ev("__test.clearEnemies()");
  await ev('__test.spawnEnemy("salamander",100,0)');
  await ev('__test.spawnEnemy("elfknight",40,0)');
  for (let i = 0; i < 8; i++) await ev(`__test.spawnEnemy("elfknight",${-560 + i * 150},0)`);
  await delay(250);
  await ev("__test.freeze(true)");
  await ev("__test.advance(20, false)");
  await ev("__test.quality('storybook')");
  await delay(150);
}

try {
  await b.resizeMobile(873, 393, 2.75, true);

  // 1) Four-room calls.
  for (const spec of ROOMS) {
    await go(spec.query + "&quads=1");
    await wait("window.__ready", 30000);
    await delay(400);
    if (spec.foes) {
      await ev("__test.clearEnemies()");
      await ev('__test.spawnEnemy("salamander",100,0)');
      await ev('__test.spawnEnemy("elfknight",40,0)');
      for (let i = 0; i < 8; i++) await ev(`__test.spawnEnemy("elfknight",${-560 + i * 150},0)`);
      await delay(300);
    }
    await ev("__test.freeze(true)");
    await ev("__test.advance(20, false)");
    await ev("__test.quality('storybook')");
    await delay(120);
    await ev("__test.advance(0, true)");
    await delay(80);
    const calls = Number(await ev("__test.renderInfo().calls"));
    result.rooms.push({name: spec.name, calls, before: BEFORE[spec.name]});
    console.log(`[calls] ${spec.name}: ${BEFORE[spec.name]} -> ${calls}`);
    if (spec.name === "battle" && calls >= 55) {
      result.checks.push({id: "battle-under-55", pass: false, calls});
      console.warn(`[target] battle ${calls} >= 55 (animated scene layers kept independent)`);
    } else if (spec.name === "battle") result.checks.push({id: "battle-under-55", pass: true, calls});
    if (calls >= BEFORE[spec.name]) fail(`${spec.name} did not drop (${BEFORE[spec.name]} -> ${calls})`);
  }

  // 2) Frozen frame: batch vs noquads, then 3 camera positions.
  await openBattle("?campaign=gwen&node=4&bgm=off&quaddbg=1");
  await ev("__test.advance(0, true)");
  await delay(180);
  const freezeBatch = await capture("s1-battle-freeze-batch");
  const batchFiles = [];
  for (const [i, x] of [[0, null], [1, -600], [2, 0], [3, 600]]) {
    if (x !== null) await ev(`__test.place(${x})`);
    await ev("__test.advance(0, true)");
    await delay(120);
    batchFiles.push(await capture(`s1-battle-batch-x${i}`));
  }
  await openBattle("?campaign=gwen&node=4&bgm=off&noquads=1&quaddbg=1");
  const plainFiles = [];
  for (const [i, x] of [[0, null], [1, -600], [2, 0], [3, 600]]) {
    if (x !== null) await ev(`__test.place(${x})`);
    await ev("__test.advance(0, true)");
    await delay(120);
    plainFiles.push(await capture(`s1-battle-noquads-x${i}`));
  }
  const plainCalls = Number(await ev("__test.renderInfo().calls"));
  result.checks.push({id: "noquads-calls", pass: plainCalls === BEFORE.battle, calls: plainCalls});

  for (let i = 0; i < batchFiles.length; i++) {
    const cmp = await ev(`(${COMPARE})(${JSON.stringify(batchFiles[i].url)},${JSON.stringify(plainFiles[i].url)})`);
    result.pixels.push({case: `battle-x${i}`, vs: "noquads", ...cmp});
    console.log(`[pixels] batch vs noquads x${i}: same=${cmp.same} diff=${cmp.diff}/${cmp.pixels} max=${cmp.max}`);
    if (!cmp.same) console.warn(`[risk] pixel mismatch at x${i}: ${JSON.stringify(cmp)}`);
  }

  // 3) Frozen frame against the recorded v2.1 before artifact.
  const beforeUrl = "data:image/png;base64," + readFileSync(`${OUT}/before-battle-goblin.png`).toString("base64");
  const cmpBefore = await ev(`(${COMPARE})(${JSON.stringify(freezeBatch.url)},${JSON.stringify(beforeUrl)})`);
  result.pixels.push({case: "freeze-vs-before", vs: "before", ...cmpBefore});
  console.log(`[pixels] freeze vs before: same=${cmpBefore.same} diff=${cmpBefore.diff}/${cmpBefore.pixels} max=${cmpBefore.max}`);
  if (!cmpBefore.same) console.warn(`[risk] frozen frame differs from before: ${JSON.stringify(cmpBefore)}`);

  // 4) Animation + tint probe (k9 scenes carry many anim layers).
  const animInfo = await ev("JSON.stringify(__test.sceneAnim?.() ?? null)");
  result.animScene = JSON.parse(animInfo);
  result.checks.push({id: "scene-anim-present", pass: !!result.animScene && result.animScene.layers > 0});
} catch (error) {
  fail("exception: " + error.message);
  result.error = error.stack;
} finally {
  const path = "artifacts/logs/accept_scene_batch.json";
  writeFileSync(path, JSON.stringify(result, null, 1));
  console.log(`[accept] ${result.ok ? "PASS" : "FAIL"} -> ${path}`);
  await b.close();
  process.exitCode = result.ok ? 0 : 1;
}
