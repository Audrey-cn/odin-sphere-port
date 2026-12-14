#!/usr/bin/env node
// Run a curated acceptance suite against one remote sv1-win hardware browser.
// Each script gets its own isolated browser context; scripts run sequentially
// so the remote frontmost tab stays active (needed by theatre playback).
import {spawn} from "node:child_process";
import {createWriteStream, mkdirSync} from "node:fs";
import {join} from "node:path";

const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
const profile = "odin-edge-suite-" + stamp;
const timeout = Number(process.env.ODIN_SUITE_TIMEOUT || 20) * 60000;
const only = process.argv.slice(2);
const suite = [
  ["accept_mobile.mjs", ["--steps=20"]],
  ["accept_playable.mjs", []],
  ["accept_item_effects.mjs", []],
  ["accept_item_motion.mjs", ["gwen"]],
  ["accept_potions.mjs", []],
  ["accept_loot.mjs", []],
  ["accept_mix.mjs", []],
  ["accept_cooking.mjs", []],
  ["accept_saves.mjs", []],
  ["accept_menu.mjs", []],
  ["accept_guard.mjs", []],
  ["accept_combo.mjs", []],
  ["accept_garden.mjs", []],
  ["accept_field_battle.mjs", ["--seed=artifacts/evidence/20261213-final4-odin-reading-fVRxjr/complete.json"]],
];
const selected = suite.filter(([script]) => !only.length || only.includes(script));
const unknown = only.filter(name => !suite.some(([script]) => name === script));
if (!selected.length || unknown.length) {
  console.error("SUITE FAIL invalid or empty selection:", unknown.join(", "));
  process.exit(1);
}
if (!Number.isFinite(timeout) || timeout < 1 || timeout > 2147483647) {
  console.error("SUITE FAIL invalid ODIN_SUITE_TIMEOUT (minutes)");
  process.exit(1);
}

const {ensureTunnel, launch, stop, closeTunnel, BASE_PORT} = await import("./remote_sv1_browser.mjs");
const port = Number(process.env.ODIN_REMOTE_PORT || BASE_PORT);
mkdirSync("artifacts/logs", {recursive: true});
const results = [];
let browser;
try {
  ensureTunnel();
  browser = await launch(port, profile, {url: "about:blank"});
  console.log("suite browser", profile, "port", port, browser.info.Browser);
  for (const [script, argv] of selected) {
    const logPath = join("artifacts/logs", `suite-${stamp}-${script.replace(/\.mjs$/, "")}.log`);
    const out = createWriteStream(logPath);
    const env = {...process.env, ODIN_CDP: `http://127.0.0.1:${port}`, ODIN_KEEP_CACHE: "1",
      ODIN_BOOT_TIMEOUT: process.env.ODIN_BOOT_TIMEOUT || "35000", ODIN_BOOT_TRIES: "1",
      ODIN_OUTPUT: process.env.ODIN_SUITE_OUTPUT || "artifacts/screenshots/day1"};
    const child = spawn(process.execPath, ["tools/" + script, ...argv], {cwd: process.cwd(), env,
      stdio: ["ignore", "pipe", "pipe"]});
    let text = "", timedOut = false;
    child.stdout.on("data", d => { text += d; out.write(d); });
    child.stderr.on("data", d => { text += d; out.write(d); });
    let forceStop, failed = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      forceStop = setTimeout(() => child.kill("SIGKILL"), 2000);
    }, timeout);
    const code = await new Promise(resolve => {
      child.on("error", e => { failed = true; out.write(e.message + "\n"); });
      child.once("close", resolve);  // after stdout and stderr have drained
    });
    clearTimeout(timer);
    clearTimeout(forceStop);
    out.end();
    const pass = !timedOut && !failed && code === 0 && /\bPASS\b/.test(text);
    results.push({script, argv, pass, code, timedOut, logPath});
    console.log(pass ? "PASS" : timedOut ? "TIMEOUT" : "FAIL", script, argv.join(" "), "log", logPath);
    if (!pass) console.log(text.split("\n").slice(-10).join("\n"));
  }
} finally {
  try { if (browser) await stop(browser); }
  finally { closeTunnel(); }
}
const failed = results.filter(r => !r.pass).length;
console.log(failed ? `SUITE FAIL ${failed}/${results.length}` : `SUITE PASS ${results.length}/${results.length}`);
process.exitCode = failed ? 1 : 0;
