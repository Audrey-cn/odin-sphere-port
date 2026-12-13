#!/usr/bin/env node
// THROW/DUMP potion regression (docs/133).
//
// Uses the frozen campaign fixture used by the other accept tools: one
// pacified foe, a seeded inventory and the real useItems path. The spec values
// (A/A-) are re-read from data/web/loot/manifest.json and compared with the
// runtime snapshot, so a data edit cannot pass silently.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {openGame} from "./playtest_browser.mjs";
import {readJsonDisk} from "./lib/disk-json.mjs";

const read = file => readJsonDisk(new URL("../data/web/" + file + ".json", import.meta.url));
const loot = read("loot/manifest");
const cases = [
  {id: 376, mode: "THROW", enemy: 150, kind: "fire"},
  {id: 377, mode: "DUMP", enemy: 60, kind: "cyclone"},
  {id: 378, mode: "THROW", enemy: 120, kind: "drain"},
  {id: 387, mode: "THROW", enemy: 120, kind: "morph"},
  {id: 393, mode: "THROW", enemy: 120, kind: "flash"},
  {id: 394, mode: "THROW", enemy: 140, kind: "poison"},
  {id: 396, mode: "DUMP", enemy: 120, kind: "volcano"},
  {id: 403, mode: "THROW", enemy: 120, kind: "ooze"},
];

const b = await openGame({freezeAtStart: true, commandTimeout: 120000});
const {ev, go, wait, send} = b;
const tick = n => ev("__test.advance(" + n + ",false)");
const bag = () => ev("__test.inventory()");
const potion = () => ev("__test.potion()");
const counts = () => ev("__test.sfx()");

async function setup() {
  await b.resize(960, 540);
  await go("?campaign=gwen&node=17&bgm=off");
  const key = "odin.room.1.gwen";
  const save = JSON.parse(await ev("JSON.stringify(JSON.parse(localStorage.getItem(" + JSON.stringify(key) + ")))"));
  save.hp = 999;
  save.inventory.carried = {};
  await ev("localStorage.setItem(" + JSON.stringify(key) + "," + JSON.stringify(JSON.stringify(save)) + ")");
  await go("?campaign=gwen&resume=1&bgm=off");
  await wait("window.__ready && window.__frozen");
  // The cue bank supplies ON_MEMORY_0625. Do not fail the run when a local
  // checkout deliberately omits data/web/audio.
  const audio = await wait("__test.audio().loaded", 25000).catch(() => false);
  return audio;
}

async function clearEffects() {
  // Fire last 20 s (docs/133 A). Advance until every transient has expired;
  // the effect manager disposes expired meshes itself.
  for (let n = 0; n < 1400; n += 50) {
    const p = await potion();
    if (!p) break;
    if (!p.zones.length && !p.bursts.length && !p.projectiles.length) break;
    await tick(50);
  }
  const p = await potion();
  assert.equal(p.zones.length, 0, "potion zone was not disposed");
  assert.equal(p.bursts.length, 0, "potion burst was not disposed");
  assert.equal(p.projectiles.length, 0, "thrown bottle was not disposed");
  assert.equal(p.visuals, 0, "potion visuals leaked into the scene");
}

