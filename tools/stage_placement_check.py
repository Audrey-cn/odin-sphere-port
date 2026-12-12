#!/usr/bin/env python3
"""
stage_placement_check.py — OSB kind9 = mbs 对象实例放置（纯标准库自检）

结论依据（docs/28）：
  OSB payload 的 kind9 节点 = 一个 mbs 对象实例，字段实测（三场景 679/679 对象索引合法）：
    body+0x1a  4×f32  scaleX, scaleY, x, y        （stage 空间）
    body+0x32  u16    资源表索引（指向 .mbs 条目，奇数）
    body+0x34  u16    索引+1（同名 .ftx）
    body+0x44  u16    mbs 对象表索引（0..obj_count-1）
  stage = mbs_object_rect * scale + (x, y)（对象局部坐标绕自身原点缩放）

用法
  python3 -I tools/stage_placement_check.py            # 三场景统计 + Area30 残差
  python3 -I tools/stage_placement_check.py --selftest # 断言（对象索引 100% 合法、Area30 锚定）

资源解析顺序：OSB 写的是 RE_*，按 RE 变体（RESD_*）优先，回退 ORSD 去前缀名
（两版对象表索引不同：Alice 的 CHAIR 只在 RE 版是 #113）。
"""

import argparse
import os
import struct
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mbs_dump  # noqa: E402
import osb_probe  # noqa: E402

SCENES = [
    "data/dump/cpk/Odin2_RE/Stage/Endelphia/Area01_01.osb",
    "data/dump/cpk/Odin2_RE/Stage/Nebulapolis/Area03_03.osb",
    "data/dump/cpk/Odin2_RE/Stage/Alice/Area30.osb",
]
DUMP_ROOT = "data/dump/cpk"


def payload_nodes(data, table):
    off = table["end"]
    out = []
    while off + 16 <= len(data):
        kind, size = struct.unpack_from("<II", data, off)
        out.append({
            "kind": kind,
            "body": data[off + 8:off + 8 + size],
            "tail": data[off + 8 + size:off + 16 + size],
        })
        off += 16 + size
    return out


def find_mbs(ref_text, dump_root=DUMP_ROOT):
    """按 OSB 引用名找到本地 mbs：RE 变体优先，回退 ORSD 去前缀名。"""
    base = os.path.basename(ref_text)
    cands = [base]
    if base.upper().startswith("RE_"):
        cands.append("RESD_" + base[3:])
    if base.upper().endswith("_R.MBS"):
        cands.append(base[:-6] + ".mbs")
    hits = []
    for root, _dirs, files in os.walk(dump_root):
        low = {f.lower(): os.path.join(root, f) for f in files}
        for c in cands:
            if c.lower() in low:
                hits.append(low[c.lower()])
    # RE/RESD 优先（引擎读的就是 OSB 里写的那个），其次 ORSD
    hits.sort(key=lambda p: (0 if "RESD_" in os.path.basename(p).upper() else 1, p))
    return hits[0] if hits else None


def kind9_records(data, table):
    recs = []
    for nd in payload_nodes(data, table):
        b = nd["body"]
        if nd["kind"] != 9 or len(b) < 0x46:
            continue
        f = struct.unpack_from("<4f", b, 0x1A)
        recs.append({
            "name": b[0x08:0x18].split(b"\0", 1)[0].decode("ascii", "replace"),
            "scale": (f[0], f[1]),
            "pos": (f[2], f[3]),
            "mbs_ref": struct.unpack_from("<H", b, 0x32)[0],
            "obj": struct.unpack_from("<H", b, 0x44)[0],
            "flag42": struct.unpack_from("<H", b, 0x42)[0],
        })
    return recs


def world_rect(obj_rect, scale, pos):
    x1, y1, x2, y2 = obj_rect
    ax, ay = x1 * scale[0] + pos[0], y1 * scale[1] + pos[1]
    bx, by = x2 * scale[0] + pos[0], y2 * scale[1] + pos[1]
    return min(ax, bx), min(ay, by), max(ax, bx), max(ay, by)


