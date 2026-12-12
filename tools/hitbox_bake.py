#!/usr/bin/env python3
"""
MBS s5 命中盒 → 运行时契约（odin-sphere-port/hitbox@1）

FMBS 的 s5 记录（8B）= s3_id(u16) + b02(u8) + b03(u8) + flags(u32)，指向
s3 碰撞四边形（0x50B = 8 个 f32 角点 + 4×3 角法线）。s6 关键帧用
hit_set/hit_no 选取 s5 的一段；s8 时间线按帧推进该关键帧。故每个动画段
（s8 记录）的盒表在段内恒定（本库导出动作的 s8 in_hit 全为 0）。

本脚本把运行时已烘焙的动作（data/web/<char>/<char>.json 的 anims）映射回
同源 MBS 对象，导出与动画段 1:1 对齐的 data/web/<char>/hitbox.json：

  action → segs[i]（与动画段同索引、同 frames）→ boxes[]
  box = {role, tags, flags, b02, b03, hit, s3, poly[[x,y]×4], aabb[x1,y1,x2,y2]}

坐标空间：MBS dst 像素空间，锚点=脚底 (0,0)，+x 为角色正面，y 向下（
上方为负）。与动画段使用同一 s7 move/scale（镜像时 x 取反）。

用法：
  python3 tools/hitbox_bake.py                   # 默认 gwen + elfknight
  python3 tools/hitbox_bake.py gwen --verbose
  python3 tools/hitbox_bake.py --selftest
"""

import argparse
import json
import os
import struct
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mbs_dump

# 运行时动作 → MBS s9 对象名（与 data/web/<char>/<char>.json 的烘焙来源一致）
ACTIONS = {
    "gwen": {
        "IDLE": "STAND_A", "WALK": "WALK",
        "ATTACK": "ATTACK_1_1", "ATTACK2": "ATTACK_2_1", "ATTACK3": "ATTACK_3_1",
        "HURT": "KNOCKBACK", "JUMP": "JUMP_1", "GUARD": "GUARD_A",
    },
    "elfknight": {
        "IDLE": "IDLE_A", "WALK": "MOVE_A",
        "ATTACK": "ATTACK_A", "HURT": "KNOCKBACK_A",
    },
}
SOURCES = {"gwen": "Gwendlyn.mbs", "elfknight": "ElfKnight.mbs"}

# 其余已烘焙角色复用 bake_characters.RIGS 的动作映射（同一份契约）
try:
    import bake_characters
    for _spec in bake_characters.RIGS:
        if _spec["id"] in ACTIONS:
            continue
        ACTIONS[_spec["id"]] = _spec["anims"]
        SOURCES[_spec["id"]] = _spec["rig"] + ".mbs"
except ImportError:
    pass

S3_PTR = 0xC8          # s3 节指针在头内的偏移（mbs_dump SECTIONS）
S3_K = 0x50

# flags 位语义（由全库 90,662 条 s5 分布与逐帧几何推断，见 docs/27）
FLAG_TAGS = [
    (0x001, "sweep"),     # 攻击扫掠/特效包络（仅攻击中段出现）
    (0x002, "body"),      # 实体碰撞（b02=1 随武器，其余随身体）
    (0x004, "shot"),      # 投射物类
    (0x010, "item"),      # 手持物/交互物
    (0x020, "hurt"),      # 受击区（多为 64×64 身体分区）
    (0x040, "flag40"),    # 未解
    (0x080, "flag80"),    # 未解
    (0x200, "wave"),      # 地面冲击波
]


def role_of(b02, flags, hurt_state=False):
    """flags bit 0x02 + b02=1 是随武器的碰撞盒：攻击态为 hit，受击态归 hurt。"""
    if flags & 0x020:
        return "hurt"
    if flags & (0x001 | 0x004 | 0x200):
        return "hit"
    if flags & 0x002:
        return "hurt" if hurt_state or b02 != 1 else "hit"
    return "other"


def tags_of(flags):
    return [nm for bit, nm in FLAG_TAGS if flags & bit]


def read_s3(d, i):
    """s3 记录 → 四角 (x,y)（前 8 个 f32；mbs_dump 只取了前 4 个）。"""
    off = struct.unpack_from("<I", d, S3_PTR)[0] + i * S3_K
    f = struct.unpack_from("<8f", d, off)
    poly = [[f[0], f[1]], [f[2], f[3]], [f[4], f[5]], [f[6], f[7]]]
    xs = [p[0] for p in poly]
    ys = [p[1] for p in poly]
    return poly, [min(xs), min(ys), max(xs), max(ys)]


def r3(x):
    return round(x, 3)


