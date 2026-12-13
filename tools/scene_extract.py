#!/usr/bin/env python3
"""
scene_extract.py — 场景（area）MBS 普查 / 导出为 data/web/scenes/<id>/scene.json

用途
  * report 模式：打印一个 area .mbs 的对象清单、每个对象关键帧的图层数、
    应用对象 transform 后的 dst 包围盒、纹理与"背景层"判定，供取证。
  * export 模式：按 odin-sphere-port/scene@1 契约导出场景包（PNG + scene.json）。

判定约定（实测，详见报告）
  * area mbs 的 s9 对象名多为 "0"/"1"/... 或空串，无法靠名字识别 BG；
    以"应用 s7 transform 后的 dst 包围盒 / 场景总面积"为主线，
    辅以"单 quad 横向跨度 >= 50% 场景宽"与"UV 拉伸比"（dst 面积 / uv 面积）。
  * s9 obj 的 rect 与 transform 后的 quad 包围盒吻合（例：area10_05 obj1
    quad 宽 1430 * scale 1.25 ≈ rect 宽 1830），因此导出时把 trans.move /
    trans.scale / trans.rotate 烘进 dst。
  * 同一 track 被多个空名字、rect 全 0 的对象重复引用（MBS 实例槽），导出时
    只保留第一个；退化 quad（面积 < 4 px²，如 area21 的 1x1）跳过。
  * MBS 不携带 parallax。导出时的 parallax 是按覆盖率推算的估计值：
    parallax = 0.2 + 0.8*(1-sqrt(覆盖率))，覆盖率 = 对象 bbox 面积 / 场景面积；
    按 parallax 升序排列即"远 -> 近"。

用法
  python3 -I tools/scene_extract.py report data/dump/cpk/Odin2_ORSD/area01_01.mbs
  python3 -I tools/scene_extract.py report data/dump/cpk/Odin2_ORSD/area*.mbs
  python3 -I tools/scene_extract.py export data/dump/cpk/Odin2_ORSD/area01_01.mbs \
      -o data/web/scenes
  python3 -I tools/scene_extract.py export <mbs> -o <root> --id my_scene --no-bg-prefix
"""

import argparse
import json
import math
import os
import struct
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ftex_decode
import mbs_dump

# ---------------------------------------------------------------- 基础

MIN_QUAD_AREA = 4.0          # 退化 quad 阈值（px²）
# 背景判据用绝对尺度（角色高约 100~300 px，背景层要明显更大）
BG_MIN_SPAN = 600.0          # 单 quad 横向跨度
BG_MIN_QUAD_AREA = 60000.0   # 单 quad 面积
BG_COVERAGE = 0.60           # 或：覆盖率 >= 该值
BG_MIN_BBOX_AREA = 200000.0  # 且对象 bbox 面积至少这么大


def _f(x):
    return round(float(x), 3)


def quad_area(dst):
    a = 0.0
    for i in range(4):
        x1, y1 = dst[i]
        x2, y2 = dst[(i + 1) % 4]
        a += x1 * y2 - x2 * y1
    return abs(a) * 0.5


def bbox_of(points):
    xs = [p[0] for p in points]
    ys = [p[1] for p in points]
    return [min(xs), min(ys), max(xs), max(ys)]


def bbox_union(a, b):
    if a is None:
        return list(b)
    return [min(a[0], b[0]), min(a[1], b[1]), max(a[2], b[2]), max(a[3], b[3])]


def bbox_size(b):
    return max(0.0, b[2] - b[0]), max(0.0, b[3] - b[1])


def apply_trans(dst, tr):
    """s7 变换：scale→rotZ→rotY→rotX→move，再正交投影回 (x,y)。

    quad 是 z=0 平面上的 2D 精灵；rotX/rotY 把它在三维中转出平面，z 分量
    不做透视（无相机参数），直接丢弃 = 沿 -z 的正交投影（docs/16）。
    """
    mx, my = tr["move"][0], tr["move"][1]
    sx, sy = tr["scale"][0], tr["scale"][1]
    rx, ry, rz = tr["rotate"]
    cz, sz = math.cos(rz), math.sin(rz)
    cy, sy_ = math.cos(ry), math.sin(ry)
    cx, sx_ = math.cos(rx), math.sin(rx)
    out = []
    for x, y in dst:
        x, y = x * sx, y * sy
        x, y = x * cz - y * sz, x * sz + y * cz      # rotZ
        x, z = x * cy, -x * sy_                      # rotY
        y = y * cx - z * sx_                         # rotX
        out.append([_f(x + mx), _f(y + my)])
    return out


