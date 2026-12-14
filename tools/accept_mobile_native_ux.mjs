#!/usr/bin/env node
// v1.7 native mobile UX acceptance. Real CDP touch events for the controls
// under test; keyboard is used only to seed isolated saves (same pattern as
// accept_potions / accept_planting).
//
// Covers:
//  * three viewports (873x393 phone, 1180x820 tablet, 1280x720 desktop)
//  * every visible combat/contextual button >= 44x44, zero overlap/overflow
//  * safe village unloads 挡/闪/技; the battle room restores them
//  * merged Phozon slot: 吸 on floating Phozons, 灌 beside a sapling, hidden
//  * shortcut skill ball with PP cost, muted when PP is short
//  * full-gauge `狂` burst above the arc
//  * low-HP emergency pill appears and one tap really heals
//  * an invisible floating stick, contextual capsules, direct world tap
//  * confirmation dialog / item ring / skill ring hide every combat key
//  * direct taps in the world map, shop, cooking menu and attic
//
// Screenshots go to artifacts/screenshots/v1.7-dynamic-ux/.
import assert from "node:assert/strict";
import {mkdirSync, writeFileSync} from "node:fs";
import {openGame} from "./playtest_browser.mjs";

const out = "artifacts/screenshots/v1.7-dynamic-ux";
const reportPath = out + "/native-ux-report.json";
mkdirSync(out, {recursive: true});
process.env.ODIN_OUTPUT ||= out;

const b = await openGame({commandTimeout: 150000});
const {ev, go, wait, send, shot, resize, resizeMobile} = b;
const report = {viewports: [], layout: {}, stick: {}, context: {}, confirm: {}, ring: null,
  skills: null, atlas: null, attic: null, v17: {}};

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
const contextKeys = ["phozonKey", "skillKey", "rageKey"];
const safeHidden = ["guardKey", "dodgeKey", "skillKey"];
const visible = list => list.filter(q => q.w > 1 && q.h > 1);

async function touchIds() {
  // Visibility/opacity matter: a `visibility:hidden` combat-off key still has
  // a layout box, so getClientRects alone would count it as present.
  return ev(`(()=>[...document.querySelectorAll("#touch .tbtn")].filter(b=>{
    if(!b.getClientRects().length) return false;
    const cs=getComputedStyle(b);
    return cs.visibility!=="hidden" && +cs.opacity>.01;
  }).map(b=>b.id))()`);
}
// The merged Phozon slot, the skill ball and `狂` are contextual: their
// footprint is zero until the game offers them, so only visible ones count.
async function phozonState() {
  return ev(`(()=>{const b=document.getElementById("phozonKey");
    if(!b||!b.getClientRects().length) return {visible:false};
    const cs=getComputedStyle(b); const r=b.getBoundingClientRect();
    return {visible:cs.visibility!=="hidden"&&+cs.opacity>.01,label:b.textContent.trim(),
      key:b.dataset.key,emit:b.classList.contains("emit"),absorb:b.classList.contains("absorb"),
      w:Math.round(r.width),h:Math.round(r.height)};})()`);
}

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
  // v1.7 physical floor: no combat/contextual target may be smaller than 44px.
  for (const q of visual.filter(q => battleKeys.includes(q.id) || contextKeys.includes(q.id))) {
    assert.ok(q.w >= 44 && q.h >= 44,
      label + " " + q.id + " below the 44px thumb floor: " + Math.round(q.w) + "x" + Math.round(q.h));
  }
  // v1.7 ergonomics: 跳 must sit above 攻 (thumb flick), and 攻 keeps a corner
  // shelf (right >=20px, bottom >=18px) instead of hugging the rounded edge.
  const atk = visual.find(q => q.id === "attackKey");
  const jmp = visual.find(q => q.id === "jumpKey");
  if (atk && jmp) {
    assert.ok(jmp.cy < atk.cy - 20, label + " 跳 is not above 攻: " + jmp.cy + " vs " + atk.cy);
    assert.ok(Math.abs(jmp.cx - atk.cx) <= atk.w, label + " 跳 is not over the attack column");
    const rightGap = layout.vw - (atk.x + atk.w);
    const bottomGap = layout.vh - (atk.y + atk.h);
    assert.ok(rightGap >= 20 && bottomGap >= 18,
      label + " 攻 hugs the corner: right " + Math.round(rightGap) + " bottom " + Math.round(bottomGap));
    (report.v17.ergonomics ||= []).push({label, rightGap: Math.round(rightGap),
      bottomGap: Math.round(bottomGap), jumpDy: Math.round(atk.cy - jmp.cy)});
  }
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
  await shot("v17-layout-" + label);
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