def build(char, dump_dir, web_root):
    mbs_path = os.path.join(dump_dir, SOURCES[char])
    d = open(mbs_path, "rb").read()
    sect = mbs_dump.parse_mbs(d, mbs_path)["sect"]
    baked = json.load(open(os.path.join(web_root, char, char + ".json")))
    out = {"schema": "odin-sphere-port/hitbox@1",
           "source": SOURCES[char], "fps": baked["fps"],
           "space": {
               "units": "texture px", "anchor": "feet (0,0)",
               "x": "+x = authored facing",
               "y": "down (+y below feet); runtime y-up uses -y",
               "transform": "同一动画段的 s7 move/scale；镜像时 x 取反；"
                            "段内恒定（导出动作 in_hit=0）",
           },
           "flagsLegend": {hex(b): nm for b, nm in FLAG_TAGS},
           "actions": {}}

    targets = {k: v for k, v in ACTIONS[char].items() if k in baked["anims"]}
    if set(targets) != set(baked["anims"]):
        raise SystemExit("%s: 动作映射 %s 与烘焙 %s 不一致"
                         % (char, sorted(targets), sorted(baked["anims"])))

    # 全对象（含无名）引用的 s5 记录，用于对账
    all_ref = set()
    for o in sect["obj"]:
        tr = sect["track"][o["track_id"]]
        for k in range(tr["time_no"]):
            t = sect["time"][tr["time_id"] + k]
            key = sect["key"][t["key_id"]]
            all_ref.update(range(key["hit_set"], key["hit_set"] + key["hit_no"]))

    used = set()
    reports = {}
    for an, obj_name in targets.items():
        hurt_state = an == "HURT"
        obj = next(o for o in sect["obj"] if o["name"] == obj_name)
        tr = sect["track"][obj["track_id"]]
        segs, krects, start = [], [], 0
        for k in range(tr["time_no"]):
            t = sect["time"][tr["time_id"] + k]
            key = sect["key"][t["key_id"]]
            boxes = []
            for j in range(key["hit_set"], key["hit_set"] + key["hit_no"]):
                used.add(j)
                h = sect["hit"][j]
                poly, aabb = read_s3(d, h["s3_id"])
                boxes.append({
                    "role": role_of(h["b02"], h["flags"], hurt_state),
                    "tags": tags_of(h["flags"]),
                    "flags": h["flags"], "b02": h["b02"], "b03": h["b03"],
                    "hit": j, "s3": h["s3_id"],
                    "poly": [[r3(x), r3(y)] for x, y in poly],
                    "aabb": [r3(v) for v in aabb],
                })
            segs.append({"i": k, "f": t["frames"], "start": start,
                         "key": t["key_id"], "boxes": boxes})
            krects.append([r3(v) for v in key["rect"]])
            start += t["frames"]
        out["actions"][an] = {"object": obj_name, "frames": start,
                              "timeSum": tr["time_sum"], "segs": segs}

        # 与烘焙动画逐段对齐（段数/f/keyRect），这是帧索引契约的前提
        bs = baked["anims"][an]
        if bs["frames"] != start or len(bs["segs"]) != len(segs):
            raise SystemExit("%s/%s: 帧数/段数与烘焙不一致 (%d vs %d)"
                             % (char, an, start, bs["frames"]))
        for sg, bg, kr in zip(segs, bs["segs"], krects):
            if sg["f"] != bg["f"] or any(
                    abs(a - b) > 1e-3 for a, b in zip(kr, bg["keyRect"])):
                raise SystemExit("%s/%s seg%d: 与烘焙 keyRect/frames 不一致"
                                 % (char, an, sg["i"]))

        boxes = [b for sg in segs for b in sg["boxes"]]
        reports[an] = {
            "object": obj_name, "frames": start, "bakedFrames": bs["frames"],
            "segs": len(segs), "bakedSegs": len(bs["segs"]), "aligned": True,
            "boxRefs": len(boxes), "uniqueHit": len({b["hit"] for b in boxes}),
            "uniqueS3": len({b["s3"] for b in boxes}),
            "hitBoxes": sum(b["role"] == "hit" for b in boxes),
            "hurtBoxes": sum(b["role"] == "hurt" for b in boxes),
            "otherBoxes": sum(b["role"] == "other" for b in boxes),
            "aabb": [min(b["aabb"][0] for b in boxes),
                     min(b["aabb"][1] for b in boxes),
                     max(b["aabb"][2] for b in boxes),
                     max(b["aabb"][3] for b in boxes)] if boxes else None,
        }

    out_path = os.path.join(web_root, char, "hitbox.json")
    os.makedirs(os.path.join(web_root, char), exist_ok=True)
    with open(out_path, "w") as fp:
        json.dump(out, fp, separators=(",", ":"), ensure_ascii=False)

    totals = {"totalHit": len(sect["hit"]), "usedByActions": len(used),
              "usedByAllObjects": len(all_ref),
              "unreferenced": len(sect["hit"]) - len(all_ref),
              "s3": len(sect["rect"]), "key": len(sect["key"])}
    report = {"char": char, "source": SOURCES[char], "actions": reports,
              "totals": totals, "out": out_path}
    return out, report


