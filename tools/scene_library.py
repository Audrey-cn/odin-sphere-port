#!/usr/bin/env python3
"""
scene_library.py — 把 bake_all 的 467 个场景接成运行时可加载库

构建
  data/work/bake_all/scenes/<id>/  --硬链接-->  data/web/scenes/<id>/
  已有目录（运行时手工接入的 5 个）原样保留，不覆盖任何文件。
  生成 data/web/scenes/manifest.json：每场景 sha256 + sources 摘要 + rig 源记录。

校验
  tools/scene_library.py --verify
    - 467/467 bake 场景可从 data/web/scenes 按 ?scene=<id> 约定加载；
    - scene.json 可解析、必需字段齐全、纹理文件存在且 IHDR/内容 SHA 一致；
    - 469 个已服务场景 id 唯一、没有重复目录；
    - scene.json 字节哈希与清单一致（清单锁住双源 rig 不漂移）；
    - 197/197 rig 的 mbs+ftx 路径与 SHA-256 记录覆盖 100%；
    - 5 个不同 Stage 族的场景经本地 HTTP 实取 scene.json + 纹理返回 200。
    --deep 额外重算 197 个 rig 源文件的 SHA-256。

用法
  python3 -I tools/scene_library.py             # 构建/刷新场景库与清单
  python3 -I tools/scene_library.py --verify    # 全量校验（含 HTTP 冒烟）
  python3 -I tools/scene_library.py --verify --deep
"""

import argparse
import collections
import datetime
import functools
import hashlib
import http.server
import json
import os
import shutil
import socket
import struct
import sys
import threading
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BAKE_ROOT = os.path.join(ROOT, "data/work/bake_all")
BAKE_SCENES = os.path.join(BAKE_ROOT, "scenes")
BAKE_MANIFEST = os.path.join(BAKE_ROOT, "manifest.json")
WEB_SCENES = os.path.join(ROOT, "data/web/scenes")
LIB_MANIFEST = os.path.join(WEB_SCENES, "manifest.json")
SCHEMA = "odin-sphere-port/scene@1"
SCHEMA_VERSIONS = ("odin-sphere-port/scene@1", "odin-sphere-port/scene@2")
LIB_SCHEMA = "odin-sphere-port/scene-library@1"
EXPECTED_BAKE = {"scenes": 467, "rigs": 197,
                 "layers": 42610, "quads": 388663, "animated_layers": 21039}
BOUNDS_KEYS = ("x1", "x2", "y_top", "y_bottom")
FAMILIES_FOR_HTTP = 5


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def sha256_json(obj):
    return hashlib.sha256(json.dumps(
        obj, ensure_ascii=False, sort_keys=True, separators=(",", ":")
    ).encode("utf-8")).hexdigest()


def png_size(path):
    """PNG IHDR 宽高；不是 PNG 返回 None。"""
    with open(path, "rb") as f:
        head = f.read(24)
    if len(head) < 24 or head[:8] != b"\x89PNG\r\n\x1a\n" or head[12:16] != b"IHDR":
        return None
    return struct.unpack(">II", head[16:24])


def rel(path):
    return os.path.relpath(path, ROOT)


def scene_counts(doc):
    layers = doc.get("layers") or []
    quads = sum(len(l.get("quads") or []) for l in layers)
    animated = sum(1 for l in layers if l.get("animated"))
    textures = [t for t in (doc.get("textures") or []) if t]
    return {"layers": len(layers), "quads": quads, "animated_layers": animated,
            "textures": len(textures), "textures_total": len(doc.get("textures") or [])}


def png_bytes(doc, base):
    total = 0
    for t in doc.get("textures") or []:
        if t:
            p = os.path.join(base, t.get("file") or "")
            if os.path.exists(p):
                total += os.path.getsize(p)
    return total


def rig_stems_from_layers(doc):
    """既有单 rig 场景的层名形如 area04_a04.mbs_MID_2。"""
    stems = []
    for l in doc.get("layers") or []:
        name = l.get("name") or ""
        if ".mbs_" in name:
            stem = name.split(".mbs_", 1)[0] + ".mbs"
            if stem not in stems:
                stems.append(stem)
    return stems


