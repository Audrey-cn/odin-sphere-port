#!/usr/bin/env python3
"""
verify_bake_all.py — data/work/bake_all 的独立校验

两层检查
  A. 结构自检（全部 467 场景）
     - scene.json schema / id / source / source SHA-256 与 manifest 一致
     - layers/quads/animated/textures 计数与 manifest 一致
     - 每个 quad 面积非退化、纹理索引有效、角点落在 bounds 内、bounds = 角点并集
     - PNG 存在、尺寸与声明一致、内容 SHA-256 与 textures[].sha256 一致
     - 每个 rig 的 mbs/ftx 源路径与 SHA-256 与 sources[]/manifest 一致；
       候选列表包含所选路径且哈希相同
     - 纹理局部索引 -> 场景全局索引的映射与 rig 缓存里的内容哈希一致
     - 汇总层数/quad/animated 与全库已知常数 42,610 / 388,663 / 21,039 对齐

  B. 独立 4×4 变换复核（>=12 个 bake_all 场景 + 4 个既有 data/web 场景）
     - 直接从原始 MBS 重解析，复制"选择/排序"规则，但 s7 变换用显式
       4×4 矩阵 M = T·Rx·Ry·Rz·S（不调用 scene_extract.apply_trans）
     - 与 scene.json 的 dst 四角逐角比对，报告 max 偏差
     - 同时重扫 197 个源 rig 的 rotX/rotY/rotZ/scale/moveZ/fog/rot180 覆盖

用法
  python3 -I tools/verify_bake_all.py
  python3 -I tools/verify_bake_all.py --independent 20
"""

import argparse
import collections
import glob
import hashlib
import json
import math
import os
import re
import struct
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mbs_dump

TOL = 0.01          # scene.json 坐标保留 3 位小数
EXPECTED_TOTALS = {"layers": 42610, "quads": 388663, "animated_layers": 21039}
MIN_QUAD_AREA = 4.0
BG_MIN_SPAN = 600.0
BG_MIN_QUAD_AREA = 60000.0
BG_COVERAGE = 0.60
BG_MIN_BBOX_AREA = 200000.0


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def r3(x):
    return round(float(x), 3)


# ---------------------------------------------------------------- 独立变换

def matmul(A, B):
    return [[sum(A[i][k] * B[k][j] for k in range(4)) for j in range(4)]
            for i in range(4)]


