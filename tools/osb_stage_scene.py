#!/usr/bin/env python3
"""
osb_stage_scene.py — 按 OSB kind9 实例在 stage 坐标组装整关场景（docs/31）

与 bake_all/osb_assemble 的区别：旧管线把每个 mbs rig 的局部层直接叠在原点；
本工具按 payload kind9 的逐实例 (scale, x, y) 放置 mbs 对象，得到与舞台一致的
世界坐标，并同时导出 kind8 地面平台与 OEB 出生点。

用法：
  python3 -I tools/osb_stage_scene.py data/.../Area01_01.osb -o data/work/stage_scenes
  python3 -I tools/osb_stage_scene.py --all --workers 6
  python3 -I tools/osb_stage_scene.py --respawn     # 只重算出生/门线/bounds
  python3 -I tools/osb_stage_scene.py --selftest
"""

import argparse
from collections import defaultdict
from functools import lru_cache
import glob
import json
import os
import struct
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_routes
import enemy_registry
import orb_payload
import osb_probe          # noqa: E402
import scene_extract     # noqa: E402
import ftex_decode       # noqa: E402
import stage_placement_check as sp   # noqa: E402

DUMP = "data/dump/cpk"

TEST_SCENES = [
    "data/dump/cpk/Odin2_RE/Stage/Endelphia/Area01_01.osb",
    "data/dump/cpk/Odin2_RE/Stage/Nebulapolis/Area03_03.osb",
    "data/dump/cpk/Odin2_RE/Stage/Alice/Area30.osb",
]


def ftx_of(mbs_path):
    """RE 变体 mbs 的同目录 SD_*.ftx；回退同名 .ftx。"""
    base = os.path.basename(mbs_path).replace(".mbs", ".ftx")
    name = "SD_" + base[5:] if base.upper().startswith("RESD_") else base
    p = os.path.join(os.path.dirname(mbs_path), name)
    if os.path.exists(p):
        return p
    p = os.path.splitext(mbs_path)[0] + ".ftx"
    return p if os.path.exists(p) else None


@lru_cache(maxsize=None)
def unique_arrangements(dump):
    """Scene-only play cannot choose among several chapter arrangements."""
    bindings = defaultdict(set)
    for code in build_routes.CHARS.values():
        names = {p.name for pack in build_routes.packs(dump)
                 for p in (pack / "Round" / code).glob("*.orb")}
        for name in names:
            path = build_routes.source("Round/%s/%s" % (code, name), dump)
            data, status = orb_payload.parse_orb(str(path))
            if status != "ok":
                raise ValueError((path, status))
            paths = [p.replace("\\", "/") for p in orb_payload.paths_of(path.read_bytes())[0]]
            for s in data["stages"]:
                ids = s["path_indices"]
                osb = os.path.basename(paths[ids["osb"]])
                bindings[osb].add(paths[ids["oeb"]] if ids["oeb"] is not None else None)
    return {osb: next(iter(refs)) for osb, refs in bindings.items() if len(refs) == 1}


def spawns_for(osb_base, x0, y0, width, dump):
    # A route-specific graph entry always supersedes these standalone defaults.
    oeb = unique_arrangements(dump).get(osb_base)
    if not oeb:
        return []
    units = build_routes.stage_units(oeb, x0, y0, dump)
    spawns = enemy_registry.fixed_spawns(units, width)
    for s in spawns:
        s["source"] = oeb
        if s["y"] >= -60 or s["y"] < -900:
            s["y"] = 0
    return spawns


def floor_datum(floors):
    """datum = 最低的可行走地面（y 最大），保证所有水平地面在运行时 top >= 0。"""
    hz = [(y1 + y2) / 2 for x1, y1, x2, y2 in floors
          if abs(y1 - y2) <= 2.0 and abs(x2 - x1) >= 20]
    return max(hz) if hz else None


def floors_of(data, table):
    out = []
    for nd in sp.payload_nodes(data, table):
        if nd["kind"] != 8 or len(nd["body"]) < 0x22:
            continue
        out.append(struct.unpack_from("<4f", nd["body"], 0x1A))
    return out


