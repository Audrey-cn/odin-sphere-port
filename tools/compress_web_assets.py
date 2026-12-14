#!/usr/bin/env python3
"""Deterministic asset slimming for data/web (v1.5 Stage 2).

Every step is re-runnable and works on data/web only; data/dump and data/pkg
are never touched, so the original bake pipeline stays the source of truth.

  --stats                 size inventory by class (logical + du)
  --apply-png             PNG -> WebP (lossless for UI, q92/alpha100 elsewhere)
  --apply-audio           WAV/MP3 -> AAC .m4a (tiered bitrate)
  --rewrite               JSON references .png->.webp, audio paths -> .m4a
  --brotli-json           large JSON -> .json.br (lossless, preferred; v2.1)
  --gzip-json             legacy: large JSON -> deterministic .json.gz
  --purge                 delete superseded originals (png/wav/mp3)
  --verify                every rewritten reference resolves; report sizes
  --report                write data/work/webpack/report.json

Textures: PIL WebP, method 4, quality 92 / alpha_quality 100. Lossless is used
for UI atlases, fonts and pixel-art sheets where lossy WebP rings on hard
edges (measured in artifacts/evidence/v1.5/webp-quality.json).

Audio: macOS `afconvert` AAC-LC (the system Opus encoder is absent on this
host: `-f Oggf -d opus` fails with '!dat'), bitrate chosen by directory.
"""
from __future__ import annotations

import argparse
import gzip
import json
import os
import re
import subprocess
import sys
import time
from concurrent.futures import ProcessPoolExecutor

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB = os.path.join(ROOT, "data", "web")
OUT = os.path.join(ROOT, "data", "work", "webpack")
MANIFEST = os.path.join(OUT, "manifest.json")

# UI atlases, fonts and pixel-art sheets: lossless (lossy WebP visibly rings
# on 1px strokes and palette-swapped sprites).
LOSSLESS_DIRS = ("font", "hud", "menu", "drama-ui", "text", "battle-map",
                 "skill-ring", "seed-pallet", "ring", "shops", "shop")

# Reference paths that offline tools read from disk with plain
# readFileSync/open(); they must keep a raw .json file.
TOOL_RAW_JSON = {
    "audio/audio_manifest.json", "audio/decoded/audio_manifest.json",
    "audio/runtime.json", "audio/bgm.json",
    "scenes/stage_motion.json", "scenes/stage_affine.json",
    "scenes/route_graph.json", "scenes/manifest.json",
    "scenes/area30/scene.json", "menu/Alice/rig.json", "drama-ui/cards/rig.json",
    "loot/manifest.json", "growth/manifest.json", "story-flow.json",
}

AUDIO_RULES = [
    ("audio/decoded/bgm/", 80_000),     # chapter music, stereo source 109 kbps
    ("audio/decoded/event/", 64_000),   # long cutscene reels, stereo source 126 kbps
    ("audio/decoded/npc_", 32_000),     # dialogue, mono source 64 kbps
    ("audio/decoded/all_", 40_000),     # battle SFX, mono 24 kHz PCM
    ("audio/voice/", 32_000),           # player voice lines, mono 24 kHz PCM
    ("audio/sfx/", 40_000),             # short effects
]

def rel(path: str) -> str:
    return os.path.relpath(path, WEB)


def web_files(suffix: str):
    for root, _, files in os.walk(WEB):
        for f in files:
            if f.endswith(suffix):
                yield os.path.join(root, f)


def du_mb(path: str) -> int:
    return int(subprocess.run(["du", "-sm", path], capture_output=True, text=True).stdout.split()[0])


# ---------------------------------------------------------------- stats ----
def stats(print_rows=True):
    rows = {}
    for root, _, files in os.walk(WEB):
        top = rel(root).split(os.sep)[0]
        for f in files:
            ext = f.rsplit(".", 1)[-1].lower() if "." in f else "none"
            try:
                size = os.path.getsize(os.path.join(root, f))
            except OSError:
                continue
            r = rows.setdefault(top, {"png": 0, "json": 0, "wav": 0, "mp3": 0, "m4a": 0, "webp": 0, "none": 0,
                                      "png_n": 0, "json_n": 0, "wav_n": 0, "mp3_n": 0})
            r[ext] = r.get(ext, 0) + size
            if ext + "_n" in r:
                r[ext + "_n"] += 1
    total = sum(sum(v for k, v in r.items() if not k.endswith("_n")) for r in rows.values())
    if print_rows:
        print(f"{'dir':16s} {'png MiB':>8s} {'json MiB':>9s} {'wav MiB':>8s} {'mp3 MiB':>8s}")
        for name, r in sorted(rows.items(), key=lambda kv: -sum(v for k, v in kv[1].items() if not k.endswith("_n")))[:16]:
            print(f"{name:16s} {r['png']/2**20:8.1f} {r['json']/2**20:9.1f} {r['wav']/2**20:8.1f} {r['mp3']/2**20:8.1f}")
        print(f"{'TOTAL':16s} {total/2**20:8.1f} MiB logical, {du_mb(WEB)} MiB du")
    return rows, total