# ---------------------------------------------------------------- 解析

def layer_rows(sect, key):
    """key 的图层集合 -> 每个图层的原始记录 + quad。"""
    rows = []
    for j in range(key["layer_set"], key["layer_set"] + key["layer_no"]):
        L = sect["layer"][j]
        q = sect["quad"][L["s2_id"]]
        rows.append((j, L, q))
    return rows


def key_signature(sect, key):
    """用于判断动画：图层集身份 + 第一张 quad 的 dst/uv 量化。"""
    rows = layer_rows(sect, key)
    if not rows:
        return ("empty",)
    j, L, q = rows[0]
    return (key["layer_set"], key["layer_no"],
            tuple(round(v, 1) for p in q["dst"] for v in p),
            tuple(round(v, 1) for p in q["uv"] for v in p))


def animation_of(sect, e):
    """轨道多段时间线 → 运行时动画数据（docs/33 契约）。

    keys:   [[dst4, uv4, tex, blend, color], ...] 原始局部坐标（未 apply_trans）
    trans:  [[moveX, moveY, rotZ, scaleX, scaleY, ?rotX, ?rotY], ...]
    times:  [[keyIdx, transIdx, frames], ...]     按播放顺序
    非平面旋转按 apply_trans 的顺序正交投影。纯 2D 行保留原有五个值。
    """
    tr = e["track"]
    if tr["time_no"] <= 1:
        return None
    keys, kidx, trans, tidx, times = [], {}, [], {}, []
    for k in range(tr["time_no"]):
        ti = tr["time_id"] + k
        if ti >= len(sect["time"]):
            break
        t = sect["time"][ti]
        if t["key_id"] >= len(sect["key"]) or t["trans_id"] >= len(sect["trans"]):
            continue
        key = sect["key"][t["key_id"]]
        trr = sect["trans"][t["trans_id"]]
        if key["layer_set"] + key["layer_no"] > len(sect["layer"]):
            continue
        rows = layer_rows(sect, key)
        if not rows:
            continue
        ki = kidx.get(key["i"])
        if ki is None:
            ki = len(keys)
            keys.append([[[list(p) for p in q["dst"]], [list(p) for p in q["uv"]],
                          L["tex"], L["blend"], q["color"]]
                         for _j, L, q in rows])
            kidx[key["i"]] = ki
        tdi = tidx.get(trr["i"])
        if tdi is None:
            tdi = len(trans)
            rx, ry, rz = trr["rotate"]
            transform = [trr["move"][0], trr["move"][1], rz,
                         trr["scale"][0], trr["scale"][1]]
            if rx or ry:
                transform.extend((rx, ry))
            trans.append(transform)
            tidx[trr["i"]] = tdi
        times.append([ki, tdi, max(1, t["frames"])])
    if not times:
        return None
    if len(keys) == 1 and len(trans) == 1:
        return None
    return {"keys": keys, "trans": trans, "times": times, "loop": 0}


def parse_catalog(mbs_path):
    """把 MBS 解析成场景对象目录（不做去重）。"""
    sect = mbs_dump.parse_mbs(open(mbs_path, "rb").read(), mbs_path)["sect"]
    entries = []
    for o in sect["obj"]:
        if o["track_id"] >= len(sect["track"]):
            entries.append({"obj": o, "skip": "track_id 越界"})
            continue
        tr = sect["track"][o["track_id"]]
        if tr["time_no"] <= 0 or tr["time_id"] >= len(sect["time"]):
            entries.append({"obj": o, "skip": "无时间线段"})
            continue
        first_time = sect["time"][tr["time_id"]]
        if first_time["key_id"] >= len(sect["key"]):
            entries.append({"obj": o, "skip": "key_id 越界"})
            continue
        key = sect["key"][first_time["key_id"]]
        trr = sect["trans"][first_time["trans_id"]]
        rows = layer_rows(sect, key)
        quads = []
        uv_area_sum = 0.0
        raw_dst_area = 0.0
        for j, L, q in rows:
            tdst = apply_trans(q["dst"], trr)
            area = quad_area(tdst)
            raw_dst_area += area
            uv_area_sum += quad_area(q["uv"])
            quads.append({
                "layer_i": j,
                "tex": L["tex"], "blend": L["blend"], "flags": L["flags"],
                "attrib": L["attrib"],
                "dst": tdst, "uv": q["uv"],
                "color": q["color"],
                "area": area,
            })
        bbox = None
        for q in quads:
            bbox = bbox_union(bbox, bbox_of(q["dst"]))
        # 动画：轨道有多段，且 key/trans 变化
        animated = False
        if tr["time_no"] > 1:
            sig0 = key_signature(sect, key)
            for k in range(1, tr["time_no"]):
                idx = tr["time_id"] + k
                if idx >= len(sect["time"]):
                    break
                t = sect["time"][idx]
                if t["key_id"] >= len(sect["key"]):
                    continue
                if key_signature(sect, sect["key"][t["key_id"]]) != sig0:
                    animated = True
                    break
                if sect["key"][t["key_id"]]["layer_set"] != key["layer_set"]:
                    animated = True
                    break
            # 只有 transform 动（同 key 不同 trans）也算
            if not animated:
                for k in range(1, tr["time_no"]):
                    idx = tr["time_id"] + k
                    if idx < len(sect["time"]):
                        tid = sect["time"][idx]["trans_id"]
                        if tid != first_time["trans_id"]:
                            animated = True
                            break
        entries.append({
            "obj": o, "track": tr, "time": first_time, "key": key,
            "trans": trr, "quads": quads, "bbox": bbox,
            "animated": animated,
            "raw_dst_area": raw_dst_area,
            "uv_area": uv_area_sum,
        })
    return sect, entries


