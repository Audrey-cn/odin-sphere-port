#!/usr/bin/env node
// v1.5 control acceptance (docs/135):
//   * right-thumb fan layout with no overlap and nothing off-screen,
//   * draggable layout editor with localStorage persistence and presets,
//   * keyboard / touch / gamepad mode switching with matching prompts,
//   * controller rumble gated by the browser setting.
// Mac Metal headless browser only; no ADB device is used.
import assert from "node:assert/strict";
import {mkdirSync, writeFileSync} from "node:fs";
import {openGame} from "./playtest_browser.mjs";

const out = process.env.ODIN_OUTPUT || "artifacts/screenshots/v1.5-controls";
mkdirSync(out, {recursive: true});
const URL = "?campaign=gwen&resume=1&bgm=off";

const b = await openGame({commandTimeout: 120000});
const {ev, go, wait, send, shot, resizeMobile} = b;
const parse = v => (typeof v === "string" ? JSON.parse(v) : v);
const rect = async id => parse(await ev(`JSON.stringify((()=>{const el=document.getElementById(${JSON.stringify(id)});
  if(!el||el.hidden) return null; const r=el.getBoundingClientRect();
  return {x:r.x,y:r.y,w:r.width,h:r.height,cx:r.x+r.width/2,cy:r.y+r.height/2};})())`));
const store = async () => parse(await ev("localStorage.getItem('odin.touchpad.1')"));
const click = id => ev(`document.getElementById(${JSON.stringify(id)})?.click()`);
const mouse = (type, x, y) => send("Input.dispatchMouseEvent",
  {type, x, y, button: "left", clickCount: 1, pointerType: "mouse"});
const tap = async (x, y) => { await mouse("mousePressed", x, y); await mouse("mouseReleased", x, y); };
const tapId = async id => { const r = await rect(id); assert.ok(r, "missing control " + id); await tap(r.cx, r.cy); };
const frames = n => ev(`new Promise(r=>{let i=0;const f=()=>{if(++i>=${n})r(true);else requestAnimationFrame(f);};requestAnimationFrame(f);})`);
const settle = () => new Promise(r => setTimeout(r, 400));