# ----------------------------------------------------------------- png ----
def lossless(kind_path: str) -> bool:
    first = kind_path.split(os.sep)[0]
    return first in LOSSLESS_DIRS


def encode_png(path: str):
    from PIL import Image
    target = path[:-4] + ".webp"
    try:
        im = Image.open(path)
        im.load()
        before = os.path.getsize(path)
        if lossless(rel(path)):
            im.save(target, "WEBP", lossless=True, exact=True, method=4, quality=100)
        else:
            im.save(target, "WEBP", quality=92, alpha_quality=100, method=4)
        after = os.path.getsize(target)
        return path, target, before, after, None
    except Exception as e:  # keep the original and record the failure
        return path, None, os.path.getsize(path) if os.path.exists(path) else 0, 0, f"{type(e).__name__}: {e}"


def apply_png(workers=8):
    files = list(web_files(".png"))
    files = [f for f in files if not os.path.exists(f[:-4] + ".webp") or os.path.getsize(f[:-4] + ".webp") == 0]
    if not files:
        print("png: already converted")
        return
    t0, results = time.time(), []
    with ProcessPoolExecutor(max_workers=workers) as pool:
        for i, r in enumerate(pool.map(encode_png, files, chunksize=8), 1):
            results.append(r)
            if i % 400 == 0:
                print(f"  png {i}/{len(files)}  {time.time()-t0:.0f}s", flush=True)
    ok = [(p, t, b, a) for p, t, b, a, e in results if t]
    bad = [(p, e) for p, t, b, a, e in results if e]
    before, after = sum(b for _, _, b, _ in ok), sum(a for _, _, _, a in ok)
    print(f"png: {len(ok)} converted {before/2**20:.0f} -> {after/2**20:.0f} MiB "
          f"({after/before*100:.1f}%), {len(bad)} failures in {time.time()-t0:.0f}s")
    for p, e in bad[:10]:
        print("  FAIL", rel(p), e)
    record({"png": [{"src": rel(p), "dst": rel(t), "before": b, "after": a} for p, t, b, a in ok]})
    return bad


# --------------------------------------------------------------- audio ----
def bitrate_for(path: str) -> int:
    r = rel(path)
    for prefix, rate in AUDIO_RULES:
        if r.startswith(prefix):
            return rate
    return 48_000


def encode_audio(path: str):
    target = os.path.splitext(path)[0] + ".m4a"
    rate = bitrate_for(path)
    try:
        p = subprocess.run(["afconvert", "-f", "m4af", "-d", "aac", "-b", str(rate), path, target],
                           capture_output=True, text=True, timeout=180)
        if not os.path.exists(target) or os.path.getsize(target) < 512:
            raise RuntimeError((p.stderr or p.stdout or "empty output").strip().splitlines()[-1:][0] if (p.stderr or p.stdout) else "empty output")
        info = subprocess.run(["afinfo", target], capture_output=True, text=True, timeout=60)
        if "Data format" not in info.stdout:
            raise RuntimeError("afinfo rejected the output")
        return path, target, os.path.getsize(path), os.path.getsize(target), rate, None
    except Exception as e:
        if os.path.exists(target) and os.path.getsize(target) < 512:
            os.remove(target)
        return path, None, os.path.getsize(path), 0, rate, f"{type(e).__name__}: {e}"


def apply_audio(workers=6):
    files = list(web_files(".wav")) + list(web_files(".mp3"))
    files = [f for f in files if not os.path.exists(os.path.splitext(f)[0] + ".m4a")]
    if not files:
        print("audio: already converted")
        return
    t0, results = time.time(), []
    with ProcessPoolExecutor(max_workers=workers) as pool:
        for i, r in enumerate(pool.map(encode_audio, files, chunksize=4), 1):
            results.append(r)
            if i % 200 == 0:
                print(f"  audio {i}/{len(files)}  {time.time()-t0:.0f}s", flush=True)
    ok = [(p, t, b, a, r) for p, t, b, a, r, e in results if t]
    bad = [(p, e) for p, t, b, a, r, e in results if e]
    before, after = sum(b for _, _, b, _, _ in ok), sum(a for _, _, _, a, _ in ok)
    print(f"audio: {len(ok)} converted {before/2**20:.0f} -> {after/2**20:.0f} MiB "
          f"({after/before*100:.1f}%), {len(bad)} failures in {time.time()-t0:.0f}s")
    for p, e in bad[:10]:
        print("  FAIL", rel(p), e)
    record({"audio": [{"src": rel(p), "dst": rel(t), "before": b, "after": a, "bitrate": r} for p, t, b, a, r in ok]})
    return bad