def portals_of(data, table, x0, y0):
    """kind11 门线（OSB 舞台坐标，y 向下为正）；落脚点取较低端点。"""
    out = []
    for nd in sp.payload_nodes(data, table):
        if nd["kind"] != 11 or len(nd["body"]) < 0x2A:
            continue
        b = nd["body"]
        name = b[0x08:0x18].split(b"\0", 1)[0].decode("ascii", "replace")
        line = struct.unpack_from("<4f", b, 0x1A)
        pts = [(line[0] - x0, line[1] - y0), (line[2] - x0, line[3] - y0)]
        foot = max(pts, key=lambda p: p[1])
        out.append({"id": name or "PORTAL%02d" % len(out),
                    "line_scene": [[round(p[0], 3), round(p[1], 3)] for p in pts],
                    "foot_scene": [round(foot[0], 3), round(foot[1], 3)]})
    return out


def exits_of(portals, floors, x0, y0):
    out = []
    for p in portals:
        xs = [pt[0] for pt in p["line_scene"]]
        fx, fy = p["foot_scene"]
        if max(xs) - min(xs) < 80:
            x1, x2 = fx - 40, fx + 40
        else:
            x1, x2 = min(xs) - 20, max(xs) + 20
        # 门的 y 坐标与地面线不一定同域；按该 x 的每一层可行走地面各给一条触发带
        wx = fx + x0
        tops = []
        for wx1, wy1, wx2, wy2 in floors:
            if (abs(wy1 - wy2) <= 2.0 and abs(wx2 - wx1) >= 20
                    and min(wx1, wx2) <= wx <= max(wx1, wx2)):
                tops.append((wy1 + wy2) / 2 - y0)
        tops = sorted(set(round(t, 1) for t in tops))
        if tops:
            for t in tops[:6]:
                out.append({"id": p["id"] + "_exit", "x1": round(x1, 2), "x2": round(x2, 2),
                            "y1": round(t - 10, 2), "y2": round(t + 70, 2)})
        else:
            out.append({"id": p["id"] + "_exit", "x1": round(x1, 2), "x2": round(x2, 2),
                        "y1": round(fy - 10, 2), "y2": round(fy + 70, 2)})
    return out


def player_spawn_for(x0, x2, y0, floors, exits):
    """在左端挑一个不在门线里的 x；优先站到 datum 地面，否则站到该 x 最高地面。"""
    width = max(0, x2)
    fallback = None
    for cand in [100.0] + [float(x) for x in range(0, int(width), 100)]:
        if any(e["x1"] <= cand <= e["x2"] for e in exits):
            continue
        wx = cand + x0
        tops = [(y1 + y2) / 2 for x1, y1, x2_, y2 in floors
                if abs(y1 - y2) <= 2.0 and abs(x2_ - x1) >= 20
                and min(x1, x2_) <= wx <= max(x1, x2_)]
        if not tops:
            continue
        near = min(tops, key=lambda t: abs(t - y0))
        if abs(near - y0) <= 32:
            return cand, near - y0
        if fallback is None:
            fallback = (cand, min(tops) - y0)   # 该列最高（y 最小）地面
    return fallback if fallback else (100.0, 0.0)


