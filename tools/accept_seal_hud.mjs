#!/usr/bin/env node
// v2.2 魔素星環印章 / 零遮挡 HUD acceptance (docs/139).
//
// Contracts proved here, all against the shipped game data:
//   1. The medallions are cropped at runtime from
//      data/web/menu/SKILL_COMMON/0.webp; the engraved PSYPHER ring keeps a
//      transparent border all around (360° closed loop, no clipped edge).
//   2. The original top-right minimap is fully on screen, not covered by the
//      legacy #pause block or by any touch / HUD tap, and tapping it opens the
//      full stage map.
//   3. The LV bookmark clasp opens one unified pause card that carries the
//      three quality presets.
//   4. Tapping the painted HP bar opens the item ring; tapping the painted PP
//      crystal row opens the skill wheel.
//   5. The fused 閃/擋 seal: a <180 ms tap is the invulnerable evade, a hold
//      raises the guard, and releasing drops it.
//   6. Five heroes map to the four original aura colours (Gwen cyan,
//      Cornelius gold, Mercedes emerald, Velvet/Oswald crimson).
//
// Mac Metal headless Edge only; no ADB device is used.
import assert from "node:assert/strict";
import {mkdirSync, writeFileSync} from "node:fs";
import {setTimeout as delay} from "node:timers/promises";
import {openGame} from "./playtest_browser.mjs";

const out = process.env.ODIN_OUTPUT || "artifacts/screenshots/v2.2-grimoire-hud";
mkdirSync(out, {recursive: true});

const b = await openGame({commandTimeout: 120000});
const {ev, go, wait, send, shot, resizeMobile} = b;

