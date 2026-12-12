#!/usr/bin/env python3
"""
bake_all.py — 全场景几何烘焙：467 个 round 引用场景 -> scene@1（frame 0）

流程
  1. 扫 data/dump/cpk/**/*.osb（590 个），用 osb_probe 读引用表；
     场景集合取自 ORB round 路径里出现的唯一 .osb（467 = 457 area + 10 utility）。
  2. mbs/ftx 按规范化名（去 RE_/RESD_ 前缀、小写）配对；候选按
     "Odin2_ORSD 优先，其次路径字典序" 选第一个（与既有 data/web 烘焙一致）。
     每个 rig 记录 mbs/ftx 的仓库相对路径、SHA-256 与全部候选（含候选哈希）。
  3. rig 按 (mbs_sha256, ftx_sha256) 缓存解码（data/work/bake_all/cache/<key>/），
     1,831 个场景内实例只解码 197 次；重复实例直接复用缓存 JSON + PNG。
  4. 按 osb_assemble 的块序拼 scene@1；纹理按内容 SHA-256 去重，
     场景目录里的 PNG 用硬链接指向缓存（跨场景共享磁盘块），失败回退复制。
  5. 写 scenes/<id>/scene.json、manifest.json、report.json。

scene@1 额外字段（运行时忽略，供 scene@2 / 校验）
  * sources[]：每个 rig 的 mbs/ftx 相对路径、SHA-256、候选与选择策略、层区间
  * textures[].sha256 / bytes
  * animated 层的 frame_count（轨道段数）与 frame_total（各段帧数之和）

用法
  python3 -I tools/bake_all.py                      # 全量
  python3 -I tools/bake_all.py --scenes area01_01,area03_03
  python3 -I tools/bake_all.py --force              # 忽略 rig 缓存重建
"""

import argparse
import collections
import glob
import hashlib
import json
import os
import re
import resource
import shutil
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ftex_decode
import osb_probe
import scene_extract

VERSION = 1
SELECTION_POLICY = ("Odin2_ORSD 优先，其次路径字典序；mbs 与 ftx 独立选择；"
                    "全部候选与 SHA-256 写入 sources，不静默选版本")


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def norm_name(name):
    """OSB 引用名 / 文件名 -> 配对键（去前缀、小写）。"""
    return re.sub(r"^(resd_|re_)", "", os.path.basename(name).lower())


def rel(path):
    return os.path.relpath(path, os.path.abspath("."))


def peak_rss_mb():
    v = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return v / 1e6 if sys.platform == "darwin" else v / 1024.0


# ---------------------------------------------------------------- 盘点

def build_source_index(data_root):
    """规范化名 -> 候选路径（ORSD 优先）。"""
    idx = {}
    for dp, _ds, fs in os.walk(data_root):
        for f in fs:
            low = f.lower()
            if low.endswith((".mbs", ".ftx")):
                idx.setdefault(norm_name(low), []).append(os.path.join(dp, f))
    for v in idx.values():
        v.sort(key=lambda p: (0 if "Odin2_ORSD" in p else 1, p))
    return idx


def round_scenes(round_root):
    """ORB -> {round_rel: [scene_lower...]}，以及 scene -> [round_rel]。"""
    rounds = []
    scene_rounds = collections.defaultdict(set)
    for p in sorted(glob.glob(os.path.join(round_root, "**", "*.orb.json"),
                              recursive=True)):
        r = os.path.relpath(p, round_root)
        data = json.load(open(p))
        scenes = set()
        for x in data.get("paths", []):
            if x.lower().endswith(".osb"):
                scenes.add(os.path.basename(x).lower())
        scenes = sorted(scenes)
        rounds.append({"round": r, "source": data.get("source"),
                       "scenes": scenes})
        for s in scenes:
            scene_rounds[s].add(r)
    return rounds, scene_rounds


def discover_scenes(data_root, round_root):
    osb_by_name = {}
    for p in glob.glob(os.path.join(data_root, "**", "*.osb"), recursive=True):
        osb_by_name[os.path.basename(p).lower()] = p
    rounds, scene_rounds = round_scenes(round_root)
    refs = sorted(s for r in rounds for s in r["scenes"])
    refs = sorted(set(refs))
    missing = [s for s in refs if s not in osb_by_name]
    if missing:
        raise SystemExit("round 引用的 .osb 缺失 %d 个: %s" % (len(missing),
                                                             missing[:5]))
    scenes = []
    for low in refs:
        p = osb_by_name[low]
        level = os.path.splitext(os.path.basename(p))[0]
        scenes.append({
            "id": level,
            "dir": level.lower(),
            "osb": p,
            "family": os.path.basename(os.path.dirname(p)),
            "rounds": sorted(scene_rounds.get(low, [])),
        })
    return scenes, rounds, missing