def build(osb_path, out_root, dump_root=DUMP):
    data = open(osb_path, "rb").read()
    table = osb_probe.parse_table(data, osb_path)
    refs = {e["index"]: e["text"] for e in table["entries"]}
    recs = sp.kind9_records(data, table)
    stage = sp.payload_stage(data, table)[0]
    floors = floors_of(data, table)
    floor = floor_datum(floors)
    if floor is None:
        floor = sp.floor_y(data, table)
    if stage is None:
        raise SystemExit("%s: 无 kind5 舞台矩形" % osb_path)
    x0, y0 = stage[0], (floor if floor is not None else 0)
    level = os.path.splitext(os.path.basename(osb_path))[0]
    out_dir = os.path.join(out_root, level.lower())
    os.makedirs(out_dir, exist_ok=True)

    cat_cache, tex_cache = {}, {}
    textures, layers, seen_tex = [], [], {}
    stats = {"placed": 0, "no_res": 0, "no_obj": 0, "no_tex": 0}

    def catalog(ref):
        if ref not in cat_cache:
            text = refs.get(ref)
            path = sp.find_mbs(text, dump_root) if text else None
            objs, sect = None, None
            if path:
                sect, kept, _bounds, _skipped = scene_extract.scene_catalog(path)
                objs = {e["obj"]["i"]: e for e in kept}
            cat_cache[ref] = (text, path, objs, sect)
        return cat_cache[ref]

    def texmap(path, ref):
        if ref in tex_cache:
            return tex_cache[ref]
        ftx = ftx_of(path)
        m = {}
        if ftx:
            for i, t in enumerate(ftex_decode.decode_texture(open(ftx, "rb").read())):
                if t["img"] is None:
                    continue
                key = (path, i)
                if key not in seen_tex:
                    gi = len(textures)
                    fn = "tex%03d.png" % gi
                    ftex_decode.write_png(os.path.join(out_dir, fn),
                                          t["w"], t["h"], t["img"])
                    textures.append({"file": fn, "w": t["w"], "h": t["h"]})
                    seen_tex[key] = gi
                m[i] = seen_tex[key]
        tex_cache[ref] = m
        return m

    for n, r in enumerate(recs):
        text, path, objs, sect = catalog(r["mbs_ref"])
        if not path:
            stats["no_res"] += 1
            continue
        e = objs.get(r["obj"])
        if not e:
            stats["no_obj"] += 1
            continue
        tm = texmap(path, r["mbs_ref"])
        sx, sy = r["scale"]
        px, py = r["pos"]
        quads = []
        for q in e["quads"]:
            if q["tex"] not in tm:
                stats["no_tex"] += 1
                continue
            quads.append({
                "dst": [[p[0] * sx + px - x0, p[1] * sy + py - y0] for p in q["dst"]],
                "uv": q["uv"],
                "tex": tm[q["tex"]],
                "blend": q["blend"],
                "color": q.get("color", 0xffffffff),
            })
        if not quads:
            continue
        # 轨道多段时间线 → 运行时逐帧动画（keys 原始坐标 + trans + 时序）
        anim = None
        if e.get("animated"):
            a = scene_extract.animation_of(sect, e)
            if a:
                mapped = []
                for kq in a["keys"]:
                    mq = [[q[0], q[1], tm[q[2]], q[3], q[4]] for q in kq if q[2] in tm]
                    if not mq:
                        mapped = None
                        break
                    mapped.append(mq)
                if mapped:
                    anim = {"keys": mapped, "trans": a["trans"], "times": a["times"],
                            "loop": a["loop"],
                            "place": {"sx": sx, "sy": sy,
                                      "x": px - x0, "y": py - y0}}
                    stats["anim"] = stats.get("anim", 0) + 1
        obj = e["obj"]
        nm = obj["name"] or ("obj%02d" % obj["i"])
        if e["bg_plate"]:
            nm = "BG_" + nm
        elif e["parallax"] >= 0.85:
            nm = "FG_" + nm
        else:
            nm = "MID_" + nm
        layers.append({
            "name": "%s_%s_%d" % (os.path.splitext(os.path.basename(text))[0], nm, n),
            "parallax": e["parallax"], "quads": quads,
            **({"anim": anim} if anim else {}),
        })
        stats["placed"] += 1

    # 近水平地面段 → 运行时单向平台（top 为场景数据 y，地面 0）
    platforms = []
    for x1, y1, x2, y2 in floors:
        if abs(y1 - y2) <= 2.0 and abs(x2 - x1) >= 20:
            platforms.append({
                "x1": round(min(x1, x2) - x0, 2),
                "x2": round(max(x1, x2) - x0, 2),
                "top": round((y1 + y2) / 2 - y0, 2),
                "source": "kind8 floor",
            })

    spawns = spawns_for(os.path.basename(osb_path), x0, y0, stage[2] - x0, dump_root)
    portals = portals_of(data, table, x0, y0)
    exits = exits_of(portals, floors, x0, y0)
    spawn_x, spawn_y = player_spawn_for(x0, stage[2] - x0, y0, floors, exits)

    bounds = {
        "x1": 0.0, "x2": round(stage[2] - x0, 1),
        # 少数 stage_rect 不含地面线（如 area53_15），纵向至少包住 floor 0
        "y_top": round(min(stage[1] - y0, 0.0), 1),
        "y_bottom": round(max(stage[3] - y0, 0.0), 1),
    }
    out = {
        "schema": "odin-sphere-port/scene@2",
        "id": level,
        "source": os.path.basename(osb_path),
        "stage": {"rect": [round(v, 3) for v in stage], "floor_y": floor},
        "bounds": bounds,
        "ground_y": 0,
        "layers": layers,
        "textures": textures,
        "platforms": platforms,
        "spawns": spawns,
        "portals": portals,
        "exits": exits,
        "player_spawn": {"x": round(spawn_x, 2), "y": round(spawn_y, 2), "space": "scene",
                         "confidence": "low", "note": "kind9 组装：左端地面，避开门线"},
        "instances": {"kind9": len(recs), **stats},
    }
    json.dump(out, open(os.path.join(out_dir, "scene.json"), "w"),
              ensure_ascii=False, separators=(",", ":"))
    print("%-14s kind9=%3d layers=%4d quads=%5d tex=%3d plat=%2d spawn=%2d bounds=(%.0f..%.0f)"
          % (level, len(recs), len(layers),
             sum(len(L["quads"]) for L in layers), len(textures),
             len(platforms), len(spawns), bounds["x1"], bounds["x2"]))
    return out