# ---------------------------------------------------------------- build

def load_bake():
    with open(BAKE_MANIFEST, "r", encoding="utf-8") as f:
        m = json.load(f)
    got = {"scenes": len(m.get("scenes") or []), "rigs": len(m.get("rigs") or []),
           "layers": m["counts"]["layers"], "quads": m["counts"]["quads"],
           "animated_layers": m["counts"]["animated_layers"]}
    if got != EXPECTED_BAKE:
        raise SystemExit("bake_all manifest 计数不符: %s != %s" % (got, EXPECTED_BAKE))
    return m


def link_dir(src, dst):
    """逐文件硬链接，失败回退复制；目录已存在时调用方不会进来。"""
    os.makedirs(dst)
    linked = copied = 0
    for name in sorted(os.listdir(src)):
        s, d = os.path.join(src, name), os.path.join(dst, name)
        try:
            os.link(s, d)
            linked += 1
        except OSError:
            shutil.copy2(s, d)
            copied += 1
    return linked, copied


def build_scene_entry(bid, b, dir_lc, dst_dir):
    served = os.path.join(dst_dir, "scene.json")
    with open(served, "r", encoding="utf-8") as f:
        doc = json.load(f)
    served_sha = sha256_file(served)
    override = served_sha != b["scene_sha256"]
    entry = {
        "id": doc.get("id") or bid,
        "dir": dir_lc,
        "origin": "pre-existing-override" if override else "bake_all",
        "schema": doc.get("schema"),
        "family": b.get("family"),
        "rounds": b.get("rounds") or [],
        "bounds": doc.get("bounds"),
        "ground_y": doc.get("ground_y", 0),
        "rigs": b.get("rigs") or [],
        "has_platforms": bool(doc.get("platforms")),
        "platform_count": len(doc.get("platforms") or []),
        "has_spawns": bool(doc.get("spawns")),
        "spawn_count": len(doc.get("spawns") or []),
        "has_portals": bool(doc.get("portals")),
        "portal_count": len(doc.get("portals") or []),
        "json_bytes": os.path.getsize(served),
        "png_bytes": png_bytes(doc, dst_dir),
        "served_sha256": served_sha,
        "bake_scene_sha256": b.get("scene_sha256"),
        "bake_sources_sha256": None,
        "sources_sha256": None,
        "sources_embedded": False,
    }
    entry.update(scene_counts(doc))
    if override:
        bake_path = os.path.join(BAKE_SCENES, dir_lc, "scene.json")
        with open(bake_path, "r", encoding="utf-8") as f:
            bake_doc = json.load(f)
        entry["bake_sources_sha256"] = sha256_json(bake_doc.get("sources"))
        entry["sources_sha256"] = entry["bake_sources_sha256"]
    else:
        entry["sources_sha256"] = sha256_json(doc.get("sources"))
        entry["sources_embedded"] = bool(doc.get("sources"))
    return entry


def build_extra_entry(dir_lc):
    dst_dir = os.path.join(WEB_SCENES, dir_lc)
    served = os.path.join(dst_dir, "scene.json")
    with open(served, "r", encoding="utf-8") as f:
        doc = json.load(f)
    served_sha = sha256_file(served)
    entry = {
        "id": doc.get("id") or dir_lc,
        "dir": dir_lc,
        "origin": "pre-existing-extra",
        "schema": doc.get("schema"),
        "family": None,
        "rounds": [],
        "bounds": doc.get("bounds"),
        "ground_y": doc.get("ground_y", 0),
        "rigs": rig_stems_from_layers(doc),
        "has_platforms": bool(doc.get("platforms")),
        "platform_count": len(doc.get("platforms") or []),
        "has_spawns": bool(doc.get("spawns")),
        "spawn_count": len(doc.get("spawns") or []),
        "has_portals": bool(doc.get("portals")),
        "portal_count": len(doc.get("portals") or []),
        "json_bytes": os.path.getsize(served),
        "png_bytes": png_bytes(doc, dst_dir),
        "served_sha256": served_sha,
        "bake_scene_sha256": None,
        "bake_sources_sha256": None,
        "sources_sha256": None,
        "sources_embedded": bool(doc.get("sources")),
    }
    if entry["sources_embedded"]:
        entry["sources_sha256"] = sha256_json(doc.get("sources"))
    entry.update(scene_counts(doc))
    return entry



