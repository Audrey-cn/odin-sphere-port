#!/usr/bin/env python3
"""
web 烘焙器：MBS 角色的多个动作 + 同名 FTEX → data/web/<out>/（PNG + JSON）

每个动作（s9 对象的一条 sa 轨道）导出为段序列：
  seg = { frames, inKey, flags, move[3], scale[2], layers[] }
  layer = { tex, blend, uv[4], dst[4] }（按该姿态的图层顺序）
inKey：0 阶跃 / 1 线性 / 2 平滑（s8 原始插值字节）。

用法：
  python3 tools/web_bake.py data/dump/cpk/Odin2_ORSD/Gwendlyn.mbs \
      --anims IDLE=STAND_A WALK=WALK ATTACK=ATTACK_1_1 -o data/web/gwen
"""

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ftex_decode
import mbs_dump


def r3(x):
    return round(x, 3)


def bake(mbs_path, anim_map, out_root, out_name):
    ftx_path = os.path.splitext(mbs_path)[0] + ".ftx"
    os.makedirs(out_root, exist_ok=True)

    texs = ftex_decode.decode_texture(open(ftx_path, "rb").read())
    tex_meta = []
    for i, t in enumerate(texs):
        if t["img"] is None:
            tex_meta.append(None)
            continue
        fn = "tex%d.png" % i
        ftex_decode.write_png(os.path.join(out_root, fn), t["w"], t["h"], t["img"])
        tex_meta.append({"file": fn, "w": t["w"], "h": t["h"]})

    sect = mbs_dump.parse_mbs(open(mbs_path, "rb").read(), mbs_path)["sect"]

    def quad_area(dst):
        # 鞋带公式；退化/隐藏姿态（全 0 四角）不导出
        a = 0.0
        for k in range(4):
            x1, y1 = dst[k]
            x2, y2 = dst[(k + 1) % 4]
            a += x1 * y2 - x2 * y1
        return abs(a) / 2

    def layer_row(j):
        L = sect["layer"][j]
        q = sect["quad"][L["s2_id"]]
        return {
            "tex": L["tex"], "blend": L["blend"], "flags": L["flags"],
            "uv": [[r3(x), r3(y)] for x, y in q["uv"]],
            "dst": [[r3(x), r3(y)] for x, y in q["dst"]],
        }

    anims = {}
    for key_name, obj_name in anim_map:
        obj = next((o for o in sect["obj"] if o["name"] == obj_name), None)
        if obj is None:
            raise SystemExit("object %r not found" % obj_name)
        tr = sect["track"][obj["track_id"]]
        segs = []
        for k in range(tr["time_no"]):
            t = sect["time"][tr["time_id"] + k]
            key = sect["key"][t["key_id"]]
            trr = sect["trans"][t["trans_id"]]
            layers = []
            for j in range(key["layer_set"], key["layer_set"] + key["layer_no"]):
                L = sect["layer"][j]
                q = sect["quad"][L["s2_id"]]
                if quad_area(q["dst"]) <= 0.5:
                    continue          # 隐藏槽：不渲染，也不导出
                layers.append(layer_row(j))
            segs.append({
                "f": t["frames"], "inKey": t["in_key"], "flags": t["flags"],
                "move": [r3(x) for x in trr["move"]],
                "scale": [r3(x) for x in trr["scale"]],
                "keyRect": [r3(x) for x in key["rect"]],
                "layers": layers,
            })
        # 段帧数之和才是真实播放长度：MBS 的 time_sum 偶尔少算
        # 尾段/跳转段（brigand 实测 170 vs 340），以 Σseg.f 为准
        total = sum(sg["f"] for sg in segs)
        anims[key_name] = {"frames": total, "timeSum": tr["time_sum"],
                           "segs": segs}
        print("  %-8s <- %-12s %2d segs %3d frames %2d layers(max)"
              % (key_name, obj_name, len(segs), tr["time_sum"],
                 max(len(s["layers"]) for s in segs)))

    data = {"src": os.path.basename(mbs_path), "fps": 60,
            "textures": tex_meta, "anims": anims}
    json_path = os.path.join(out_root, out_name + ".json")
    with open(json_path, "w") as fp:
        json.dump(data, fp, separators=(",", ":"))
    print("baked %d anims, %d textures -> %s"
          % (len(anims), len([t for t in tex_meta if t]), json_path))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("mbs")
    ap.add_argument("--anims", nargs="+", required=True,
                    help="KEY=OBJECT_NAME，如 IDLE=STAND_A WALK=WALK")
    ap.add_argument("-o", "--out", default="data/web/gwen")
    ap.add_argument("--name", default="gwen")
    args = ap.parse_args()
    anim_map = [a.split("=", 1) for a in args.anims]
    bake(args.mbs, anim_map, args.out, args.name)


if __name__ == "__main__":
    main()
