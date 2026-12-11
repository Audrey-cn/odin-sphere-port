#!/usr/bin/env python3
"""
verify_scene_transform.py — 独立复核场景包的 s7 变换（不调用 scene_extract.apply_trans）

做法：直接从原始 MBS 重解析每个导出层对应的对象首帧
（track -> time -> key -> s7 trans + quad），用显式 4×4 齐次矩阵
M = T(move) · R_x · R_y · R_z · S(scale)（与 docs/05 的
scale→rotZ→rotY→rotX→move 一致）重算四角，再正交投影到 (x,y)，
与 data/web/scenes/<id>/scene.json 逐角对比。

用法
  python3 -I tools/verify_scene_transform.py
  python3 -I tools/verify_scene_transform.py --scene area03_03
"""

import argparse
import json
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mbs_dump
import osb_probe

TOL = 0.01     # scene.json 保留 3 位小数


def matmul(A, B):
    return [[sum(A[i][k] * B[k][j] for k in range(4)) for j in range(4)]
            for i in range(4)]


def transform(tr):
    """独立实现：返回 s7 的 4×4 矩阵（列向量约定，p' = M @ p）。"""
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
    out = [M[i][0] * x + M[i][1] * y + M[i][3] for i in range(4)]
    return out[0], out[1]      # 正交投影：丢弃 z


def index_rigs(data_root):
    idx = {}
    for dp, _ds, fs in os.walk(data_root):
        for f in fs:
            low = f.lower()
            if low.endswith(".mbs"):
                key = low
                for pfx in ("resd_", "re_"):
                    if key.startswith(pfx):
                        key = key[len(pfx):]
                idx.setdefault(key, []).append(os.path.join(dp, f))
    for v in idx.values():
        v.sort(key=lambda p: (0 if "Odin2_ORSD" in p else 1, p))
    return idx


def rig_list(scene_json, data_root):
    """返回 [(stem, mbs_path)]；stem 含 .mbs（OSB）或不含（单 rig）。"""
    src = scene_json.get("source", "")
    idx = index_rigs(data_root)
    if not src.lower().endswith(".osb"):
        p = idx.get(src.lower())
        return [(os.path.splitext(src)[0], p[0] if p else None)]
    osb = None
    for dp, _ds, fs in os.walk(data_root):
        for f in fs:
            if f.lower() == src.lower() and f.lower().endswith(".osb"):
                osb = os.path.join(dp, f)
    out = []
    for e in osb_probe.parse_table(open(osb, "rb").read(), osb)["entries"]:
        name = e["text"]
        if not name.lower().endswith(".mbs"):
            continue
        base = os.path.basename(name).lower()
        for pfx in ("resd_", "re_"):
            if base.startswith(pfx):
                base = base[len(pfx):]
        p = idx.get(base)
        out.append((base, p[0] if p else None))
    return out


def display_name(obj):
    return obj["name"] if obj["name"] else "obj%02d" % obj["i"]


def raw_quads(sect, obj):
    tr = sect["track"][obj["track_id"]]
    t = sect["time"][tr["time_id"]]
    key = sect["key"][t["key_id"]]
    trr = sect["trans"][t["trans_id"]]
    M = transform(trr)
    quads = []
    for j in range(key["layer_set"], key["layer_set"] + key["layer_no"]):
        L = sect["layer"][j]
        q = sect["quad"][L["s2_id"]]
        pts = [apply(M, p) for p in q["dst"]]
        quads.append({
            "dst": [[round(x, 3), round(y, 3)] for x, y in pts],
            "uv": [[round(x, 3), round(y, 3)] for x, y in q["uv"]],
        })
    return trr, quads


def layer_source(layer_name, rigs, single):
    """把导出层名映射回 (rig_stem, 显示名)。"""
    if single:
        nm = layer_name
        for pfx in ("BG_", "MID_", "FG_"):
            if nm.startswith(pfx):
                nm = nm[len(pfx):]
                break
        return None, nm
    for stem, _p in rigs:
        if layer_name.startswith(stem + "_"):
            nm = layer_name[len(stem) + 1:]
            for pfx in ("BG_", "MID_", "FG_"):
                if nm.startswith(pfx):
                    nm = nm[len(pfx):]
                    break
            return stem, nm
    return None, None


