#!/usr/bin/env node
// Verify two concurrent test contexts without opening the actual game or
// touching any save slot. Use only synthetic keys and this run's targets.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";
import {openGame} from "./playtest_browser.mjs";

const origin = (process.env.ODIN_ORIGIN || "http://127.0.0.1:8765").replace(/\/+$/, "");
const cdp = (process.env.ODIN_CDP || "http://127.0.0.1:9222").replace(/\/+$/, "");
const token = randomUUID();
const url = origin+"/src/game.css?isolation="+token;
const key = JSON.stringify("test."+token);
const read = "localStorage.getItem("+key+")";
const testTabs = async () => {
  const r = await fetch(cdp+"/json/list",{signal:AbortSignal.timeout(10000)});
  assert.ok(r.ok);
  return (await r.json()).filter(t=>t.url===url).length;
};
async function assertCount(count) {
  for (let i=0; i<40; i++) {
    if (await testTabs() === count) return;
    await delay(50);
  }
  assert.equal(await testTabs(),count,"test target cleanup");
}
async function load(b) {
  const previous = await b.loader();
  const result = await b.send("Page.navigate",{url});
  assert.ok(!result.errorText,result.errorText);
  await b.wait("location.href==="+JSON.stringify(url)+" && document.readyState==='complete'");
  assert.notEqual(await b.loader(),previous,"full reload must change loader ID");
}

const a = await openGame();
try {
  await load(a);
  await a.ev("localStorage.setItem("+key+",'A')");
  await load(a);
  assert.equal(await a.ev(read),"A","reload lost own storage");
  const b = await openGame();
  try {
    await load(b);
    await assertCount(2);
    assert.equal(await b.ev(read),null,"new test inherited another context's key");
    await b.ev("localStorage.setItem("+key+",'B')");
    assert.equal(await b.ev(read),"B");
    assert.equal(await a.ev(read),"A","cross-context write");
  } finally { await b.close(); }
  await assertCount(1);
  assert.equal(await a.ev(read),"A","closing the other context affected the first");
} finally { await a.close(); }
await assertCount(0);
console.log("PASS isolated same-origin storage, reload detection and target cleanup");