def build():
    bake = load_bake()
    os.makedirs(WEB_SCENES, exist_ok=True)
    existing = {n for n in os.listdir(WEB_SCENES)
                if os.path.isdir(os.path.join(WEB_SCENES, n))}
    bake_dirs = {b["dir"] for b in bake["scenes"]}
    linked = copied = 0
    for b in bake["scenes"]:
        dir_lc = b["dir"]
        dst = os.path.join(WEB_SCENES, dir_lc)
        if dir_lc in existing:
            continue                          # 已接入/手工目录：不覆盖任何文件
        n_l, n_c = link_dir(os.path.join(BAKE_SCENES, dir_lc), dst)
        linked += n_l
        copied += n_c

    entries = [build_scene_entry(b["id"], b, b["dir"],
                                 os.path.join(WEB_SCENES, b["dir"]))
               for b in bake["scenes"]]
    extras = [build_extra_entry(n) for n in sorted(existing - bake_dirs)]
    entries.extend(extras)
    overrides = sorted(e["dir"] for e in entries
                       if e["origin"] == "pre-existing-override")

    used = collections.defaultdict(list)
    for e in entries:
        for stem in e["rigs"]:
            used[stem].append(e["id"])
    rigs = [{
        "stem": r["stem"],
        "mbs": {"path": r["mbs"]["path"], "sha256": r["mbs"]["sha256"]},
        "ftx": {"path": r["ftx"]["path"], "sha256": r["ftx"]["sha256"]},
        "candidates": {"mbs": len(r["mbs"].get("candidates") or []),
                       "ftx": len(r["ftx"].get("candidates") or [])},
        "used_by_scenes": used.get(r["stem"], []),
    } for r in bake["rigs"]]

    total = {k: sum(e[k] for e in entries) for k in
             ("layers", "quads", "animated_layers", "textures",
              "json_bytes", "png_bytes")}
    lib = {
        "schema": LIB_SCHEMA,
        "generated_at": datetime.datetime.now(datetime.timezone.utc)
        .strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source_manifest": rel(BAKE_MANIFEST),
        "source_manifest_sha256": sha256_file(BAKE_MANIFEST),
        "selection_policy": bake.get("selection_policy"),
        "url_convention": "?scene=<id> -> data/web/scenes/<id 小写>/scene.json + textures",
        "counts": {
            "bake_scenes": len(bake["scenes"]),
            "served_scenes": len(entries),
            "preexisting_overrides": len(overrides),
            "preexisting_extras": len(extras),
            "link_files": linked,
            "copied_files": copied,
            "rigs": len(rigs),
            "bake_totals": dict(bake["counts"]),
            "served_totals": total,
        },
        "chapters": {
            "families": bake["chapters"]["families"],
            "rounds": bake["chapters"]["rounds"],
        },
        "rigs": rigs,
        "scenes": entries,
    }
    tmp = LIB_MANIFEST + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(lib, f, ensure_ascii=False, indent=1)
        f.write("\n")
    os.replace(tmp, LIB_MANIFEST)
    print("BUILD: bake=%d served=%d overrides=%d extras=%d "
          "hardlink=%d copy=%d json=%.1fMB png=%.1fMB manifest=%.2fMB"
          % (len(bake["scenes"]), len(entries), len(overrides), len(extras),
             linked, copied, total["json_bytes"] / 1e6,
             total["png_bytes"] / 1e6, os.path.getsize(LIB_MANIFEST) / 1e6))
    if overrides:
        print("  kept pre-existing: " + ", ".join(sorted(overrides)))
    return lib


# ---------------------------------------------------------------- verify