def validate(out, report):
    """自检：对齐、计数、坐标范围、非退化面积；失败即 AssertionError。"""
    for an, a in out["actions"].items():
        assert a["frames"] == sum(s["f"] for s in a["segs"]), (an, "frames")
        assert [s["i"] for s in a["segs"]] == list(range(len(a["segs"]))), (an, "seg index")
        assert [s["start"] for s in a["segs"]] == \
            [sum(x["f"] for x in a["segs"][:k]) for k in range(len(a["segs"]))], (an, "start")
        for s in a["segs"]:
            for b in s["boxes"]:
                assert b["role"] in ("hit", "hurt", "other"), b
                assert b["aabb"][0] <= b["aabb"][2] and b["aabb"][1] <= b["aabb"][3], b
                assert -500 <= b["aabb"][0] and b["aabb"][2] <= 500, b
                assert -900 <= b["aabb"][1] and b["aabb"][3] <= 300, b
                xs, ys = [p[0] for p in b["poly"]], [p[1] for p in b["poly"]]
                area = abs(sum(xs[k] * ys[(k + 1) % 4] - xs[(k + 1) % 4] * ys[k]
                               for k in range(4)) / 2)
                assert area > 0, ("degenerate", b)
    t = report["totals"]
    assert t["usedByActions"] <= t["usedByAllObjects"] <= t["totalHit"], t


def write_samples(char, out, path):
    """抽 2–3 个动作打印样例盒（落盘到 data/work/hitbox/）。"""
    picks = [an for an in ("ATTACK", "GUARD", "HURT", "IDLE")
             if an in out["actions"]][:3]
    lines = ["%s samples (%s)" % (char, out["source"])]
    for an in picks:
        a = out["actions"][an]
        lines.append("\n== %s <- %s  %d frames" % (an, a["object"], a["frames"]))
        for s in a["segs"]:
            if not s["boxes"]:
                continue
            lines.append("  seg%d f%d:" % (s["i"], s["f"]))
            for b in s["boxes"]:
                lines.append("    %-5s b02=%d flags=%d hit=%-3d s3=%-3d "
                             "aabb=%s poly=%s"
                             % (b["role"], b["b02"], b["flags"], b["hit"],
                                b["s3"], b["aabb"],
                                [[round(v) for v in p] for p in b["poly"]]))
    with open(path, "w") as fp:
        fp.write("\n".join(lines) + "\n")
    return picks


def selftest():
    """最小自检：s3 8-float 解码与 role/flags 映射。"""
    fake = bytearray(S3_PTR + 4 + S3_K)
    struct.pack_into("<I", fake, S3_PTR, S3_PTR + 4)
    fake[S3_PTR + 4:S3_PTR + 4 + 0x20] = struct.pack(
        "<8f", -38.5, -190.5, -38.5, -126.5, 25.5, -126.5, 25.5, -190.5)
    poly, aabb = read_s3(bytes(fake), 0)
    assert aabb == [-38.5, -190.5, 25.5, -126.5], aabb
    assert poly[0] == [-38.5, -190.5] and poly[2] == [25.5, -126.5], poly
    assert role_of(1, 2) == "hit" and role_of(2, 2) == "hurt"
    assert role_of(1, 2, hurt_state=True) == "hurt"
    assert role_of(0, 32) == "hurt" and role_of(2, 512) == "hit"
    assert role_of(1, 16) == "other"
    print("selftest ok")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("chars", nargs="*", default=["gwen", "elfknight"])
    ap.add_argument("--dump", default="data/dump/cpk/Odin2_ORSD")
    ap.add_argument("--web", default="data/web")
    ap.add_argument("--work", default="data/work/hitbox")
    ap.add_argument("--selftest", action="store_true")
    ap.add_argument("--verbose", action="store_true")
    args = ap.parse_args()
    if args.selftest:
        selftest()
    os.makedirs(args.work, exist_ok=True)
    for char in args.chars:
        out, report = build(char, args.dump, args.web)
        validate(out, report)
        rp = os.path.join(args.work, char + "-report.json")
        with open(rp, "w") as fp:
            json.dump(report, fp, ensure_ascii=False, indent=1)
        write_samples(char, out, os.path.join(args.work, char + "-samples.txt"))
        t = report["totals"]
        print("%s: %d actions, s5 %d (action %d / all-obj %d / unref %d), "
              "s3 %d -> %s" % (char, len(report["actions"]), t["totalHit"],
                               t["usedByActions"], t["usedByAllObjects"],
                               t["unreferenced"], t["s3"], report["out"]))
        for an, r in report["actions"].items():
            print("  %-8s <- %-12s %3d segs %3d frames  boxes %2d "
                  "(hit %2d/hurt %2d/other %2d)  aabb %s"
                  % (an, r["object"], r["segs"], r["frames"], r["boxRefs"],
                     r["hitBoxes"], r["hurtBoxes"], r["otherBoxes"], r["aabb"]))
        if args.verbose:
            for an in ("ATTACK", "GUARD"):
                if an not in out["actions"]:
                    continue
                print("  -- %s sample --" % an)
                for s in out["actions"][an]["segs"]:
                    if not s["boxes"]:
                        continue
                    print("   seg%d f%d:" % (s["i"], s["f"]), [
                        (b["role"], b["b02"], b["flags"], b["s3"], b["aabb"])
                        for b in s["boxes"]])


if __name__ == "__main__":
    main()