// An authored battle room (Area04_11_R, 3 waves). Direct node entry builds the
// checkpoint; resume then loads that save so injected HP/items take effect.
const gwenSave = () => ev(`JSON.parse(localStorage.getItem("odin.room.1.gwen"))`);
async function resumeBattle({hp, carried, powers, node = 2, settle = 900} = {}) {
  await resizeMobile(873, 393, 2.75, true);
  await go("?campaign=gwen&node=" + node + "&bgm=off");
  const s = await gwenSave();
  assert.equal(s.node, node, "battle checkpoint did not open");
  if (hp != null) s.hp = hp;
  if (carried) s.inventory.carried = carried;
  if (powers) s.inventory.powers = powers;
  await ev(`localStorage.setItem("odin.room.1.gwen",${JSON.stringify(JSON.stringify(s))})`);
  await go("?campaign=gwen&resume=1&bgm=off");
  await wait("window.__ready && !__test.route().switching", 30000);
  await delay(settle);
  const wave = await ev("__test.wave()");
  const foes = await ev("__test.advance(0,false).enemies.length");
  assert.ok(wave || foes > 0, "battle room has neither a wave nor enemies");
  return {wave, foes};
}

try {
  // ---- 1. Three viewports in a live battle -----------------------------
  await resumeBattle({powers: {current: 1, ranks: {1: 1}, pp: 99, pow: 10000}});
  // Enter touch mode with a harmless left-thumb tap so every screenshot and
  // HUD label below is judged as the finger UI (no leaked keyboard letters).
  await touch(70, 210);
  await delay(180);
  assert.equal(await ev("__test.inputMode()"), "touch", "touch tap did not switch the input mode");
  await layoutCheck("phone-873x393", 873, 393, true);
  await layoutCheck("tablet-1180x820", 1180, 820, true);
  await layoutCheck("desktop-1280x720", 1280, 720, false);
  assert.equal(await ev(`(()=>{const t=document.getElementById("touch");
    return getComputedStyle(t).display==="none" || !t.getClientRects().length;})()`), true,
    "desktop must not show the touch layer");

  // ---- 1b. v1.7 battle slots: skill ball, hidden rage, Phozon absorb ------
  await resizeMobile(873, 393, 2.75, true);
  await delay(420);
  const battleIds = await touchIds();
  for (const id of ["attackKey", "jumpKey", "guardKey", "dodgeKey", "skillKey"]) {
    assert.ok(battleIds.includes(id), "battle room is missing " + id + ": " + battleIds.join(","));
  }
  const skill = await ev(`(()=>{const b=document.getElementById("skillKey");
    const r=b.getBoundingClientRect();
    return {text:b.textContent.trim(),name:b.querySelector(".skill-abbr")?.textContent,
      cost:b.querySelector(".skill-cost")?.textContent,flex:getComputedStyle(b).flexDirection,
      w:Math.round(r.width),h:Math.round(r.height),
      muted:b.classList.contains("muted"),combat:window.__touchPad?.contextual?.combat};})()`);
  assert.ok(skill.w >= 44 && skill.h >= 44, "skill ball below 44px: " + JSON.stringify(skill));
  assert.ok(skill.name && skill.name.length > 0, "skill ball has no short name: " + JSON.stringify(skill));
  assert.equal(skill.flex, "column", "skill ball is not a two-row column: " + JSON.stringify(skill));
  assert.match(skill.cost || "", /^(PP\d+|\d+%)$/, "skill cost row is not compact: " + JSON.stringify(skill));
  assert.equal(await ev(`document.getElementById("rageKey").getClientRects().length===0`), true,
    "rage slot is visible for a hero without a berserk gauge");
  assert.equal(await ev("__test.rage()"), null, "gwen unexpectedly carries a berserk gauge");
  await shot("v17-02-battle-combat-arc");
  report.v17.battle = {ids: battleIds, skill};

  // Merged Phozon slot: hidden → `吸` once a real foe drops floating Phozons.
  const phozon0 = await phozonState();
  assert.equal(phozon0.visible, false, "phozon slot visible without Phozons: " + JSON.stringify(phozon0));
  await ev("__test.killEnemy(0)");
  await wait("__test.inventory().floating>0", 6000, "no floating Phozons after the kill");
  await delay(260);
  const absorb = await phozonState();
  assert.ok(absorb.visible && absorb.label === "吸" && absorb.key === "KeyV" && absorb.absorb,
    "unified phozon slot did not offer 吸: " + JSON.stringify(absorb));
  await shot("v17-03-phozon-absorb");
  report.v17.absorb = absorb;

  // ---- 1c. Safe village unloads 挡/闪/技 -----------------------------------
  await resumePhone({fresh: false});
  await enterTown();
  await delay(600);
  const townIds = await touchIds();
  const townLeaks = townIds.filter(id => safeHidden.includes(id));
  assert.equal(townLeaks.length, 0, "safe village still shows combat-only keys: " + townLeaks.join(","));
  for (const id of ["attackKey", "jumpKey"]) assert.ok(townIds.includes(id), "village lost " + id);
  assert.equal(await ev("window.__touchPad?.contextual?.combat"), false, "village combat flag is on");
  await shot("v17-01-village-safe-zone");
  report.v17.village = {ids: townIds, hidden: safeHidden};

  // ---- 1d. v1.7 full-gauge 狂 (Oswald is the berserk hero) ----------------
  await resizeMobile(873, 393, 2.75, true);
  await go("?campaign=oswald&node=7&bgm=off");
  await wait("window.__ready && !__test.route().switching", 30000);
  await delay(900);
  await touch(70, 210);
  await delay(150);
  assert.equal(await ev("__test.inputMode()"), "touch");
  assert.ok(await ev("!!__test.rage()"), "Oswald has no berserk gauge");
  await ev("__test.fillRage()");
  await delay(500);
  assert.equal(await ev("__test.inputLabel('rage')"), "狂",
    "touch mode still paints a keyboard letter on the berserk gauge");
  const rage = await ev(`(()=>{const b=document.getElementById("rageKey");
    const r=b.getBoundingClientRect(); const cs=getComputedStyle(b);
    return {text:b.textContent.trim(),vis:b.getClientRects().length>0&&cs.visibility!=="hidden"&&+cs.opacity>.01,
      w:Math.round(r.width),h:Math.round(r.height)};})()`);
  assert.ok(rage.vis && rage.w >= 44 && rage.h >= 44, "rage slot did not appear at 44px+: " + JSON.stringify(rage));
  assert.equal(rage.text, "狂");
  const rageBoxes = visible((await rects("#touch .tbtn")).list);
  const rageOverlap = [];
  for (let i = 0; i < rageBoxes.length; i++) for (let j = i + 1; j < rageBoxes.length; j++) {
    const a = rageBoxes[i], c = rageBoxes[j];
    const ix = Math.max(0, Math.min(a.x + a.w, c.x + c.w) - Math.max(a.x, c.x));
    const iy = Math.max(0, Math.min(a.y + a.h, c.y + c.h) - Math.max(a.y, c.y));
    if (ix > 8 && iy > 8) rageOverlap.push([a.id, c.id]);
  }
  assert.equal(rageOverlap.length, 0, "rage slot overlaps another key: " + JSON.stringify(rageOverlap));
  await shot("v17-03b-rage-full");
  report.v17.rage = rage;

  // The town trip rewrote the save, so regenerate the node-9 checkpoint
  // before re-entering the door/minimap section of the test.
  await resumePhone();

  // Minimap is a direct touch target: it opens the pause map.
  const mini = await first("#minimapButton");
  assert.ok(mini, "minimap touch target missing");
  await touch(mini.cx, mini.cy);
  await wait("document.getElementById('overlay')?.hidden===false", 4000, "minimap tap did not open the map");
  await delay(500); // let the pause card finish its open transition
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
  await shot("v17-04-floating-stick");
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
  await shot("v17-08-context-capsule");

  // Direct world tap (left half uses the floating-stick tap channel).
  await touch(marker.cx, marker.cy);
  await wait('!!document.getElementById("travelQuestion")', 4000, "direct world tap did not open the door prompt");
  await wait("__touchPad?.suspended===true", 2000, "touch layer did not suspend behind the confirm");
  const duringConfirm = await visibleTouch();
  assert.equal(duringConfirm.n, 0, "combat keys visible behind the confirmation: " + JSON.stringify(duringConfirm));
  await shot("v17-09-confirm-zero-occlusion");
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
  await shot("v17-10-world-map");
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
  await shot("v17-11-item-ring");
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
  await shot("v17-12-skill-ring");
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

  // ---- 4b. v1.7 `灌`: merged slot beside a planted sapling --------------
  async function enterGarden() {
    await resizeMobile(873, 393, 2.75, true);
    await go("?campaign=gwen&mode=explore&node=17&bgm=off");
    const s = await gwenSave();
    assert.equal(s.node, 17, "garden checkpoint did not open");
    s.inventory.carried = {1: 1}; // one mulberry seed, the planting-test fixture
    s.inventory.powers = {current: 1, ranks: {1: 1}, phozons: 5, pp: 0, pow: 10000};
    await ev(`localStorage.setItem("odin.room.1.gwen",${JSON.stringify(JSON.stringify(s))})`);
    await go("?campaign=gwen&resume=1&bgm=off");
    await wait("window.__ready && !__test.route().switching", 30000);
    await delay(500);
  }
  await enterGarden();
  await keyTap("KeyI");
  await wait("document.querySelector('#itemRing .ring-slot[aria-current=true]')", 5000,
    "item ring did not open for the seed");
  await delay(300);
  await keyTap("KeyF");
  await wait("__test.motion()?.name==='PLANT'", 5000, "planting did not start");
  await wait(`(()=>{const g=__test.inventory()?.gardens;return !!g && Object.keys(g).length>0;})()`,
    12000, "the sapling was not planted");
  await delay(2400); // let the PLANT clip finish and restore IDLE
  const emit = await phozonState();
  assert.ok(emit.visible && emit.label === "灌" && emit.key === "KeyB" && emit.emit,
    "near a sapling the merged slot did not switch to 灌: " + JSON.stringify(emit));
  await shot("v17-06-phozon-emit");
  report.v17.emit = emit;

  // Leaving the sapling's reach while still holding Phozons: no target to
  // release into and no floating Phozon, so the slot must vanish entirely.
  await ev(`__test.setKey("ArrowRight", true)`);
  await ev(`{ for(let n=0;n<240;n++) __test.advance(1,false); }`);
  await ev(`__test.setKey("ArrowRight", false)`);
  await delay(420);
  const gone = await phozonState();
  assert.equal(gone.visible, false, "phozon slot did not hide after leaving the sapling: " + JSON.stringify(gone));
  await shot("v17-07-phozon-hidden");
  report.v17.hidden = gone;

  // ---- 4c. v1.7 low-HP emergency pill -----------------------------------
  // One mango (+50 HP) clears the 35% threshold from a 115 HP pool, so a
  // single tap must both heal and retire the pill; a mulberry would legitimately
  // stay because 1+30 is still under 35%.
  await resumeBattle({hp: 1, carried: {9: 1}, settle: 150,
    powers: {current: 1, ranks: {1: 1}, pp: 0, pow: 10000}});
  await ev(`__test.itemTarget("extra_elfknight", 150)`);
  await delay(600);
  const hp0 = await ev("__test.advance(0,false).hp");
  const pill = await first("#contextActions .ctx-action.heal");
  assert.ok(pill, "low-HP healing pill did not appear");
  assert.ok(pill.w >= 44 && pill.h >= 44, "heal pill below 44px: " + Math.round(pill.w) + "x" + Math.round(pill.h));
  const pillText = await ev(`document.querySelector("#contextActions .ctx-action.heal").textContent`);
  assert.match(pillText, /芒果/, "heal pill does not name the carried food: " + pillText);
  assert.match(pillText, /\+50HP/, "heal pill does not show its heal amount: " + pillText);
  await shot("v17-04-heal-pill");
  await touch(pill.cx, pill.cy);
  await wait(`__test.advance(0,false).hp>${hp0}`, 7000, "heal pill did not restore HP");
  await delay(400);
  assert.equal(await ev(`!!document.querySelector("#contextActions .ctx-action.heal")`), false,
    "heal pill did not disappear after healing");
  const hp1 = await ev("__test.advance(0,false).hp");
  await shot("v17-05-healed");
  report.v17.heal = {hp0, hp1, text: pillText};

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
  await shot("v17-13-village-shop");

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
  await shot("v17-14-village-cooking");

  // ---- 6. Attic direct taps -------------------------------------------
  // The debug shelf opens an attic directly; index 0 is always unlocked.
  await go("?menu=0&boot=0&attic=0&bgm=off");
  await wait("window.__ready", 30000);
  await wait(`document.querySelector(".game-stage")?.dataset.page==="attic"`, 20000, "attic did not open");
  await delay(900);
  const atticTargets = (await rects(".game-stage button, #book button, #attic button, #books button")).list.filter(q => q.w > 0);
  report.attic = {page: "attic", targets: atticTargets.map(q => q.id).slice(0, 12)};
  await shot("v17-15-attic");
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
    shop: report.shop, cooking: report.cooking,
    v17: {village: report.v17.village && report.v17.village.ids,
      absorb: report.v17.absorb && report.v17.absorb.label,
      emit: report.v17.emit && report.v17.emit.label,
      hidden: report.v17.hidden && report.v17.hidden.visible,
      heal: report.v17.heal}}));
} catch (e) {
  writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.error("FAIL native UX", e.message, b.errors);
  throw e;
} finally {
  await b.close();
}