def scene_catalog(mbs_path):
    """去重 + 算覆盖率/背景判定，返回可直接导出的对象列表。"""
    sect, entries = parse_catalog(mbs_path)
    kept = []
    skipped = []
    seen_tracks = {}
    for e in entries:
        o = e["obj"]
        if "skip" in e:
            skipped.append((o["i"], o["name"], e["skip"]))
            continue
        tr = e["track"]
        # 1) 同一 track 的重复实例槽：保留第一次出现的
        if tr["i"] in seen_tracks:
            skipped.append((o["i"], o["name"],
                            "track %d 重复实例（同 obj%d）"
                            % (tr["i"], seen_tracks[tr["i"]])))
            continue
        # 2) 未命名且 rect 全 0 且不是首个引用 -> 视为空槽
        if not o["name"] and all(abs(v) < 1e-6 for v in o["rect"]):
            skipped.append((o["i"], o["name"], "空槽（name='' rect=0）"))
            continue
        # 3) 全部 quad 退化
        if e["bbox"] is None or sum(q["area"] for q in e["quads"]) < MIN_QUAD_AREA:
            skipped.append((o["i"], o["name"], "quad 退化"))
            continue
        w, h = bbox_size(e["bbox"])
        if w * h <= 0:
            skipped.append((o["i"], o["name"], "bbox 退化"))
            continue
        seen_tracks[tr["i"]] = o["i"]
        kept.append(e)

    # 场景包围盒（所有保留对象的 dst）
    bounds = None
    for e in kept:
        bounds = bbox_union(bounds, e["bbox"])
    if bounds is None:
        return sect, [], None, skipped

    sw, sh = bbox_size(bounds)
    scene_area = max(sw * sh, 1.0)
    for e in kept:
        ew, eh = bbox_size(e["bbox"])
        e["coverage"] = (ew * eh) / scene_area
        max_span = max((max(p[0] for p in q["dst"])
                        - min(p[0] for p in q["dst"])) for q in e["quads"])
        e["max_quad_span"] = max_span
        e["span_ratio"] = max_span / max(sw, 1.0)
        stretch = e["raw_dst_area"] / max(e["uv_area"], 1.0)
        e["stretch"] = stretch
        big_quad = any(q["area"] >= BG_MIN_QUAD_AREA for q in e["quads"])
        bbox_area = ew * eh
        e["bg_plate"] = ((max_span >= BG_MIN_SPAN and big_quad)
                         or (e["coverage"] >= BG_COVERAGE
                             and bbox_area >= BG_MIN_BBOX_AREA))
        cov = max(0.0, min(1.0, e["coverage"]))
        p = 0.2 + 0.8 * (1.0 - math.sqrt(cov))
        e["parallax"] = round(max(0.05, min(1.0, p)), 2)
    kept.sort(key=lambda e: (e["parallax"], -bbox_size(e["bbox"])[0] * bbox_size(e["bbox"])[1],
                             e["obj"]["i"]))
    return sect, kept, bounds, skipped


# ---------------------------------------------------------------- 报告