def check_doc(doc, base):
    """scene@1 必需字段 + 纹理文件；返回错误列表。"""
    errs = []
    if doc.get("schema") not in SCHEMA_VERSIONS:
        errs.append("schema=%r" % doc.get("schema"))
    if not isinstance(doc.get("id"), str) or not doc["id"]:
        errs.append("id missing")
    bounds = doc.get("bounds")
    if not isinstance(bounds, dict) or any(
            not isinstance(bounds.get(k), (int, float)) for k in BOUNDS_KEYS):
        errs.append("bounds invalid")
    elif not (bounds["x1"] < bounds["x2"] and bounds["y_top"] < bounds["y_bottom"]):
        errs.append("bounds empty")
    layers = doc.get("layers")
    if not isinstance(layers, list) or not layers:
        errs.append("layers empty")
        layers = []
    texs = doc.get("textures")
    if not isinstance(texs, list):
        errs.append("textures missing")
        texs = []
    for ti, t in enumerate(texs):
        if t is None:
            continue
        if not isinstance(t, dict) or not t.get("file"):
            errs.append("textures[%d] missing file" % ti)
            continue
        p = os.path.join(base, t["file"])
        if not os.path.exists(p):
            errs.append("textures[%d] %s missing" % (ti, t["file"]))
            continue
        if not isinstance(t.get("w"), int) or not isinstance(t.get("h"), int):
            errs.append("textures[%d] w/h missing" % ti)
            continue
        size = png_size(p)
        if size is None:
            errs.append("textures[%d] %s not PNG" % (ti, t["file"]))
        elif size != (t["w"], t["h"]):
            errs.append("textures[%d] %s IHDR %s != %s"
                        % (ti, t["file"], size, (t["w"], t["h"])))
        if t.get("bytes") is not None and os.path.getsize(p) != t["bytes"]:
            errs.append("textures[%d] %s bytes %d != %d"
                        % (ti, t["file"], os.path.getsize(p), t["bytes"]))
    for li, layer in enumerate(layers):
        if not isinstance(layer, dict) or not isinstance(layer.get("quads"), list):
            errs.append("layers[%d] invalid" % li)
            continue
        for qi, q in enumerate(layer["quads"]):
            dst, uv, tex = q.get("dst"), q.get("uv"), q.get("tex")
            if not (isinstance(dst, list) and len(dst) == 4
                    and all(isinstance(p, list) and len(p) == 2
                            and all(isinstance(v, (int, float)) for v in p)
                            for p in dst)):
                errs.append("layers[%d].quads[%d] dst invalid" % (li, qi))
            if not (isinstance(uv, list) and len(uv) == 4
                    and all(isinstance(p, list) and len(p) == 2
                            and all(isinstance(v, (int, float)) for v in p)
                            for p in uv)):
                errs.append("layers[%d].quads[%d] uv invalid" % (li, qi))
            if not isinstance(tex, int) or not (0 <= tex < len(texs)):
                errs.append("layers[%d].quads[%d] tex invalid (%r)" % (li, qi, tex))
            if len(errs) > 20:
                return errs + ["(more errors truncated)"]
    return errs


def verify_textures(lib, errors):
    """按 inode 只重算一次内容 SHA；返回核对过的 inode 数。"""
    by_inode = {}
    for e in lib["scenes"]:
        base = os.path.join(WEB_SCENES, e["dir"])
        path = os.path.join(base, "scene.json")
        with open(path, "r", encoding="utf-8") as f:
            doc = json.load(f)
        for t in doc.get("textures") or []:
            if not t or t.get("file") is None:
                continue
            p = os.path.join(base, t["file"])
            st = os.stat(p)
            key = (st.st_dev, st.st_ino)
            by_inode.setdefault(key, (p, []))[1].append((e["id"], t))
    for (p, recs) in by_inode.values():
        digest = sha256_file(p)
        for sid, t in recs:
            declared = t.get("sha256")
            if declared and declared != digest:
                errors.append("%s %s sha256 %s != %s"
                              % (sid, t["file"], declared[:16], digest[:16]))
    return len(by_inode)


