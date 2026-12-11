#!/usr/bin/env python3
"""
FMBS（.mbs）quad 动画库解析 — Odin Sphere Leifthrasir PSV（vit_odin ver0x72）

MBS 是 Vanillaware 的精灵动画库：对象(s9)挂轨道(sa)，轨道是时间线(s8)，
时间线关键帧(s6)引用图层集(s4)/hitbox(s5)与变换(s7)；图层集的每个
元素是一个四角可变形 quad（s0s1s2 合并节，0x78 记录：dst 四角 + src
UV 四角 + 四角顶点色）。

头 0x120 字节。节描述符：u32 指针在头内 p 偏移、count 在 c 偏移
（u16/u32）、记录定长 k。本表移植自 rufaswan/Web2D_Games
rip-vanillaware/vanillaware.inc（GPL-3.0）的 vit_odin(ver72-m) 列，
字段注释与位宽逐项核对自 FMBP_FMBS_vanillaware.php。

输出：JSON（--json）或默认文本摘要。
"""

import argparse
import glob
import json
import os
import struct
import sys

# 逻辑名, 指针偏移p, count偏移c, count宽度(2/4), 记录长k
SECTIONS = [
    ("rect", 0xC8, 0x5A, 2, 0x50),   # s3 矩形 + 四角法线
    ("layer", 0xD0, 0x50, 4, 0x10),  # s4 图层元素（u32 count）
    ("hit", 0xD8, 0x5C, 2, 0x08),    # s5 hitbox
    ("key", 0xE0, 0x62, 2, 0x1C),    # s6 关键帧
    ("trans", 0xE8, 0x5E, 2, 0x24),  # s7 move/rotate/scale/fog
    ("time", 0xF0, 0x60, 2, 0x20),   # s8 帧时序
    ("obj", 0xF8, 0x64, 2, 0x30),    # s9 对象/骨架
    ("track", 0x100, 0x66, 2, 0x18), # sa 动画轨道
    ("sb", 0x108, 0x6A, 2, 0x14),    # sb 未解析段
    ("quad", 0x118, 0x6E, 2, 0x78),  # s0s1s2 合并 quad 记录
]


def f32(d, o):
    return struct.unpack_from("<f", d, o)[0]


def c32(d, o):
    """4 字节原始色（不解释通道序）。"""
    return "#" + d[o:o + 4].hex()


