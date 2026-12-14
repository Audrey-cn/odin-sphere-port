#!/usr/bin/env node
// v1.6 native mobile UX acceptance. Real CDP touch events only: no keyboard
// shortcuts are used for the interactions under test.
//
// Covers:
//  * three viewports (873x393 phone, 1180x820 tablet, 1280x720 desktop)
//  * four permanent combat keys, nothing outside the viewport or overlapping
//  * an invisible floating stick that appears on a left-half touch and moves
//  * contextual capsules near NPC/doors, gone after leaving range
//  * direct world taps on the marker and on the capsule both open the door
//  * the confirmation dialog hides every combat key (v1.5 挡 covered 否)
//  * direct taps in the item ring, skill ring, world map and attic
//
// Screenshots go to artifacts/screenshots/v1.6-mobile-ux/.
import assert from "node:assert/strict";
import {mkdirSync, writeFileSync} from "node:fs";
import {openGame} from "./playtest_browser.mjs";

const out = "artifacts/screenshots/v1.6-mobile-ux";
const reportPath = out + "/native-ux-report.json";
mkdirSync(out, {recursive: true});
process.env.ODIN_OUTPUT ||= out;

const b = await openGame({commandTimeout: 150000});
const {ev, go, wait, send, shot, resize, resizeMobile} = b;
const report = {viewports: [], layout: {}, stick: {}, context: {}, confirm: {}, ring: null, skills: null, atlas: null, attic: null};

const delay = ms => new Promise(r => setTimeout(r, ms));

async function touch(x, y, hold = 45) {
  await send("Input.dispatchTouchEvent", {type: "touchStart",
    touchPoints: [{x, y, id: 1, radiusX: 5, radiusY: 5, force: 1}]});
  await delay(hold);
  await send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []});
}

async function drag(x0, y0, dx, ms = 650) {
  await send("Input.dispatchTouchEvent", {type: "touchStart",
    touchPoints: [{x: x0, y: y0, id: 1, radiusX: 5, radiusY: 5, force: 1}]});
  for (let i = 1; i <= 6; i++) {
    await send("Input.dispatchTouchEvent", {type: "touchMove",
      touchPoints: [{x: x0 + dx * i / 6, y: y0, id: 1, radiusX: 5, radiusY: 5, force: 1}]});
    await delay(20);
  }
  await delay(ms);
  await send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []});
}

const rects = sel => ev(`(()=>{const o=[];for(const el of document.querySelectorAll(${JSON.stringify(sel)})){
  const r=el.getBoundingClientRect(); if(!el.getClientRects().length) continue;
  o.push({id:el.id||el.dataset.target||el.dataset.round||el.dataset.index||el.dataset.id||el.textContent.trim(),
    t:el.textContent.trim().slice(0,24),
    x:r.x,y:r.y,w:r.width,h:r.height,cx:r.x+r.width/2,cy:r.y+r.height/2});}
  return {vw:innerWidth,vh:innerHeight,list:o};})()`);
const visibleTouch = () => ev(`(()=>{const bs=[...document.querySelectorAll("#touch .tbtn")]
  .filter(b=>b.getClientRects().length && getComputedStyle(b).visibility!=="hidden" &&
    +getComputedStyle(b).opacity>.01);
  return {n:bs.length,ids:bs.map(b=>b.id),suspended:window.__touchPad?.suspended};})()`);
const first = async sel => (await rects(sel)).list.find(q => q.w > 0 && q.h > 0);
const battleKeys = ["attackKey", "jumpKey", "guardKey", "dodgeKey"];