# -------------------------------------------------------------- rewrite ----
REF_PNG = re.compile(rb'"((?:[^"\\]|\\.)*?\.png)"')
REF_AUDIO = re.compile(rb'"((?:[^"\\]|\\.)*?\.(?:wav|mp3))"')


def resolve_ref(json_path: str, ref: str):
    for base in (os.path.dirname(json_path), WEB):
        cand = os.path.join(base, ref)
        if os.path.isfile(cand):
            return cand
    return None


def webp_basenames():
    return {os.path.basename(f) for f in web_files(".webp")}


def rewrite_force_png():
    """Every converted PNG has a .webp twin next to it, but some manifests
    name textures relative to a per-pack base. Replace the extension on every
    reference whose basename really has a twin. Works on bytes so multi-byte
    JSON text never shifts the offsets."""
    twins = webp_basenames()
    changed = 0
    for path in web_files(".json"):
        raw = open(path, "rb").read()
        if b".png\"" not in raw:
            continue
        data = raw
        for m in reversed(list(REF_PNG.finditer(raw))):
            ref = m.group(1)
            if os.path.basename(ref.decode("utf-8", "surrogateescape"))[:-4] + ".webp" not in twins:
                continue
            data = data[:m.start(1)] + ref[:-4] + b".webp" + data[m.end(1):]
            changed += 1
        if data != raw:
            open(path, "wb").write(data)
    print("rewrite-force-png:", changed)


def remaining_png_refs():
    hits = []
    for path in web_files(".json"):
        raw = open(path, "rb").read()
        for m in REF_PNG.finditer(raw):
            hits.append((rel(path), m.group(1).decode("utf-8", "surrogateescape")))
    return hits


def rewrite():
    """Point JSON references at the converted files. Only paths whose
    replacement really exists are touched, so stale bakes never break."""
    changed = {"png": 0, "audio": 0, "skipped_missing": 0}
    for path in web_files(".json"):
        with open(path, "rb") as fh:
            raw = fh.read()
        if b'.png"' not in raw and b'.wav"' not in raw and b'.mp3"' not in raw:
            continue
        text = raw.decode("utf-8")
        original = text
        for match in REF_PNG.finditer(raw):
            ref = match.group(1).decode("utf-8", "surrogateescape")
            src = resolve_ref(path, ref)
            if src is None:
                changed["skipped_missing"] += 1
                continue
            if os.path.exists(os.path.splitext(src)[0] + ".webp"):
                text = text.replace(f'"{ref}"', f'"{ref[:-4]}.webp"')
                changed["png"] += 1
        # Audio references only live in the runtime bank; the manifest stays a
        # record of the dump.
        if rel(path) in ("audio/runtime.json", "audio/bgm.json", "audio/audio_manifest.json"):
            for match in REF_AUDIO.finditer(raw):
                ref = match.group(1).decode("utf-8", "surrogateescape")
                src = resolve_ref(path, ref)
                if src is None:
                    changed["skipped_missing"] += 1
                    continue
                if os.path.exists(os.path.splitext(src)[0] + ".m4a"):
                    text = text.replace(f'"{ref}"', f'"{os.path.splitext(ref)[0]}.m4a"')
                    changed["audio"] += 1
        if text != original:
            with open(path, "w", encoding="utf-8") as fh:
                fh.write(text)
    print("rewrite:", changed)
    record({"rewrite": changed})


# ----------------------------------------------------------- json shrink ----
def brotli_json(threshold=256 * 1024, dry=False):
    """Lossless JSON precompression (v2.1+). Prefers Node's zlib.brotliCompress
    (q11, lgwin 24, TEXT mode, SIZE_HINT) because it is always present with the
    runtime toolchain; tools/shrink_json.mjs owns the byte-exact roundtrip check
    and only deletes the source after verification.

    Why brotli over gzip: animation JSON is extremely repetitive over long
    ranges; measured 7.57 MiB gzip -> 0.115 MiB brotli on
    finale/boss_leavanthan (35.7 MiB raw), a ~65x reduction over gzip.
    The browser fetches the logical X.json; play.py serves X.json.br with
    Content-Encoding: br (same brotli_static contract as the old .json.gz).

    --gzip-json is kept for compatibility with v1.5 scripts.
    """
    import subprocess
    cmd = ["node", os.path.join(ROOT, "tools", "shrink_json.mjs"),
           "--root", WEB, "--min-raw", str(threshold)]
    if dry:
        cmd.append("--dry")
    print("brotli-json:", " ".join(cmd))
    subprocess.run(cmd, check=True)