def osb_refs(path):
    """OSB 引用表 -> mbs 规范化名列表（保持条目顺序）。"""
    table = osb_probe.parse_table(open(path, "rb").read(), path)
    return [norm_name(e["text"]) for e in table["entries"]
            if e["text"].lower().endswith(".mbs")]


# ---------------------------------------------------------------- rig 缓存

def frame_info(sect, tr):
    n = int(tr["time_no"])
    total = 0
    for k in range(n):
        i = tr["time_id"] + k
        if 0 <= i < len(sect["time"]):
            total += int(sect["time"][i]["frames"])
    return n, total


def cached_hash(path, hashes):
    if path not in hashes:
        hashes[path] = sha256_file(path)
    return hashes[path]


def source_candidates(idx, key, hashes):
    out = []
    for p in idx.get(key, []):
        out.append({"path": rel(p), "sha256": cached_hash(p, hashes)})
    return out


def decode_rig(stem, idx, cache_root, hashes, force=False):
    """返回 (rig 字典, decoded_now)。缓存键 = mbs/ftx 源文件 SHA-256。"""
    mbs_paths = idx.get(stem)
    ftx_key = os.path.splitext(stem)[0] + ".ftx"
    ftx_paths = idx.get(ftx_key)
    if not mbs_paths:
        raise ValueError("缺 mbs 源")
    if not ftx_paths:
        raise ValueError("缺 ftx 源")
    mbs_path, ftx_path = mbs_paths[0], ftx_paths[0]
    mbs_sha = cached_hash(mbs_path, hashes)
    ftx_sha = cached_hash(ftx_path, hashes)
    key = "%s_%s" % (mbs_sha[:12], ftx_sha[:12])
    cdir = os.path.join(cache_root, key)
    rj = os.path.join(cdir, "rig.json")

    if not force and os.path.exists(rj):
        cached = json.load(open(rj))
        if (cached.get("version") == VERSION
                and cached.get("mbs", {}).get("sha256") == mbs_sha
                and cached.get("ftx", {}).get("sha256") == ftx_sha
                and all(os.path.exists(os.path.join(cdir, t["file"]))
                        for t in cached["textures"] if t)):
            return cached, False

    os.makedirs(cdir, exist_ok=True)
    sect, kept, bounds, _skipped = scene_extract.scene_catalog(mbs_path)

    layers = []
    for e in kept:
        tr = e["track"]
        nm = e["obj"]["name"] if e["obj"]["name"] else "obj%02d" % e["obj"]["i"]
        if e["bg_plate"]:
            nm = "BG_" + nm
        elif e["parallax"] >= 0.85:
            nm = "FG_" + nm
        else:
            nm = "MID_" + nm
        layer = {
            "name": nm,
            "parallax": e["parallax"],
            "quads": [{
                "dst": [[scene_extract._f(p[0]), scene_extract._f(p[1])]
                        for p in q["dst"]],
                "uv": [[scene_extract._f(p[0]), scene_extract._f(p[1])]
                       for p in q["uv"]],
                "tex": q["tex"],
                "blend": q["blend"],
                "color": _color(q),
            } for q in e["quads"]],
        }
        if e["animated"]:
            nseg, nframe = frame_info(sect, tr)
            layer["animated"] = True
            layer["frame_count"] = nseg
            layer["frame_total"] = nframe
        layers.append(layer)

    textures = []
    texs = ftex_decode.decode_texture(open(ftx_path, "rb").read())
    for i, t in enumerate(texs):
        if t["img"] is None:
            textures.append(None)
            continue
        fn = "t%d.png" % i
        p = os.path.join(cdir, fn)
        ftex_decode.write_png(p, t["w"], t["h"], t["img"])
        textures.append({"file": fn, "w": t["w"], "h": t["h"],
                         "sha256": sha256_file(p), "bytes": os.path.getsize(p)})

    # 变换字段覆盖统计（整条轨道，不只首帧）
    cov = collections.Counter()
    cov["trans"] = len(sect["trans"])
    for t in sect["trans"]:
        if abs(t["rotate"][0]) > 1e-6:
            cov["rotX"] += 1
        if abs(t["rotate"][1]) > 1e-6:
            cov["rotY"] += 1
        if abs(t["rotate"][2]) > 1e-6:
            cov["rotZ"] += 1
        if abs(t["scale"][0] - 1) > 1e-6 or abs(t["scale"][1] - 1) > 1e-6:
            cov["scale"] += 1
        if abs(t["move"][2]) > 1e-6:
            cov["moveZ"] += 1
        if t["fog"].lower() not in ("#000000ff", "#ffffffff"):
            cov["fog_nondefault"] += 1
    cov["time_rot180"] = sum(1 for t in sect["time"] if t["rot180"])

    rig = {
        "version": VERSION,
        "stem": stem,
        "mbs": {"path": rel(mbs_path), "sha256": mbs_sha,
                "candidates": source_candidates(idx, stem, hashes)},
        "ftx": {"path": rel(ftx_path), "sha256": ftx_sha,
                "candidates": source_candidates(idx, ftx_key, hashes)},
        "selection_policy": SELECTION_POLICY,
        "source_trees_match": ("Odin2_ORSD" in mbs_path) == ("Odin2_ORSD" in ftx_path),
        "bounds": None if bounds is None else {
            "x1": scene_extract._f(bounds[0]), "x2": scene_extract._f(bounds[2]),
            "y_top": scene_extract._f(bounds[1]),
            "y_bottom": scene_extract._f(bounds[3]),
        },
        "layers": layers,
        "textures": textures,
        "empty": not layers,
        "stats": {
            "layers": len(layers),
            "quads": sum(len(L["quads"]) for L in layers),
            "animated_layers": sum(1 for L in layers if L.get("animated")),
            "tex_entries": len(textures),
            "valid_textures": sum(1 for t in textures if t),
            "transform": dict(cov),
        },
    }
    with open(rj, "w") as fp:
        json.dump(rig, fp, ensure_ascii=False, separators=(",", ":"))
    return rig, True


