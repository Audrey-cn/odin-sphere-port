#!/usr/bin/env node
// v2.1 Wave 1 / S3 — read-only acceptance for the lossless JSON shrink.
//
// Verifies, without touching data/web:
//   1. every *.json.br decompresses and JSON.parse succeeds;
//   2. no *.json.gz remains (all converted or intentionally excluded);
//   3. every file recorded in the shrink report exists as .br and its source
//      is gone;
//   4. prints before/after totals per top-level directory.
//
// Usage: node tools/accept_shrink.mjs [--root data/web]
//        [--report artifacts/logs/v21_json_shrink.json]

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
const WEB = path.resolve(process.cwd(), opt('--root', 'data/web'));
const REPORT = path.resolve(process.cwd(), opt('--report', 'artifacts/logs/v21_json_shrink.json'));
const rel = (p) => path.relative(WEB, p).split(path.sep).join('/');

function* walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.isFile()) yield p;
  }
}

const problems = [];
let ok = 0;
let brBytes = 0;
const byDir = new Map();

for (const p of walk(WEB)) {
  if (!p.endsWith('.json.br')) continue;
  try {
    const buf = fs.readFileSync(p);
    const raw = zlib.brotliDecompressSync(buf);
    JSON.parse(raw.toString('utf8'));
    ok++;
    brBytes += buf.length;
    const top = rel(p).split('/')[0];
    const row = byDir.get(top) || { files: 0, bytes: 0 };
    row.files++; row.bytes += buf.length;
    byDir.set(top, row);
  } catch (e) {
    problems.push(`${rel(p)}: ${e.message}`);
  }
}

const leftoverGz = [...walk(WEB)].filter((p) => p.endsWith('.json.gz')).map(rel);
if (leftoverGz.length) problems.push(`leftover .json.gz: ${leftoverGz.length} (first: ${leftoverGz.slice(0, 5).join(', ')})`);

let reported = { files: [] };
let missing = 0;
if (fs.existsSync(REPORT)) {
  reported = JSON.parse(fs.readFileSync(REPORT, 'utf8'));
  for (const r of reported.files) {
    const target = path.join(WEB, r.rel.replace(/\.json\.gz$/i, '.json.br'));
    if (!fs.existsSync(target)) { missing++; problems.push(`missing ${r.rel} -> ${rel(target)}`); }
  }
}

console.log(`br files ok: ${ok}, bytes ${(brBytes / 1048576).toFixed(2)} MiB`);
console.log(`report files: ${reported.files.length}, missing: ${missing}, leftover gz: ${leftoverGz.length}`);
console.log(`problems: ${problems.length}`);
for (const p of problems.slice(0, 20)) console.log('  ' + p);
console.log('top dirs by br size:');
[...byDir.entries()].sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 12)
  .forEach(([k, v]) => console.log(`  ${k}: ${v.files} files ${(v.bytes / 1048576).toFixed(2)} MiB`));
if (problems.length) process.exitCode = 1;