const report = {layout: null, editor: {}, presets: {}, persist: null, modes: {}, rumble: null};
try {
  await resizeMobile(873, 393, Number(process.env.ODIN_MOBILE_DPR || 2.75), true);
  await go("?campaign=gwen&node=9");
  await ev("localStorage.removeItem('odin.touchpad.1')");
  await go(URL);
  await wait("window.__ready && !__test.route().switching");
  await settle();
  await shot("touchpad-01-default");

  // ---- 1. v1.6 compact core + contextual powers ------------------------
  const layout = parse(await ev(`(()=>{const els=[...document.querySelectorAll("#touch .tbtn")];
    const box=els.filter(e=>e.getClientRects().length).map(e=>{const r=e.getBoundingClientRect();
      return {id:e.id||e.dataset.key||e.textContent.trim(),x:r.x,y:r.y,w:r.width,h:r.height};});
    const outside=box.filter(q=>q.x<0||q.y<0||q.x+q.w>innerWidth+1||q.y+q.h>innerHeight+1);
    const overlap=[];
    for(let i=0;i<box.length;i++)for(let j=i+1;j<box.length;j++){const a=box[i],c=box[j];
      const ix=Math.max(0,Math.min(a.x+a.w,c.x+c.w)-Math.max(a.x,c.x));
      const iy=Math.max(0,Math.min(a.y+a.h,c.y+c.h)-Math.max(a.y,c.y));
      if(ix>8&&iy>8) overlap.push([a.id,c.id,Math.round(ix*iy)]);}
    return JSON.stringify({viewport:[innerWidth,innerHeight],count:box.length,ids:box.map(q=>q.id),outside,overlap});})()`));
  report.layout = layout;
  assert.equal(layout.outside.length, 0, "controls outside viewport: " + JSON.stringify(layout.outside));
  assert.equal(layout.overlap.length, 0, "controls overlap: " + JSON.stringify(layout.overlap));
  const combat = ["attackKey", "jumpKey", "evadeKey"];
  assert.equal(combat.filter(id => layout.ids.includes(id)).length, 3, "v2.2 merges 閃/擋 into one seal");
  const attack0 = await rect("attackKey");
  assert.ok(attack0, "attack button missing");
  assert.ok(attack0.cx > layout.viewport[0] * 0.6, "attack is not on the right thumb: " + attack0.cx);
  // Jump + the fused evade/guard seal sit on the compact arc; absorb/emit/rage
  // stay hidden, and the two bottom cameos keep the item / skill entries.
  const jump = await rect("jumpKey"), evade = await rect("evadeKey");
  const dist = q => Math.round(Math.hypot(q.cx - attack0.cx, q.cy - attack0.cy));
  report.layout.arc = {jump: dist(jump), evade: dist(evade)};
  assert.ok(jump && evade, "arc keys missing");
  assert.equal(await rect("phozonKey"), null, "phozon key visible without a target");
  const contextual = parse(await ev(`JSON.stringify((()=>{
    __touchPad.setContextualCombat({canAbsorb:true,canEmit:true,canRage:true,combat:true,skill:{name:"技",cost:"PP1",ready:true}});
    const ids=["phozonKey","skillKey","rageKey"], rows=ids.map(id=>{
      const e=document.getElementById(id), r=e.getBoundingClientRect();
      return {id,hidden:e.hidden,w:Math.round(r.width),h:Math.round(r.height)};
    });
    return {state:__touchPad.contextual,rows};})())`));
  assert.ok(contextual.rows.every(q => !q.hidden && q.w > 8), "contextual powers did not appear: " + JSON.stringify(contextual));
  await ev("__touchPad.setContextualCombat({canAbsorb:false,canEmit:false,canRage:false})");
  await frames(2);
  assert.equal(await rect("phozonKey"), null, "contextual powers did not hide");
  // The invisible stick owns no screen box until a finger lands.
  const idleStick = parse(await ev(`JSON.stringify((()=>{const e=document.getElementById("stick");
    return {hidden:e.hidden,rects:e.getClientRects().length};})())`));
  assert.ok(idleStick.hidden || idleStick.rects === 0, "floating stick visible while idle");
  console.log("PASS compact layout", layout.viewport, layout.count, "buttons", JSON.stringify(report.layout.arc));

  // Open the native pause roster from the LV clasp, then its CONTROL ribbon.
  // Unlike the detached touch editor, this right page is not a modal.
  async function openPadSettings() {
    await tapId("pauseClasp");
    await wait("document.getElementById('overlay')?.hidden===false");
    await click("padSettingsBtn");
    await wait('!!document.getElementById("padSettings")');
    assert.equal(await ev("__test.route().paused"), true, "settings must keep the world paused");
    const controls = parse(await ev(`JSON.stringify((()=>{
      const overlay=document.getElementById("overlay");
      const stage=overlay.querySelector(".pause-stage");
      const stats=stage?.querySelector(".status-fields");
      const panel=stage?.querySelector("#padSettings");
      const ribbon=stage?.querySelector("#padSettingsBtn");
      return {
        pauseVisible:!overlay.hidden&&!overlay.inert,
        statsHidden:stats?.hidden===true&&!stage.querySelector(".paper").classList.contains("display-status"),
        visible:!!panel?.getClientRects().length&&getComputedStyle(panel).visibility==="visible",
        focused:!!panel?.contains(document.activeElement),
        ribbonActive:ribbon?.getAttribute("aria-expanded")==="true"
      };
    })())`));
    assert.deepEqual(controls,{pauseVisible:true,statsHidden:true,visible:true,focused:true,ribbonActive:true},
      "CONTROL must own the visible right page while the pause roster stays available");
  }

  // ---- 2. Settings card ------------------------------------------------
  await openPadSettings();
  const card = parse(await ev(`JSON.stringify({rows:document.querySelectorAll("#padSettings .pad-map tr").length,
    vibe:document.getElementById("padVibe").checked,
    strength:document.getElementById("padStrength").value,
    hasEdit:!!document.getElementById("padEdit"), presets:document.querySelectorAll("#padSettings [data-preset]").length})`));
  report.editor.card = card;
  assert.equal(card.rows, 7, "controller map rows");
  assert.equal(card.vibe, true, "vibration default");
  assert.equal(card.presets, 4, "preset buttons");
  await shot("touchpad-02-settings");

  // ---- 3. Presets ------------------------------------------------------
  for (const name of ["left", "compact", "fan"]) {
    await ev(`document.querySelector('#padSettings [data-preset="${name}"]').click()`);
    await click("padEdit");
    await frames(2);
    const a = await rect("attackKey");
    await click("padEdit");
    report.presets[name] = {attackX: Math.round(a.cx), attackW: Math.round(a.w)};
  }
  assert.ok(report.presets.left.attackX < report.layout.viewport[0] / 2, "left preset did not mirror");
  assert.ok(report.presets.compact.attackW <= report.presets.fan.attackW && report.presets.compact.attackW >= 58, "compact preset violates the 58px thumb floor");
  await ev(`document.querySelector('#padSettings [data-preset="reset"]').click()`);
  await click("padEdit");
  await frames(2);
  const afterReset = await rect("attackKey");
  assert.ok(Math.abs(afterReset.cx - attack0.cx) < 2, "reset did not restore the fan");
  console.log("PASS presets", JSON.stringify(report.presets));

  // ---- 4. Drag editor + persistence ------------------------------------
  const moving = await ev("__test.motion().name");
  assert.equal(await ev("__test.route().paused"), true);
  await wait("window.__touchPad?.editing===true");
  const a = await rect("attackKey");
  const target = {x: a.cx - 80, y: a.cy - 40};
  await mouse("mousePressed", a.cx, a.cy);
  await mouse("mouseMoved", a.cx - 40, a.cy - 20);
  await mouse("mouseMoved", target.x, target.y);
  await mouse("mouseReleased", target.x, target.y);
  await frames(2);
  const moved = await rect("attackKey");
  const stored = await store();
  report.editor.drag = {from: [Math.round(a.cx), Math.round(a.cy)], to: [Math.round(moved.cx), Math.round(moved.cy)],
    stored: stored?.custom?.attackKey ?? null};
  assert.ok(Math.abs(moved.cx - target.x) < 3 && Math.abs(moved.cy - target.y) < 3, "drag did not move the key");
  assert.ok(stored?.custom?.attackKey, "drag was not persisted");
  assert.equal(await ev("__test.motion().name"), moving, "edit mode fired a combat action");
  await click("padEdit");
  await click("padClose");
  assert.equal(await ev("__test.route().paused"), true, "editor escaped to gameplay");
  await click("unpause");
  await shootAndReload();

  async function shootAndReload() {
    await shot("touchpad-03-dragged");
    await go(URL);
    await wait("window.__ready && !__test.route().switching");
    await settle();
    const kept = await rect("attackKey");
    report.persist = {before: [Math.round(target.x), Math.round(target.y)],
      afterReload: [Math.round(kept.cx), Math.round(kept.cy)]};
    assert.ok(Math.abs(kept.cx - target.x) < 4 && Math.abs(kept.cy - target.y) < 4,
      "custom layout did not survive a reload");
    await shot("touchpad-04-persisted");
    // Reset for the remaining checks.
    await openPadSettings();
    await ev(`document.querySelector('#padSettings [data-preset="reset"]').click()`);
    await click("padClose");
    await click("unpause");
    await frames(2);
  }
  console.log("PASS drag + persistence", JSON.stringify(report.persist));

  // ---- 5. Three input modes -------------------------------------------
  await send("Input.dispatchKeyEvent", {type: "keyDown", code: "KeyJ", key: "j"});
  await send("Input.dispatchKeyEvent", {type: "keyUp", code: "KeyJ", key: "j"});
  await frames(2);
  const keyMode = parse(await ev(`JSON.stringify({mode:__test.inputMode(),body:document.body.className,
    attack:document.querySelector('[data-binding="attack"]').textContent})`));
  report.modes.keyboard = keyMode;
  assert.equal(keyMode.mode, "keyboard");
  assert.match(keyMode.body, /input-keys/);
  assert.equal(keyMode.attack, "J");

  // Standard pad with a counted vibration actuator.
  const padInstalled = await ev(`(()=>{window.__vibes=0;window.__btn=-1;
    window.__act={playEffect(){window.__vibes++;return Promise.resolve("complete");}};
    Object.defineProperty(navigator,"getGamepads",{configurable:true,value:()=>[null,{
      buttons:Array.from({length:16},(_,i)=>({pressed:window.__btn===i})),axes:[0,0,0,0],
      vibrationActuator:window.__act}]});
    return true;})()`);
  assert.ok(padInstalled);
  await ev("window.__btn=2");
  await frames(3);
  const padMode = parse(await ev(`JSON.stringify({mode:__test.inputMode(),body:document.body.className,
    attack:document.querySelector('[data-binding="attack"]').textContent,
    hint:document.getElementById("hint").textContent})`));
  report.modes.gamepad = padMode;
  assert.equal(padMode.mode, "gamepad");
  assert.match(padMode.body, /input-pad/);
  assert.equal(padMode.attack, "X", "attack glyph");
  assert.match(padMode.hint, /X 连击/, "gamepad hint line");
  await ev("window.__btn=-1");
  await frames(2);
  await shot("touchpad-05-gamepad-hints");
  await openPadSettings();
  await ev("window.__btn=9"); // Start may dismiss the top card only
  await frames(3);
  assert.equal(await ev("!!document.getElementById('padSettings')"),false);
  assert.equal(await ev("__test.route().paused"),true,"held Start reached lower pause screen");
  await ev("window.__btn=-1");
  await frames(2);
  await click("unpause");

  // ---- 6. Rumble -------------------------------------------------------
  const vibeOn = await ev("__test.rumble('hit')");
  const count1 = await ev("window.__vibes");
  await ev("__test.setPref('vibration',false)");
  const vibeOff = await ev("__test.rumble('block')");
  const count2 = await ev("window.__vibes");
  await ev("__test.setPref('vibration',true)");
  report.rumble = {on: vibeOn, calls: count1, off: vibeOff, callsAfterDisabled: count2};
  assert.equal(vibeOn, true, "rumble not delivered to the actuator");
  assert.equal(count1, 1);
  assert.equal(vibeOff, false, "rumble ignored the disabled setting");
  assert.equal(count2, 1);
  console.log("PASS rumble", JSON.stringify(report.rumble));

  // ---- 7. Touch mode ---------------------------------------------------
  await ev("Object.defineProperty(navigator,'getGamepads',{configurable:true,value:()=>[]})");
  await tapId("attackKey");
  await frames(2);
  const touchMode = parse(await ev(`JSON.stringify({mode:__test.inputMode(),body:document.body.className,
    attack:document.querySelector('[data-binding="attack"]').textContent})`));
  report.modes.touch = touchMode;
  assert.equal(touchMode.mode, "touch");
  assert.equal(touchMode.attack, "攻");
  await shot("touchpad-06-touch-mode");
  console.log("PASS modes", JSON.stringify(report.modes));

  assert.deepEqual(b.errors, []);
  writeFileSync(`${out}/touchpad-report.json`, JSON.stringify(report, null, 2));
  console.log("PASS touchpad", JSON.stringify({layout: report.layout.count,
    drag: report.editor.drag.to, persist: report.persist.afterReload, modes: Object.keys(report.modes)}));
} catch (e) {
  writeFileSync(`${out}/touchpad-report.json`, JSON.stringify(report, null, 2));
  console.error("FAIL touchpad", e.message);
  throw e;
} finally {
  await b.close();
}