def http_smoke(lib, errors):
    families = lib["chapters"]["families"]
    picked = []
    for fam in sorted(families, key=lambda f: f["family"]):
        if not fam.get("scenes"):
            continue
        sid = sorted(fam["scenes"], key=str.lower)[0]
        entry = next(e for e in lib["scenes"]
                     if e["id"].lower() == sid.lower())
        picked.append((fam["family"], entry))
        if len(picked) == FAMILIES_FOR_HTTP:
            break
    if len(picked) < FAMILIES_FOR_HTTP:
        errors.append("families with scenes < %d" % FAMILIES_FOR_HTTP)
        return []

    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *args):
            pass

    handler = functools.partial(Quiet, directory=ROOT)
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    port = httpd.server_address[1]
    results = []
    try:
        for family, e in picked:
            url = "http://127.0.0.1:%d/data/web/scenes/%s/scene.json" % (port, e["dir"])
            try:
                with urllib.request.urlopen(url, timeout=10) as r:
                    raw = r.read()
                    status = r.status
                doc = json.loads(raw)
                assert doc.get("id").lower() == e["id"].lower()
                tex_url = url.rsplit("/", 1)[0] + "/" + doc["textures"][0]["file"]
                with urllib.request.urlopen(tex_url, timeout=10) as r:
                    tex = r.read()
                    tstatus = r.status
                results.append((family, e["dir"], status, len(raw),
                                tstatus, len(tex)))
                if status != 200 or tstatus != 200 or len(raw) != e["json_bytes"]:
                    errors.append("HTTP %s/%s json=%d expected=%d tex=%d"
                                  % (family, e["dir"], len(raw),
                                     e["json_bytes"], len(tex)))
            except (urllib.error.URLError, socket.timeout, ValueError,
                    AssertionError, KeyError) as exc:
                errors.append("HTTP %s/%s: %s" % (family, e["dir"], exc))
    finally:
        httpd.shutdown()
        httpd.server_close()
    return results


