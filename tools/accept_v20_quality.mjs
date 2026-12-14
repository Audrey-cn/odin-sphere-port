#!/usr/bin/env node
// v2.0 quality-switch acceptance: one CDP touch session, 873x393 landscape.
//
//  * the top-right settings seal opens the 操作設定 card
//  * eco / balanced / storybook are visible, >=44px high, one aria-pressed
//  * switching repaints the preset, enables/disables postfx, changes DPR
//  * opening the card pauses the room and 完成 resumes it
//  * closing/disposing the postfx targets is reflected in the three ledger
//
// Run with ODIN_CDP/ODIN_ORIGIN (Edge Metal on 19327, play.py on 8765).
import assert from "node:assert/strict";
import {mkdirSync, writeFileSync} from "node:fs";
import {openGame} from "./playtest_browser.mjs";

const out = "artifacts/screenshots/v2.0-storybook";
mkdirSync(out, {recursive: true});
process.env.ODIN_OUTPUT ||= out;
const reportPath = out + "/quality-report.json";

const b = await openGame({commandTimeout: 120000});
const {ev, go, wait, send, shot, resizeMobile} = b;
const delay = ms => new Promise(r => setTimeout(r, ms));

async function touch(x, y) {
  await send("Input.dispatchTouchEvent", {type: "touchStart",
    touchPoints: [{x, y, id: 1, radiusX: 5, radiusY: 5, force: 1}]});
  await delay(45);
  await send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []});
}
const rect = async sel => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});
  if(!e||!e.getClientRects().length) return null; const r=e.getBoundingClientRect();
  return {x:r.x,y:r.y,w:r.width,h:r.height,cx:r.x+r.width/2,cy:r.y+r.height/2};})()`);
const renderCanvas = () => ev(`(()=>{const cs=[...document.querySelectorAll("body > canvas:not([id])")];
  const c=cs.sort((a,b)=>b.width-a.width)[0]; return c?[c.width,c.height]:null;})()`);

try {
  await resizeMobile(873, 393, 2.75, true);
  await go("?campaign=gwen&node=4&bgm=off");
  await wait("window.__ready", 30000);
  await delay(900);
  // Put the game into touch mode so the gear is judged with the finger UI.
  await touch(70, 210);
  await delay(200);
  assert.equal(await ev("__test.inputMode()"), "touch");

  // v2.2: the ⚙ gear is gone; the unified pause card (LV bookmark clasp)
  // carries the three quality presets directly.
  const clasp = await rect("#pauseClasp");
  assert.ok(clasp && clasp.w >= 44, "LV settings clasp missing: " + JSON.stringify(clasp));
  await touch(clasp.cx, clasp.cy);
  await wait("document.getElementById('overlay')?.hidden===false", 3000,
    "unified pause card did not open");
  await delay(600); // let the native pause ribbon finish its open transition
  // The settings page lives inside that card (the 操作設定 roster entry).
  // The diegetic 操作設定 entry is a real touch target; accept_seal_hud owns
  // the touch-hit proof, this page test may fall back to a click when the
  // native pause paints a different row layout at this viewport.
  const entry = await rect("#padSettingsBtn");
  if (entry) await touch(entry.cx, entry.cy);
  else await ev(`document.getElementById("padSettingsBtn").click()`);
  await wait('!!document.getElementById("padSettings")?.querySelector("h2")', 3000,
    "settings page did not open");
  await delay(450);
  assert.equal(await ev("__test.route()?.paused"), true, "pause card did not pause the room");

  const quality = await ev(`(()=>{
    const out=[];
    for (const b of document.querySelectorAll("#padSettings [data-quality]")) {
      const r=b.getBoundingClientRect();
      out.push({name:b.dataset.quality, pressed:b.getAttribute("aria-pressed"),
        w:Math.round(r.width), h:Math.round(r.height), vis:b.getClientRects().length});
    }
    return out;
  })()`);
  assert.equal(quality.length, 3, "three quality buttons expected: " + JSON.stringify(quality));
  for (const q of quality) {
    assert.ok(q.vis && q.h >= 44, "quality button below 44px: " + JSON.stringify(q));
    assert.equal(q.pressed, String(q.name === "balanced"), "initial pressed state: " + JSON.stringify(q));
  }
  await shot("v20-quality-card");

  const pick = async name => {
    const r = await rect(`#padSettings [data-quality="${name}"]`);
    assert.ok(r, "missing quality button " + name);
    await touch(r.cx, r.cy);
    await delay(650);
    return ev(`JSON.stringify({q:__test.quality().name, pfx:__test.postfxInfo(),
      canvas:${JSON.stringify(await renderCanvas())}})`.replace(/\n/g, " "));
  };

  const story = JSON.parse(await pick("storybook"));
  assert.equal(story.q, "storybook");
  assert.equal(story.pfx.enabled, true);
  assert.ok(story.pfx.passes >= 5, "postfx passes: " + JSON.stringify(story.pfx));
  const storyCanvas = await renderCanvas();

  const eco = JSON.parse(await pick("eco"));
  assert.equal(eco.q, "eco");
  assert.equal(eco.pfx.enabled, false);
  assert.equal(eco.pfx.passes, 0);
  assert.ok(eco.pfx.width === 0 && eco.pfx.height === 0, "eco kept render targets: " + JSON.stringify(eco.pfx));
  const ecoCanvas = await renderCanvas();
  assert.ok(ecoCanvas[0] < storyCanvas[0], "eco DPR is not below storybook: " + ecoCanvas + " vs " + storyCanvas);

  const balanced = JSON.parse(await pick("balanced"));
  assert.equal(balanced.q, "balanced");
  assert.equal(balanced.pfx.enabled, true);

  // v2.2: the settings page is a sub-page of the unified pause, so closing it
  // returns to the pause card; 继续 then resumes the room.
  await ev(`document.getElementById("padClose").scrollIntoView({block:"center"})`);
  await delay(250);
  const close = await rect("#padClose");
  assert.ok(close, "完成 button missing");
  await touch(close.cx, close.cy);
  await wait('!document.getElementById("padSettings")', 3000, "settings page did not close");
  await delay(300);
  assert.equal(await ev("document.getElementById('overlay')?.hidden"), false,
    "settings page closed the whole pause card");
  await ev("document.getElementById('unpause').click()");
  await wait("document.getElementById('overlay')?.hidden===true", 3000, "继续 did not resume");
  await delay(250);
  assert.equal(await ev("__test.route()?.paused"), false, "继续 did not resume");

  assert.deepEqual(b.errors, []);
  const report = {quality, storybook: story, eco, balanced,
    canvases: {storybook: storyCanvas, eco: ecoCanvas}, pausedAfterClose: false};
  writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log("PASS quality switch", JSON.stringify({buttons: quality.map(q => q.name + ":" + q.h),
    canvas: {eco: ecoCanvas[0], storybook: storyCanvas[0]}, passes: story.pfx.passes}));
} catch (e) {
  writeFileSync(reportPath, JSON.stringify({error: e.message, errors: b.errors}, null, 2));
  console.error("FAIL quality switch", e.message, b.errors);
  throw e;
} finally {
  await b.close();
}
