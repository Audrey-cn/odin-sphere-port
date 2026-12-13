#!/usr/bin/env node
// v1.0 milestone: one uninterrupted --all-books run plus audit on sv1-win.
import {spawn} from "node:child_process";
import {createWriteStream, mkdirSync} from "node:fs";
import {ensureTunnel, launch, stop, closeTunnel} from "./remote_sv1_browser.mjs";

const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
const port = Number(process.env.ODIN_FINAL_PORT || 9305);
const profile = "odin-edge-final5-" + stamp;
const outDir = process.env.ODIN_FINAL_OUT || `artifacts/evidence/${stamp}-final5`;
mkdirSync(outDir, {recursive: true});
mkdirSync("artifacts/logs", {recursive: true});
const logPath = `artifacts/logs/${stamp}-final5.log`;
const out = createWriteStream(logPath);

ensureTunnel([port]);
const browser = await launch(port, profile, {url: "about:blank"});
console.log("final5 browser", profile, "port", port, browser.info.Browser);
const env = {...process.env, ODIN_CDP: `http://127.0.0.1:${port}`, ODIN_OUTPUT: outDir,
  ODIN_KEEP_CACHE: "1", ODIN_BOOT_TIMEOUT: "40000", ODIN_BOOT_TRIES: "1"};
function run(argv, label) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, argv, {cwd: process.cwd(), env, stdio: ["ignore", "pipe", "pipe"]});
    let text = "";
    child.stdout.on("data", d => { text += d; out.write(d); });
    child.stderr.on("data", d => { text += d; out.write(d); });
    child.on("exit", code => { console.log(label, "exit", code); resolve({code, text}); });
    child.on("error", err => resolve({code: null, text: String(err)}));
  });
}
let failed = 1;
try {
  const walk = await run(["tools/walk_reading.mjs", "--all-books"], "walk");
  if (walk.code !== 0) throw Error("walk failed");
  // --all-books writes a further odin-reading-* directory inside ODIN_OUTPUT.
  const {readdirSync} = await import("node:fs");
  const runDir = readdirSync(outDir, {withFileTypes: true})
    .filter(d => d.isDirectory() && d.name.startsWith("odin-reading-"))
    .map(d => outDir + "/" + d.name)[0] || outDir;
  const audit = await run(["tools/audit_reading.mjs", runDir], "audit");
  if (audit.code !== 0) throw Error("audit failed");
  failed = 0;
  console.log("FINAL5 PASS", outDir, logPath);
} catch (error) {
  console.error("FINAL5 FAIL", error.message, logPath);
} finally {
  out.end();
  await stop(browser);
  closeTunnel();
}
process.exit(failed);
