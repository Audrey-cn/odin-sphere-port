#!/usr/bin/env node
// Run a curated acceptance suite against one remote sv1-win hardware browser.
// Each script gets its own isolated browser context; scripts run sequentially
// so the remote frontmost tab stays active (needed by theatre playback).
import {spawn} from "node:child_process";
import {createWriteStream, mkdirSync} from "node:fs";
import {join} from "node:path";
import {ensureTunnel, launch, stop, closeTunnel, BASE_PORT} from "./remote_sv1_browser.mjs";

const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
const profile = "odin-edge-suite-" + stamp;
const port = Number(process.env.ODIN_REMOTE_PORT || BASE_PORT);
const timeout = Number(process.env.ODIN_SUITE_TIMEOUT || 20) * 60000;
const only = process.argv.slice(2).filter(a => !a.startsWith("-"));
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
mkdirSync("artifacts/logs", {recursive: true});
ensureTunnel();
const browser = await launch(port, profile, {url: "about:blank"});
console.log("suite browser", profile, "port", port, browser.info.Browser);
const results = [];
try {
  for (const [script, argv] of suite) {
    if (only.length && !only.includes(script)) continue;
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
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGTERM"); }, timeout);
    const code = await new Promise(resolve => {
      child.on("exit", resolve);
      child.on("error", () => resolve(null));
    });
    clearTimeout(timer); out.end();
    const pass = code === 0 && /\bPASS\b/.test(text);
    results.push({script, argv, pass, code, timedOut, logPath});
    console.log(pass ? "PASS" : timedOut ? "TIMEOUT" : "FAIL", script, argv.join(" "), "log", logPath);
    if (!pass) console.log(text.split("\n").slice(-10).join("\n"));
  }
} finally {
  await stop(browser);
  closeTunnel();
}
const failed = results.filter(r => !r.pass).length;
console.log(failed ? `SUITE FAIL ${failed}/${results.length}` : `SUITE PASS ${results.length}/${results.length}`);
process.exit(failed ? 1 : 0);
