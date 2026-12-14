#!/usr/bin/env node
// v2.1 Wave 1 / S3 — read-only acceptance for the lossless JSON shrink.
//
// Verifies, without touching data/web:
//   1. every *.json.br decompresses and JSON.parse succeeds;
//   2. no *.json.gz remains (all converted or intentionally excluded);
//   3. every file recorded in the shrink report exists as .br and its source
//      is gone; verify raw + Brotli SHA-256 against the conversion report;
//   4. print verified Brotli totals per top-level directory.
//
// Usage: node tools/accept_shrink.mjs [--root data/web]
//        [--report artifacts/logs/v21_json_shrink.json]

import fs from 'node:fs';
import {createHash} from 'node:crypto';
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
const verified = new Map();
const sources = new Set();
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

for (const p of walk(WEB)) {
  if (!p.endsWith('.json.br')) {
    if (p.endsWith('.json') || p.endsWith('.json.gz')) sources.add(rel(p));
    continue;
  }
  try {
    const buf = fs.readFileSync(p);
    const raw = zlib.brotliDecompressSync(buf);
    JSON.parse(raw.toString('utf8'));
    verified.set(rel(p), {
      raw: raw.length, after: buf.length, sha256_raw: sha(raw), sha256_br: sha(buf),
    });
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

const leftoverGz = [...sources].filter(p => p.endsWith('.json.gz'));
if (leftoverGz.length) problems.push(`leftover .json.gz: ${leftoverGz.length} (first: ${leftoverGz.slice(0, 5).join(', ')})`);

let rows = [];
let missing = 0;
try {
  const report = JSON.parse(fs.readFileSync(REPORT, 'utf8'));
  if (!Array.isArray(report.files) || !report.files.length) throw new Error('empty shrink manifest');
  if (report.dry_run || report.errors?.length) throw new Error('dry run or generation errors');
  rows = report.files;
} catch (e) {
  problems.push(`report: ${e.message}`);
}
if (!ok) problems.push('no valid .json.br files');

// Look up only files from the walk, never open paths provided by the report.
const seen = new Set();
for (const r of rows) {
  const raw = r?.action === 'raw->br';
  const dedupe = r?.action === 'dedupe-gz';
  if (typeof r?.rel !== 'string' || !(raw || dedupe || r.action === 'gz->br') ||
      !r.rel.endsWith(raw ? '.json' : '.json.gz')) {
    problems.push('invalid conversion row');
    continue;
  }
  const target = raw ? r.rel + '.br' : r.rel.slice(0, -3) + '.br';
  if (seen.has(target)) problems.push(`duplicate target: ${target}`);
  seen.add(target);
  if (sources.has(r.rel)) problems.push(`source still exists: ${r.rel}`);
  const file = verified.get(target);
  if (!file) {
    missing++;
    problems.push(`missing or invalid ${target}`);
    continue;
  }
  // shrink_json emits lengths but no digests for legacy dedupe-gz entries.
  if (file.after !== r.after || file.raw !== (raw ? r.before : r.raw))
    problems.push(`size mismatch: ${target}`);
  if (dedupe && !('sha256_raw' in r || 'sha256_br' in r)) {
    console.warn(`legacy dedupe (lengths only, no source hashes): ${target}`);
    continue;
  }
  for (const key of ['sha256_raw', 'sha256_br']) {
    if (file[key] !== r[key]) problems.push(`${key} mismatch: ${target}`);
  }
}

console.log(`br files ok: ${ok}, bytes ${(brBytes / 1048576).toFixed(2)} MiB`);
console.log(`report files: ${rows.length}, missing: ${missing}, leftover gz: ${leftoverGz.length}`);
console.log(`problems: ${problems.length}`);
for (const p of problems.slice(0, 20)) console.log('  ' + p);
console.log('top dirs by br size:');
[...byDir.entries()].sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 12)
  .forEach(([k, v]) => console.log(`  ${k}: ${v.files} files ${(v.bytes / 1048576).toFixed(2)} MiB`));
if (problems.length) process.exitCode = 1;
