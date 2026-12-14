#!/usr/bin/env node
// v2.1 Wave 1 / S3 — lossless JSON precompression for data/web.
//
// Runtime fetches X.json; tools/play.py serves X.json.br (Content-Encoding: br)
// or X.json.gz when the raw file is absent. This tool therefore rewrites
// every `*.json.gz` (and large raw `*.json` that no Python tool reads from
// disk) into `*.json.br`, and deletes the original ONLY after a byte-exact
// roundtrip check.
//
// Guarantees:
//   - gunzip -> JSON.parse -> brotli q11/lgwin24 (SIZE_HINT, TEXT mode)
//   - brotliDecompressSync output is compared byte-for-byte with gunzip bytes
//   - the written .br is re-read and decompressed again before the source is deleted
//   - nothing is deleted when any check fails
//   - idempotent: an existing verified .br is kept; a stale .gz next to it is
//     only removed after the same byte-exact comparison
//
// Raw `.json` files that Python tools read directly are excluded automatically
// (their file name appears in tools/*.py sources), plus the explicit list below.
//
// Usage:
//   node tools/shrink_json.mjs [--root data/web] [--out artifacts/logs/v21_json_shrink.json]
//                              [--min-raw 65536] [--dry]
// Also see tools/compress_web_assets.py --brotli-json, the generator-side entry.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

const ROOT = process.cwd();
const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : def;
};
const WEB = path.resolve(ROOT, opt('--root', 'data/web'));
const OUT = path.resolve(ROOT, opt('--out', 'artifacts/logs/v21_json_shrink.json'));
const MIN_RAW = Number(opt('--min-raw', 64 * 1024));
const DRY = argv.includes('--dry');

// Python tools read these from disk; the runtime may also fetch them.
const TOOL_RAW_JSON = new Set([
  'audio/audio_manifest.json',
  'audio/decoded/audio_manifest.json',
  'scenes/stage_motion.json',
  'scenes/stage_affine.json',
  'scenes/route_graph.json',
  'story-flow.json',
]);

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const rel = (p) => path.relative(WEB, p).split(path.sep).join('/');

function* walk(dir) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) yield* walk(p);
    else if (ent.isFile()) yield p;
  }
}

// Files named in tools/*.py (constructed from segments such as
// web/"scenes/stage_manifest.json") are considered tool-read.
function toolReadBasenames() {
  const toolsDir = path.join(ROOT, 'tools');
  const names = new Set();
  const sources = [];
  for (const ent of fs.readdirSync(toolsDir)) {
    if (!ent.endsWith('.py')) continue;
    sources.push(fs.readFileSync(path.join(toolsDir, ent), 'utf8'));
  }
  const all = sources.join('\n');
  for (const m of all.matchAll(/([A-Za-z0-9_.-]+\.json)/g)) names.add(m[1]);
  return { names, all };
}

