#!/usr/bin/env node
// Recover after network failure, storage denial or a trip to the chapter home.
import assert from "node:assert/strict";
import {openGame} from "./playtest_browser.mjs";

const b=await openGame(),{ev,send,wait,resize,go}=b;
const base=process.env.ODIN_ORIGIN || "http://127.0.0.1:8765";
const block=urls=>send("Network.setBlockedURLs",{urls});
const click=label=>ev(`[...document.querySelectorAll("button")].find(b=>b.textContent===${JSON.stringify(label)}).click()`);
const map=()=>ev("document.getElementById('pause').click()");
const save=()=>ev("JSON.parse(localStorage.getItem('odin.room.1.gwen'))");
const ready="window.__ready && window.__test?.route()";
try {
  await resize(1366,768);
  await block(["*/data/web/foes/manifest.json*"]);
  await send("Page.navigate",{url:base+"/src/?campaign=gwen"});
  await wait("document.querySelector('#loading button')");
  assert.equal(await save(),null);
  assert.match(await ev("document.querySelector('#loading').textContent"),/foes\/manifest/);
  await block([]);
  await click("重试");
  await wait(ready+"?.step===9");
  await ev("__test.freeze(true); __test.setKey('ArrowRight',true); __test.setKey('ArrowRight',false); __test.setKey('ArrowRight',true); __test.advance(580); __test.setKey('ArrowRight',false)");
  await block(["*/k9_area04_11_r/scene.json*"]);
  // A fresh profile may have the next room already decoded. Withhold the
  // following room starting before navigation, not after a speculative load.
  await go("?campaign=gwen");
  await ev("__test.freeze(true); __test.setKey('ArrowRight',true); __test.setKey('ArrowRight',false); __test.setKey('ArrowRight',true); __test.advance(580); __test.setKey('ArrowRight',false); document.querySelector('#actions button').click()");
  await wait("!__test.route().switching && document.getElementById('objective').textContent.includes('切换失败')");
  assert.equal((await save()).node,9);
  assert.equal(await ev("document.getElementById('fade').style.opacity"),"0");
  await block([]);
  await ev("document.querySelector('#actions button').click()");
  await wait("__test.route().step===2 && !__test.route().switching");
  console.log("PASS missing manifest is visible, retry restores combat and failed transfer keeps previous room");
  await map();
  assert.ok(await ev("document.querySelectorAll('#map line').length>0"));
  const prev=await save();
  await click("前往据点");
  await wait("__test.route().step!==2 && !__test.route().switching");
  assert.equal((await save()).away.node,2);
  await go("?campaign=gwen&resume=1");
  await map();
  assert.match(await ev("document.getElementById('map').textContent"),/返回原房间/);
  await click("返回原房间");
  await wait("__test.route().step===2 && !__test.route().switching");
  assert.equal((await save()).arrival,prev.arrival);
  console.log("PASS map and home round trip after restart");
  // Area42_00 is a side room off Area31, not part of the battle network.
  await go("?campaign=gwen&mode=explore&node=65");
  await map();
  await click("前往据点");
  await wait("__test.route().step===62 && !__test.route().switching");
  await ev("__test.freeze(true);__test.setKey('ArrowLeft',true); __test.setKey('ArrowLeft',false); __test.setKey('ArrowLeft',true);__test.advance(400);__test.setKey('ArrowLeft',false);document.querySelector('#actions [data-id=PORTAL00]').click()");
  await wait("__test.route().step===84 && !__test.route().switching");
  assert.equal((await save()).away?.node,65,"side room lost its return point");
  await go("?campaign=gwen&resume=1");
  await map();
  assert.match(await ev("document.getElementById('map').textContent"),/返回原房间/);
  await click("前往据点");
  await wait("__test.route().step===62 && !__test.route().switching");
  await map();
  await click("返回原房间");
  await wait("__test.route().step===65 && !__test.route().switching");
  console.log("PASS restart and menu travel inside a home side room preserve the original room");
  // Starting a side room by direct URL has no remembered return point.
  await go("?campaign=gwen&mode=explore&node=84");
  await map();
  assert.match(await ev("document.getElementById('map').textContent"),/据点.*返回章首/);
  await click("前往据点");
  await wait("__test.route().step!==84 && !__test.route().switching");
  await map();
  assert.match(await ev("document.getElementById('map').textContent"),/返回章首/);
  await click("返回章首");
  await wait("__test.route().step===64 && !__test.route().switching");
  console.log("PASS side room direct URL can rejoin its chapter via home");
  await block(["*/data/web/audio/*"]);
  await go("?campaign=gwen&node=0&mode=explore");
  await ev(`__test.freeze(true); __test.setKey("ArrowLeft",true); __test.advance(84);
    __test.setKey("ArrowLeft",false); document.querySelector("#actions [aria-pressed=true]").click()`);
  await wait("__test.story()?.count===3");
  assert.equal(await ev("__test.audio().loaded"),false);
  await ev("document.getElementById('story').click()");
  assert.equal(await ev("__test.story().index"),1);
  await block([]);
  console.log("PASS dialogue opens and advances without the optional audio pack");
  await send("Page.addScriptToEvaluateOnNewDocument",{source:`
    Storage.prototype.setItem=()=>{throw new DOMException("storage full","QuotaExceededError")};
    history.replaceState=()=>{throw Error("history unavailable")};`});
  await go("?campaign=gwen&mode=explore");
  await ev("__test.freeze(true); __test.setKey('ArrowRight',true); __test.setKey('ArrowRight',false); __test.setKey('ArrowRight',true);__test.advance(580);document.querySelector('#actions button').click()");
  await wait("__test.route().step===2 && !__test.route().switching");
  await map();
  assert.match(await ev("document.getElementById('progress').textContent"),/未允许保存/);
  assert(await ev("document.getElementById('saveWarning').getClientRects().length>0 && document.body.innerText.includes('未允许保存')"));
  await ev("window.confirm=()=>{window.warned=true;return false};document.querySelector('#overlay .row a').click()");
  assert(await ev("window.warned && __test.route().step===2"));
  assert.deepEqual(b.errors,[]);
  console.log("PASS session playable with history and storage disabled");
} finally {await b.close();}
