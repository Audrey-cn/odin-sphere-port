#!/usr/bin/env python3
"""
onelevel_check.py — 只读校验 scene@2 单关数据包（Area30 用）

检查项（容差在下方常量并逐条打印）：
  * 结构：schema/id/bounds/ground_y/layers/textures 必填；引用的纹理文件存在
  * platforms：x1 < x2；top 落在 bounds 纵向范围内
  * spawns/player_spawn：坐标在 bounds 内；x 落在某平台区间（或地面线区间），
    y 与该处最高可站立面之差 ≤ SPAWN_SUPPORT_TOL；null 字段逐项统计
  * portals：门线两端点、落脚点在 bounds 内；落脚点离地面 ≤ PORTAL_GROUND_TOL
  * objective/exits：objective 有文本；出口 x1<x2，区间在 bounds+EXIT_MARGIN 内

用法
  python3 -I tools/onelevel_check.py data/web/scenes/area30
  python3 -I tools/onelevel_check.py data/web/scenes/area30 -o data/work/onelevel/area30_check.json
  python3 -I tools/onelevel_check.py --selftest
"""

import argparse
import json
import os
import sys

SPAWN_SUPPORT_TOL = 50.0   # y 与可站立面允许差（px，scene 数据坐标）
PORTAL_GROUND_TOL = 20.0   # 门落脚点离地允许差
EXIT_MARGIN = 60.0         # 出口区间允许越出 bounds 的余量
EPS = 0.51                 # 平台边界/浮点比较余量


def fail(issues, msg):
    issues.append(msg)


def in_bounds(b, x, y, margin=0.0):
    return (b["x1"] - margin <= x <= b["x2"] + margin and
            b["y_top"] - margin <= y <= b["y_bottom"] + margin)


def support_at(scene, x, y):
    """x 处最高可站立面（scene y，向下为正）；返回 (top, label) 或 (None, None)。"""
    best, label = None, None
    gy = scene.get("ground_y", 0)
    for p in scene.get("platforms", []):
        if p["x1"] - EPS <= x <= p["x2"] + EPS and p["top"] <= y + SPAWN_SUPPORT_TOL:
            if best is None or p["top"] < best:      # 数据 y 越小越高
                best, label = p["top"], p.get("id", "platform")
    # 地面线：由 room_floor 区间给出；没有该平台则任何 x 都有程序化地面
    floor = next((p for p in scene.get("platforms", [])
                  if p.get("id") == "room_floor"), None)
    if floor is None or floor["x1"] - EPS <= x <= floor["x2"] + EPS:
        cand = gy if floor is None else floor["top"]
        if best is None or cand < best:
            best, label = cand, "ground"
    return best, label


def check_scene(scene):
    issues = []
    for k in ("schema", "id", "bounds", "ground_y", "layers", "textures"):
        if k not in scene:
            fail(issues, "missing field: " + k)
    if issues:
        return issues, {}
    b = scene["bounds"]
    for k in ("x1", "x2", "y_top", "y_bottom"):
        if k not in b:
            fail(issues, "bounds missing " + k)
    if not str(scene["schema"]).startswith("odin-sphere-port/scene@"):
        fail(issues, "schema is %r" % scene["schema"])
    if not scene["layers"]:
        fail(issues, "layers empty")
    if not scene["textures"]:
        fail(issues, "textures empty")

    stats = {"platforms": 0, "spawns": 0, "spawns_out": 0, "spawns_null": {},
             "portals": 0, "portals_out": 0, "player_spawn": 0, "exits": 0}

    # platforms
    for p in scene.get("platforms", []):
        stats["platforms"] += 1
        if p["x1"] >= p["x2"]:
            fail(issues, "platform %s: x1 >= x2" % p.get("id"))
        if not (b["y_top"] - EXIT_MARGIN <= p["top"] <= b["y_bottom"] + EXIT_MARGIN):
            fail(issues, "platform %s: top %.1f outside bounds" % (p.get("id"), p["top"]))
        if p.get("confidence") not in ("high", "medium", "low"):
            fail(issues, "platform %s: no confidence label" % p.get("id"))

    # spawns
    for sp in scene.get("spawns", []):
        stats["spawns"] += 1
        for f in ("x", "y", "class_id", "wave", "delay_frames", "name"):
            if sp.get(f) is None:
                stats["spawns_null"][f] = stats["spawns_null"].get(f, 0) + 1
        if sp.get("x") is None or sp.get("y") is None:
            continue                                   # null 已统计并说明
        if not in_bounds(b, sp["x"], sp["y"]):
            stats["spawns_out"] += 1
            fail(issues, "spawn %s: (%.1f,%.1f) outside bounds" %
                 (sp.get("id"), sp["x"], sp["y"]))
        top, label = support_at(scene, sp["x"], sp["y"])
        if top is None or abs(top - sp["y"]) > SPAWN_SUPPORT_TOL:
            fail(issues, "spawn %s: no support at x=%.1f (y=%.1f, nearest=%s)"
                 % (sp.get("id"), sp["x"], sp["y"], label))

    # player spawn
    ps = scene.get("player_spawn")
    if ps:
        stats["player_spawn"] = 1
        if not in_bounds(b, ps["x"], ps["y"]):
            fail(issues, "player_spawn outside bounds")
        top, label = support_at(scene, ps["x"], ps["y"])
        if top is None or abs(top - ps["y"]) > SPAWN_SUPPORT_TOL:
            fail(issues, "player_spawn: no support at x=%.1f" % ps["x"])

    # portals
    gy = scene["ground_y"]
    for po in scene.get("portals", []):
        stats["portals"] += 1
        pts = po.get("line_scene") or []
        if len(pts) != 2:
            fail(issues, "portal %s: line_scene needs 2 points" % po.get("id"))
            continue
        for pt in pts + [po.get("foot_scene") or []]:
            if len(pt) != 2:
                fail(issues, "portal %s: bad point %r" % (po.get("id"), pt))
                continue
            if not in_bounds(b, pt[0], pt[1]):
                stats["portals_out"] += 1
                fail(issues, "portal %s: point (%.1f,%.1f) outside bounds" %
                     (po.get("id"), pt[0], pt[1]))
        foot = po.get("foot_scene") or pts[0]
        top, label = support_at(scene, foot[0], foot[1])
        if abs(top - foot[1]) > PORTAL_GROUND_TOL:
            fail(issues, "portal %s: foot y=%.1f not on ground (%.1f)" %
                 (po.get("id"), foot[1], top))

    # objective / exits
    obj = scene.get("objective")
    text = obj if isinstance(obj, str) else (obj or {}).get("text")
    if not text:
        fail(issues, "objective missing text")
    for ex in scene.get("exits", []) or []:
        stats["exits"] += 1
        if ex.get("x1", 1e9) >= ex.get("x2", -1e9):
            fail(issues, "exit %s: x1 >= x2" % ex.get("id"))
        if not (b["x1"] - EXIT_MARGIN <= ex["x1"] and ex["x2"] <= b["x2"] + EXIT_MARGIN):
            fail(issues, "exit %s: x range outside bounds+margin" % ex.get("id"))
        if "y1" in ex and "y2" in ex and ex["y1"] >= ex["y2"]:
            fail(issues, "exit %s: y1 >= y2" % ex.get("id"))
    if stats["exits"] == 0:
        fail(issues, "no exits")

    return issues, stats