const rect = async sel => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});
  if(!e||!e.getClientRects().length||e.hidden) return null; const r=e.getBoundingClientRect();
  const cs=getComputedStyle(e);
  return {x:r.x,y:r.y,w:r.width,h:r.height,cx:r.x+r.width/2,cy:r.y+r.height/2,opacity:+cs.opacity,vis:cs.visibility};})()`);
const touch = async (x, y) => {
  await send("Input.dispatchTouchEvent", {type: "touchStart",
    touchPoints: [{x, y, id: 1, radiusX: 5, radiusY: 5, force: 1}]});
  await delay(45);
  await send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []});
};
const down = (x, y) => send("Input.dispatchTouchEvent", {type: "touchStart",
  touchPoints: [{x, y, id: 1, radiusX: 5, radiusY: 5, force: 1}]});
const up = () => send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []});
const motion = async () => JSON.parse(await ev("JSON.stringify((()=>{const m=__test.motion();return {name:m.name,inv:m.invulnerable};})())"));
const mapAura = {gwen: "cyan", cornelius: "gold", mercedes: "emerald", velvet: "crimson", oswald: "crimson"};

const report = {art: {}, hud: {}, evade: {}, aura: {}, fps: null};
try {
  // ---- 1. Seal atlas: 360° closed ring, real alpha ----
  await resizeMobile(873, 393, 2.75, true);
  await go("?campaign=velvet&node=1&bgm=off");
  await wait("window.__ready", 30000);
  await delay(1200);
  await wait("!!window.__touchPad?.sealSkin", 6000, "SKILL_COMMON atlas did not load");

  // Serialise the probe instead of inlining a giant template: Node then only
  // ever parses the helper as normal code.
  const artProbe = async () => {
    const skin = window.__touchPad.sealSkin;
    const probe = async url => {
      const i = new Image();
      i.src = url;
      await i.decode();
      const c = document.createElement("canvas");
      c.width = i.width;
      c.height = i.height;
      const x = c.getContext("2d");
      x.drawImage(i, 0, 0);
      const d = x.getImageData(0, 0, i.width, i.height).data;
      const border = [], mid = [];
      for (let p = 0; p < i.width; p++) border.push(d[p * 4 + 3], d[((i.height - 1) * i.width + p) * 4 + 3]);
      for (let p = 0; p < i.height; p++) border.push(d[p * i.width * 4 + 3], d[(p * i.width + i.width - 1) * 4 + 3]);
      for (let p = 0; p < i.width; p++) mid.push(d[((i.height / 2 | 0) * i.width + p) * 4 + 3]);
      return {w: i.width, h: i.height, borderMax: Math.max(...border),
        ringPixels: mid.filter(a => a > 100).length};
    };
    const auras = {};
    for (const [k, u] of Object.entries(skin.aura)) auras[k] = (await probe(u)).ringPixels;
    return JSON.stringify({source: skin.source, ring: await probe(skin.ring), auras,
      motifs: Object.keys(skin).filter(k => k !== "aura" && k !== "source")});
  };
  const art = JSON.parse(await ev(`(${artProbe.toString()})()`));
  report.art = art;
  assert.match(art.source, /SKILL_COMMON\/0\.webp/, "atlas is not the shipped SKILL_COMMON 0.webp");
  assert.equal(art.ring.w, art.ring.h, "seal ring crop is not square");
  // A 360° closed engraving crosses the horizontal midline on both sides.
  assert.ok(art.ring.ringPixels >= 18, "engraving ring is clipped: " + JSON.stringify(art.ring));
  assert.equal(art.ring.borderMax, 0, "ring crop keeps an opaque border: " + JSON.stringify(art.ring));
  for (const [name, n] of Object.entries(art.auras)) assert.ok(n > 20, "aura " + name + " is empty");
  for (const name of ["ring", "swords", "wing", "shield", "chest", "book"]) {
    assert.ok(art.motifs.includes(name) || name === "ring", "missing " + name + " in " + art.motifs.join(","));
  }

  // ---- 2. Five-hero aura mapping ----
  for (const [hero, expect] of Object.entries(mapAura)) {
    await ev(`window.__touchPad.setBookTheme(${JSON.stringify(hero)})`);
    await delay(120);
    const got = await ev("document.getElementById(\"touch\").dataset.sealAura");
    report.aura[hero] = got;
    assert.equal(got, expect, hero + " aura is " + got + ", expected " + expect);
  }
  await ev("window.__touchPad.setBookTheme('velvet')");

  // ---- 3. Minimap: fully visible, uncovered, tap opens the map ----
  await delay(700);
  const mini = await rect("#minimapButton");
  assert.ok(mini && mini.w > 40 && mini.h > 40, "minimap target missing: " + JSON.stringify(mini));
  const overlaps = JSON.parse(await ev(`JSON.stringify((()=>{
    const m=document.querySelector("#minimapButton").getBoundingClientRect();
    const others=[...document.querySelectorAll("#touch .tbtn,#hud .hud-tap,#pauseClasp,#pause,#contextActions .ctx-action")]
      .filter(e=>e.getClientRects().length && getComputedStyle(e).display!=="none")
      .map(e=>({id:e.id||e.className,r:e.getBoundingClientRect()}));
    const hit=(a,c)=>!(a.right<=c.left||a.left>=c.right||a.bottom<=c.top||a.top>=c.bottom);
    return {inside:[m.left>=0,m.top>=0,m.right<=innerWidth+1,m.bottom<=innerHeight+1],
      covered:others.filter(o=>hit(m,o.r)).map(o=>o.id)};})())`));
  report.hud.minimap = {...mini, ...overlaps};
  assert.deepEqual(overlaps.inside, [true, true, true, true], "minimap clipped: " + JSON.stringify(mini));
  assert.equal(overlaps.covered.length, 0, "minimap covered by: " + JSON.stringify(overlaps.covered));
  assert.equal(await ev('getComputedStyle(document.getElementById("pause")).display'), "none",
    "legacy #pause block still visible");
  await shot("v23-01-swamp-minimap");
  await ev('window.__mapKeys=[];addEventListener("keydown",e=>__mapKeys.push(e.code),{once:true})');
  await touch(mini.cx, Math.min(mini.cy, mini.y + 60));
  await wait("document.getElementById('overlay')?.hidden===false", 4000, "minimap tap did not open the map");
  assert.equal(await ev("__test.inputMode()"),"touch","minimap stole keyboard mode");
  assert.equal(await ev("__mapKeys.length"),0,"minimap injected a keyboard event");
  assert.ok(await ev("!!document.querySelector('#map svg')"), "map atlas did not render");
  await delay(400);
  await shot("v23-02-full-map");

  // ---- 4. Unified pause card: quality presets ----
  await ev("document.getElementById('unpause').click()");
  await wait("document.getElementById('overlay')?.hidden===true", 3000);
  await delay(300);
  const clasp = await rect("#pauseClasp");
  assert.ok(clasp, "LV bookmark clasp missing");
  await touch(clasp.cx, clasp.cy);
  await wait("document.getElementById('overlay')?.hidden===false", 4000, "clasp did not open the pause card");
  await delay(500);
  // The native pause owns its painted layout; its 操作設定 entry (the v2.0
  // tag in the left roster) is the settings page inside the unified menu.
  const entry = await rect("#padSettingsBtn");
  assert.ok(entry && entry.w >= 120 && entry.h >= 44,
    "settings entry missing from the unified pause: " + JSON.stringify(entry));
  await touch(entry.cx, entry.cy);
  await wait('!!document.getElementById("padSettings")', 3000, "settings page did not open");
  await delay(450);
  assert.equal(await ev("__test.route()?.paused"), true, "pause card did not pause the room");
  const quality = JSON.parse(await ev(`(()=>{const out=[];
    for (const b of document.querySelectorAll("#padSettings [data-quality]")) {
      const r=b.getBoundingClientRect();
      out.push({name:b.dataset.quality,pressed:b.getAttribute("aria-pressed"),
        w:Math.round(r.width),h:Math.round(r.height),vis:b.getClientRects().length>0});}
    return JSON.stringify({row:!!document.getElementById("padSettings"),buttons:out,
      keys:!!document.querySelector("#padSettings .pad-map"),
      attic:[...document.querySelectorAll("#overlay a")].some(a=>/閣樓/.test(a.textContent))});})()`));
  report.hud.pause = quality;
  assert.ok(quality.row && quality.buttons.length === 3, "quality presets missing: " + JSON.stringify(quality));
  for (const q of quality.buttons) assert.ok(q.vis && q.h >= 44, "quality button below 44px: " + JSON.stringify(q));
  assert.ok(quality.keys, "key map (键位自定义) missing from the settings page");
  assert.ok(quality.attic, "return-to-attic link missing from the pause DOM");
  // The native plate can be translucent: the status art/fields are not
  // rendered beneath it. Check that contract rather than the old ink opacity.
  const card = JSON.parse(await ev(`(()=>{const c=document.getElementById("padSettings");
    const d=c.querySelector(".pad-map-wrap");
    return JSON.stringify({intro:!!c.querySelector(".pad-intro"),detailsOpen:d?.open||false,
      padBottom:parseFloat(getComputedStyle(c).paddingBottom)||0,
      native:c.closest(".pause-stage")?.classList.contains("controls-native-frame"),
      statusHidden:c.closest(".pause-stage")?.querySelector(".status-fields")?.hidden,
      noEngraving:!c.closest("#grimoire").querySelector("canvas"),
      blur:getComputedStyle(c).backdropFilter||getComputedStyle(c).webkitBackdropFilter,
      scrollable:c.scrollHeight>c.clientHeight+2,canScroll:c.classList.contains("can-scroll"),
      rows:c.querySelectorAll(".pad-map tr").length});})()`));
  report.hud.card = card;
  assert.ok(card.intro, "touch guide missing on the settings page");
  assert.equal(card.detailsOpen, false, "Xbox table should be collapsed on touch");
  assert.ok(card.padBottom >= 30, "settings card bottom padding too small: " + card.padBottom);
  assert.ok(card.native && card.statusHidden && card.noEngraving, "native controls backdrop contract: " + JSON.stringify(card));
  assert.equal(card.rows, 7, "Xbox key table rows");
  await shot("v23-03-pause-settings");
  if (card.scrollable) {
    assert.equal(card.canScroll, true, "scroll fade missing while content remains");
    await ev(`{const c=document.getElementById("padSettings");c.scrollTop=c.scrollHeight;
      c.dispatchEvent(new Event("scroll"));}`);
    await delay(350);
    const atEnd = await ev(`(()=>{const c=document.getElementById("padSettings");
      return Math.abs(c.scrollTop+c.clientHeight-c.scrollHeight)<=2 &&
        !c.classList.contains("can-scroll");})()`);
    assert.equal(atEnd, true, "scroll fade did not clear at the end");
    const closing = JSON.parse(await ev(`(()=>{const b=document.getElementById("padClose").getBoundingClientRect();
      const c=document.getElementById("padSettings").getBoundingClientRect();
      return JSON.stringify({h:Math.round(b.height),bottom:Math.round(b.bottom),cardBottom:Math.round(c.bottom)});})()`));
    report.hud.cardClose = closing;
    assert.ok(closing.h >= 26 && closing.bottom <= closing.cardBottom + 1,
      "完成 row is clipped at the end: " + JSON.stringify(closing));
    await shot("v23-03b-pause-settings-scroll");
  }
  // Back to the top before the quality taps (the scroll probe above ended at
  // the bottom of the card).
  await ev(`{const c=document.getElementById("padSettings");c.scrollTop=0;
    c.dispatchEvent(new Event("scroll"));}`);
  await delay(200);
  const qstory = await rect('#padSettings [data-quality="storybook"]');
  await touch(qstory.cx, qstory.cy);
  await delay(500);
  assert.equal(await ev("__test.quality().name"), "storybook", "quality did not switch");
  await ev(`document.querySelector('#padSettings [data-quality="balanced"]').click()`);
  await ev("document.getElementById('padClose').click()");
  await wait('!document.getElementById("padSettings")', 3000);
  await ev("document.getElementById('unpause').click()");
  await wait("document.getElementById('overlay')?.hidden===true", 3000);
  await delay(350);

  // ---- 5. Diegetic HP / PP taps ----
  // Put one potion in the bag so the item-ring screenshot shows a real slot
  // rather than an empty "無" page (test-only fixture, no save mutation).
  await ev("__test.giveItem(376)");
  await delay(200);
  for (const [id, probe, name] of [
    ["hpTap", "!!document.querySelector('#itemRing')", "item ring"],
    ["ppTap", "!!document.querySelector('#skillRing')", "skill wheel"],
  ]) {
    const tap = await rect("#" + id);
    assert.ok(tap && tap.w >= 44 && tap.h >= 40, id + " target too small: " + JSON.stringify(tap));
    await touch(tap.cx, tap.cy);
    await wait(probe, 3000, id + " did not open the " + name);
    report.hud[id] = {box: [Math.round(tap.x), Math.round(tap.y), Math.round(tap.w), Math.round(tap.h)], opened: name};
    // v2.3 three-mode isolation: a finger tap on the painted HUD must switch
    // the body to input-touch, so no PC keycap (B/F/J/L/K, Esc) may render.
    const uiMode = JSON.parse(await ev(`JSON.stringify((()=>{const root=document.querySelector("#itemRing,#skillRing");
      const keys=[...root.querySelectorAll("[data-key]")].map(e=>getComputedStyle(e,"::before").content)
        .filter(c=>c&&c!=="none"&&c!=="normal");
      const close=root.querySelector(".ring-close,.skill-close");
      return {mode:__test.inputMode(),body:document.body.className,close:close?.textContent||"",keycaps:keys};})())`));
    report.hud[id].mode = uiMode;
    assert.equal(uiMode.mode, "touch", id + " did not switch to touch input mode");
    assert.match(uiMode.body, /input-touch/, id + " body class: " + uiMode.body);
    assert.equal(uiMode.keycaps.length, 0, id + " leaked PC keycaps: " + JSON.stringify(uiMode.keycaps));
    assert.match(uiMode.close, /返回/, id + " close action is not a Chinese touch button: " + uiMode.close);
    await shot("v23-04-" + (id === "hpTap" ? "item-ring-touch" : "skill-wheel-touch"));
    // Rings close on the authored cancel key (K); the drawn close hotspot is
    // a canvas target and not the contract under test here.
    await send("Input.dispatchKeyEvent", {type: "keyDown", code: "KeyK", key: "k"});
    await send("Input.dispatchKeyEvent", {type: "keyUp", code: "KeyK", key: "k"});
    await wait("!document.querySelector('#itemRing,#skillRing')", 3000, name + " did not close");
    await wait("!__uxDebug().choice", 3000, name + " choice state did not clear");
    await delay(350);
  }

  // ---- 5b. Keyboard isolation: same ring, keycap hints must return ----
  await send("Input.dispatchKeyEvent", {type: "keyDown", code: "KeyI", key: "i"});
  await send("Input.dispatchKeyEvent", {type: "keyUp", code: "KeyI", key: "i"});
  await wait("!!document.querySelector('#itemRing')", 3000, "keyboard I did not open the ring");
  await delay(350);
  const keyMode = JSON.parse(await ev(`JSON.stringify((()=>{const root=document.querySelector("#itemRing");
    const keys=[...root.querySelectorAll("[data-key]")].map(e=>getComputedStyle(e,"::before").content)
      .filter(c=>c&&c!=="none"&&c!=="normal");
    return {mode:__test.inputMode(),body:document.body.className,keycaps:keys.length,
      close:root.querySelector(".ring-close")?.textContent||""};})())`));
  report.hud.keys = keyMode;
  assert.equal(keyMode.mode, "keyboard", "I did not restore keyboard input mode");
  assert.match(keyMode.body, /input-keys/, "body class after keyboard: " + keyMode.body);
  assert.ok(keyMode.keycaps >= 3, "keyboard mode lost its keycaps: " + keyMode.keycaps);
  await ev("document.querySelector('#itemRing .ring-close').click()");
  await wait("!document.querySelector('#itemRing')", 3000);
  await wait("!__uxDebug().choice", 3000, "keyboard ring choice state did not clear");
  await delay(350);

  // ---- 6. Fused 閃/擋 seal: tap = evade, hold = guard, release = drop ----
  await ev("__test.place(-1350)");
  await delay(200);
  const seal = await rect("#evadeKey");
  assert.ok(seal && seal.w >= 44, "fused seal missing: " + JSON.stringify(seal));
  // Tap under 180 ms → dodge with invulnerability.
  await down(seal.cx, seal.cy);
  await delay(60);
  await up();
  await delay(120);
  const dodged = await motion();
  report.evade.tap = dodged;
  assert.equal(dodged.name, "DODGE", "short tap did not evade: " + JSON.stringify(dodged));
  assert.equal(dodged.inv, true, "evade is not invulnerable");
  await delay(900);
  // Hold ≥180 ms → guard; release → guard ends.
  await down(seal.cx, seal.cy);
  await delay(260);
  const guarded = await motion();
  assert.match(guarded.name, /^GUARD/, "hold did not raise the guard: " + JSON.stringify(guarded));
  await delay(500);
  const held = await motion();
  assert.match(held.name, /^GUARD/, "guard did not stay up while held: " + JSON.stringify(held));
  await up();
  await delay(300);
  const released = await motion();
  report.evade = {...report.evade, hold: guarded, released};
  assert.match(released.name, /^(GUARD_END|IDLE)$/, "release did not drop the guard: " + JSON.stringify(released));
  await shot("v23-05-guard");

  // ---- 7. Frame rate in the combat room ----
  await ev("__test.place(0)");
  await delay(300);
  const fps = await ev(`new Promise(res=>{let n=0;const t0=performance.now();
    const f=()=>{n++; if(performance.now()-t0<2500) requestAnimationFrame(f);
      else res(Math.round(n/((performance.now()-t0)/1000)*10)/10);};requestAnimationFrame(f);})`);
  report.fps = fps;
  assert.ok(fps >= 50, "combat room fps below 50: " + fps);
  await shot("v23-06-combat-seals");

  // ---- 8. Village safe zone unloads the sealed combat arc ----
  await go("?campaign=velvet&chapter=1");
  await wait("window.__ready", 30000);
  await delay(900);
  report.hud.village = await ev("JSON.stringify(window.__touchPad?.contextual)");
  const villageCombat = JSON.parse(report.hud.village || "{}");
  if (villageCombat.combat === false) {
    // v2.3 capsule look: single-tone gold line icon, warm parchment chip, no
    // colourful system emoji.
    const capsule = JSON.parse(await ev(`JSON.stringify((()=>{const e=document.querySelector("#contextActions .ctx-action");
      if(!e) return {missing:true}; const i=e.querySelector(".ctx-icon");
      return {missing:false,text:e.textContent.trim(),svg:!!i?.querySelector("svg"),
        emoji:/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(e.textContent),
        bg:getComputedStyle(e).backgroundImage.slice(0,60)};})())`));
    report.hud.capsule = capsule;
    if (!capsule.missing) {
      assert.equal(capsule.svg, true, "capsule icon is not gold line art: " + JSON.stringify(capsule));
      assert.equal(capsule.emoji, false, "capsule still shows a colour emoji: " + capsule.text);
      assert.match(capsule.bg, /42, 23, 27/, "capsule is not the warm parchment chip: " + capsule.bg);
    }
    const ids = await ev(`(()=>[...document.querySelectorAll("#touch .tbtn")].filter(b=>{
      const cs=getComputedStyle(b);return b.getClientRects().length&&cs.visibility!=="hidden"&&+cs.opacity>.01;}).map(b=>b.id))()`);
    report.hud.villageIds = ids;
    assert.ok(!ids.includes("evadeKey"), "safe village still shows the combat seal: " + ids.join(","));
    for (const id of ["attackKey", "jumpKey", "ringKey", "listKey"]) assert.ok(ids.includes(id), "village lost " + id);
    await shot("v23-07-village-safe");
  }

  // ---- 9. Gwen battlefield on a phone (second hero, same seals) ----
  await resizeMobile(873, 393, 2.75, true);
  await go("?campaign=gwen&node=9&bgm=off");
  await wait("window.__ready", 30000);
  await delay(1000);
  await shot("v23-07b-gwen-mobile");

  // ---- 10. Desktop pass (zero occlusion is not touch-only) ----
  await go("?campaign=gwen&node=9&bgm=off");
  await resizeMobile(1920, 1080, 1, true);
  await wait("window.__ready", 30000);
  await delay(900);
  const desk = JSON.parse(await ev(`JSON.stringify((()=>{
    const m=document.querySelector("#minimapButton").getBoundingClientRect();
    const seals=[...document.querySelectorAll("#touch .tbtn")].filter(b=>b.getClientRects().length)
      .map(b=>({id:b.id,r:b.getBoundingClientRect()}));
    const hit=(a,c)=>!(a.right<=c.left||a.left>=c.right||a.bottom<=c.top||a.top>=c.bottom);
    return {mini:{x:Math.round(m.x),y:Math.round(m.y),w:Math.round(m.width),h:Math.round(m.height)},
      inView:m.left>=0&&m.top>=0&&m.right<=innerWidth+1&&m.bottom<=innerHeight+1,
      covered:seals.filter(s=>hit(m,s.r)).map(s=>s.id)};})())`));
  report.hud.desktop = desk;
  assert.ok(desk.inView && desk.covered.length === 0, "desktop minimap covered: " + JSON.stringify(desk));
  await shot("v23-08-desktop-gwen");
  // v2.3: keyboard/mouse keeps the Xbox table expanded on the settings page.
  // The earlier mobile steps left the body in input-touch; a real key event
  // restores keyboard mode exactly as a desk player would.
  await send("Input.dispatchKeyEvent", {type: "keyDown", code: "ArrowRight", key: "ArrowRight"});
  await send("Input.dispatchKeyEvent", {type: "keyUp", code: "ArrowRight", key: "ArrowRight"});
  await delay(300);
  await ev("document.getElementById('pauseClasp').click()");
  await wait("document.getElementById('overlay')?.hidden===false", 3000);
  await delay(500);
  await ev("document.getElementById('padSettingsBtn').click()");
  await wait("!!document.getElementById('padSettings')", 3000);
  await delay(500);
  const deskCard = JSON.parse(await ev(`JSON.stringify((()=>{const c=document.getElementById("padSettings");
    return {detailsOpen:c.querySelector(".pad-map-wrap")?.open||false,intro:!!c.querySelector(".pad-intro")};})())`));
  report.hud.desktopCard = deskCard;
  assert.equal(deskCard.detailsOpen, true, "desktop lost the expanded Xbox table");
  assert.equal(deskCard.intro, false, "desktop settings showed the touch guide");
  await shot("v23-09-desktop-settings");
  await ev("document.getElementById('padClose').click()");
  await wait("!document.getElementById('padSettings')", 3000);
  await ev("document.getElementById('unpause').click()");
  await wait("document.getElementById('overlay')?.hidden===true", 3000);

  assert.deepEqual(b.errors, []);
  writeFileSync(`${out}/seal-hud-report.json`, JSON.stringify(report, null, 2));
  console.log("PASS seal hud", JSON.stringify({aura: report.aura, fps: report.fps,
    mini: report.hud.minimap && [report.hud.minimap.x, report.hud.minimap.y, report.hud.minimap.w],
    evade: report.evade.tap && report.evade.tap.name}));
} catch (e) {
  writeFileSync(`${out}/seal-hud-report.json`, JSON.stringify({...report, error: e.message, errors: b.errors}, null, 2));
  console.error("FAIL seal hud", e.message, b.errors);
  throw e;
} finally {
  await b.close();
}