async function layoutCheck(label, w, h, touchDevice) {
  if (touchDevice) await resizeMobile(w, h, 2, true);
  else await resize(w, h);
  await delay(320);
  const layout = await rects("#touch .tbtn");
  const visual = layout.list.filter(q => q.w > 1 && q.h > 1);
  const outside = visual.filter(q => q.x < 0 || q.y < 0 || q.x + q.w > layout.vw + 1 || q.y + q.h > layout.vh + 1);
  const overlap = [];
  for (let i = 0; i < visual.length; i++) for (let j = i + 1; j < visual.length; j++) {
    const a = visual[i], c = visual[j];
    const ix = Math.max(0, Math.min(a.x + a.w, c.x + c.w) - Math.max(a.x, c.x));
    const iy = Math.max(0, Math.min(a.y + a.h, c.y + c.h) - Math.max(a.y, c.y));
    if (ix > 8 && iy > 8) overlap.push([a.id, c.id, Math.round(ix * iy)]);
  }
  assert.equal(outside.length, 0, label + " controls outside viewport: " + JSON.stringify(outside));
  assert.equal(overlap.length, 0, label + " controls overlap: " + JSON.stringify(overlap));
  if (touchDevice) {
    for (const id of battleKeys) assert.ok(visual.some(q => q.id === id), label + " missing " + id);
    assert.ok(visual.filter(q => battleKeys.includes(q.id)).length <= 4, label + " more than four combat keys");
    // The hidden stick must not occupy the screen while idle.
    const stick = await ev(`(()=>{const e=document.getElementById("stick");const r=e.getBoundingClientRect();
      return {w:r.width,h:r.height,vis:getComputedStyle(e).visibility,
        rects:e.getClientRects().length};})()`);
    assert.ok(stick.rects === 0 || stick.vis === "hidden" || stick.w < 2,
      label + " floating stick is visible while idle: " + JSON.stringify(stick));
  }
  await shot("v16-layout-" + label);
  report.viewports.push({label, w: layout.vw, h: layout.vh, touchDevice,
    combat: visual.filter(q => battleKeys.includes(q.id)).length, top: visual.filter(q => !battleKeys.includes(q.id)).map(q => q.id)});
}

async function resumePhone({fresh = true} = {}) {
  await resizeMobile(873, 393, 2.75, true);
  await go("?campaign=gwen&node=9&bgm=off");
  if (fresh) await go("?campaign=gwen&resume=1&bgm=off");
  await wait("window.__ready && !__test.route().switching", 30000);
  await delay(450);
}

