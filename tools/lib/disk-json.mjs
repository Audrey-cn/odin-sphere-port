// Offline tools read data/web JSON from disk. v1.5 stores large JSON as
// deterministic .json.gz (gzip_static), so every reader must accept both.
import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {gunzipSync} from "node:zlib";

export function readJsonDisk(path) {
  const file = path instanceof URL ? fileURLToPath(path) : String(path);
  let bytes;
  try {
    bytes = readFileSync(file);
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    bytes = readFileSync(file + ".gz");
  }
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzipSync(bytes);
  return JSON.parse(bytes);
}

export function readDisk(path) {
  const file = path instanceof URL ? fileURLToPath(path) : String(path);
  try { return readFileSync(file); } catch (e) {
    if (e.code !== "ENOENT") throw e;
    const gz = readFileSync(file + ".gz");
    return gz[0] === 0x1f && gz[1] === 0x8b ? gunzipSync(gz) : gz;
  }
}
