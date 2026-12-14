#!/usr/bin/env node
// Mobile landscape acceptance on the Mac headless browser (no ADB device).
//
// Emulates a 1080x2400-class phone in landscape (873x393 CSS @ dpr 2.75,
// coarse pointer). Verifies touch control layout, real CDP touch input,
// a THROW potion on the WebGL path, and 25 route switches with rAF timing
// and JS heap/renderer counters. Screenshots go to ODIN_OUTPUT.
import assert from "node:assert/strict";
import {mkdirSync, writeFileSync} from "node:fs";
import {openGame} from "./playtest_browser.mjs";

const args = process.argv.slice(2);
const arg = (n, d) => args.find(a => a.startsWith(n + "="))?.slice(n.length + 1) ?? d;
const steps = Number(arg("--steps", "25"));
const out = process.env.ODIN_OUTPUT || "artifacts/screenshots/day1";
mkdirSync(out, {recursive: true});

const b = await openGame({freezeAtStart: false, commandTimeout: 120000});
const {ev, go, wait, send, shot, resizeMobile} = b;
const touch = async (x, y, hold = 40) => {
  await send("Input.dispatchTouchEvent", {type: "touchStart",
    touchPoints: [{x, y, id: 1, radiusX: 4, radiusY: 4, force: 1}]});
  await new Promise(r => setTimeout(r, hold));
  await send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []});
};
const rects = sel => ev(`(()=>{const o=[];for(const el of document.querySelectorAll(${JSON.stringify(sel)})){
  const r=el.getBoundingClientRect(); if(!el.getClientRects().length) continue;
  o.push({id:el.id||el.dataset.key||el.textContent.trim(),x:r.x,y:r.y,w:r.width,h:r.height});}
  return {vw:innerWidth,vh:innerHeight,list:o};})()`);
async function tapKey(key) {
  const r = await rects(`[data-key="${key}"]`);
  const el = r.list.find(q => q.w > 0 && q.h > 0);
  assert.ok(el, "touch control " + key + " missing");
  await touch(el.x + el.w / 2, el.y + el.h / 2);
}
async function holdKey(key, ms) {
  const r = await rects(`[data-key="${key}"]`);
  const el = r.list.find(q => q.w > 0 && q.h > 0);
  assert.ok(el, "touch control " + key + " missing");
  const x = el.x + el.w / 2, y = el.y + el.h / 2;
  await send("Input.dispatchTouchEvent", {type: "touchStart",
    touchPoints: [{x, y, id: 1, radiusX: 4, radiusY: 4, force: 1}]});
  await new Promise(r2 => setTimeout(r2, ms));
  await send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []});
}
const fps = frames => ev(`(async()=>{const t=[];let prev=performance.now();await new Promise(res=>{
  const f=now=>{t.push(now-prev);prev=now;if(t.length<${frames})requestAnimationFrame(f);else res();};
  requestAnimationFrame(f);});t.sort((a,b)=>a-b);const avg=t.reduce((a,b)=>a+b,0)/t.length;
  return {meanMs:+avg.toFixed(2),p95Ms:+t[Math.floor(t.length*.95)].toFixed(2),fps:+(1000/avg).toFixed(1)};})()`);

