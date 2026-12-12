#!/usr/bin/env python3
"""
stage_map.py — 检验 stage 空间（OSB payload 地面/门线/道具）与导出的 mbs 局部
scene.json 之间是否存在可用的平移/缩放变换（纯标准库）。

结论（docs/19-舞台与世界坐标.md）：不存在可用的 per-scene 或 per-rig 自动变换。
本工具输出证据与反例：`data/work/stage_map/stage_to_scene.json` 为 null，
每个场景另存一份 `data/work/stage_map/samples/<Area>.json`。

三类检验
  A. 场景级：stage_rect ↔ scene bounds 的纯平移 / 各轴仿射，统计道具+门线点
     落入 bounds 的比例与越界误差。
  B. 顶点级：让某个 rig 的全部 quad 顶点同时平移 (dx,dy)，数有多少顶点在
     1px 内落到 stage 地面/门线采样点（投票 + 随机偏移零假设）。
  C. 边缘级：允许 uniform scale s + 平移，把 rig 的近水平 quad 边端点对到
     stage 地面线段端点，统计同时命中的边数。score>=3 且覆盖 30% 才判可用。

用法
  python3 -I tools/stage_map.py [-o data/work/stage_map]
  python3 -I tools/stage_map.py --scene Area30:path/to/scene.json ...
"""

import argparse
import collections
import glob
import json
import math
import os
import random

FLOOR_MIN_LEN = 25.0     # 近水平边最短长度（px）
SLOPE_TOL = 1.5          # |dy| 容差（近水平）
MATCH_TOL = 2.0          # 端点匹配容差（px）
SAMPLE_STEP = 4.0        # stage 线采样步长
S_RANGE = (0.4, 2.5)     # 允许的 uniform scale 范围


def load_payload(path):
    j = json.load(open(path))
    return {
        "stage_rect": j.get("stage_rect"),
        "floors": [(f["a"], f["b"]) for f in j.get("floors", [])],
        "records": [r for r in j.get("records", []) if r.get("coords")],
        "source": j.get("source"),
    }


def load_scene(path):
    j = json.load(open(path))
    rigs = collections.defaultdict(list)
    for l in j["layers"]:
        nm = l["name"]
        stem = nm.split(".mbs_")[0] if ".mbs_" in nm else nm.split("_")[0]
        for q in l["quads"]:
            rigs[stem].append(q["dst"])
    return j, rigs


def near_horizontal_edges(quads, min_len=FLOOR_MIN_LEN):
    out = []
    for d in quads:
        for i in range(4):
            a, b = d[i], d[(i + 1) % 4]
            if abs(b[1] - a[1]) <= SLOPE_TOL and abs(b[0] - a[0]) >= min_len:
                out.append((a, b))
    # 去重（同一对端点可能来自相邻 quad 的共享边）
    uniq = []
    for a, b in out:
        dup = False
        for c, e in uniq:
            if (abs(a[0] - c[0]) < 0.05 and abs(a[1] - c[1]) < 0.05 and
                    abs(b[0] - e[0]) < 0.05 and abs(b[1] - e[1]) < 0.05):
                dup = True
                break
        if not dup:
            uniq.append((a, b))
    return uniq


def sample_segments(segs, step=SAMPLE_STEP):
    pts = []
    for a, b in segs:
        L = math.hypot(b[0] - a[0], b[1] - a[1])
        n = max(1, int(L / step))
        for i in range(n + 1):
            t = i / n
            pts.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
    return pts


def record_points(payload):
    pts = []
    for r in payload["records"]:
        c = r["coords"]
        if c["type"] == "transform":
            pts.append((r["name"], c["pos"]))
        elif c["type"] == "segment":
            pts.append((r["name"] + ".a", c["a"]))
            pts.append((r["name"] + ".b", c["b"]))
    return pts


def inside(bounds, x, y):
    return (bounds["x1"] <= x <= bounds["x2"] and
            bounds["y_top"] <= y <= bounds["y_bottom"])


def containment(bounds, pts, sx=1.0, sy=1.0, tx=0.0, ty=0.0):
    hit = 0
    errs = []
    for _, (x, y) in pts:
        X, Y = x * sx + tx, y * sy + ty
        if inside(bounds, X, Y):
            hit += 1
        dx = max(0.0, bounds["x1"] - X, X - bounds["x2"])
        dy = max(0.0, bounds["y_top"] - Y, Y - bounds["y_bottom"])
        errs.append(math.hypot(dx, dy))
    return {"inside": hit, "total": len(pts),
            "max_err": max(errs) if errs else 0.0,
            "mean_err": sum(errs) / len(errs) if errs else 0.0}