def report(mbs_path, as_json=False):
    sect, kept, bounds, skipped = scene_catalog(mbs_path)
    base = os.path.basename(mbs_path)
    if as_json:
        out = {
            "source": base,
            "counts": {k: len(v) for k, v in sect.items()},
            "bounds": None if bounds is None else {
                "x1": _f(bounds[0]), "y_top": _f(bounds[1]),
                "x2": _f(bounds[2]), "y_bottom": _f(bounds[3])},
            "objects": [],
        }
        for e in kept:
            o = e["obj"]
            out["objects"].append({
                "index": o["i"], "name": o["name"], "main": o["main"],
                "rect": [_f(v) for v in o["rect"]],
                "layers": len(e["quads"]),
                "textures": sorted({q["tex"] for q in e["quads"]}),
                "animated": e["animated"],
                "bbox": [_f(v) for v in e["bbox"]],
                "coverage": round(e["coverage"], 4),
                "max_quad_span": _f(e["max_quad_span"]),
                "stretch": round(e["stretch"], 2),
                "bg_plate": e["bg_plate"],
                "parallax": e["parallax"],
            })
        json.dump(out, sys.stdout, ensure_ascii=False, indent=2)
        print()
        return

    print("%s   sections: %s"
          % (base, " ".join("%s=%d" % (k, len(v)) for k, v in sect.items())))
    if bounds is None:
        print("  !! 没有可导出的对象（场景为空/退化）")
        return
    print("  scene dst bounds: x %.1f .. %.1f   y %.1f .. %.1f   (%.1fx%.1f)"
          % (bounds[0], bounds[2], bounds[1], bounds[3],
             bounds[2] - bounds[0], bounds[3] - bounds[1]))
    print("  %-3s %-10s %5s %5s %3s %-25s %6s %6s %7s %5s %s"
          % ("obj", "name", "rectW", "rectH", "L", "layer bbox(x1,y1,x2,y2)",
             "cover", "span%", "stretch", "para", "flags"))
    for e in kept:
        o = e["obj"]
        b = e["bbox"]
        tag = []
        if e["bg_plate"]:
            tag.append("BG?")
        if e["animated"]:
            tag.append("ANIM")
        print("  %-3d %-10r %5.0f %5.0f %3d [%7.1f %7.1f %7.1f %7.1f] %6.2f %5.1f%% %7.2f %5.2f %s"
              % (o["i"], o["name"], o["rect"][2] - o["rect"][0],
                 o["rect"][3] - o["rect"][1], len(e["quads"]),
                 b[0], b[1], b[2], b[3], e["coverage"], e["span_ratio"] * 100,
                 e["stretch"], e["parallax"], ",".join(tag) or "-"))
    texs = sorted({q["tex"] for e in kept for q in e["quads"]})
    print("  textures referenced: %s" % texs)
    print("  objects kept %d (skipped %d)"
          % (len(kept), len(skipped)))
    for i, nm, why in skipped[:12]:
        print("    skip obj%-3d %-10r %s" % (i, nm, why))


# ---------------------------------------------------------------- 导出

def _color_of(q):
    c = q["color"]
    if isinstance(c, list):
        return c[0]
    return c


def _png_size(path):
    with open(path, "rb") as f:
        data = f.read(33)
    if data[:8] != b"\x89PNG\r\n\x1a\n" or data[12:16] != b"IHDR":
        raise ValueError("%s: not PNG" % path)
    return struct.unpack(">II", data[16:24])