def _color(q):
    c = q["color"]
    return c[0] if isinstance(c, list) else c


# ---------------------------------------------------------------- 拼装

def _link(src, dst):
    try:
        os.link(src, dst)
    except OSError:
        shutil.copyfile(src, dst)


def assemble(scene, rigs, out_root, osb_sha):
    sid, sdir = scene["id"], scene["dir"]
    out_dir = os.path.join(out_root, "scenes", sdir)
    os.makedirs(out_dir, exist_ok=True)
    # 只清理本工具上一轮写出的 scene.json + tex*.png
    stale = os.path.join(out_dir, "scene.json")
    if os.path.exists(stale):
        os.remove(stale)
    for f in glob.glob(os.path.join(out_dir, "tex*.png")):
        os.remove(f)

    layers, textures, sources = [], [], []
    tex_by_sha, null_slot = {}, None
    bounds = None
    for ri, (stem, rig, cdir) in enumerate(rigs):
        if rig.get("empty"):
            sources.append({"rig": ri, "mbs": rig["mbs"], "ftx": rig["ftx"],
                            "selection_policy": rig["selection_policy"],
                            "first_layer": len(layers), "layer_count": 0})
            continue
        tex_map, used = {}, sorted({q["tex"] for L in rig["layers"]
                                    for q in L["quads"]})
        for local in used:
            t = rig["textures"][local] if local < len(rig["textures"]) else None
            if t is None:
                if null_slot is None:
                    null_slot = len(textures)
                    textures.append(None)
                tex_map[local] = null_slot
                continue
            if t["sha256"] in tex_by_sha:
                tex_map[local] = tex_by_sha[t["sha256"]]
                continue
            gi = len(textures)
            fn = "tex%03d.png" % gi
            _link(os.path.join(cdir, t["file"]), os.path.join(out_dir, fn))
            textures.append({"file": fn, "w": t["w"], "h": t["h"],
                             "sha256": t["sha256"], "bytes": t["bytes"]})
            tex_by_sha[t["sha256"]] = gi
            tex_map[local] = gi

        for L in rig["layers"]:
            quads = []
            for q in L["quads"]:
                q = dict(q)
                q["tex"] = tex_map[q["tex"]]
                quads.append(q)
            layer = {"name": "%s_%s" % (stem, L["name"]),
                     "parallax": L["parallax"], "quads": quads}
            if L.get("animated"):
                layer["animated"] = True
                layer["frame_count"] = L["frame_count"]
                layer["frame_total"] = L["frame_total"]
            layers.append(layer)
        rb = rig["bounds"]
        b = (rb["x1"], rb["y_top"], rb["x2"], rb["y_bottom"])
        bounds = b if bounds is None else (
            min(bounds[0], b[0]), min(bounds[1], b[1]),
            max(bounds[2], b[2]), max(bounds[3], b[3]))
        sources.append({"rig": ri, "mbs": rig["mbs"], "ftx": rig["ftx"],
                        "selection_policy": rig["selection_policy"],
                        "first_layer": len(layers) - len(rig["layers"]),
                        "layer_count": len(rig["layers"])})

    if not layers or bounds is None:
        raise ValueError("没有可拼装的图层")

    data = {
        "schema": "odin-sphere-port/scene@1",
        "id": sid,
        "source": rel(scene["osb"]),
        "source_sha256": osb_sha,
        "bounds": {"x1": scene_extract._f(bounds[0]),
                   "x2": scene_extract._f(bounds[2]),
                   "y_top": scene_extract._f(bounds[1]),
                   "y_bottom": scene_extract._f(bounds[3])},
        "ground_y": 0,
        "layers": layers,
        "textures": textures,
        "sources": sources,
    }
    json_path = os.path.join(out_dir, "scene.json")
    with open(json_path, "w") as fp:
        json.dump(data, fp, ensure_ascii=False, separators=(",", ":"))

    # 快速自检（完整校验在 tools/verify_bake_all.py）
    errs = []
    b = data["bounds"]
    for L in layers:
        for q in L["quads"]:
            if q["tex"] >= len(textures):
                errs.append("tex 越界 %s" % L["name"])
            for x, y in q["dst"]:
                if not (b["x1"] - 0.01 <= x <= b["x2"] + 0.01):
                    errs.append("dst x 越界 %s" % L["name"])
                if not (b["y_top"] - 0.01 <= y <= b["y_bottom"] + 0.01):
                    errs.append("dst y 越界 %s" % L["name"])
    for t in textures:
        if t and not os.path.exists(os.path.join(out_dir, t["file"])):
            errs.append("缺纹理 %s" % t["file"])
    if errs:
        raise ValueError("; ".join(errs[:5]))
    return data, json_path