def selftest():
    import tempfile
    tmp = tempfile.mkdtemp(prefix="stage_scene_")
    outs = {}
    for p in TEST_SCENES:
        outs[os.path.basename(p)] = build(p, tmp)
    area30 = outs["Area30.osb"]
    assert area30["instances"]["kind9"] == 3, "Area30 kind9 数不符"
    assert area30["instances"]["placed"] == 3, "Area30 实例未全部放置"
    assert area30["instances"]["no_obj"] == 0, "存在对象索引越界"
    for o in outs.values():
        assert o["layers"], "%s 无图层" % o["id"]
        assert o["textures"], "%s 无纹理" % o["id"]
        assert o["bounds"]["x2"] > o["bounds"]["x1"], "%s bounds 退化" % o["id"]
    chair = next(L for L in area30["layers"] if "CHAIR" in L["name"])
    xs = [p[0] for q in chair["quads"] for p in q["dst"]]
    assert abs((min(xs) + max(xs)) / 2 - 497.375) < 20, "Area30 椅子中心偏离 handfit"
    print("SELFTEST: PASS（3 场景、Area30 kind9 3/3 放置、椅子中心接近 handfit）")


def scene_sources(scene_root, dump_root):
    """现有场景目录 → 对应 osb 路径（source 字段优先，缺失时按文件名在 dump 里找）。"""
    out = []
    for d in sorted(os.listdir(scene_root)):
        if d.startswith("stage_preview_") or d.startswith("k9_"):
            continue          # k9_* 是本工具的派生目录，源在旧目录里
        f = os.path.join(scene_root, d, "scene.json")
        if not os.path.isfile(f):
            continue
        src = (json.load(open(f)).get("source") or "").strip()
        if not src.lower().endswith(".osb"):
            continue                      # 两处旧 scene 的 source 是 mbs，无 OSB 可重建
        if os.path.isfile(src):
            out.append((d, src))
            continue
        hits = glob.glob(os.path.join(dump_root, "**", os.path.basename(src)), recursive=True)
        if hits:
            out.append((d, hits[0]))
    return out


def _build_one(job):
    d, path, out_root, dump_root = job
    try:
        o = build(path, out_root, dump_root)
        return {"id": d, "ok": True, "kind9": o["instances"]["kind9"],
                "layers": len(o["layers"]),
                "quads": sum(len(L["quads"]) for L in o["layers"]),
                "tex": len(o["textures"]), "plat": len(o["platforms"]),
                "spawn": len(o["spawns"]), "bounds": o["bounds"]}
    except Exception as e:
        return {"id": d, "ok": False, "error": "%s: %s" % (type(e).__name__, e)}