def export_scene(mbs_path, out_root, scene_id=None, bg_prefix=True):
    base = os.path.basename(mbs_path)
    if scene_id is None:
        scene_id = os.path.splitext(base)[0]
    out_dir = os.path.join(out_root, scene_id)
    os.makedirs(out_dir, exist_ok=True)

    sect, kept, bounds, skipped = scene_catalog(mbs_path)
    if bounds is None:
        raise SystemExit("%s: 没有可导出的对象" % base)

    # 纹理：同名 ftx，多个 entry -> texN.png
    ftx_path = os.path.splitext(mbs_path)[0] + ".ftx"
    textures = []
    tex_cache = {}
    if os.path.exists(ftx_path):
        texs = ftex_decode.decode_texture(open(ftx_path, "rb").read())
        for i, t in enumerate(texs):
            if t["img"] is None:
                # 与运行时约定一致：null = 该槽不可用，引用它的 quad 跳过
                textures.append(None)
                print("  tex%d: 跳过（dummy/不支持）" % i)
                continue
            fn = "tex%d.png" % i
            ftex_decode.write_png(os.path.join(out_dir, fn), t["w"], t["h"], t["img"])
            textures.append({"file": fn, "w": t["w"], "h": t["h"]})
            tex_cache[i] = t
    else:
        print("  !! 找不到同名 ftx: %s" % ftx_path)

    used_tex = sorted({q["tex"] for e in kept for q in e["quads"]})
    for t in used_tex:
        if t >= len(textures) or textures[t] is None:
            print("  !! obj 引用不可用纹理 tex%d（运行时将跳过该 quad）" % t)

    layers = []
    for e in kept:
        o = e["obj"]
        nm = o["name"] if o["name"] else "obj%02d" % o["i"]
        if bg_prefix:
            if e["bg_plate"]:
                nm = "BG_" + nm
            elif e["parallax"] >= 0.85:
                nm = "FG_" + nm
            else:
                nm = "MID_" + nm
        quads = []
        for q in e["quads"]:
            quads.append({
                "dst": [[_f(p[0]), _f(p[1])] for p in q["dst"]],
                "uv": [[_f(p[0]), _f(p[1])] for p in q["uv"]],
                "tex": q["tex"],
                "blend": q["blend"],
                "color": _color_of(q),
            })
        layer = {"name": nm, "parallax": e["parallax"], "quads": quads}
        if e["animated"]:
            layer["animated"] = True
        layers.append(layer)

    data = {
        "schema": "odin-sphere-port/scene@1",
        "id": scene_id,
        "source": base,
        "bounds": {
            "x1": _f(bounds[0]), "x2": _f(bounds[2]),
            "y_top": _f(bounds[1]), "y_bottom": _f(bounds[3]),
        },
        "ground_y": 0,
        "layers": layers,
        "textures": textures,
    }
    json_path = os.path.join(out_dir, "scene.json")
    with open(json_path, "w") as fp:
        json.dump(data, fp, ensure_ascii=False, separators=(",", ":"))

    # 自检
    check_scene(out_dir, data, json_path)
    print("exported %s -> %s (%d layers, %d quads, %d textures)"
          % (base, json_path, len(layers),
             sum(len(L["quads"]) for L in layers),
             len([t for t in textures if t.get("file")])))
    return data


def check_scene(out_dir, data, json_path):
    errs = []
    # json 可解析
    loaded = json.load(open(json_path))
    if loaded.get("schema") != "odin-sphere-port/scene@1":
        errs.append("schema 不符")
    # PNG 存在且尺寸一致
    for i, t in enumerate(data["textures"]):
        if not t or not t.get("file"):
            continue
        p = os.path.join(out_dir, t["file"])
        if not os.path.exists(p):
            errs.append("缺纹理 %s" % t["file"])
            continue
        w, h = _png_size(p)
        if (w, h) != (t["w"], t["h"]):
            errs.append("纹理 %s 尺寸 %dx%d != 声明 %dx%d"
                        % (t["file"], w, h, t["w"], t["h"]))
    # bounds 覆盖所有 quad、面积非退化
    b = data["bounds"]
    nx = 0
    for L in data["layers"]:
        for q in L["quads"]:
            nx += 1
            a = quad_area(q["dst"])
            if a <= 1.0:
                errs.append("quad 面积退化 %.2f (%s)" % (a, L["name"]))
            for x, y in q["dst"]:
                if not (b["x1"] <= x <= b["x2"]):
                    errs.append("dst x=%.1f 超出 bounds" % x)
                if not (b["y_top"] <= y <= b["y_bottom"]):
                    errs.append("dst y=%.1f 超出 bounds" % y)
            if q["tex"] >= len(data["textures"]):
                errs.append("tex 索引越界 %d" % q["tex"])
    if nx == 0:
        errs.append("没有 quad")
    if errs:
        print("  [自检] 失败:")
        for e in errs[:20]:
            print("    - " + e)
        raise SystemExit(1)
    print("  [自检] OK  json/PNG/bounds/quad 面积 均通过")


# ---------------------------------------------------------------- CLI

def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("mode", choices=["report", "export"])
    ap.add_argument("mbs", nargs="+")
    ap.add_argument("-o", "--out", default="data/web/scenes",
                    help="export 输出根目录（默认 data/web/scenes）")
    ap.add_argument("--id", default=None, help="export 场景 id（默认 mbs 文件名）")
    ap.add_argument("--json", action="store_true", help="report 输出 JSON")
    ap.add_argument("--no-bg-prefix", action="store_true",
                    help="层名不加 BG_/MID_/FG_ 前缀")
    args = ap.parse_args()

    if args.mode == "report":
        for p in args.mbs:
            if len(args.mbs) > 1:
                print()
            report(p, args.json)
    else:
        if len(args.mbs) > 1 and args.id:
            raise SystemExit("--id 只能配单个 mbs")
        for p in args.mbs:
            export_scene(p, args.out, args.id, not args.no_bg_prefix)


if __name__ == "__main__":
    main()