def check_dir(path):
    scene_path = os.path.join(path, "scene.json")
    if not os.path.isfile(scene_path):
        return ["missing " + scene_path], {}
    scene = json.load(open(scene_path))
    issues, stats = check_scene(scene)
    for t in scene.get("textures", []) or []:
        if t and not os.path.isfile(os.path.join(path, t["file"])):
            fail(issues, "texture missing: " + str(t.get("file")))
    return issues, stats


def selftest():
    base = {"schema": "odin-sphere-port/scene@2", "id": "t",
            "bounds": {"x1": -100, "x2": 100, "y_top": -50, "y_bottom": 50},
            "ground_y": 0, "textures": [{"file": "x.png"}],
            "layers": [{"name": "l", "quads": []}],
            "platforms": [{"id": "room_floor", "x1": -100, "x2": 100, "top": 0,
                           "confidence": "high"}],
            "spawns": [{"id": "s", "x": 0, "y": 0.0, "class_id": None}],
            "player_spawn": {"x": 10, "y": 0.0},
            "portals": [{"id": "p", "line_scene": [[-80, 0], [-20, 0]],
                         "foot_scene": [-80, 0]}],
            "objective": {"text": "go"}, "exits": [{"x1": -90, "x2": -10}]}
    ok, _ = check_scene(json.loads(json.dumps(base)))
    assert not ok, ok
    bad = json.loads(json.dumps(base))
    bad["spawns"][0]["y"] = -200.0                    # 空中、无支撑
    problems, _ = check_scene(bad)
    assert problems, "bad scene passed"
    print("selftest ok (good scene PASS, floating spawn FAIL)")


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("scene_dir", nargs="?")
    ap.add_argument("-o", "--out")
    ap.add_argument("--selftest", action="store_true")
    args = ap.parse_args()
    if args.selftest:
        return selftest()
    if not args.scene_dir:
        ap.error("scene_dir required")
    issues, stats = check_dir(args.scene_dir)
    report = {"scene_dir": args.scene_dir,
              "tolerances": {"spawn_support_px": SPAWN_SUPPORT_TOL,
                             "portal_ground_px": PORTAL_GROUND_TOL,
                             "exit_margin_px": EXIT_MARGIN},
              "stats": stats, "issues": issues, "pass": not issues}
    print("scene %s" % args.scene_dir)
    print("platforms=%d spawns=%d (out=%d nulls=%s) portals=%d (out=%d) "
          "player_spawn=%d exits=%d" %
          (stats.get("platforms", 0), stats.get("spawns", 0),
           stats.get("spawns_out", 0), stats.get("spawns_null", {}),
           stats.get("portals", 0), stats.get("portals_out", 0),
           stats.get("player_spawn", 0), stats.get("exits", 0)))
    print("tolerances: spawn_support<=%.0fpx portal_ground<=%.0fpx exit_margin=%.0fpx"
          % (SPAWN_SUPPORT_TOL, PORTAL_GROUND_TOL, EXIT_MARGIN))
    if issues:
        print("FAIL (%d)" % len(issues))
        for m in issues:
            print("  -", m)
    else:
        print("PASS")
    if args.out:
        json.dump(report, open(args.out, "w"), ensure_ascii=False, indent=1)
        print("report:", args.out)
    return 0 if not issues else 1


if __name__ == "__main__":
    sys.exit(main() or 0)