async function run(c, audio) {
  const values = loot.items[String(c.id)].grades[0];
  const mode = read("item-actions/gwen").use[c.id].mode;
  assert.equal(mode, c.mode, "item-actions mode for " + c.id);

  await ev("__test.reset()");
  const pos = await tick(3);
  assert.equal(pos.state, "IDLE", "hero did not settle after reset");
  const target = await ev("__test.itemTarget('warrior'," + (Math.round(pos.x) + c.enemy) + ")");
  assert.ok(target, "failed to spawn the effect target");
  const settled = await tick(2);
  assert.equal(settled.state, "IDLE", "hero did not settle");
  assert.equal(await ev("__test.giveItem(" + c.id + ")"), 1);
  const before = await bag();
  const beforeSfx = await counts();
  const beforeStats = (await potion()).stats;

  const used = await ev("__test.useItem(" + c.id + ")");
  assert.equal(used, true, "useItems rejected " + c.id);
  if (c.mode === "THROW") {
    assert.equal((await ev("__test.itemMotion()")).clip, "THROW");
    // Release frame 18 for Gwendolyn (docs/128/133).
    await tick(17);
    assert.equal((await bag()).carried[c.id], before.carried[c.id], "stock debited before release");
    await tick(1);
  } else {
    assert.equal((await ev("__test.itemMotion()")).clip, "DUMP");
    // Release frame 4 for Gwendolyn.
    await tick(3);
    assert.equal((await bag()).carried[c.id], before.carried[c.id], "stock debited before release");
    await tick(1);
  }
  const after = await bag();
  assert.equal(after.carried[c.id] ?? 0, (before.carried[c.id] || 0) - 1, "one vial debited at release");
  const persisted = await ev("JSON.parse(localStorage.getItem('odin.room.1.gwen')).inventory.carried[String(" + c.id + ")]");
  assert.equal(persisted, after.carried[c.id], "release is persisted");

  let snap = await potion();
  assert.equal(snap.stats.casts, beforeStats.casts + 1, "cast count");
  assert.equal(snap.last.id, c.id);
  assert.equal(snap.last.mode, c.mode);
  assert.deepEqual(snap.last.values, values, "grade row used by the effect");

  if (c.mode === "THROW") {
    // The vial lands on the target hurt box or the floor within this window.
    for (let i = 0; i < 24; i++) {
      await tick(5);
      snap = await potion();
      if (snap.stats.landed > beforeStats.landed) break;
    }
    assert.equal(snap.stats.landed, beforeStats.landed + 1, "vial did not land");
    assert.equal(snap.projectiles.length, 0, "vial still in flight");
  } else {
    await tick(3);
    snap = await potion();
    assert.equal(snap.stats.launched, beforeStats.launched, "DUMP must not launch a projectile");
  }

  // Visual callback: at least one transient mesh exists while the effect runs.
  snap = await potion();
  const effectSnap = snap;
  assert.ok(snap.zones.length + snap.bursts.length > 0, "no effect object spawned for " + c.kind);
  assert.ok(snap.visuals > 0, "no visible effect mesh for " + c.kind);
  if (c.id === 394) assert.equal(snap.zones[0].count, 8 + Math.trunc(8 * values[1] * .01), "poison object count");
  if (c.id === 396) assert.equal(snap.bursts.length, 10 + Math.trunc(10 * values[1] * .01), "volcano object count");
  if (c.id === 378) {
    const bagNow = await bag();
    assert.ok(bagNow.floating >= values[1], "drain did not spawn its phozon count");
  }

  // Damage / status per docs/133.
  const foe = snap.enemies.find(e => e.kind === "warrior");
  assert.ok(foe, "effect target disappeared");
  if (c.id === 376 || c.id === 377 || c.id === 394 || c.id === 396) {
    await tick(70);
    snap = await potion();
    const hit = snap.enemies.find(e => e.kind === "warrior");
    assert.ok(hit.hp < target.hp, c.kind + " did not damage its target");
  }
  if (c.id === 377) {
    const lifted = snap.enemies.find(e => e.kind === "warrior");
    assert.ok(lifted, "cyclone target");
  }
  if (c.id === 387) {
    const morphed = (await potion()).enemies.find(e => e.kind === "warrior");
    assert.ok(morphed.morph > 0, "metamorphosis status missing");
  }
  if (c.id === 393) {
    const stunned = (await potion()).enemies.find(e => e.kind === "warrior");
    assert.ok(stunned.stun > 0, "flash stun missing");
  }
  if (c.id === 403) {
    const slowed = (await potion()).enemies.find(e => e.kind === "warrior");
    assert.ok(slowed.slow > 0, "ooze slow missing");
    assert.ok(effectSnap.zones.some(z => z.kind === "ooze" && z.count === 2), "ooze must spawn two blobs");
  }

  // Sound callback: a thrown vial shatters (RE_OBJ_break). Both modes play the
  // bottle cue at release when the local cue bank is present.
  const afterSfx = await counts();
  if (c.mode === "THROW")
    assert.ok((afterSfx.break || 0) > (beforeSfx.break || 0), "shatter cue did not fire");
  if (audio)
    assert.ok((afterSfx.ON_MEMORY_0625 || 0) > (beforeSfx.ON_MEMORY_0625 || 0), "bottle cue did not fire");

  // ItemMotion returns to idle at its authored end frame.
  await tick(60);
  assert.equal(await ev("__test.itemMotion()"), null, c.kind + " motion did not end");

  await clearEffects();
  console.log("PASS item", c.id, c.kind, c.mode, "values", values.join("/"));
}

try {
  const audio = await setup();
  for (const c of cases) await run(c, audio);
  assert.deepEqual(b.errors, []);
  console.log("PASS all 8 THROW/DUMP potions: release debit, effect object, damage/status, sound, cleanup");
} catch (e) {
  console.error("FAIL", e.message);
  console.error(await potion().catch(() => null), await ev("__test.itemMotion()").catch(() => null));
  throw e;
} finally {
  await b.close();
}