def translation_vote(rig_quads, stage_pts, null_trials=40):
    """同一平移下 rig 顶点落到 stage 采样点的票数 + 随机偏移零假设。"""
    verts = list({(round(x, 2), round(y, 2)) for d in rig_quads for x, y in d})
    grid = set((round(x, 1), round(y, 1)) for x, y in stage_pts)
    votes = collections.Counter()
    for vx, vy in verts:
        for sx, sy in stage_pts:
            votes[(round(sx - vx), round(sy - vy))] += 1
    (dx, dy), vote_n = votes.most_common(1)[0]
    exact = sum(1 for vx, vy in verts
                if (round(vx + dx, 1), round(vy + dy, 1)) in grid)
    rng = random.Random(0x5EED)
    null = []
    xs = [x for x, _ in stage_pts]
    ys = [y for _, y in stage_pts]
    for _ in range(null_trials):
        ddx = rng.randint(int(min(xs)) - 2000, int(max(xs)) + 2000)
        ddy = rng.randint(int(min(ys)) - 500, int(max(ys)) + 500)
        null.append(sum(1 for vx, vy in verts
                        if (round(vx + ddx, 1), round(vy + ddy, 1)) in grid))
    return {"vertices": len(verts), "dx": dx, "dy": dy, "votes": vote_n,
            "exact_1px": exact, "null_mean": sum(null) / len(null),
            "null_max": max(null)}


def similarity_fit(rig_edges, stage_hsegs):
    """s+平移 把 rig 近水平边端点对到 stage 地面线段端点；返回最佳命中边数。"""
    stage_endpoints = set()
    for a, b in stage_hsegs:
        stage_endpoints.add((round(a[0], 1), round(a[1], 1)))
        stage_endpoints.add((round(b[0], 1), round(b[1], 1)))
    best = (0, None, None, None)
    for ra, rb in rig_edges:
        lr = math.hypot(rb[0] - ra[0], rb[1] - ra[1])
        if lr <= 0:
            continue
        for sa, sb in stage_hsegs:
            ls = math.hypot(sb[0] - sa[0], sb[1] - sa[1])
            if ls <= 0:
                continue
            s = ls / lr
            if not (S_RANGE[0] <= s <= S_RANGE[1]):
                continue
            for flip in (False, True):
                s0 = sa if not flip else sb
                dx = s0[0] - ra[0] * s
                dy = s0[1] - ra[1] * s
                score = 0
                for a, b in rig_edges:
                    A = (round(a[0] * s + dx, 1), round(a[1] * s + dy, 1))
                    B = (round(b[0] * s + dx, 1), round(b[1] * s + dy, 1))
                    if A in stage_endpoints and B in stage_endpoints:
                        score += 1
                        if score > best[0]:
                            best = (score, s, dx, dy)
    return {"score": best[0],
            "scale": None if best[1] is None else round(best[1], 4),
            "dx": None if best[2] is None else round(best[2], 1),
            "dy": None if best[3] is None else round(best[3], 1),
            "edges": len(rig_edges)}