def check_scene(sid, scene_dir, rigs, data_root):
    data = json.load(open(os.path.join(scene_dir, "scene.json")))
    single = not data.get("source", "").lower().endswith(".osb")
    sect_cache, obj_cache = {}, {}
    errs, nq, maxd = [], 0, 0.0
    rig_stats = []
    for stem, path in rigs:
        if path is None:
            errs.append("缺 rig: %s" % stem)
            continue
        sect = mbs_dump.parse_mbs(open(path, "rb").read(), path)["sect"]
        sect_cache[stem] = sect
        obj_cache[stem] = {display_name(o): o for o in sect["obj"]}
        ts = sect["trans"]
        nx = sum(1 for t in ts if abs(t["rotate"][0]) > 1e-6)
        ny = sum(1 for t in ts if abs(t["rotate"][1]) > 1e-6)
        mr = max((max(abs(t["rotate"][0]), abs(t["rotate"][1])) for t in ts),
                 default=0.0)
        rig_stats.append((stem, len(ts), nx, ny, math.degrees(mr)))

    for li, layer in enumerate(data["layers"]):
        stem, nm = layer_source(layer["name"], rigs, single)
        key = stem if not single else rigs[0][0]
        if key not in obj_cache or nm not in obj_cache[key]:
            errs.append("层[%d] %r 找不到源对象" % (li, layer["name"]))
            continue
        obj = obj_cache[key][nm]
        trr, want = raw_quads(sect_cache[key], obj)
        if trr["rotate"][0] != 0 or trr["rotate"][1] != 0:
            rig_stats.append(("  exported %s/%s" % (key, nm), 0, 0, 0,
                              math.degrees(max(abs(trr["rotate"][0]),
                                               abs(trr["rotate"][1])))))
        got = layer["quads"]
        if len(got) != len(want):
            errs.append("层[%d] %r quad 数 %d != %d"
                        % (li, layer["name"], len(got), len(want)))
            continue
        for qi, (g, w) in enumerate(zip(got, want)):
            nq += 1
            if g["uv"] != w["uv"]:
                errs.append("层[%d] %r quad%d UV 不一致" % (li, layer["name"], qi))
            for ci in range(4):
                d = math.hypot(g["dst"][ci][0] - w["dst"][ci][0],
                               g["dst"][ci][1] - w["dst"][ci][1])
                maxd = max(maxd, d)
                if d > TOL:
                    errs.append("层[%d] %r quad%d 角%d 差 %.3f"
                                % (li, layer["name"], qi, ci, d))

    print("  [%s] layers=%d quads=%d max_corner_delta=%.3fpx diffs=%d %s"
          % (sid, len(data["layers"]), nq, maxd, len(errs),
             "PASS" if not errs else "FAIL"))
    for stem, nt, nx, ny, mr in rig_stats:
        tag = "" if stem.startswith("  ") else "rig "
        print("    %s%-24s trans=%-3d rotX!=0 %-2d rotY!=0 %-2d max|X,Y|=%.1fdeg"
              % (tag, stem, nt, nx, ny, mr))
    for e in errs[:12]:
        print("    - " + e)
    return not errs


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--scenes", default="data/web/scenes")
    ap.add_argument("--data-root", default="data/dump")
    ap.add_argument("--scene", action="append", default=None,
                    help="只查指定场景 id（可重复）")
    args = ap.parse_args()

    ids = args.scene or sorted(
        d for d in os.listdir(args.scenes)
        if os.path.exists(os.path.join(args.scenes, d, "scene.json")))
    ok = True
    for sid in ids:
        sd = os.path.join(args.scenes, sid)
        data = json.load(open(os.path.join(sd, "scene.json")))
        rigs = rig_list(data, args.data_root)
        print("%s  source=%s rigs=%d" % (sid, data.get("source"), len(rigs)))
        ok = check_scene(sid, sd, rigs, args.data_root) and ok
    print("RESULT: %s" % ("PASS" if ok else "FAIL"))
    raise SystemExit(0 if ok else 1)


if __name__ == "__main__":
    main()
