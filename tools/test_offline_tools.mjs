// node --test tools/test_offline_tools.mjs (no browser, SSH, or game assets).
import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {spawnSync} from "node:child_process";
import {copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";
import {brotliCompressSync, gzipSync} from "node:zlib";
import {readDisk, readJsonDisk} from "./lib/disk-json.mjs";

const raw = Buffer.from('{"ok":true}');
const br = brotliCompressSync(raw);
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const tool = name => fileURLToPath(new URL(name, import.meta.url));

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "odin-tools-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

function invoke(cwd, args, env = {}) {
  const result = spawnSync(process.execPath, args, {
    cwd, env: {...process.env, ...env}, encoding: "utf8", timeout: 7000,
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  return {code: result.status, text: result.stdout + result.stderr};
}

test("disk reader accepts file URLs with spaces and encoded Unicode", t => {
  const file = join(scratch(t), "test 星.json");
  const url = pathToFileURL(file);
  for (const [suffix, bytes] of [[".gz", gzipSync(raw)], [".br", br], ["", raw]]) {
    writeFileSync(file + suffix, bytes);
    assert.deepEqual(readDisk(url), raw);
    assert.deepEqual(readJsonDisk(url), {ok: true});
  }
});

function shrinkFixture(t) {
  const cwd = scratch(t);
  const root = join(cwd, "assets");
  mkdirSync(root);
  const check = report => {
    if (report) writeFileSync(join(cwd, "report.json"), JSON.stringify(report));
    return invoke(cwd, [tool("accept_shrink.mjs"), "--root", root, "--report", "report.json"]);
  };
  return {root, check};
}

const row = {
  rel: "small.json", action: "raw->br", before: raw.length, after: br.length,
  sha256_raw: sha(raw), sha256_br: sha(br),
};

test("shrink verifier maps raw/gz sources and supports legacy dedupe entries", t => {
  const {root, check} = shrinkFixture(t);
  for (const name of ["small", "other", "dedup"]) writeFileSync(join(root, name + ".json.br"), br);
  const files = [row, {...row, rel: "other.json.gz", action: "gz->br", raw: raw.length},
    {rel: "dedup.json.gz", action: "dedupe-gz", raw: raw.length, after: br.length}];
  const result = check({files});
  assert.equal(result.code, 0, result.text);
  writeFileSync(join(root, row.rel), raw);
  assert.equal(check({files}).code, 1);
});

test("reject missing/empty manifests, failed and dry runs, hash mismatch and missing targets", t => {
  const {root, check} = shrinkFixture(t);
  assert.equal(check().code, 1);
  assert.equal(check({files: []}).code, 1);
  assert.equal(check({files: [row]}).code, 1);
  writeFileSync(join(root, "small.json.br"), br);
  for (const report of [{files: []}, {files: [row], dry_run: true}, {files: [row], errors: [{}]},
    {files: [{...row, sha256_raw: sha(br)}]}, {files: [{...row, sha256_br: sha(raw)}]},
    {files: [{...row, sha256_raw: undefined}]}, {files: [row, row]}]) {
    assert.equal(check(report).code, 1, JSON.stringify(report));
  }
});

function fakeSuite(t) {
  const cwd = scratch(t);
  mkdirSync(join(cwd, "tools"));
  copyFileSync(tool("accept_remote_suite.mjs"), join(cwd, "tools/accept_remote_suite.mjs"));
  writeFileSync(join(cwd, "tools/remote_sv1_browser.mjs"), `
    import {writeFileSync} from "node:fs";
    export const BASE_PORT = 1;
    export function ensureTunnel() { writeFileSync("started", "fake"); }
    export function launch() { return {info:{Browser:"offline"}}; }
    export function stop() {}
    export function closeTunnel() {}
  `);
  return cwd;
}

test("empty selection is rejected before connecting, never PASS 0/0", t => {
  const cwd = fakeSuite(t);
  const result = invoke(cwd, ["tools/accept_remote_suite.mjs", "unknown.mjs"]);
  assert.equal(result.code, 1, result.text);
  assert.doesNotMatch(result.text, /PASS 0\/0/);
  assert.equal(existsSync(join(cwd, "started")), false);
});

test("a timeout overrides PASS and even a cooperative child exit code of zero", t => {
  const cwd = fakeSuite(t);
  const args = ["tools/accept_remote_suite.mjs", "accept_menu.mjs"];
  const child = join(cwd, "tools/accept_menu.mjs");
  writeFileSync(child, 'console.log("PASS");');
  const ok = invoke(cwd, args, {ODIN_SUITE_TIMEOUT: "0.05"});
  assert.equal(ok.code, 0, ok.text);
  assert.match(ok.text, /SUITE PASS 1\/1/);
  writeFileSync(child, `
    process.on("SIGTERM", () => process.exit(0));
    console.log("PASS");
    setInterval(() => {}, 1000);
  `);
  const result = invoke(cwd, args, {ODIN_SUITE_TIMEOUT: "0.01"});
  assert.equal(result.code, 1, result.text);
  assert.match(result.text, /TIMEOUT/);
  assert.match(result.text, /SUITE FAIL 1\/1/);
});