def verify(deep=False):
    errors = []
    if not os.path.exists(LIB_MANIFEST):
        print("FAIL: %s 不存在，先运行 python3 -I tools/scene_library.py" % rel(LIB_MANIFEST))
        return 1
    with open(LIB_MANIFEST, "r", encoding="utf-8") as f:
        lib = json.load(f)
    bake = load_bake()

    if lib.get("schema") != LIB_SCHEMA:
        errors.append("library schema=%r" % lib.get("schema"))
    if lib.get("source_manifest_sha256") != sha256_file(BAKE_MANIFEST):
        errors.append("bake manifest changed since library build")

    entries = lib.get("scenes") or []
    by_id = {e["id"].lower(): e for e in entries}
    by_dir = {e["dir"]: e for e in entries}
    if len(by_id) != len(entries):
        errors.append("duplicate scene id: %d entries, %d unique"
                      % (len(entries), len(by_id)))
    if len(by_dir) != len(entries):
        errors.append("duplicate scene dir")
    for e in entries:
        if e["dir"] != e["id"].lower():
            errors.append("%s dir %r != id lowercase" % (e["id"], e["dir"]))

    bake_total = collections.Counter()
    listed = []
    for b in bake["scenes"]:
        dir_lc = b["dir"]
        e = by_id.get(b["id"].lower())
        if e is None:
            errors.append("%s missing from library" % b["id"])
            continue
        listed.append(e)
        base = os.path.join(WEB_SCENES, dir_lc)
        path = os.path.join(base, "scene.json")
        if not os.path.isdir(base):
            errors.append("%s dir missing" % b["id"])
            continue
        if not os.path.exists(path):
            errors.append("%s scene.json missing" % b["id"])
            continue
        try:
            with open(path, "r", encoding="utf-8") as f:
                doc = json.load(f)
        except (ValueError, OSError) as exc:
            errors.append("%s scene.json unparsable: %s" % (b["id"], exc))
            continue
        errs = check_doc(doc, base)
        if errs:
            errors.append("%s: %s" % (b["id"], "; ".join(errs)))
        if sha256_file(path) != e["served_sha256"]:
            errors.append("%s served sha256 changed" % b["id"])
        if e["bake_scene_sha256"] != b["scene_sha256"]:
            errors.append("%s bake_scene_sha256 mismatch" % b["id"])
        if e["origin"] == "bake_all":
            if sha256_file(path) != b["scene_sha256"]:
                errors.append("%s served bytes differ from bake_all" % b["id"])
            if sha256_json(doc.get("sources")) != e["sources_sha256"]:
                errors.append("%s sources digest mismatch" % b["id"])
            if not doc.get("sources"):
                errors.append("%s sources[] empty" % b["id"])
        elif e["origin"] == "pre-existing-override":
            bake_path = os.path.join(BAKE_SCENES, dir_lc, "scene.json")
            with open(bake_path, "r", encoding="utf-8") as f:
                bake_doc = json.load(f)
            if sha256_json(bake_doc.get("sources")) != e["bake_sources_sha256"]:
                errors.append("%s bake sources digest mismatch" % b["id"])
            if not bake_doc.get("sources"):
                errors.append("%s bake sources[] empty" % b["id"])
        else:
            errors.append("%s unexpected origin %r" % (b["id"], e["origin"]))
        counts = scene_counts(doc)
        for k in ("layers", "quads", "animated_layers", "textures",
                  "textures_total"):
            if e.get(k) != counts[k]:
                errors.append("%s %s %r != live %r" % (b["id"], k, e.get(k),
                                                       counts[k]))
        for k in ("layers", "quads", "animated_layers"):
            bake_total[k] += counts[k]
        if os.path.getsize(path) != e["json_bytes"]:
            errors.append("%s json_bytes changed" % b["id"])
        if png_bytes(doc, base) != e["png_bytes"]:
            errors.append("%s png_bytes changed" % b["id"])

    if dict(bake_total) != {k: EXPECTED_BAKE[k] for k in
                            ("layers", "quads", "animated_layers")}:
        errors.append("bake totals %s != %s"
                      % (dict(bake_total),
                         {k: EXPECTED_BAKE[k] for k in
                          ("layers", "quads", "animated_layers")}))

    # 既有额外场景（不在 467 集合）也要能加载
    for e in entries:
        if e["origin"] != "pre-existing-extra":
            continue
        base = os.path.join(WEB_SCENES, e["dir"])
        path = os.path.join(base, "scene.json")
        if not os.path.exists(path):
            errors.append("%s extra scene missing" % e["id"])
            continue
        with open(path, "r", encoding="utf-8") as f:
            doc = json.load(f)
        errs = check_doc(doc, base)
        if errs:
            errors.append("%s: %s" % (e["id"], "; ".join(errs)))
        if sha256_file(path) != e["served_sha256"]:
            errors.append("%s served sha256 changed" % e["id"])

    # 清单数量/覆盖
    if lib["counts"]["bake_scenes"] != EXPECTED_BAKE["scenes"]:
        errors.append("counts.bake_scenes=%r" % lib["counts"]["bake_scenes"])
    if len(entries) != len(bake["scenes"]) + lib["counts"]["preexisting_extras"]:
        errors.append("served_scenes=%d expected %d"
                      % (len(entries), len(bake["scenes"]) +
                         lib["counts"]["preexisting_extras"]))
    missing_hash = [e["id"] for e in entries if not e.get("served_sha256")]
    if missing_hash:
        errors.append("scenes without json hash: %s" % missing_hash[:5])
    missing_sources = [e["id"] for e in entries
                       if e["origin"] in ("bake_all", "pre-existing-override")
                       and not e.get("sources_sha256")]
    if missing_sources:
        errors.append("scenes without sources hash: %s" % missing_sources[:5])
    bake_rigs = [r for r in lib.get("rigs") or []]
    if len(bake_rigs) != EXPECTED_BAKE["rigs"]:
        errors.append("rigs=%d expected=%d" % (len(bake_rigs), EXPECTED_BAKE["rigs"]))
    missing_rig = [r["stem"] for r in bake_rigs
                   if not r["mbs"].get("sha256") or not r["ftx"].get("sha256")
                   or not r["mbs"].get("path") or not r["ftx"].get("path")]
    if missing_rig:
        errors.append("rigs without source hash: %s" % missing_rig[:5])
    known = {r["stem"] for r in bake_rigs}
    for e in entries:
        if e["origin"] == "pre-existing-extra":
            continue
        unknown = [s for s in e["rigs"] if s not in known]
        if unknown:
            errors.append("%s unknown rigs %s" % (e["id"], unknown[:3]))

    if deep:
        n = 0
        for r in bake_rigs:
            for kind in ("mbs", "ftx"):
                p = os.path.join(ROOT, r[kind]["path"])
                if not os.path.exists(p):
                    errors.append("%s %s missing %s" % (r["stem"], kind, r[kind]["path"]))
                elif sha256_file(p) != r[kind]["sha256"]:
                    errors.append("%s %s sha256 drift" % (r["stem"], kind))
                n += 1
    else:
        n = 0

    inodes = verify_textures(lib, errors)
    http = http_smoke(lib, errors)

    print("A. library: bake=%d/%d served=%d dup_id=%d "
          "origin[bake=%d override=%d extra=%d]"
          % (len(listed), EXPECTED_BAKE["scenes"], len(entries),
             len(entries) - len(by_id),
             sum(1 for e in entries if e["origin"] == "bake_all"),
             sum(1 for e in entries if e["origin"] == "pre-existing-override"),
             sum(1 for e in entries if e["origin"] == "pre-existing-extra")))
    print("B. structure: scenes=%d layers=%d quads=%d animated=%d "
          "tex_inodes_rehashed=%d"
          % (len(listed), bake_total["layers"], bake_total["quads"],
             bake_total["animated_layers"], inodes))
    print("C. hashes: json=%d/%d sources=%d/%d rigs=%d/%d deep_sources=%s"
          % (len(entries) - len(missing_hash), len(entries),
             sum(1 for e in entries if e["origin"] in
                 ("bake_all", "pre-existing-override")) - len(missing_sources),
             sum(1 for e in entries if e["origin"] in
                 ("bake_all", "pre-existing-override")),
             len(bake_rigs) - len(missing_rig), len(bake_rigs),
             ("%d rehashed" % n) if deep else "off"))
    print("D. http smoke: %d families / %d ok%s"
          % (FAMILIES_FOR_HTTP, len(http),
             "" if len(http) == FAMILIES_FOR_HTTP else " FAIL"))
    for family, d, js, jb, ts, tb in http:
        print("   %-12s %-26s scene.json=%d %dB  tex=%d %dB"
              % (family, d, js, jb, ts, tb))
    if errors:
        for x in errors[:40]:
            print("   FAIL %s" % x)
        if len(errors) > 40:
            print("   ... %d more" % (len(errors) - 40))
    print()
    print("scenes (%d):" % len(listed))
    for e in sorted(listed, key=lambda x: x["dir"]):
        print("  %-26s %-26s %4d L %6d Q %5d A %-12s %s"
              % (e["id"], e["dir"], e["layers"], e["quads"],
                 e["animated_layers"], e["family"] or "-", e["origin"]))
    print()
    ok = not errors
    print("RESULT: %s  bake=%d/%d served=%d dup=%d http=%d/%d errors=%d"
          % ("PASS" if ok else "FAIL", len(listed), EXPECTED_BAKE["scenes"],
             len(entries), len(entries) - len(by_id), len(http),
             FAMILIES_FOR_HTTP, len(errors)))
    return 0 if ok else 1


def main():
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--verify", action="store_true", help="校验场景库与清单")
    ap.add_argument("--deep", action="store_true",
                    help="--verify 时重算 197 个 rig 源文件 SHA-256")
    args = ap.parse_args()
    if args.verify:
        return verify(deep=args.deep)
    build()
    return 0


if __name__ == "__main__":
    sys.exit(main())
