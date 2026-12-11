#!/usr/bin/env python3
"""
osb_assemble.py — 按 .osb 引用表把多个 MBS rig 拼成整关 scene@1 场景包

规则（依据 docs/08-osb关卡拼装.md 的取证）
  * .osb 只给"引用 + 顺序"，引用条目本身没有位置/变换字段 → 不造坐标。
  * 按资源表顺序取每个 .mbs 条目，复用 scene_extract 的场景解析（含 FTX 解码、
    去重、视差估计、BG/FG 判定），把各 rig 的 layers 依次拼接。
  * 纹理索引按 rig 重映射到合并后的 textures[]；同名 FTX 在
    data/dump/cpk/Odin2_ORSD/ 与 Odin2_RE/Area/ 之间按去前缀后的名字配对。
  * bounds 取各 rig 包围盒的并集。

用法
  python3 -I tools/osb_assemble.py \
      data/dump/cpk/Odin2_RE/Stage/Endelphia/Area01_01.osb -o data/web/scenes
"""

import argparse
import json
import os
import re
import shutil
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import osb_probe
import scene_extract


def build_index(root):
    """规范化文件名（去 RE_/RESD_ 前缀、小写）-> 路径列表；ORSD 优先。"""
    idx = {}
    for dirpath, _dirs, files in os.walk(root):
        for f in files:
            low = f.lower()
            if not low.endswith((".mbs", ".ftx")):
                continue
            key = re.sub(r"^(resd_|re_)", "", low)
            idx.setdefault(key, []).append(os.path.join(dirpath, f))
    for v in idx.values():
        v.sort(key=lambda p: (0 if "Odin2_ORSD" in p else 1, p))
    return idx


def _stem(ref):
    return re.sub(r"^(resd_|re_)", "", os.path.basename(ref), flags=re.I).lower()


def assemble(osb_path, out_root, data_root):
    table = osb_probe.parse_table(open(osb_path, "rb").read(), osb_path)
    mbs_refs = [e for e in table["entries"]
                if e["text"].lower().endswith(".mbs")]

    index = build_index(data_root)
    level = os.path.splitext(os.path.basename(osb_path))[0]
    out_dir = os.path.join(out_root, level.lower())  # 目录小写契约，id 保留原名大小写
    os.makedirs(out_dir, exist_ok=True)

    layers = []
    textures = []
    bounds = None
    null_slot = None
    rig_report = []
    skipped = []
    tmp = tempfile.mkdtemp(prefix="osb_asm_")

    try:
        for ord_i, e in enumerate(mbs_refs):
            stem = _stem(e["text"])
            mbs_paths = index.get(stem)
            ftx_key = os.path.splitext(stem)[0] + ".ftx"
            ftx_paths = index.get(ftx_key)
            if not mbs_paths or not ftx_paths:
                skipped.append((e["index"], e["text"], "缺 mbs 或 ftx"))
                continue

            # scene_extract 假定同名 ftx 与 mbs 相邻：在临时目录里配对
            stage = os.path.join(tmp, "r%02d" % ord_i)
            os.makedirs(stage)
            os.symlink(os.path.abspath(mbs_paths[0]),
                       os.path.join(stage, stem))
            os.symlink(os.path.abspath(ftx_paths[0]),
                       os.path.join(stage, ftx_key))

            try:
                rig = scene_extract.export_scene(
                    os.path.join(stage, stem), tmp, scene_id=stem)
            except SystemExit:
                skipped.append((e["index"], e["text"], "无可导出对象"))
                continue
            rig_dir = os.path.join(tmp, stem)
            rig_quads = sum(len(L["quads"]) for L in rig["layers"])

            # 纹理局部索引 -> 合并索引；null 槽共享一个
            tex_map = {}
            used = sorted({q["tex"] for L in rig["layers"] for q in L["quads"]})
            for local in used:
                t = (rig["textures"][local]
                     if local < len(rig["textures"]) else None)
                if t is None:
                    if null_slot is None:
                        null_slot = len(textures)
                        textures.append(None)
                    tex_map[local] = null_slot
                    continue
                global_i = len(textures)
                fn = "tex%03d.png" % global_i
                shutil.copyfile(os.path.join(rig_dir, t["file"]),
                                os.path.join(out_dir, fn))
                textures.append({"file": fn, "w": t["w"], "h": t["h"]})
                tex_map[local] = global_i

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
                layers.append(layer)

            rb = rig["bounds"]
            b = (rb["x1"], rb["y_top"], rb["x2"], rb["y_bottom"])
            bounds = b if bounds is None else (
                min(bounds[0], b[0]), min(bounds[1], b[1]),
                max(bounds[2], b[2]), max(bounds[3], b[3]))
            rig_report.append((e["index"], stem, len(rig["layers"]),
                               rig_quads))
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

    if not layers:
        raise SystemExit("%s: 没有可拼装的 mbs rig" % osb_path)

    data = {
        "schema": "odin-sphere-port/scene@1",
        "id": level,
        "source": os.path.basename(osb_path),
        "bounds": {
            "x1": scene_extract._f(bounds[0]),
            "x2": scene_extract._f(bounds[2]),
            "y_top": scene_extract._f(bounds[1]),
            "y_bottom": scene_extract._f(bounds[3]),
        },
        "ground_y": 0,
        "layers": layers,
        "textures": textures,
    }
    json_path = os.path.join(out_dir, "scene.json")
    with open(json_path, "w") as fp:
        json.dump(data, fp, ensure_ascii=False, separators=(",", ":"))
    scene_extract.check_scene(out_dir, data, json_path)

    nquads = sum(len(L["quads"]) for L in layers)
    print()
    print("assembled %s -> %s" % (os.path.basename(osb_path), json_path))
    print("  refs mbs %d, rigs merged %d, skipped %d"
          % (len(mbs_refs), len(rig_report), len(skipped)))
    for i, stem, nlayer, nq in rig_report:
        print("  [%2d] %-22s layers=%3d" % (i, stem, nlayer))
    for i, ref, why in skipped:
        print("  skip [%2d] %-22s %s" % (i, ref, why))
    print("  total layers=%d quads=%d textures=%d"
          % (len(layers), nquads, len([t for t in textures if t])))
    print("  bounds: x %.1f .. %.1f   y %.1f .. %.1f   (%.1fx%.1f)"
          % (data["bounds"]["x1"], data["bounds"]["x2"],
             data["bounds"]["y_top"], data["bounds"]["y_bottom"],
             data["bounds"]["x2"] - data["bounds"]["x1"],
             data["bounds"]["y_bottom"] - data["bounds"]["y_top"]))
    return data


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("osb")
    ap.add_argument("-o", "--out", default="data/web/scenes",
                    help="输出根目录（默认 data/web/scenes）")
    ap.add_argument("--data-root", default="data/dump",
                    help="mbs/ftx 搜索根目录（默认 data/dump）")
    args = ap.parse_args()
    assemble(args.osb, args.out, args.data_root)


if __name__ == "__main__":
    main()