const brotliParams = (sizeHint) => ({
  params: {
    [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
    [zlib.constants.BROTLI_PARAM_LGWIN]: 24,
    [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
    [zlib.constants.BROTLI_PARAM_SIZE_HINT]: sizeHint,
  },
});

function compress(raw) {
  return zlib.brotliCompressSync(raw, brotliParams(raw.length));
}

function verifyAndWrite(target, raw, source) {
  // 1) compress, 2) decode and byte-compare, 3) write, 4) re-read and compare.
  let parsed;
  try {
    parsed = JSON.parse(raw.toString('utf8'));
  } catch (e) {
    throw new Error(`JSON.parse failed: ${e.message}`);
  }
  void parsed;
  const br = compress(raw);
  const back = zlib.brotliDecompressSync(br);
  if (Buffer.compare(back, raw) !== 0) throw new Error('brotli roundtrip mismatch');
  if (!DRY) {
    const tmp = target + '.tmp';
    fs.writeFileSync(tmp, br);
    const reread = zlib.brotliDecompressSync(fs.readFileSync(tmp));
    if (Buffer.compare(reread, raw) !== 0) {
      fs.unlinkSync(tmp);
      throw new Error('written .br verification mismatch');
    }
    fs.renameSync(tmp, target);
  }
  return br;
}

function main() {
  const rows = [];
  let beforeTotal = 0;
  let afterTotal = 0;
  let deleted = 0;
  let skipped = 0;
  const errors = [];

  // ---- Phase 1: *.json.gz -> *.json.br (lossless; content verified) ----
  for (const p of walk(WEB)) {
    if (!p.endsWith('.json.gz')) continue;
    const target = p.slice(0, -3) + '.br'; // X.json.gz -> X.json.br
    const relPath = rel(p);
    try {
      const gzSize = fs.statSync(p).size;
      const raw = zlib.gunzipSync(fs.readFileSync(p));
      if (fs.existsSync(target)) {
        const existing = zlib.brotliDecompressSync(fs.readFileSync(target));
        if (Buffer.compare(existing, raw) !== 0) throw new Error('existing .br mismatch');
        if (!DRY) fs.unlinkSync(p);
        skipped++;
        rows.push({ rel: relPath, action: 'dedupe-gz', before: gzSize, after: fs.statSync(target).size, raw: raw.length });
        continue;
      }
      const br = verifyAndWrite(target, raw, p);
      if (!DRY) fs.unlinkSync(p);
      deleted++;
      beforeTotal += gzSize;
      afterTotal += br.length;
      rows.push({
        rel: relPath, action: 'gz->br',
        before: gzSize, after: br.length, raw: raw.length,
        ratio: +(br.length / gzSize).toFixed(4),
        sha256_raw: sha256(raw), sha256_br: sha256(br),
      });
    } catch (e) {
      errors.push({ rel: relPath, error: e.message });
    }
  }

  // ---- Phase 2: large raw *.json not read by Python tools -> *.json.br ----
  const { names: toolNames, all: toolText } = toolReadBasenames();
  for (const p of walk(WEB)) {
    if (!p.endsWith('.json')) continue;
    const relPath = rel(p);
    if (TOOL_RAW_JSON.has(relPath)) continue;
    if (toolNames.has(path.basename(p))) continue; // conservative: tool reads this name
    if (toolText.includes(relPath)) continue;
    let st;
    try { st = fs.statSync(p); } catch { continue; }
    if (st.size < MIN_RAW) continue;
    const target = p + '.br';
    if (fs.existsSync(target)) continue; // phase 1 or earlier run owns it
    try {
      const raw = fs.readFileSync(p);
      const br = verifyAndWrite(target, raw, p);
      const before = st.size;
      if (!DRY) fs.unlinkSync(p);
      deleted++;
      beforeTotal += before;
      afterTotal += br.length;
      rows.push({
        rel: relPath, action: 'raw->br',
        before, after: br.length,
        ratio: +(br.length / before).toFixed(4),
        sha256_raw: sha256(raw), sha256_br: sha256(br),
      });
    } catch (e) {
      errors.push({ rel: relPath, error: e.message });
    }
  }

  const report = {
    generated_at: new Date().toISOString(),
    root: WEB,
    dry_run: DRY,
    phase1_gz_files: rows.filter((r) => r.action === 'gz->br').length,
    phase2_raw_files: rows.filter((r) => r.action === 'raw->br').length,
    deduped_gz: skipped,
    deleted_sources: deleted,
    bytes_before: beforeTotal,
    bytes_after: afterTotal,
    saved_bytes: beforeTotal - afterTotal,
    saved_mib: +((beforeTotal - afterTotal) / 1048576).toFixed(2),
    errors,
    files: rows,
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(report, null, 1));
  console.log(`phase1 gz->br: ${report.phase1_gz_files}  phase2 raw->br: ${report.phase2_raw_files}  dedupe: ${skipped}`);
  console.log(`before ${(beforeTotal / 1048576).toFixed(2)} MiB -> after ${(afterTotal / 1048576).toFixed(2)} MiB (saved ${report.saved_mib} MiB)`);
  console.log(`errors: ${errors.length}${errors.length ? ' (see report)' : ''}`);
  console.log(`report: ${OUT}`);
  if (errors.length) process.exitCode = 1;
}

main();