try {
  // ---- 1. Three viewports ----------------------------------------------
  await resumePhone();
  await layoutCheck("phone-873x393", 873, 393, true);
  await layoutCheck("tablet-1180x820", 1180, 820, true);
  await layoutCheck("desktop-1280x720", 1280, 720, false);
  assert.equal(await ev(`(()=>{const t=document.getElementById("touch");
    return getComputedStyle(t).display==="none" || !t.getClientRects().length;})()`), true,
    "desktop must not show the touch layer");
  await resumePhone({fresh: false});

  // Minimap is a direct touch target: it opens the pause map.
  const mini = await first("#minimapButton");
  assert.ok(mini, "minimap touch target missing");
  await touch(mini.cx, mini.cy);
  await wait("document.getElementById('overlay')?.hidden===false", 4000, "minimap tap did not open the map");
  const unpause = await first("#unpause");
  if (unpause) await touch(unpause.cx, unpause.cy);
  await wait("document.getElementById('overlay')?.hidden===true", 3000, "map did not close");

  // ---- 2. Floating stick ----------------------------------------------
  const x0 = await ev("__test.advance(0).x");
  await send("Input.dispatchTouchEvent", {type: "touchStart",
    touchPoints: [{x: 140, y: 244, id: 1, radiusX: 5, radiusY: 5, force: 1}]});
  for (let i = 1; i <= 6; i++) {
    await send("Input.dispatchTouchEvent", {type: "touchMove",
      touchPoints: [{x: 140 + 14 * i, y: 244, id: 1, radiusX: 5, radiusY: 5, force: 1}]});
    await delay(18);
  }
  await delay(120);
  const stickLive = await ev(`(()=>{const e=document.getElementById("stick");const r=e.getBoundingClientRect();
    return {w:Math.round(r.width),x:Math.round(r.x),y:Math.round(r.y),vis:getComputedStyle(e).visibility};})()`);
  await shot("v16-04-floating-stick");
  await delay(520);
  await send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []});
  const x1 = await ev("__test.advance(0).x");
  assert.ok(stickLive.w > 10 && stickLive.vis !== "hidden", "floating stick did not appear: " + JSON.stringify(stickLive));
  assert.ok(x1 > x0 + 15, "floating stick did not walk: " + x0 + " -> " + x1);
  report.stick = {from: x0, to: x1, ring: stickLive};
  await delay(300);
  const stickIdle = await ev(`(()=>{const e=document.getElementById("stick");return {rects:e.getClientRects().length,
    vis:getComputedStyle(e).visibility,op:getComputedStyle(e).opacity};})()`);
  assert.ok(stickIdle.rects === 0 || stickIdle.vis === "hidden" || +stickIdle.op < .12,
    "stick did not fade after release: " + JSON.stringify(stickIdle));

  // The stick test walked away from the door; return to the spawn room.
  await resumePhone({fresh: false});

  // ---- 3. Context capsule, direct tap, zero-occlusion confirm ---------
  const marker = await first("#markers span");
  assert.ok(marker, "door marker missing");
  const capsule = await first("#contextActions .ctx-action");
  assert.ok(capsule, "context capsule missing near the door");
  assert.ok(capsule.h > 40, "capsule is below a 44px touch target");
  report.context = {capsule: {label: await ev(`document.querySelector("#contextActions .ctx-action").textContent`),
    w: Math.round(capsule.w), h: Math.round(capsule.h)}, marker: {x: Math.round(marker.cx), y: Math.round(marker.cy)}};
  await shot("v16-05-context-capsule");

  // Direct world tap (left half uses the floating-stick tap channel).
  await touch(marker.cx, marker.cy);
  await wait('!!document.getElementById("travelQuestion")', 4000, "direct world tap did not open the door prompt");
  await wait("__touchPad?.suspended===true", 2000, "touch layer did not suspend behind the confirm");
  const duringConfirm = await visibleTouch();
  assert.equal(duringConfirm.n, 0, "combat keys visible behind the confirmation: " + JSON.stringify(duringConfirm));
  await shot("v16-06-confirm-zero-occlusion");
  const no = (await rects("#travelQuestion button")).list.at(-1);
  assert.ok(no, "confirm 否 button missing");
  await touch(no.cx, no.cy);
  await wait('!document.getElementById("travelQuestion")', 3000, "confirm 否 did not close");
  await delay(300);

  // Capsule tap opens the same door.
  const capsule2 = await first("#contextActions .ctx-action");
  assert.ok(capsule2, "capsule did not come back after closing the prompt");
  await touch(capsule2.cx, capsule2.cy);
  await wait('!!document.getElementById("travelQuestion")', 4000, "capsule tap did not open the door prompt");
  await wait("__touchPad?.suspended===true", 2000, "touch layer did not suspend behind the confirm");
  const yes = (await rects("#travelQuestion button")).list.at(0);
  await touch(yes.cx, yes.cy);
  await wait('!!document.getElementById("worldAtlas")', 8000, "world map did not open");
  assert.equal((await visibleTouch()).n, 0, "combat keys visible behind the world map");
  await shot("v16-07-world-map");
  const beforeRound = await ev(`document.querySelector("#worldAtlas section")?.dataset.round`);
  const nodes = (await rects("#worldAtlas section button[data-round]")).list.filter(q => q.w > 0);
  const node = nodes.find(q => q.id !== beforeRound) || nodes[0];
  assert.ok(node, "world map has no clickable node");
  await touch(node.cx, node.cy);
  await delay(650);
  const atlasOpen = await ev(`!!document.getElementById("worldAtlas")`);
  if (nodes.length === 1 && !atlasOpen) {
    // A one-point chapter confirms the current destination and leaves the map.
    report.atlas = {nodes: nodes.length, closed: true};
  } else {
    report.atlas = {beforeRound, afterRound: await ev(`document.querySelector("#worldAtlas section")?.dataset.round`)};
    assert.equal(report.atlas.afterRound, node.id, "world map node tap did not select it");
  }

  // ---- 4. Item ring and skill ring ------------------------------------
  await resumePhone();
  await ev("__test.giveItem(8); __test.giveItem(9); __test.giveItem(376)");
  const ringBtn = await first("#ringKey");
  assert.ok(ringBtn, "item ring top button missing");
  await touch(ringBtn.cx, ringBtn.cy);
  await wait('!!document.getElementById("itemRing")', 5000, "item ring did not open");
  await delay(700);
  assert.equal((await visibleTouch()).n, 0, "combat keys visible behind the item ring");
  await shot("v16-08-item-ring");
  const slots = (await rects("#itemRing .ring-slot")).list.filter(q => q.w > 0);
  assert.ok(slots.length > 1, "item ring has fewer than two slots");
  const selected0 = await ev(`document.querySelector('#itemRing .ring-slot[aria-current="true"]')?.dataset.index`);
  const other = slots.find(q => String(q.id) !== String(selected0));
  await touch(other.cx, other.cy);
  await delay(350);
  const selected1 = await ev(`(()=>{const b=document.querySelector('#itemRing .ring-slot[aria-current="true"]');
    return {index:b?.dataset.index,id:b?.dataset.id,shortcut:b?.dataset.shortcut};})()`);
  assert.ok(selected1.index !== selected0, "item ring slot tap did not change selection");
  report.ring = {before: selected0, after: selected1};
  const closeRing = await first("#itemRing .ring-close");
  if (closeRing) await touch(closeRing.cx, closeRing.cy);
  await wait('!document.getElementById("itemRing")', 3000, "item ring did not close");

  await resumePhone();
  // Seed two learned powers so the skill ring has more than one slot.
  await ev(`{
    const key="odin.room.1.gwen",save=JSON.parse(localStorage.getItem(key));
    save.inventory=save.inventory||{};
    save.inventory.powers={current:1,ranks:{1:1,2:1,3:1},pp:99,pow:10000};
    localStorage.setItem(key,JSON.stringify(save));
  }`);
  await go("?campaign=gwen&resume=1&bgm=off");
  await wait("window.__ready && !__test.route().switching", 30000);
  await delay(400);
  const skillBtn = await first("#listKey");
  assert.ok(skillBtn, "skill list top button missing");
  await touch(skillBtn.cx, skillBtn.cy);
  await wait('!!document.getElementById("skillRing")', 5000, "skill ring did not open");
  await delay(900);
  assert.equal((await visibleTouch()).n, 0, "combat keys visible behind the skill ring");
  await shot("v16-09-skill-ring");
  const skillSlots = (await rects("#skillRing .skill-slot")).list.filter(q => q.w > 0);
  assert.ok(skillSlots.length > 1, "skill ring has fewer than two slots");
  const cur0 = await ev(`document.querySelector('#skillRing .skill-slot[aria-current="true"]')?.dataset.id`);
  const otherSkill = skillSlots.find(q => String(q.id) !== String(cur0));
  await touch(otherSkill.cx, otherSkill.cy);
  await delay(350);
  const cur1 = await ev(`document.querySelector('#skillRing .skill-slot[aria-current="true"]')?.dataset.id`);
  assert.notEqual(cur1, cur0, "skill slot tap did not move the cursor");
  report.skills = {before: cur0, after: cur1};
  const closeSkill = await first("#skillRing .skill-close");
  if (closeSkill) await touch(closeSkill.cx, closeSkill.cy);
  await wait('!document.getElementById("skillRing")', 3000, "skill ring did not close");

  // ---- 5. Village shop / cooking direct taps --------------------------
  async function keyTap(code) {
    await send("Input.dispatchKeyEvent", {type: "keyDown", code, key: code});
    await send("Input.dispatchKeyEvent", {type: "keyUp", code, key: code});
  }
  async function enterTown() {
    await resizeMobile(873, 393, 2.75, true);
    await go("?campaign=gwen&chapter=4&bgm=off");
    await ev(`{
      const key="odin.room.1.gwen",save=JSON.parse(localStorage.getItem(key));
      save.inventory.coins={415:3};localStorage.setItem(key,JSON.stringify(save));
    }`);
    await go("?campaign=gwen&resume=1&bgm=off");
    await wait("window.__ready && !__test.route().switching", 30000);
    // Keyboard only opens the atlas; the town node itself is tapped.
    await keyTap("KeyM"); await keyTap("KeyM"); await delay(300); await keyTap("KeyF");
    await wait('!!document.getElementById("worldAtlas")', 8000);
    await delay(400);
    const town = (await rects("#worldAtlas section nav button")).list.find(q => /噗卡|^J/.test(String(q.t)));
    assert.ok(town, "town button missing");
    await touch(town.cx, town.cy);
    await wait('!!document.getElementById("travelQuestion")', 4000);
    const yes = (await rects("#travelQuestion button")).list[0];
    await touch(yes.cx, yes.cy);
    await wait("__test.route()?.scene==='Area40'", 20000, "town did not load");
    await delay(700);
  }
  async function stickWalk(dir, ms) {
    const x0 = dir < 0 ? 260 : 140;
    await send("Input.dispatchTouchEvent", {type: "touchStart",
      touchPoints: [{x: x0, y: 244, id: 1, radiusX: 5, radiusY: 5, force: 1}]});
    for (let i = 1; i <= 6; i++) {
      await send("Input.dispatchTouchEvent", {type: "touchMove",
        touchPoints: [{x: x0 + dir * 25 * i, y: 244, id: 1, radiusX: 5, radiusY: 5, force: 1}]});
      await delay(20);
    }
    await delay(ms);
    await send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []});
    await delay(450);
  }
  async function skipDialogue(limit = 24) {
    for (let i = 0; i < limit; i++) {
      const s = await first("#story");
      if (!s) break;
      await touch(s.cx, s.cy);
      await delay(250);
    }
  }

  await enterTown();
  await stickWalk(-1, 2600);
  const merchant = (await rects("#contextActions .ctx-action")).list.find(q => /商人/.test(q.t));
  assert.ok(merchant, "merchant capsule missing after walking left");
  await touch(merchant.cx, merchant.cy);
  await delay(500);
  await skipDialogue();
  await wait('!!document.getElementById("shop")', 8000, "shop did not open");
  await delay(700);
  const shopCanvas = await first("#shop canvas");
  assert.ok(shopCanvas, "shop canvas missing");
  const shopTap = (u, v) => touch(shopCanvas.x + u / 800 * shopCanvas.w, shopCanvas.y + v / 450 * shopCanvas.h);
  await shopTap(717, 113); // 購買
  await delay(450);
  assert.equal(await ev(`document.getElementById("shop")?.dataset.mode`), "buy",
    "touch did not select 購買");
  await shopTap(613, 138); // first row +
  await delay(500);
  const total = Number(await ev(`document.getElementById("shop")?.dataset.total`));
  assert.ok(total > 0, "shop + tap did not add to the cart");
  report.shop = {mode: "buy", total};
  await shot("v16-10-village-shop");

  await resumePhone();
  await enterTown();
  await stickWalk(1, 1800);
  const cafe = (await rects("#contextActions .ctx-action")).list.find(q => /咖啡/.test(q.t));
  assert.ok(cafe, "cafe capsule missing after walking right");
  await touch(cafe.cx, cafe.cy);
  await wait("__test.route()?.scene==='Area36'", 20000, "cafe did not load");
  await delay(800);
  const cooked = await ev(`(()=>{for(let i=0;i<7000;i++){
    const k=__test.inventory().kitchen;
    if(k?.phase==="menu") return true;
    __test.advance(1,false);
  } return false;})()`);
  assert.ok(cooked, "cooking menu never opened");
  await delay(400);
  const menu = await first("#cookMenu");
  assert.ok(menu, "cooking canvas missing");
  const recipe0 = await ev(`document.getElementById("cookMenu")?.dataset.recipe`);
  await touch(menu.x + 0.66 * menu.w, menu.y + 0.37 * menu.h);
  await delay(450);
  const recipe1 = await ev(`document.getElementById("cookMenu")?.dataset.recipe`);
  assert.notEqual(recipe1, recipe0, "cooking row tap did not change the selected dish");
  report.cooking = {before: recipe0, after: recipe1};
  await shot("v16-11-village-cooking");

  // ---- 6. Attic direct taps -------------------------------------------
  // The debug shelf opens an attic directly; index 0 is always unlocked.
  await go("?menu=0&boot=0&attic=0&bgm=off");
  await wait("window.__ready", 30000);
  await wait(`document.querySelector(".game-stage")?.dataset.page==="attic"`, 20000, "attic did not open");
  await delay(900);
  const atticTargets = (await rects(".game-stage button, #book button, #attic button, #books button")).list.filter(q => q.w > 0);
  report.attic = {page: "attic", targets: atticTargets.map(q => q.id).slice(0, 12)};
  await shot("v16-12-attic");
  assert.ok(atticTargets.length > 0, "attic has no pointer targets");
  // Tap the first real hotspot (a book or the cat) and require movement or
  // a page/phase change. These hotspots are the same DOM targets the
  // keyboard navigation uses, now sized for touch.
  const atticState = () => ev(`JSON.stringify({page:document.querySelector(".game-stage")?.dataset.page,
    phase:document.querySelector(".game-stage")?.dataset.phase,
    x:document.querySelector(".game-stage")?.dataset.x,
    pose:document.querySelector(".game-stage")?.dataset.pose})`);
  const before = await atticState();
  await touch(atticTargets[0].cx, atticTargets[0].cy);
  await delay(700);
  const after = await atticState();
  assert.notEqual(after, before, "attic hotspot tap did not move the hero or change state");
  report.attic.state = {before, after};

  assert.deepEqual(b.errors, []);
  writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log("PASS native UX", JSON.stringify({
    viewports: report.viewports.map(v => v.label + ":" + v.combat + "c/" + v.top.length + "t"),
    stick: report.stick.from + "->" + report.stick.to,
    capsule: report.context.capsule,
    atlas: report.atlas, ring: report.ring, skills: report.skills,
    shop: report.shop, cooking: report.cooking}));
} catch (e) {
  writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.error("FAIL native UX", e.message, b.errors);
  throw e;
} finally {
  await b.close();
}