const report = {viewport: null, coldStartMs: null, layout: {}, touch: {}, potion: {}, switches: [], fps: null, memory: []};
try {
  await resizeMobile(873, 393, Number(process.env.ODIN_MOBILE_DPR || 2.75), process.env.ODIN_MOBILE_ISMOBILE !== "0");
  // First pass creates the node=9 save, second resumes into the room.
  await go("?campaign=gwen&node=9");
  await go("?campaign=gwen&resume=1&bgm=off");
  report.viewport = await ev("({w:innerWidth,h:innerHeight,dpr:devicePixelRatio,touch:navigator.maxTouchPoints,coarse:matchMedia('(any-pointer: coarse)').matches})");
  assert.ok(report.viewport.w > report.viewport.h, "not landscape");
  assert.ok(report.viewport.touch > 0, "touch points not emulated");
  assert.ok(report.viewport.coarse, "coarse pointer not emulated");
  await wait("window.__ready && !__test.route().switching");
  await new Promise(r => setTimeout(r, 700));
  report.coldStartMs = Math.round(await ev("performance.getEntriesByType('navigation')[0]?.loadEventEnd || 0"));
  await shot("mobile-01-landscape");

  const layout = await rects("#touch .tbtn");
  const outside = layout.list.filter(q => q.w > 0 && q.h > 0 &&
    (q.x < 0 || q.y < 0 || q.x + q.w > layout.vw + 1 || q.y + q.h > layout.vh + 1));
  const overlap = [];
  for (let i = 0; i < layout.list.length; i++) for (let j = i + 1; j < layout.list.length; j++) {
    const a = layout.list[i], c = layout.list[j];
    if (!(a.w > 0 && a.h > 0 && c.w > 0 && c.h > 0)) continue;
    const ix = Math.max(0, Math.min(a.x + a.w, c.x + c.w) - Math.max(a.x, c.x));
    const iy = Math.max(0, Math.min(a.y + a.h, c.y + c.h) - Math.max(a.y, c.y));
    if (ix > 8 && iy > 8) overlap.push([a.id, c.id, Math.round(ix * iy)]);
  }
  report.layout = {viewport: [layout.vw, layout.vh], buttons: layout.list.filter(q => q.w > 0).length, outside, overlap};
  assert.equal(outside.length, 0, "touch controls outside viewport: " + JSON.stringify(outside));
  assert.equal(overlap.length, 0, "touch controls overlap: " + JSON.stringify(overlap));
  console.log("PASS mobile layout", report.layout.viewport, report.layout.buttons, "buttons");

  // v1.6: the floating capsules replace the centred static prompt on touch.
  const prompts = await ev(`[...document.querySelectorAll("#contextActions .ctx-action")].map(b=>b.textContent)`);
  assert.ok(prompts.length > 0, "no contextual capsule at spawn");
  assert.ok(prompts.every(t => !/^(↑ \+ )?F/.test(t)), "keyboard prefix still shown on touch: " + JSON.stringify(prompts));
  report.layout.prompts = prompts;
  const promptRect = (await rects("#contextActions .ctx-action")).list.find(q => q.w > 0);
  assert.ok(promptRect, "contextual capsule not visible");
  const beforeStep = await ev("__test.route()?.step ?? -1");
  await shot("mobile-05-prompt-before");
  await touch(promptRect.x + promptRect.w / 2, promptRect.y + promptRect.h / 2);
  let responded = false;
  try {
    await wait(`document.getElementById("overlay")?.hidden===false || document.querySelector("#travelQuestion") || document.querySelector("#worldAtlas") || __test.route()?.step!==${beforeStep}`, 3500, "prompt tap response");
    responded = true;
  } catch {}
  await shot(responded ? "mobile-06-touch-prompt" : "mobile-06-prompt-failed");
  // A world-map gate opens the travel question; dismiss it before testing
  // jump/attack so the remaining touch checks are not blocked by a dialog.
  if (await ev('!!document.querySelector("#travelQuestion")')) {
    const no = (await rects("#travelQuestion button")).list.at(-1);
    if (no) await touch(no.x + no.w / 2, no.y + no.h / 2);
    await wait('!document.querySelector("#travelQuestion")', 2500, "travel question closed");
  }
  if (!responded) {
    const diag = await ev(`JSON.stringify({prompts:[...document.querySelectorAll("#actions button")].map(b=>b.textContent),
      rect:(()=>{const b=document.querySelector("#actions button");if(!b)return null;const r=b.getBoundingClientRect();
        return {x:r.x,y:r.y,w:r.width,h:r.height,pe:getComputedStyle(b).pointerEvents};})(),
      overlay:document.getElementById("overlay")?.hidden,
      page:document.querySelector(".game-stage")?.dataset.page,
      state:__test.advance(0).state,step:__test.route()?.step})`);
    throw Error("action prompt did not respond to touch: " + diag);
  }
  if (await ev('document.getElementById("overlay")?.hidden===false'))
    await ev('document.getElementById("unpause")?.click()');

  const y0 = await ev("__test.advance(0).y");
  await tapKey("Space");
  await wait(`__test.advance(0).y>${y0 + 1}`, 2500, "jump");
  report.touch.jump = await ev("__test.advance(0).y");
  await new Promise(r => setTimeout(r, 800));
  await tapKey("KeyJ");
  await wait("__test.motion().name.includes('ATTACK')", 2500, "attack");
  report.touch.attack = await ev("__test.motion().name");
  const x0 = await ev("__test.advance(0).x");
  // Empty left-half press + short drag drives the invisible floating stick.
  await send("Input.dispatchTouchEvent", {type: "touchStart",
    touchPoints: [{x: 140, y: 244, id: 1, radiusX: 5, radiusY: 5, force: 1}]});
  for (let i = 1; i <= 6; i++) {
    await send("Input.dispatchTouchEvent", {type: "touchMove",
      touchPoints: [{x: 140 + 15 * i, y: 244, id: 1, radiusX: 5, radiusY: 5, force: 1}]});
    await new Promise(r => setTimeout(r, 18));
  }
  await new Promise(r => setTimeout(r, 700));
  await send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []});
  const x1 = await ev("__test.advance(0).x");
  assert.ok(x1 > x0 + 20, "touch hold did not walk: " + x0 + " -> " + x1);
  report.touch.move = {from: x0, to: x1};
  await shot("mobile-02-touch");
  console.log("PASS mobile touch", report.touch);

  const ring = (await rects("#ringKey")).list.find(q => q.w > 0);
  assert.ok(ring, "item ring button hidden");
  await touch(ring.x + ring.w / 2, ring.y + ring.h / 2);
  await wait("!!document.querySelector('#itemRing[data-ring=ready]')", 2500, "item ring");
  const close = (await rects("#itemRing .ring-close")).list.find(q => q.w > 0);
  assert.ok(close, "ring close missing");
  await touch(close.x + close.w / 2, close.y + close.h / 2);
  await wait("!document.getElementById('itemRing')", 2500, "ring close");
  report.touch.itemRing = true;

  await ev("__test.reset()");
  await new Promise(r => setTimeout(r, 250));
  await ev("__test.giveItem(376)");
  assert.equal(await ev("__test.useItem(376)"), true);
  await wait("__test.potion()?.stats.casts>=1", 3000, "potion cast");
  await new Promise(r => setTimeout(r, 300));
  await shot("mobile-03-throw-flight");
  await wait("__test.potion()?.stats.landed>=1", 4000, "potion landed");
  const fx = await ev("__test.potion()");
  assert.ok(fx.zones.length + fx.bursts.length > 0 && fx.visuals > 0, "potion visuals missing");
  report.potion = {cast: fx.stats.casts, landed: fx.stats.landed, visuals: fx.visuals,
    zones: fx.zones.length, bursts: fx.bursts.length};
  await shot("mobile-04-throw-effect");
  console.log("PASS mobile potion", report.potion);

  const route = await ev("__test.route()");
  assert.ok(route?.total > steps, "route unavailable");
  const start = route.step;
  const samples = [];
  let peak5 = {tex: 0, geo: 0};
  for (let i = 1; i <= steps; i++) {
    const step = start + i;
    await ev("__test.switchStep(" + step + ")");
    await wait(`window.__ready && __test.route()?.step===${step} && !__test.route().switching && !__test.route().transit`,
      20000, "switch " + step);
    const r = await fps(60);
    if (i % 5 === 0) { try { await send("HeapProfiler.collectGarbage"); } catch {} await new Promise(x=>setTimeout(x,120)); }
    const m = await ev("__test.memory()");
    samples.push({step, fps: r.fps, p95Ms: r.p95Ms, textures: m.textures, geometries: m.geometries,
      heapMB: Math.round((m.heap || 0) / 1048576)});
    if (i <= 5) { peak5.tex = Math.max(peak5.tex, m.textures); peak5.geo = Math.max(peak5.geo, m.geometries); }
    if (i % 5 === 0 || i === steps) {
      await shot("mobile-room-" + String(i).padStart(2, "0"));
      console.log("mobile room", i, JSON.stringify(samples.at(-1)));
    }
  }
  report.switches = samples;
  const final = samples.at(-1);
  report.fps = {avg: +(samples.reduce((s, q) => s + q.fps, 0) / samples.length).toFixed(1),
    min: Math.min(...samples.map(q => q.fps))};
  assert.ok(final.textures <= peak5.tex * 1.5 + 8, "textures grew: " + final.textures + "/" + peak5.tex);
  assert.ok(final.geometries <= peak5.geo * 1.5 + 8, "geometries grew: " + final.geometries + "/" + peak5.geo);
  const heap0 = samples[0].heapMB, heapN = samples.at(-1).heapMB;
  assert.ok(heapN - heap0 < 160, "JS heap grew " + (heapN - heap0) + " MB");
  assert.ok(report.fps.min >= 25, "fps fell to " + report.fps.min);
  assert.ok(await ev("window.__ready && !__test.route().switching"), "lost readiness");
  writeFileSync(`${out}/mobile-report.json`, JSON.stringify(report, null, 2));
  console.log("PASS mobile", JSON.stringify({layout: report.layout.viewport, fps: report.fps,
    final: {textures: final.textures, geometries: final.geometries, heapMB: final.heapMB}}));
} catch (e) {
  writeFileSync(`${out}/mobile-report.json`, JSON.stringify(report, null, 2));
  console.error("FAIL mobile", e.message);
  throw e;
} finally {
  await b.close();
}
