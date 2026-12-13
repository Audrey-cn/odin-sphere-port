#!/usr/bin/env node
/*
 * Legacy ?route= scene-loading check. Each transition teleports to the
 * right boundary and advances the fixed clock. This does not test navigation
 * or combat. For actual chapters use walk_campaign.mjs.
 *
 * node tools/route_walk.mjs [maximum transitions, default 5] [hero, default gwen]
 * Inherits ODIN_CDP, ODIN_ORIGIN and ODIN_OUTPUT. A short run can pass without
 * reaching the end. Reloads, wrong scenes, exceptions and stalls fail the run.
 */
import assert from "node:assert/strict";
import {openGame} from "./playtest_browser.mjs";

const n = Number(process.argv[2] ?? 5);
const route = process.argv[3] ?? "gwen";
const origin = (process.env.ODIN_ORIGIN || "http://127.0.0.1:8765").replace(/\/+$/, "");
const seen = [];
const report = {route, mode:"legacy-boundary", limit:n, total:null, inPlace:0, reloads:0,
  complete:false, ok:false};
let browser, expected = 0, initialLoader;

function verifyStep(record, scenes, index) {
  assert.equal(record?.name,route,"wrong hero");
  assert.equal(record.mode,"linear");
  assert.equal(record.total,scenes.length);
  assert.equal(record.step,index);
  assert.equal(record.switching,false);
  assert.equal(record.scene?.toLowerCase(),scenes[index].id.toLowerCase(),"wrong loaded scene");
  assert.equal(record.next,scenes[index+1]?.id ?? null,"wrong next scene");
}

try {
  assert.ok(Number.isSafeInteger(n) && n >= 0,"expected a non-negative transition limit");
  const response = await fetch(origin+"/data/web/scenes/routes.json",{signal:AbortSignal.timeout(15000)});
  if (!response.ok) throw Error("routes.json HTTP "+response.status);
  const {chars} = await response.json();
  assert.ok(Object.hasOwn(chars,route),"unknown hero "+route);
  const {scenes} = chars[route];
  assert.ok(scenes?.length,"empty route");
  report.total = scenes.length;
  const count = Math.min(n+1,scenes.length);
  browser = await openGame({freezeAtStart:true});
  const {ev,wait,go,loader,resize,errors} = browser;
  await resize(960,540);
  await go("?"+new URLSearchParams({route,step:"0"}));
  initialLoader = await loader();
  assert.ok(initialLoader,"missing document loader ID");
  for (expected = 0; expected < count; ++expected) {
    if (expected) {
      await ev("__test.place(__test.bounds().x2 - 41, 0); __test.advance(180)");
      // A different document can still reach the expected URL and room.
      // Wait for post-load initialization before checking its identity.
      await wait("window.__ready && window.__test && !__test.route().switching");
    }
    if (await loader() !== initialLoader) {
      report.reloads++;
      throw Error("document reloaded instead of an in-place switch");
    }
    const record = await ev("__test.route()");
    verifyStep(record,scenes,expected);
    assert.equal(await ev("window.__frozen"),true,"lost deterministic clock");
    const query = new URLSearchParams(await ev("location.search"));
    assert.equal(query.get("route"),route);
    assert.equal(query.get("step"),String(expected),"stale route URL");
    assert.deepEqual(errors,[]);
    seen.push(record.scene);
    if (expected) report.inPlace++;
    console.log("step",expected,record.scene,expected ? "in-place" : "initial");
  }
  report.complete = seen.length === scenes.length;
  report.ok = seen.length === count && report.inPlace === count-1 && report.reloads === 0;
} catch (error) {
  report.failure = {step:expected, message:error.message};
  if (browser) {
    if (initialLoader && !report.reloads && await browser.loader().catch(()=>initialLoader) !== initialLoader)
      report.reloads++;
    report.failure.actual = await browser.ev("window.__test?.route()").catch(()=>null);
    await browser.shot("route-walk-failed").catch(()=>{});
  }
} finally {
  try { await browser?.close(); }
  catch (error) { report.ok = false; report.closeError = error.message; }
  console.log(JSON.stringify({...report,steps:seen.length,unique:new Set(seen).size}));
  if (!report.ok) process.exitCode = 1;
}