# ---------------------------------------------------------------- main

def main():
    ap = argparse.ArgumentParser(
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data-root", default="data/dump")
    ap.add_argument("--round-root",
                    default="data/work/enemy_arrange/rounds")
    ap.add_argument("--out", default="data/work/bake_all")
    ap.add_argument("--scenes", default=None,
                    help="逗号分隔的 scene id（默认全部 467）")
    ap.add_argument("--force", action="store_true", help="忽略 rig 缓存重建")
    args = ap.parse_args()

    t_start = time.time()
    out_root = args.out
    os.makedirs(os.path.join(out_root, "cache"), exist_ok=True)
    os.makedirs(os.path.join(out_root, "scenes"), exist_ok=True)
    data_root = args.data_root

    t0 = time.time()
    scenes, rounds, missing = discover_scenes(data_root, args.round_root)
    if args.scenes:
        want = {s.strip().lower() for s in args.scenes.split(",") if s.strip()}
        scenes = [s for s in scenes if s["id"].lower() in want]
    print("scenes: %d (round refs missing %d)" % (len(scenes), len(missing)))
    idx = build_source_index(data_root)
    print("source index: %d keys" % len(idx))
    t_discovery = time.time() - t0

    hashes = {}
    failures = []
    rig_registry = {}
    rig_cachedirs = {}
    t_decode = t_assemble = 0.0
    decoded_now = 0
    cache_hits = 0
    osb_hash_cache = {}
    scene_entries = []
    total_layers = total_quads = total_anim = 0

    for n, sc in enumerate(scenes, 1):
        try:
            osb_sha = osb_hash_cache.setdefault(sc["osb"],
                                                sha256_file(sc["osb"]))
            refs = osb_refs(sc["osb"])
            rigs = []
            for stem in refs:
                if stem not in rig_registry:
                    t1 = time.time()
                    try:
                        rig, newly = decode_rig(stem, idx, os.path.join(
                            out_root, "cache"), hashes, force=args.force)
                        key = "%s_%s" % (rig["mbs"]["sha256"][:12],
                                         rig["ftx"]["sha256"][:12])
                        rig_cachedirs[stem] = os.path.join(out_root, "cache", key)
                    except Exception as e:      # 单 rig 失败不拖垮整场景
                        failures.append({"scene": sc["id"], "rig": stem,
                                         "stage": "decode", "error": str(e)})
                        rig_registry[stem] = None
                        rig_cachedirs[stem] = None
                        continue
                    finally:
                        t_decode += time.time() - t1
                    rig_registry[stem] = rig
                    if newly:
                        decoded_now += 1
                    else:
                        cache_hits += 1
                rig = rig_registry[stem]
                if rig is None:
                    continue
                rigs.append((stem, rig, rig_cachedirs[stem]))

            t2 = time.time()
            data, json_path = assemble(sc, rigs, out_root, osb_sha)
            t_assemble += time.time() - t2
        except Exception as e:
            failures.append({"scene": sc["id"], "stage": "assemble",
                             "error": str(e)})
            continue

        nq = sum(len(L["quads"]) for L in data["layers"])
        na = sum(1 for L in data["layers"] if L.get("animated"))
        total_layers += len(data["layers"])
        total_quads += nq
        total_anim += na
        json_bytes = os.path.getsize(json_path)
        png_logical = sum(t["bytes"] for t in data["textures"] if t)
        png_unique = sum(t["bytes"] for t in
                         {t["sha256"]: t for t in data["textures"] if t}.values())
        tex_count = sum(1 for t in data["textures"] if t)
        anim_frames = sum(L.get("frame_count", 0) for L in data["layers"]
                          if L.get("animated"))
        anim_frame_total = sum(L.get("frame_total", 0) for L in data["layers"]
                               if L.get("animated"))
        max_quad_area = max((scene_extract.quad_area(q["dst"])
                             for L in data["layers"] for q in L["quads"]),
                            default=0.0)
        scene_entries.append({
            "id": sc["id"],
            "dir": sc["dir"],
            "source": rel(sc["osb"]),
            "source_sha256": osb_sha,
            "family": sc["family"],
            "rounds": sc["rounds"],
            "rigs": [s for s, _r, _d in rigs],
            "layers": len(data["layers"]),
            "quads": nq,
            "animated_layers": na,
            "anim_frames": anim_frames,
            "anim_frame_total": anim_frame_total,
            "textures": tex_count,
            "json_bytes": json_bytes,
            "png_bytes_logical": png_logical,
            "png_bytes_unique": png_unique,
            "bytes": json_bytes + png_logical,
            "scene_sha256": sha256_file(json_path),
            "bounds": data["bounds"],
            "max_quad_area": round(max_quad_area, 3),
        })
        if n % 50 == 0 or n == len(scenes):
            print("  [%3d/%d] %-18s layers=%-3d quads=%-4d %.1fs"
                  % (n, len(scenes), sc["id"], len(data["layers"]), nq,
                     time.time() - t_start))

    # manifest
    rounds_out = []
    for r in rounds:
        rounds_out.append({"round": r["round"], "source": r["source"],
                           "scenes": [e["id"] for e in scene_entries
                                      if r["round"] in e["rounds"]]})
    fams = collections.defaultdict(list)
    for e in scene_entries:
        fams[e["family"]].append(e["id"])

    rig_entries = []
    for stem, rig in sorted(rig_registry.items()):
        if rig is None:
            continue
        used = sum(1 for e in scene_entries if stem in e["rigs"])
        rig_entries.append({
            "stem": stem,
            "mbs": rig["mbs"], "ftx": rig["ftx"],
            "selection_policy": rig["selection_policy"],
            "source_trees_match": rig["source_trees_match"],
            "stats": rig["stats"], "empty": rig["empty"],
            "used_by_scenes": used,
            "png_bytes": sum(t["bytes"] for t in rig["textures"] if t),
        })

    json_total = sum(e["json_bytes"] for e in scene_entries)
    png_logical = sum(e["png_bytes_logical"] for e in scene_entries)
    png_unique = sum(t["bytes"] for t in
                     {t["sha256"]: t for r in rig_registry.values() if r
                      for t in r["textures"] if t}.values())
    manifest = {
        "schema": "odin-sphere-port/bake-all@1",
        "tool": "tools/bake_all.py",
        "version": VERSION,
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "data_root": rel(os.path.abspath(data_root)),
        "scene_root": rel(os.path.abspath(os.path.join(out_root, "scenes"))),
        "selection_policy": SELECTION_POLICY,
        "counts": {
            "scenes": len(scene_entries),
            "rounds": len(rounds),
            "rigs": len(rig_entries),
            "layers": total_layers,
            "quads": total_quads,
            "animated_layers": total_anim,
            "json_bytes": json_total,
            "png_bytes_logical": png_logical,
            "png_bytes_unique": png_unique,
            "bytes": json_total + png_logical,
        },
        "chapters": {
            "rounds": rounds_out,
            "families": [{"family": f, "scenes": sorted(v)}
                         for f, v in sorted(fams.items())],
        },
        "scenes": scene_entries,
        "rigs": rig_entries,
    }
    with open(os.path.join(out_root, "manifest.json"), "w") as fp:
        json.dump(manifest, fp, ensure_ascii=False, separators=(",", ":"))

    # report
    def top(key):
        rows = sorted(scene_entries, key=lambda e: (-e[key], e["id"]))[:10]
        return [{"id": e["id"], key: e[key], "quads": e["quads"],
                 "animated_layers": e["animated_layers"]} for e in rows]

    trans_agg = collections.Counter()
    for r in rig_registry.values():
        if r:
            trans_agg.update(r["stats"]["transform"])
    two_source = sum(1 for r in rig_entries
                     if len(r["mbs"]["candidates"]) > 1)
    instances = sum(len(e["rigs"]) for e in scene_entries)

    report = {
        "schema": "odin-sphere-port/bake-all-report@1",
        "tool": "tools/bake_all.py", "version": VERSION,
        "generated_at": manifest["generated_at"],
        "scenes_total": len(scenes),
        "scenes_ok": len(scene_entries),
        "scenes_failed": len(scenes) - len(scene_entries),
        "failures": failures,
        "decodes": {
            "mbs_instances": instances,
            "unique_rigs": len(rig_entries),
            "decoded_now": decoded_now,
            "warm_cache_reuses": cache_hits,
            "avoided_decodes": instances - len(rig_entries),
        },
        "source_lock": {
            "policy": SELECTION_POLICY,
            "rigs": len(rig_entries),
            "rigs_with_multiple_mbs_sources": two_source,
            "mbs_ftx_tree_mismatch": sum(1 for r in rig_entries
                                         if not r["source_trees_match"]),
            "all_hashed": all(r["mbs"]["sha256"] and r["ftx"]["sha256"]
                              for r in rig_entries),
        },
        "transform_coverage": dict(trans_agg),
        "measurements": {
            "elapsed_sec": round(time.time() - t_start, 2),
            "phases_sec": {
                "discovery": round(t_discovery, 2),
                "decode": round(t_decode, 2),
                "assemble": round(t_assemble, 2),
            },
            "peak_rss_mb": round(peak_rss_mb(), 1),
            "mean_layers_per_scene": round(total_layers / max(1, len(scene_entries)), 2),
            "mean_quads_per_scene": round(total_quads / max(1, len(scene_entries)), 2),
            "mean_textures_per_scene": round(
                sum(e["textures"] for e in scene_entries) / max(1, len(scene_entries)), 2),
            "json_bytes": json_total,
            "png_bytes_logical": png_logical,
            "png_bytes_unique": png_unique,
            "bytes_logical": json_total + png_logical,
        },
        "top10_by_quads": top("quads"),
        "top10_by_animated_layers": top("animated_layers"),
    }
    with open(os.path.join(out_root, "report.json"), "w") as fp:
        json.dump(report, fp, ensure_ascii=False, indent=2)

    print()
    print("done: ok=%d failed=%d  %.1fs  peak_rss=%.0fMB"
          % (len(scene_entries), len(scenes) - len(scene_entries),
             report["measurements"]["elapsed_sec"],
             report["measurements"]["peak_rss_mb"]))
    print("rigs: unique=%d decoded=%d warm_reuses=%d instances=%d avoided=%d"
          % (len(rig_entries), decoded_now, cache_hits,
             report["decodes"]["mbs_instances"],
             report["decodes"]["avoided_decodes"]))
    print("bytes: json=%.1fMB png_logical=%.1fMB png_unique=%.1fMB"
          % (json_total / 1e6, png_logical / 1e6, png_unique / 1e6))
    print("manifest: %s" % os.path.join(out_root, "manifest.json"))
    print("report:   %s" % os.path.join(out_root, "report.json"))
    if report["scenes_failed"] or failures:
        for f in failures[:10]:
            print("  FAIL %s/%s: %s" % (f.get("scene"), f.get("stage"),
                                        f.get("error")))
    raise SystemExit(0 if not report["scenes_failed"] else 1)


if __name__ == "__main__":
    main()