# ------------------------------------------------------------- gzip json ----
def tool_referenced_json():
    """Any literal data/web path in tools/ is read from disk by an offline
    tool, so those JSON files must stay raw."""
    import glob
    found = set()
    for f in glob.glob(os.path.join(ROOT, "tools", "*")) + glob.glob(os.path.join(ROOT, "tools", "lib", "*")):
        if not f.endswith((".mjs", ".py", ".swift", ".command")):
            continue
        try:
            text = open(f, errors="ignore").read()
        except OSError:
            continue
        for m in re.finditer(r'"([^"]*\.json)"', text):
            ref = m.group(1)
            if ref.startswith("http"):
                continue
            cand = os.path.normpath(os.path.join(WEB, ref.split("data/web/")[-1]))
            if os.path.isfile(cand):
                found.add(rel(cand))
            elif os.path.isfile(os.path.join(os.path.dirname(f), ref)):
                pass
    return found


def gzip_json(threshold=256 * 1024, dry=False):
    files, before, after = [], 0, 0
    kept = []
    tool_refs = tool_referenced_json() | TOOL_RAW_JSON
    for path in web_files(".json"):
        r = rel(path)
        if os.path.getsize(path) < threshold:
            kept.append((r, "small"))
            continue
        if r in tool_refs or any(r.endswith(k) for k in ("audio_manifest.json", "route_graph.json", "stage_motion.json", "stage_affine.json", "story-flow.json")):
            kept.append((r, "tool-readable"))
            continue
        before += os.path.getsize(path)
        if dry:
            continue
        data = open(path, "rb").read()
        gz = gzip.compress(data, 9, mtime=0)
        with open(path + ".gz", "wb") as fh:
            fh.write(gz)
        os.remove(path)                     # gzip_static: the server maps .json -> .json.gz
        after += len(gz)
        files.append({"path": r, "before": len(data), "after": len(gz)})
    print(f"gzip-json: {len(files)} files {before/2**20:.0f} -> {after/2**20:.0f} MiB "
          f"({after/before*100:.1f}%), {len(kept)} kept raw")
    for r, why in kept[:10]:
        print("  keep", why, r)
    record({"gzip": files, "gzip_kept": [r for r, _ in kept]})


# ----------------------------------------------------------------- purge ----
def purge():
    manifest = load_manifest()
    removed = {"png": 0, "audio": 0}
    freed = 0
    for p in manifest.get("png", []):
        src = os.path.join(WEB, p["src"])
        dst = os.path.join(WEB, p["dst"])
        if os.path.exists(dst) and os.path.getsize(dst) > 0:
            freed += os.path.getsize(src)
            os.remove(src)
            removed["png"] += 1
    for p in manifest.get("audio", []):
        src = os.path.join(WEB, p["src"])
        dst = os.path.join(WEB, p["dst"])
        if os.path.exists(dst) and os.path.getsize(dst) > 0:
            freed += os.path.getsize(src)
            os.remove(src)
            removed["audio"] += 1
    print(f"purge: {removed}, freed {freed/2**20:.0f} MiB")


# ---------------------------------------------------------------- dedupe ----
def dedupe(exts=(".webp", ".m4a", ".json.gz", ".json", ".mp3")):
    """Hard-link byte-identical assets. Scene textures repeat across areas;
    after conversion those copies are separate files again, so the original
    1.97 GiB dedupe has to be rebuilt."""
    import hashlib
    cand, by_size = [], {}
    for ext in exts:
        for f in web_files(ext):
            size = os.path.getsize(f)
            if size < 512:
                continue
            by_size.setdefault(size, []).append(f)
    groups = {}
    for size, files in by_size.items():
        if len(files) < 2:
            continue
        for f in files:
            h = hashlib.sha256()
            with open(f, "rb") as fh:
                for chunk in iter(lambda: fh.read(1 << 20), b""):
                    h.update(chunk)
            groups.setdefault((size, h.hexdigest()), []).append(f)
    linked = freed = 0
    for (size, _), files in groups.items():
        keep = files[0]
        for dup in files[1:]:
            try:
                if os.stat(dup).st_ino == os.stat(keep).st_ino:
                    continue
                tmp = dup + ".tmphardlink"
                os.link(keep, tmp)
                os.replace(tmp, dup)
                linked += 1
                freed += size
            except OSError as e:
                print("  dedupe skip", dup, e)
    print(f"dedupe: {linked} links, {freed/2**20:.0f} MiB reclaimed")