def analyse(area, scene_path, payload_path):
    payload = load_payload(payload_path)
    scene, rigs = load_scene(scene_path)
    bounds = scene["bounds"]
    rect = payload["stage_rect"]
    stw = rect["x2"] - rect["x1"]
    sth = rect["y2"] - rect["y1"]
    scw = bounds["x2"] - bounds["x1"]
    sch = bounds["y_bottom"] - bounds["y_top"]
    pts = record_points(payload)

    trans = containment(bounds, pts,
                        tx=bounds["x1"] - rect["x1"],
                        ty=bounds["y_top"] - rect["y1"])
    sx, sy = scw / stw, sch / sth
    affine = containment(bounds, pts, sx=sx, sy=sy,
                         tx=bounds["x1"] - rect["x1"] * sx,
                         ty=bounds["y_top"] - rect["y1"] * sy)
    affine.update({"sx": round(sx, 3), "sy": round(sy, 3),
                   "anisotropy": round(max(sx, sy) / min(sx, sy), 2)})

    stage_lines = payload["floors"] + [
        (r["coords"]["a"], r["coords"]["b"])
        for r in payload["records"] if r["coords"]["type"] == "segment"]
    stage_hsegs = [(a, b) for a, b in payload["floors"]
                   if abs(b[1] - a[1]) <= SLOPE_TOL and abs(b[0] - a[0]) >= FLOOR_MIN_LEN]
    stage_pts = sample_segments(stage_lines)

    per_rig = []
    usable = False
    for stem, quads in sorted(rigs.items()):
        edges = near_horizontal_edges(quads)
        vote = translation_vote(quads, stage_pts)
        sim = similarity_fit(edges, stage_hsegs)
        if sim["score"] >= 3 and sim["score"] >= 0.3 * max(1, sim["edges"]):
            usable = True
        per_rig.append({"rig": stem, "quads": len(quads), "vertices": vote["vertices"],
                        "near_horizontal_edges": len(edges),
                        "translation_vote": {k: vote[k] for k in
                                             ("dx", "dy", "votes", "exact_1px",
                                              "null_mean", "null_max")},
                        "similarity": sim})

    handfit = None
    if area == "Area30":
        # 人工核对：area30.mbs BG 层的底边与 stage 地面线端点对：s=0.9844,
        # (dx,dy)=(420.6,-100.9)。只覆盖该 rig，不能当场景级变换。
        cand = None
        for r in per_rig:
            if r["rig"] == "area30" and r["similarity"]["score"] >= 1:
                cand = r["similarity"]
                break
        if cand:
            s, dx, dy = cand["scale"], cand["dx"], cand["dy"]
            mapped = [(n, ((x - dx) / s, (y - dy) / s)) for n, (x, y) in pts]
            handfit = {
                "source": "area30 rig BG 底边 ↔ stage 地面线",
                "direction": "stage→scene: local = (stage - t) / s",
                "scale": s, "tx": dx, "ty": dy,
                "record_containment": containment(bounds, mapped),
                "scope": "仅 area30 rig；alice/area30_2 rig 未放置",
                "confidence": "low",
            }

    verdict = ("usable" if usable else
               "no_consistent_transform")
    return {
        "payload": payload_path,
        "scene": scene_path,
        "scene_id": scene.get("id"),
        "stage_rect": rect,
        "scene_bounds": bounds,
        "width_ratio": round(stw / scw, 3),
        "height_ratio": round(sth / sch, 3),
        "translation_only": trans,
        "affine_anisotropic": affine,
        "per_rig": per_rig,
        "handfit_candidate": handfit,
        "stage_to_scene": None,
        "verdict": verdict,
    }


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("-o", "--out", default="data/work/stage_map")
    ap.add_argument("--scene", action="append", default=[],
                    help="Area:scene.json（可多次）；默认三张已导场景")
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)

    pairs = []
    for spec in args.scene:
        area, path = spec.split(":", 1)
        pairs.append((area, path))
    if not pairs:
        for area, sph in (("Area01_01", "data/web/scenes/area01_01/scene.json"),
                          ("Area03_03", "data/web/scenes/area03_03/scene.json"),
                          ("Area30", "data/web/scenes/area30/scene.json")):
            if os.path.exists(sph):
                pairs.append((area, sph))
    if not pairs:
        ap.error("no scene.json found")

    scenes = {}
    samples = os.path.join(args.out, "samples")
    os.makedirs(samples, exist_ok=True)
    for area, sph in pairs:
        pp = os.path.join("data/work/osb_payload", area + ".json")
        if not os.path.exists(pp):
            print("skip %s: missing %s" % (area, pp))
            continue
        rec = analyse(area, sph, pp)
        scenes[area] = rec
        with open(os.path.join(samples, area + ".json"), "w") as f:
            json.dump(rec, f, ensure_ascii=False, indent=1)
        print("%-10s verdict=%s  affine(sx=%.3f,sy=%.3f)  max_sim_score=%d/%d  max_vote=%d"
              % (area, rec["verdict"],
                 rec["affine_anisotropic"]["sx"], rec["affine_anisotropic"]["sy"],
                 max((r["similarity"]["score"] for r in rec["per_rig"]), default=0),
                 max((r["near_horizontal_edges"] for r in rec["per_rig"]), default=0),
                 max((r["translation_vote"]["votes"] for r in rec["per_rig"]), default=0)))

    summary = {
        "scenes": len(scenes),
        "usable_transforms": sum(1 for r in scenes.values() if r["verdict"] == "usable"),
        "handfit_candidates": sum(1 for r in scenes.values()
                                  if r["handfit_candidate"]),
        "max_similarity_score": max((r["similarity"]["score"]
                                     for s in scenes.values() for r in s["per_rig"]),
                                    default=0),
        "max_translation_vote": max((r["translation_vote"]["votes"]
                                     for s in scenes.values() for r in s["per_rig"]),
                                    default=0),
    }
    out = {
        "schema": "stage-map@1",
        "note": ("stage 空间存在且自洽（payload 地面/门线/道具、ORB 门户点），"
                 "但 mbs rig 的放置变换不在已解容器中；本文件不给运行时变换。"),
        "summary": summary,
        "scenes": scenes,
    }
    with open(os.path.join(args.out, "stage_to_scene.json"), "w") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    print("summary:", json.dumps(summary, ensure_ascii=False))


if __name__ == "__main__":
    main()