def analyze(osb_path, dump_root=DUMP_ROOT):
    data = open(osb_path, "rb").read()
    table = osb_probe.parse_table(data, osb_path)
    refs = {e["index"]: e["text"] for e in table["entries"]}
    mbs = {}
    for idx, text in refs.items():
        if text.lower().endswith(".mbs"):
            path = find_mbs(text, dump_root)
            mbs[idx] = (text, path, mbs_dump.parse_mbs(open(path, "rb").read(), path)
                        if path else None)
    recs = kind9_records(data, table)
    instances = []
    for r in recs:
        text, path, db = mbs.get(r["mbs_ref"], (None, None, None))
        if db is None or r["obj"] >= len(db["sect"]["obj"]):
            instances.append(dict(r, ok=False, obj_name=None, world=None, mbs=text))
            continue
        obj = db["sect"]["obj"][r["obj"]]
        stage_rect, _ = payload_stage(data, table)
        instances.append(dict(r, ok=True, obj_name=obj["name"],
                              world=world_rect(obj["rect"], r["scale"], r["pos"]),
                              mbs=text))
    return {"osb": osb_path, "stage_rect": payload_stage(data, table)[0],
            "floor_y": floor_y(data, table), "instances": instances}


def payload_stage(data, table):
    for nd in payload_nodes(data, table):
        if nd["kind"] == 5:
            return struct.unpack_from("<4f", nd["body"], 0x1A), nd
    return None, None


def floor_y(data, table):
    """kind8 地面折线的众数 y（Area30 只有一条，取 y1）。"""
    ys = []
    for nd in payload_nodes(data, table):
        if nd["kind"] == 8 and len(nd["body"]) >= 0x22:
            ys.append(struct.unpack_from("<f", nd["body"], 0x1E)[0])
    return ys[0] if ys else None


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--dump-root", default=DUMP_ROOT)
    ap.add_argument("--selftest", action="store_true")
    args = ap.parse_args()

    results = [analyze(p, args.dump_root) for p in SCENES]
    for res in results:
        inst = res["instances"]
        ok = sum(1 for i in inst if i["ok"])
        named = [i for i in inst if i["name"]]
        named_ok = [i for i in named if i["obj_name"] and i["obj_name"].lower().startswith(
            i["name"].lower().split("_")[0].lower())] if named else []
        print("%-72s kind9=%3d obj索引合法=%3d 具名=%2d 名匹配=%2d"
              % (os.path.basename(res["osb"]), len(inst), ok, len(named), len(named_ok)))

    area30 = next(r for r in results if r["osb"].endswith("Area30.osb"))
    stage = area30["stage_rect"]
    print("Area30 stage_rect = (%.3f, %.3f)-(%.3f, %.3f)"
          % tuple(round(v, 3) for v in stage))
    for i in area30["instances"]:
        w = i["world"]
        print("  %-8s obj=%-4d %-12s pos=(%.1f,%.1f) -> stage=(%.2f,%.2f)-(%.2f,%.2f)"
              % (i["name"] or "-", i["obj"], i["obj_name"], i["pos"][0], i["pos"][1],
                 w[0], w[1], w[2], w[3]))

    # 文档 handfit 对照：切线偏移 = node.x + 对象矩形 x 中心
    chair = next(i for i in area30["instances"] if i["name"] == "CHAIR")
    bg = next(i for i in area30["instances"] if not i["name"])
    chair_c = (chair["world"][0] + chair["world"][2]) * 0.5
    bg_c = (bg["world"][0] + bg["world"][2]) * 0.5
    print("  CHAIR 中心 x = %.3f（docs/22 handfit tx=497.375，差 %.3f）"
          % (chair_c, abs(chair_c - 497.375)))
    print("  BG01 中心 x = %.3f（docs/22 备选拟合 tx=420.131，差 %.3f）"
          % (bg_c, abs(bg_c - 420.131)))
    print("  两拟合间距：模型 %.3f / docs 77.244，差 %.3f"
          % (chair_c - bg_c, abs((chair_c - bg_c) - 77.244)))

    if args.selftest:
        for res in results:
            inst = res["instances"]
            assert inst, "%s: 无 kind9" % res["osb"]
            assert all(i["ok"] for i in inst), "%s: 对象索引越界" % res["osb"]
        w = chair["world"]
        assert abs(w[3] - area30["floor_y"]) <= 1.0, "CHAIR 底边未贴地：%.3f" % w[3]
        assert abs(chair_c - 497.375) <= 0.1, "CHAIR 中心偏离 handfit"
        assert abs((chair_c - bg_c) - 77.244) <= 2.0, "两 rig 偏移差与 docs 不符"
        print("RESULT: PASS（对象索引 100%% 合法；Area30 椅子贴地 %.2f px；两拟合解释 77.24 px）"
              % abs(w[3] - area30["floor_y"]))


if __name__ == "__main__":
    main()