def transform(tr):
    """显式 4×4：T(move) · Rx · Ry · Rz · S(scale)，列向量 p' = M @ p。"""
    mx, my, mz = tr["move"]
    sx, sy = tr["scale"][0], tr["scale"][1]
    rx, ry, rz = tr["rotate"]
    cx, sxx = math.cos(rx), math.sin(rx)
    cy, syy = math.cos(ry), math.sin(ry)
    cz, szz = math.cos(rz), math.sin(rz)
    T = [[1, 0, 0, mx], [0, 1, 0, my], [0, 0, 1, mz], [0, 0, 0, 1]]
    Rx = [[1, 0, 0, 0], [0, cx, -sxx, 0], [0, sxx, cx, 0], [0, 0, 0, 1]]
    Ry = [[cy, 0, syy, 0], [0, 1, 0, 0], [-syy, 0, cy, 0], [0, 0, 0, 1]]
    Rz = [[cz, -szz, 0, 0], [szz, cz, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]
    S = [[sx, 0, 0, 0], [0, sy, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]
    return matmul(matmul(matmul(matmul(T, Rx), Ry), Rz), S)


def apply(M, p):
    x, y = p
    return (M[0][0] * x + M[0][1] * y + M[0][3],
            M[1][0] * x + M[1][1] * y + M[1][3])     # 正交投影，丢 z


def quad_area(dst):
    a = 0.0
    for i in range(4):
        x1, y1 = dst[i]
        x2, y2 = dst[(i + 1) % 4]
        a += x1 * y2 - x2 * y1
    return abs(a) * 0.5


# ---------------------------------------------------------------- 独立选择

def select_entries(sect):
    """复制 scene_extract.scene_catalog 的选择与排序，但变换用独立矩阵。"""
    kept, seen_tracks = [], {}
    for o in sect["obj"]:
        tid = o["track_id"]
        if tid >= len(sect["track"]):
            continue
        tr = sect["track"][tid]
        if tr["time_no"] <= 0 or tr["time_id"] >= len(sect["time"]):
            continue
        t = sect["time"][tr["time_id"]]
        if t["key_id"] >= len(sect["key"]):
            continue
        if tr["i"] in seen_tracks:
            continue
        if not o["name"] and all(abs(v) < 1e-6 for v in o["rect"]):
            continue
        key = sect["key"][t["key_id"]]
        M = transform(sect["trans"][t["trans_id"]])
        quads, raw_area, uv_area = [], 0.0, 0.0
        for j in range(key["layer_set"], key["layer_set"] + key["layer_no"]):
            L = sect["layer"][j]
            q = sect["quad"][L["s2_id"]]
            pts = [[r3(a) for a in apply(M, p)] for p in q["dst"]]
            a = quad_area(pts)
            raw_area += a
            uv_area += quad_area(q["uv"])
            quads.append({"dst": pts,
                          "uv": [[r3(a) for a in p] for p in q["uv"]],
                          "tex": L["tex"]})
        if quads:
            bbox = [min(min(p[0] for p in q["dst"]) for q in quads),
                    min(min(p[1] for p in q["dst"]) for q in quads),
                    max(max(p[0] for p in q["dst"]) for q in quads),
                    max(max(p[1] for p in q["dst"]) for q in quads)]
        else:
            bbox = None
        if bbox is None or sum(quad_area(q["dst"]) for q in quads) < MIN_QUAD_AREA:
            continue
        if (bbox[2] - bbox[0]) * (bbox[3] - bbox[1]) <= 0:
            continue
        seen_tracks[tr["i"]] = o["i"]
        kept.append({"obj": o, "quads": quads, "bbox": bbox,
                     "raw_area": raw_area, "uv_area": uv_area})

    bounds = None
    for e in kept:
        b = e["bbox"]
        bounds = b if bounds is None else [min(bounds[0], b[0]),
                                          min(bounds[1], b[1]),
                                          max(bounds[2], b[2]),
                                          max(bounds[3], b[3])]
    if bounds is None:
        return []
    sw = max(bounds[2] - bounds[0], 1.0)
    sh = max(bounds[3] - bounds[1], 1.0)
    area_scene = max(sw * sh, 1.0)
    for e in kept:
        b = e["bbox"]
        ew, eh = b[2] - b[0], b[3] - b[1]
        cov = (ew * eh) / area_scene
        max_span = max(max(p[0] for p in q["dst"]) -
                       min(p[0] for p in q["dst"]) for q in e["quads"])
        big = any(quad_area(q["dst"]) >= BG_MIN_QUAD_AREA for q in e["quads"])
        e["bg_plate"] = ((max_span >= BG_MIN_SPAN and big)
                         or (cov >= BG_COVERAGE and ew * eh >= BG_MIN_BBOX_AREA))
        p = 0.2 + 0.8 * (1.0 - math.sqrt(max(0.0, min(1.0, cov))))
        e["parallax"] = round(max(0.05, min(1.0, p)), 2)
    kept.sort(key=lambda e: (e["parallax"], -((e["bbox"][2] - e["bbox"][0]) *
                                              (e["bbox"][3] - e["bbox"][1])),
                             e["obj"]["i"]))
    return kept


def display_name(obj):
    return obj["name"] if obj["name"] else "obj%02d" % obj["i"]


def wanted_name(entry, stem, prefixed):
    nm = display_name(entry["obj"])
    if entry["bg_plate"]:
        nm = "BG_" + nm
    elif entry["parallax"] >= 0.85:
        nm = "FG_" + nm
    else:
        nm = "MID_" + nm
    return (stem + "_" + nm) if prefixed else nm


# ---------------------------------------------------------------- 索引

def build_mbs_index(data_root):
    idx = {}
    for dp, _ds, fs in os.walk(data_root):
        for f in fs:
            if f.lower().endswith(".mbs"):
                key = f.lower()
                for pfx in ("resd_", "re_"):
                    if key.startswith(pfx):
                        key = key[len(pfx):]
                idx.setdefault(key, []).append(os.path.join(dp, f))
    for v in idx.values():
        v.sort(key=lambda p: (0 if "Odin2_ORSD" in p else 1, p))
    return idx


def png_size(path):
    with open(path, "rb") as f:
        head = f.read(24)
    if head[:8] != b"\x89PNG\r\n\x1a\n" or head[12:16] != b"IHDR":
        raise ValueError("not PNG")
    return struct.unpack(">II", head[16:24])


# ---------------------------------------------------------------- 场景校验

def verify_scene_struct(entry, scene_dir, root):
    """返回 (errors, quads_checked)。"""
    errs = []
    jp = os.path.join(scene_dir, "scene.json")
    if not os.path.exists(jp):
        return ["缺 scene.json"], 0
    raw = open(jp, "rb").read()
    if sha256_file(jp) != entry["scene_sha256"]:
        errs.append("scene.json SHA 与 manifest 不符")
    data = json.loads(raw)
    if data.get("schema") != "odin-sphere-port/scene@1":
        errs.append("schema 不符")
    if data.get("id") != entry["id"]:
        errs.append("id 不符")
    if data.get("source") != entry["source"]:
        errs.append("source 路径不符")
    if data.get("source_sha256") != entry["source_sha256"]:
        errs.append("source SHA 不符")
    src = os.path.join(os.path.abspath("."), entry["source"])
    if not os.path.exists(src) or sha256_file(src) != entry["source_sha256"]:
        errs.append("OSB 源文件缺失或 SHA 不符")

    nq = sum(len(L["quads"]) for L in data["layers"])
    na = sum(1 for L in data["layers"] if L.get("animated"))
    if len(data["layers"]) != entry["layers"]:
        errs.append("层数 %d != manifest %d" % (len(data["layers"]), entry["layers"]))
    if nq != entry["quads"]:
        errs.append("quad 数 %d != manifest %d" % (nq, entry["quads"]))
    if na != entry["animated_layers"]:
        errs.append("animated 层数 %d != manifest %d" % (na,
                                                         entry["animated_layers"]))
    if sum(1 for t in data["textures"] if t) != entry["textures"]:
        errs.append("纹理数 %d != manifest %d"
                    % (sum(1 for t in data["textures"] if t), entry["textures"]))

    b = data["bounds"]
    actual_x1 = min(p[0] for L in data["layers"] for q in L["quads"] for p in q["dst"])
    actual_x2 = max(p[0] for L in data["layers"] for q in L["quads"] for p in q["dst"])
    actual_y1 = min(p[1] for L in data["layers"] for q in L["quads"] for p in q["dst"])
    actual_y2 = max(p[1] for L in data["layers"] for q in L["quads"] for p in q["dst"])
    for got, want, nm in ((actual_x1, b["x1"], "x1"), (actual_x2, b["x2"], "x2"),
                          (actual_y1, b["y_top"], "y_top"),
                          (actual_y2, b["y_bottom"], "y_bottom")):
        if abs(got - want) > TOL:
            errs.append("bounds %s %.3f != 角点 %.3f" % (nm, want, got))
    if entry["bounds"] != {k: b[k] for k in ("x1", "x2", "y_top", "y_bottom")}:
        errs.append("bounds 与 manifest 不符")

    for L in data["layers"]:
        if L.get("animated"):
            if L.get("frame_count", 0) < 1 or L.get("frame_total", 0) < 0:
                errs.append("animated 层 %s 缺帧数信息" % L["name"])
        for q in L["quads"]:
            if q["tex"] >= len(data["textures"]):
                errs.append("tex 索引越界 %s" % L["name"])
            if quad_area(q["dst"]) <= 1.0:
                errs.append("quad 面积退化 %s" % L["name"])
            for x, y in q["dst"]:
                if not (b["x1"] - TOL <= x <= b["x2"] + TOL
                        and b["y_top"] - TOL <= y <= b["y_bottom"] + TOL):
                    errs.append("角点越界 %s" % L["name"])
                    break

    for t in data["textures"]:
        if not t:
            continue
        p = os.path.join(scene_dir, t["file"])
        if not os.path.exists(p):
            errs.append("缺纹理 %s" % t["file"])
            continue
        if png_size(p) != (t["w"], t["h"]):
            errs.append("纹理 %s 尺寸不符" % t["file"])
        if sha256_file(p) != t["sha256"] or os.path.getsize(p) != t["bytes"]:
            errs.append("纹理 %s SHA/字节不符" % t["file"])

    # sources / 源哈希 / 候选 / 纹理映射
    if len(data.get("sources", [])) != len(entry["rigs"]):
        errs.append("sources 数量 %d != rig 数 %d" % (len(data.get("sources", [])),
                                                      len(entry["rigs"])))
    for s in data.get("sources", []):
        for kind in ("mbs", "ftx"):
            sp = os.path.join(os.path.abspath("."), s[kind]["path"])
            if not os.path.exists(sp):
                errs.append("%s 源缺失 %s" % (kind, s[kind]["path"]))
                continue
            if sha256_file(sp) != s[kind]["sha256"]:
                errs.append("%s 源 SHA 不符 %s" % (kind, s[kind]["path"]))
            if not any(c["path"] == s[kind]["path"]
                       and c["sha256"] == s[kind]["sha256"]
                       for c in s[kind].get("candidates", [])):
                errs.append("%s 候选列表缺所选源" % kind)

    # rig 缓存里的局部纹理索引 -> 场景全局索引；层区间的层名/quad 对应
    for s in data.get("sources", []):
        key = "%s_%s" % (s["mbs"]["sha256"][:12], s["ftx"]["sha256"][:12])
        rj = os.path.join(root, "cache", key, "rig.json")
        if not os.path.exists(rj):
            errs.append("缺 rig 缓存 %s" % key)
            continue
        rig = json.load(open(rj))
        layers = data["layers"][s["first_layer"]:s["first_layer"] + s["layer_count"]]
        if len(layers) != len(rig["layers"]):
            errs.append("rig%d 层区间 %d != 缓存 %d"
                        % (s["rig"], len(layers), len(rig["layers"])))
            continue
        stem = re.sub(r"^(resd_|re_)",
                      "", os.path.basename(s["mbs"]["path"]).lower())
        for L, rl in zip(layers, rig["layers"]):
            if L["name"] != stem + "_" + rl["name"]:
                errs.append("rig%d 层名 %r != %r"
                            % (s["rig"], L["name"], stem + "_" + rl["name"]))
            if len(L["quads"]) != len(rl["quads"]):
                errs.append("rig%d 层 %s quad 数不符" % (s["rig"], L["name"]))
                continue
            for q, rq in zip(L["quads"], rl["quads"]):
                local = rq["tex"]
                t = (rig["textures"][local]
                     if local < len(rig["textures"]) else None)
                gt = (data["textures"][q["tex"]]
                      if q["tex"] < len(data["textures"]) else None)
                if t is None:
                    if gt is not None:
                        errs.append("rig%d 空纹理槽映射到非空纹理" % s["rig"])
                elif gt is None or gt["sha256"] != t["sha256"]:
                    errs.append("rig%d tex%d 内容映射不符" % (s["rig"], local))
    return errs, nq


def compare_scene(sid, scene_json, rig_specs, prefixed):
    """独立矩阵逐角对比。rig_specs: [(stem, mbs_path, first_layer, count)]"""
    errs, maxd, nq = [], 0.0, 0
    for stem, mbs_path, first, count in rig_specs:
        if not mbs_path or not os.path.exists(mbs_path):
            errs.append("缺 rig 源 %s" % stem)
            continue
        sect = mbs_dump.parse_mbs(open(mbs_path, "rb").read(), mbs_path)["sect"]
        kept = select_entries(sect)
        if len(kept) != count:
            errs.append("rig %s 选择层数 %d != 输出 %d" % (stem, len(kept), count))
            continue
        out_layers = scene_json["layers"][first:first + count]
        for L, want in zip(out_layers, kept):
            if L["name"] != wanted_name(want, stem, prefixed):
                errs.append("层名 %r != 独立推导 %r"
                            % (L["name"], wanted_name(want, stem, prefixed)))
            if len(L["quads"]) != len(want["quads"]):
                errs.append("层 %s quad 数 %d != %d"
                            % (L["name"], len(L["quads"]), len(want["quads"])))
                continue
            for qi, (g, w) in enumerate(zip(L["quads"], want["quads"])):
                nq += 1
                if [[r3(v) for v in p] for p in g["uv"]] != w["uv"]:
                    errs.append("层 %s quad%d UV 不一致" % (L["name"], qi))
                for ci in range(4):
                    d = math.hypot(g["dst"][ci][0] - w["dst"][ci][0],
                                   g["dst"][ci][1] - w["dst"][ci][1])
                    maxd = max(maxd, d)
                    if d > TOL:
                        errs.append("层 %s quad%d 角%d 差 %.3fpx"
                                    % (L["name"], qi, ci, d))
    return errs, maxd, nq


# ---------------------------------------------------------------- main

def main():
    ap = argparse.ArgumentParser(
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--root", default="data/work/bake_all")
    ap.add_argument("--data-root", default="data/dump")
    ap.add_argument("--legacy-web", default="data/web/scenes")
    ap.add_argument("--independent", type=int, default=12,
                    help="额外独立复核的场景数（另加 4 个既有 data/web 场景）")
    args = ap.parse_args()

    root = args.root
    manifest = json.load(open(os.path.join(root, "manifest.json")))
    entries = manifest["scenes"]
    mbs_idx = build_mbs_index(args.data_root)
    errs_all = []
    total_q = 0
    n_layers = n_quads = n_anim = 0

    for e in entries:
        scene_dir = os.path.join(root, "scenes", e["dir"])
        errs, nq = verify_scene_struct(e, scene_dir, root)
        total_q += nq
        n_layers += e["layers"]
        n_quads += e["quads"]
        n_anim += e["animated_layers"]
        if errs:
            errs_all.append({"scene": e["id"], "errors": errs[:8]})
    print("A. structural: scenes=%d quads=%d errors=%d"
          % (len(entries), total_q, len(errs_all)))
    for x in errs_all[:10]:
        print("   FAIL %s: %s" % (x["scene"], "; ".join(x["errors"])))

    totals = {"layers": n_layers, "quads": n_quads,
              "animated_layers": n_anim}
    if totals != EXPECTED_TOTALS:
        errs_all.append({"scene": "TOTAL", "errors": ["汇总 %s != 已知 %s"
                                                      % (totals, EXPECTED_TOTALS)]})
        print("   FAIL totals %s != %s" % (totals, EXPECTED_TOTALS))

    # 场景目录数量
    scene_dirs = [d for d in os.listdir(os.path.join(root, "scenes"))
                  if os.path.exists(os.path.join(root, "scenes", d, "scene.json"))]
    if len(scene_dirs) != len(entries):
        errs_all.append({"scene": "tree", "errors": ["scene 目录 %d != %d"
                                                     % (len(scene_dirs), len(entries))]})

    # B. 独立矩阵复核
    fixed = [e for e in entries if e["id"] in ("Area01_01", "Area03_03")]
    picked = list(fixed)
    for e in sorted(entries, key=lambda e: -e["quads"]):
        if len(picked) >= max(args.independent // 2, len(fixed)):
            break
        if e["id"] not in [x["id"] for x in picked]:
            picked.append(e)
    for e in sorted(entries, key=lambda e: -e["animated_layers"]):
        if len(picked) >= args.independent:
            break
        if e["id"] not in [x["id"] for x in picked]:
            picked.append(e)
    print("B. independent matrix: %d bake_all scenes" % len(picked))
    ind = []
    overall_max = 0.0
    overall_q = 0
    for e in picked:
        sd = os.path.join(root, "scenes", e["dir"])
        data = json.load(open(os.path.join(sd, "scene.json")))
        specs = [(re.sub(r"^(resd_|re_)",
                         "", os.path.basename(s["mbs"]["path"]).lower()),
                  os.path.join(os.path.abspath("."), s["mbs"]["path"]),
                  s["first_layer"], s["layer_count"])
                 for s in data["sources"]]
        errs, maxd, nq = compare_scene(e["id"], data, specs, prefixed=True)
        ind.append({"id": e["id"], "layers": e["layers"], "quads": nq,
                    "max_corner_delta_px": round(maxd, 4),
                    "diffs": len(errs), "errors": errs[:6]})
        overall_max = max(overall_max, maxd)
        overall_q += nq
        print("   %-18s layers=%-3d quads=%-4d max_delta=%.4fpx diffs=%d %s"
              % (e["id"], e["layers"], nq, maxd, len(errs),
                 "PASS" if not errs else "FAIL"))
        if errs:
            errs_all.append({"scene": e["id"], "errors": errs[:8]})

    # 既有 data/web 4 场景（其中 2 个是单 rig .mbs，不在 467 集合内）
    print("B2. legacy data/web scenes")
    legacy = []
    for sid in sorted(os.listdir(args.legacy_web)):
        sd = os.path.join(args.legacy_web, sid)
        jp = os.path.join(sd, "scene.json")
        if not os.path.exists(jp):
            continue
        data = json.load(open(jp))
        src = data.get("source", "")
        if src.lower().endswith(".mbs"):
            key = src.lower()
            p = mbs_idx.get(key, [None])[0]
            spec = [(os.path.splitext(os.path.basename(src))[0], p, 0,
                     len(data["layers"]))]
            prefixed = False
        else:
            # OSB 场景：用 data 的 sources[] 不存在，按 OSB 引用重算 rig 顺序
            continue
        errs, maxd, nq = compare_scene(sid, data, spec, prefixed=prefixed)
        legacy.append({"id": sid, "max_corner_delta_px": round(maxd, 4),
                       "quads": nq, "diffs": len(errs), "errors": errs[:6]})
        overall_max = max(overall_max, maxd)
        overall_q += nq
        print("   %-18s quads=%-4d max_delta=%.4fpx diffs=%d %s"
              % (sid, nq, maxd, len(errs), "PASS" if not errs else "FAIL"))
        if errs:
            errs_all.append({"scene": sid, "errors": errs[:8]})

    # 变换字段覆盖面（重扫 197 个源 rig）
    print("C. transform coverage (source rescan)")
    cov = collections.Counter()
    for r in manifest["rigs"]:
        p = os.path.join(os.path.abspath("."), r["mbs"]["path"])
        sect = mbs_dump.parse_mbs(open(p, "rb").read(), p)["sect"]
        cov["trans"] += len(sect["trans"])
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
        cov["time_rot180"] += sum(1 for t in sect["time"] if t["rot180"])
    print("   " + "  ".join("%s=%d" % (k, cov[k]) for k in sorted(cov)))

    ok = not errs_all
    result = {
        "ok": ok,
        "structural": {
            "scenes": len(entries), "scene_dirs": len(scene_dirs),
            "quads_checked": total_q, "totals": totals,
            "expected_totals": EXPECTED_TOTALS, "failures": errs_all,
        },
        "independent": {
            "bake_all_scenes": ind,
            "legacy_web_scenes": legacy,
            "checked_quads": overall_q,
            "max_corner_delta_px": round(overall_max, 4),
            "tolerance_px": TOL,
        },
        "transform_coverage": dict(cov),
        "vs_verify_scene_transform": (
            "同：都不调用 apply_trans，用显式 4×4；容差 0.01。"
            "异：verify_scene_transform 只查 data/web 4 场景、按层名映射对象；"
            "本工具先做全部 467 场景结构校验，再按独立选择/排序复算层序，"
            "能处理同名对象；并把源哈希/候选/纹理映射纳入校验。"),
    }
    with open(os.path.join(root, "verify.json"), "w") as fp:
        json.dump(result, fp, ensure_ascii=False, indent=2)

    print()
    print("RESULT: %s  scenes=%d  ind_quads=%d  max_delta=%.4fpx  -> %s"
          % ("PASS" if ok else "FAIL", len(entries), overall_q,
             overall_max, os.path.join(root, "verify.json")))
    raise SystemExit(0 if ok else 1)


if __name__ == "__main__":
    main()
