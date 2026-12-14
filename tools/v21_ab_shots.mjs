#!/usr/bin/env node
// v2.1 A/B 同机位截图：873x393 横屏、固定动画帧、指定画质档。
//
//   node tools/v21_ab_shots.mjs --tag=before
//   node tools/v21_ab_shots.mjs --tag=after --quality=storybook
//   ODIN_CDP=http://127.0.0.1:19329 node tools/v21_ab_shots.mjs --tag=after-s2
//
// 输出：artifacts/screenshots/v2.1-ultra/<tag>-<scene>.png 与一个 JSON 元数据。
// 只读 __test 钩子；不修改运行时。
import {mkdirSync, writeFileSync} from "node:fs";
import {setTimeout as delay} from "node:timers/promises";
import {openGame} from "./playtest_browser.mjs";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const hit = args.find(a => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const tag = opt("tag", "before");
const quality = opt("quality", "balanced");
const out = opt("out", "artifacts/screenshots/v2.1-ultra");
process.env.ODIN_OUTPUT ||= out;
mkdirSync(out, {recursive: true});

const SHOTS = [
  {
    name: "battle-goblin",
    query: "?campaign=gwen&node=4&bgm=off",
    async setup(b) {
      // 10 foes: the v2.0 baseline formulation (2 demo + 8 extras).
      await b.ev("__test.clearEnemies()");
      await b.ev('__test.spawnEnemy("salamander",100,0)');
      await b.ev('__test.spawnEnemy("elfknight",40,0)');
      for (let i = 0; i < 8; i++) await b.ev(`__test.spawnEnemy("elfknight",${-560 + i * 150},0)`);
    },
  },
  {
    name: "village-ringford",
    query: "?campaign=mercedes&node=0&bgm=off",
  },
  {
    name: "swamp-velvet",
    query: "?campaign=velvet&node=1&bgm=off",
  },
  {
    name: "oswald-dark",
    query: "?campaign=oswald&node=0&bgm=off",
  },
];

const b = await openGame({commandTimeout: 120000});
const {ev, go, wait, send} = b;
const report = {tag, quality, cdp: process.env.ODIN_CDP, shots: []};

try {
  await b.resizeMobile(873, 393, 2.75, true);
  for (const spec of SHOTS) {
    await go(spec.query);
    await wait("window.__ready", 30000);
    await delay(700);
    if (spec.setup) await spec.setup(b);
    await delay(400);
    // Same animation frame across runs: freeze the clock, step to a stable
    // idle/attack phase, then pin the quality preset.
    await ev("__test.freeze(true)");
    await ev("__test.advance(20, false)");
    await ev(`__test.quality(${JSON.stringify(quality)})`);
    await delay(180);
    await ev("__test.advance(0, true)");
    await delay(260);
    await send("Page.captureScreenshot", {format: "png"}); // warm the frame
    const file = `${tag}-${spec.name}.png`;
    await b.shot(file.replace(/\.png$/, ""));
    report.shots.push({
      name: spec.name,
      query: spec.query,
      file: `${out}/${file}`,
      render: await ev("JSON.stringify(__test.renderInfo())").catch(() => null),
      stage: await ev("JSON.stringify(__test.stageInfo?.() ?? null)").catch(() => null),
      motion: await ev("JSON.stringify(__test.motion())").catch(() => null),
    });
    console.log(`[shot] ${file} drawCalls=${JSON.parse(report.shots.at(-1).render || "{}").calls}`);
  }
} catch (error) {
  console.error("[shots] ERROR:", error.message);
  process.exitCode = 1;
} finally {
  writeFileSync(`${out}/${tag}-report.json`, JSON.stringify(report, null, 1));
  await b.close();
}