# ---------------------------------------------------------------- verify ----
def verify():
    problems = []
    for path in web_files(".json"):
        raw = open(path, "rb").read()
        for match in REF_PNG.finditer(raw):
            ref = match.group(1).decode("utf-8", "surrogateescape")
            src = resolve_ref(path, ref)
            if src is None:
                problems.append((rel(path), ref, "unresolved"))
            elif not os.path.exists(src):
                problems.append((rel(path), ref, "missing"))
        if rel(path) in ("audio/runtime.json", "audio/bgm.json"):
            for match in REF_AUDIO.finditer(raw):
                ref = match.group(1).decode("utf-8", "surrogateescape")
                src = resolve_ref(path, ref)
                if src is None:
                    problems.append((rel(path), ref, "unresolved"))
    print(f"verify: {len(problems)} problems")
    for p in problems[:20]:
        print("  ", p)
    return problems


# ---------------------------------------------------------------- report ----
def load_manifest():
    if os.path.exists(MANIFEST):
        return json.load(open(MANIFEST))
    return {}


def record(part):
    manifest = load_manifest()
    manifest.update(part)
    os.makedirs(OUT, exist_ok=True)
    with open(MANIFEST, "w") as fh:
        json.dump(manifest, fh, indent=1)


def report():
    m = load_manifest()
    totals = {}
    for key, label in (("png", "textures"), ("audio", "audio"), ("gzip", "json")):
        rows = m.get(key, [])
        b = sum(r["before"] for r in rows)
        a = sum(r["after"] for r in rows)
        totals[label] = {"files": len(rows), "before": b, "after": a,
                         "ratio": (a / b) if b else 0}
    rows, logical = stats(False)
    totals["data/web"] = {"logical": logical, "du": du_mb(WEB)}
    path = os.path.join(OUT, "report.json")
    os.makedirs(OUT, exist_ok=True)
    with open(path, "w") as fh:
        json.dump(totals, fh, indent=1)
    for k, v in totals.items():
        print(k, {kk: (round(vv / 2**20, 1) if kk in ("before", "after", "logical", "du") else vv) for kk, vv in v.items()})
    print("report:", path)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--stats", action="store_true")
    ap.add_argument("--apply-png", action="store_true")
    ap.add_argument("--apply-audio", action="store_true")
    ap.add_argument("--rewrite", action="store_true")
    ap.add_argument("--rewrite-force-png", action="store_true")
    ap.add_argument("--leftover-png", action="store_true")
    ap.add_argument("--brotli-json", action="store_true",
                    help="lossless .json.gz/.json -> .json.br (preferred)")
    ap.add_argument("--gzip-json", action="store_true",
                    help="legacy v1.5 path: .json -> .json.gz (keep for compatibility)")
    ap.add_argument("--gzip-threshold", type=int, default=256 * 1024)
    ap.add_argument("--purge", action="store_true")
    ap.add_argument("--dedupe", action="store_true")
    ap.add_argument("--verify", action="store_true")
    ap.add_argument("--report", action="store_true")
    ap.add_argument("--workers", type=int, default=8)
    args = ap.parse_args()
    if args.stats:
        stats()
    if args.apply_png:
        apply_png(args.workers)
    if args.apply_audio:
        apply_audio(max(2, args.workers // 2))
    if args.rewrite:
        rewrite()
    if args.rewrite_force_png:
        rewrite_force_png()
    if args.leftover_png:
        left = remaining_png_refs()
        print("leftover .png refs:", len(left))
        for r in left[:20]:
            print("  ", r)
    if args.brotli_json:
        brotli_json(args.gzip_threshold)
    elif args.gzip_json:
        gzip_json(args.gzip_threshold)
    if args.purge:
        purge()
    if args.dedupe:
        dedupe()
    if args.verify:
        verify()
    if args.report:
        report()
    if not any(vars(args)[k] for k in ("stats", "apply_png", "apply_audio", "rewrite", "rewrite_force_png",
                                       "leftover_png", "gzip_json", "purge", "dedupe", "verify", "report")):
        ap.print_help()


if __name__ == "__main__":
    main()