def parse_mbs(d: bytes, src: str = "?"):
    variant = "full"
    if d[:4] != b"FMBS":
        # PATCH1_RE/GUI/RESD_*.mbs：前 0x10 字节被剥掉（version 落到 0x04），
        # 节内绝对指针仍是原值，前面补 0x10 即可正常解析
        if struct.unpack_from("<H", d, 0x04)[0] == 0x72:
            d = b"\0" * 0x10 + d
            variant = "short"
        else:
            raise ValueError("%s: not FMBS" % src)
    ver = struct.unpack_from("<H", d, 0x14)[0]
    if ver != 0x72:
        raise ValueError("%s: unsupported ver %#x" % (src, ver))

    out = {"src": src, "magic": "FMBS", "ver": "0x72",
           "variant": variant, "sect": {}}
    for nm, p, c, cw, k in SECTIONS:
        sp = struct.unpack_from("<I", d, p)[0]
        cnt = struct.unpack_from("<H" if cw == 2 else "<I", d, c)[0]
        if sp and sp + cnt * k > len(d):
            raise ValueError("%s: %s overflows (%#x + %d*%#x > %#x)"
                             % (src, nm, sp, cnt, k, len(d)))
        recs = []
        for i in range(cnt):
            rp = sp + i * k
            s = d[rp:rp + k]
            if nm == "quad":
                fl = [f32(s, q) for q in range(0, 0x78, 4)]
                dst = [[fl[5], fl[6]], [fl[10], fl[11]],
                       [fl[15], fl[16]], [fl[20], fl[21]]]
                uv = [[fl[8], fl[9]], [fl[13], fl[14]],
                      [fl[18], fl[19]], [fl[23], fl[24]]]
                col = [c32(s, 0x1C), c32(s, 0x30),
                       c32(s, 0x44), c32(s, 0x58)]
                color = col[0] if col[0] == col[1] == col[2] == col[3] else col
                recs.append({"i": i, "dst": dst, "uv": uv, "color": color})
            elif nm == "rect":
                rect = [f32(s, q) for q in range(0x00, 0x10, 4)]
                # 四角 xyz：0x20..0x50（z 实测恒 0）
                xyz = [[f32(s, q), f32(s, q + 4), f32(s, q + 8)]
                       for q in range(0x20, 0x50, 0x0C)]
                recs.append({"i": i, "rect": rect, "xyz": xyz})
            elif nm == "layer":
                recs.append({
                    "i": i,
                    "u32_00": struct.unpack_from("<I", s, 0)[0],
                    "color_id": s[0x04], "flags": s[0x05],
                    "blend": s[0x06], "tex": s[0x07],
                    "attrib": struct.unpack_from("<H", s, 0x08)[0],
                    "s1_id": struct.unpack_from("<H", s, 0x0A)[0],
                    "s0_id": struct.unpack_from("<H", s, 0x0C)[0],
                    "s2_id": struct.unpack_from("<H", s, 0x0E)[0],
                })
            elif nm == "hit":
                recs.append({"i": i, "s3_id": struct.unpack_from("<H", s, 0)[0],
                             "b02": s[2], "b03": s[3],
                             "flags": struct.unpack_from("<I", s, 4)[0]})
            elif nm == "key":
                recs.append({
                    "i": i, "rect": [f32(s, q) for q in range(0, 0x10, 4)],
                    "layer_set": struct.unpack_from("<I", s, 0x10)[0],
                    "hit_set": struct.unpack_from("<H", s, 0x14)[0],
                    "layer_no": struct.unpack_from("<H", s, 0x16)[0],
                    "hit_no": s[0x18], "flags": s[0x19],
                })
            elif nm == "trans":
                recs.append({
                    "i": i,
                    "move": [f32(s, 0x00), f32(s, 0x04), f32(s, 0x08)],
                    "rotate": [f32(s, 0x0C), f32(s, 0x10), f32(s, 0x14)],
                    "scale": [f32(s, 0x18), f32(s, 0x1C)],
                    "fog": c32(s, 0x20),
                })
            elif nm == "time":
                recs.append({
                    "i": i,
                    "key_id": struct.unpack_from("<H", s, 0x00)[0],
                    "trans_id": struct.unpack_from("<H", s, 0x04)[0],
                    "frames": struct.unpack_from("<H", s, 0x06)[0],
                    "flags": struct.unpack_from("<I", s, 0x08)[0],
                    "loop_id": struct.unpack_from("<H", s, 0x0C)[0],
                    "in_hit": s[0x0E], "rate": s[0x0F],
                    "in_trans": s[0x10], "in_key": s[0x11], "in_quad": s[0x12],
                    "rot180": s[0x13],
                    "sfx_mute": struct.unpack_from("<H", s, 0x1A)[0],
                    "sfx_id": struct.unpack_from("<I", s, 0x1C)[0],
                })
            elif nm == "obj":
                name = s[0x10:0x28].split(b"\0", 1)[0].decode("ascii", "replace")
                recs.append({
                    "i": i, "rect": [f32(s, q) for q in range(0, 0x10, 4)],
                    "name": name,
                    "track_id": struct.unpack_from("<H", s, 0x28)[0],
                    "track_no": s[0x2A], "main": s[0x2B],
                    "sb_id": struct.unpack_from("<H", s, 0x2C)[0],
                    "sb_no": s[0x2E], "b2f": s[0x2F],
                })
            elif nm == "track":
                recs.append({
                    "i": i,
                    "time_id": struct.unpack_from("<H", s, 0x00)[0],
                    "time_no": struct.unpack_from("<H", s, 0x02)[0],
                    "time_sum": struct.unpack_from("<I", s, 0x04)[0],
                    "time_once": struct.unpack_from("<i", s, 0x08)[0],
                    "s0c": struct.unpack_from("<i", s, 0x0C)[0],
                    "sb_id": struct.unpack_from("<H", s, 0x10)[0],
                    "sb_no": s[0x12], "time_start": s[0x13],
                    "b14": struct.unpack_from("<H", s, 0x14)[0],
                })
            elif nm == "sb":
                recs.append({"i": i, "hex": s.hex()})
        out["sect"][nm] = recs
    return out


def summarize(db):
    s = db["sect"]
    print("%s  ver %s" % (db["src"], db["ver"]))
    print("sections: " + "  ".join("%s=%d" % (k, len(v)) for k, v in s.items()))
    for o in s["obj"]:
        print("  @%-16s rect=%s track=%d/%d main=%d"
              % (o["name"], ["%.1f" % x for x in o["rect"]],
                 o["track_id"], o["track_no"], o["main"]))
    # 前几条时间线
    for t in s["time"][:6]:
        print("  time key=%-4d trans=%-4d frames=%-4d flags=%#06x loop=%d"
              % (t["key_id"], t["trans_id"], t["frames"], t["flags"], t["loop_id"]))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("mbs")
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()
    db = parse_mbs(open(args.mbs, "rb").read(), args.mbs)
    if args.json:
        json.dump(db, sys.stdout, ensure_ascii=False, separators=(",", ":"))
        print()
    else:
        summarize(db)


if __name__ == "__main__":
    main()