def respawn_all(scene_root, out_root, dump_root):
    """已生成场景只重算出生/门线/bounds（不重导纹理）。"""
    src = {d: p for d, p in scene_sources(scene_root, dump_root)}
    n = 0
    for d in sorted(os.listdir(out_root)):
        jp = os.path.join(out_root, d, "scene.json")
        p = src.get(d)
        if not p or not os.path.isfile(jp):
            continue
        doc = json.load(open(jp))
        data = open(p, "rb").read()
        table = osb_probe.parse_table(data, p)
        stage = sp.payload_stage(data, table)[0]
        floors = floors_of(data, table)
        floor = floor_datum(floors)
        if floor is None:
            floor = sp.floor_y(data, table)
        if stage is None:
            continue
        x0, y0 = stage[0], (floor if floor is not None else 0)
        old_y0 = (doc.get("stage") or {}).get("floor_y") or 0
        delta = y0 - old_y0
        if delta:
            # 只换 datum：几何/平台整体平移，保持世界位置不变
            for L in doc.get("layers") or []:
                for q in L.get("quads") or []:
                    for pt in q["dst"]:
                        pt[1] = round(pt[1] - delta, 3)
                if L.get("anim"):
                    L["anim"]["place"]["y"] = round(L["anim"]["place"]["y"] - delta, 3)
            for pl in doc.get("platforms") or []:
                pl["top"] = round(pl["top"] - delta, 3)
            doc.setdefault("stage", {})["floor_y"] = floor
        portals = portals_of(data, table, x0, y0)
        exits = exits_of(portals, floors, x0, y0)
        spawn_x, spawn_y = player_spawn_for(x0, stage[2] - x0, y0, floors, exits)
        doc["spawns"] = spawns_for(os.path.basename(p), x0, y0, stage[2] - x0, dump_root)
        doc["portals"] = portals
        doc["exits"] = exits
        doc["bounds"] = {
            "x1": 0.0, "x2": round(stage[2] - x0, 1),
            "y_top": round(min(stage[1] - y0, 0.0), 1),
            "y_bottom": round(max(stage[3] - y0, 0.0), 1),
        }
        doc["player_spawn"] = {"x": round(spawn_x, 2), "y": round(spawn_y, 2),
                               "space": "scene", "confidence": "low",
                               "note": "kind9 组装：左端地面，避开门线"}
        json.dump(doc, open(jp, "w"), ensure_ascii=False, separators=(",", ":"))
        n += 1
    print("RESPAWN: %d scenes updated" % n)


def build_all(scene_root, out_root, dump_root, workers=1):
    jobs = []
    seen = set()
    for d, p in scene_sources(scene_root, dump_root):
        # k9_* 与旧目录可能指向同一 OSB：同一 out 目录只建一次
        od = os.path.join(out_root, os.path.splitext(os.path.basename(p))[0].lower())
        if od in seen:
            continue
        seen.add(od)
        jobs.append((d, p, out_root, dump_root))
    if workers > 1:
        from concurrent.futures import ProcessPoolExecutor
        with ProcessPoolExecutor(max_workers=workers) as ex:
            res = list(ex.map(_build_one, jobs, chunksize=4))
    else:
        res = [_build_one(j) for j in jobs]
    ok = [r for r in res if r["ok"]]
    bad = [r for r in res if not r["ok"]]
    report = {"scenes": len(jobs), "ok": len(ok), "failed": len(bad),
              "layers": sum(r["layers"] for r in ok),
              "quads": sum(r["quads"] for r in ok),
              "textures": sum(r["tex"] for r in ok),
              "platforms": sum(r["plat"] for r in ok),
              "spawns": sum(r["spawn"] for r in ok),
              "failures": bad, "results": ok}
    json.dump(report, open(os.path.join(out_root, "build_report.json"), "w"),
              ensure_ascii=False, indent=1)
    print("ALL: %d scenes, ok=%d failed=%d layers=%d quads=%d tex=%d plat=%d spawn=%d"
          % (report["scenes"], report["ok"], report["failed"], report["layers"],
             report["quads"], report["textures"], report["platforms"], report["spawns"]))
    for r in bad[:10]:
        print("  FAIL", r["id"], r["error"])
    return report


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("osb", nargs="*")
    ap.add_argument("-o", "--out", default="data/work/stage_scenes")
    ap.add_argument("--dump-root", default=DUMP)
    ap.add_argument("--scene-root", default="data/web/scenes")
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--respawn", action="store_true")
    ap.add_argument("--workers", type=int, default=1)
    ap.add_argument("--selftest", action="store_true")
    args = ap.parse_args()
    if args.selftest:
        selftest()
        return
    if args.respawn:
        os.makedirs(args.out, exist_ok=True)
        respawn_all(args.scene_root, args.out, args.dump_root)
        return
    if args.all:
        os.makedirs(args.out, exist_ok=True)
        build_all(args.scene_root, args.out, args.dump_root, args.workers)
        return
    for p in args.osb:
        build(p, args.out, args.dump_root)


if __name__ == "__main__":
    main()
