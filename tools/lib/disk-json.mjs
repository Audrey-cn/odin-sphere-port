// Offline tools read data/web JSON from disk. v1.5 stores large JSON as
// deterministic .json.gz (gzip_static); v2.1 adds deterministic .json.br
// (brotli_static). Every reader accepts raw, .br and .gz, in that order.
import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {brotliDecompressSync, gunzipSync} from "node:zlib";

function decode(bytes, suffix) {
  if (suffix === ".br") return brotliDecompressSync(bytes);
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) return gunzipSync(bytes);
  return bytes;
}

function readWithFallback(file) {
  for (const suffix of ["", ".br", ".gz"]) {
    try { return {bytes: readFileSync(file + suffix), suffix}; }
    catch (e) { if (e.code !== "ENOENT") throw e; }
  }
  // Keep the original ENOENT shape for callers that report missing files.
  return {bytes: readFileSync(file), suffix: ""};
}

export function readJsonDisk(path) {
  const file = path instanceof URL ? fileURLToPath(path) : String(path);
  const {bytes, suffix} = readWithFallback(file);
  return JSON.parse(decode(bytes, suffix));
}

export function readDisk(path) {
  const file = path instanceof URL ? fileURLToPath(file) : String(path);
  const {bytes, suffix} = readWithFallback(file);
  return decode(bytes, suffix);
}
