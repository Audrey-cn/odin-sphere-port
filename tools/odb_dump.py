#!/usr/bin/env python3
"""
ODB → JSON/文本时间线导出（Odin Sphere Leifthrasir PSV）

ODB 是剧情/舞台"演出数据库"（object database）：一个文件 = 一场戏，
里面有若干对象（角色 / camera / dramaman 旁白剪影 / 特效），
每对象一条按帧排列的关键帧轨道。它不引用纹理，也不含 quad；
quad 动画在 .mbs（FMBS）里，资源绑定在 .osb，名字表在 .ssb。

实测布局（docs/04）：
  ODB0 16B 头（小文件变体可整体缺失，后移 0x10）
  ODBP 16B 头 + 48B 元数据表；f3=对象表个数
  ODBT[n]：
    +0x08 u32 span（到下一 chunk）；+0x10 u16 count；+0x12 s16 variant
    +0x18/0x1C f32 初始 X/Y；+0x28 char[16] 对象名
    count 条 0x80 记录 @+0x40：
      +0x00 u16 type（轨道/指令类型）
      +0x02 u16 frame       帧号（60fps）
      +0x04 u16 duration    持续帧数
      +0x06 s16 seq         动作序列 id（-1=无）
      +0x10 f32 x  +0x14 f32 y
      +0x20 char[?] 命令名（FADE/MOVE2/PHOZON/...，可空）
      +0x3C u32 flags
  文件尾 16B 零（小变体里出现 "FEOC" 结束记录）

type 已知语义（证据见 docs/04，其余标注 unknown）：
  3 init/相机指令起点（含初始动作名）   1 位移关键帧
  2 动作播放（seq=动作 id）             0x0c 演出指令（duration+name）
  9 开关类指令（f3 0..5）
"""

import argparse
import glob
import json
import os
import struct
import sys

TYPE_KIND = {
    0x00: "unknown0", 0x01: "move_key", 0x02: "action", 0x03: "init",
    0x04: "track4", 0x05: "track5", 0x06: "track6", 0x07: "track7",
    0x08: "track8", 0x09: "toggle", 0x0A: "trackA", 0x0B: "trackB",
    0x0C: "command",
}


def parse_odb(d: bytes, src: str = "?"):
    variant = False
    if d[:4] == b"ODB0":
        p_odb0 = 0
        p_obdp = 0x20
    elif d[0x10:0x14] == b"ODBP":
        p_odb0 = None
        p_obdp = 0x10
        variant = True
    else:
        raise ValueError("%s: no ODB0/ODBP" % src)

    if d[p_obdp:p_obdp + 4] != b"ODBP":
        raise ValueError("%s: no ODBP" % src)
    meta = d[p_obdp + 0x10:p_obdp + 0x30]
    n_tables = struct.unpack_from("<I", d, p_obdp + 0x0C)[0]
    p = p_obdp + struct.unpack_from("<I", d, p_obdp + 8)[0]  # ODBT 起点
    objs = []
    for _ in range(n_tables):
        if d[p:p + 4] != b"ODBT":
            raise ValueError("%s: expected ODBT at %#x" % (src, p))
        span = struct.unpack_from("<I", d, p + 8)[0]
        count, variant_id = struct.unpack_from("<Hh", d, p + 0x10)
        posx, posy = struct.unpack_from("<ff", d, p + 0x18)
        owner = d[p + 0x28:p + 0x38].split(b"\0", 1)[0].decode("ascii", "replace")
        recs = []
        for r in range(count):
            rp = p + 0x40 + r * 0x80
            typ, frame, dur, seq = struct.unpack_from("<HHHh", d, rp)
            x, y = struct.unpack_from("<ff", d, rp + 0x10)
            name = d[rp + 0x20:rp + 0x38].split(b"\0", 1)[0].decode("ascii", "replace")
            flags = struct.unpack_from("<I", d, rp + 0x3C)[0]
            recs.append({"type": typ, "kind": TYPE_KIND.get(typ, "?%#x" % typ),
                         "frame": frame, "dur": dur, "seq": seq,
                         "x": round(x, 3), "y": round(y, 3),
                         "name": name or None, "flags": flags or None})
        objs.append({"name": owner, "variant": variant_id,
                     "pos": [round(posx, 3), round(posy, 3)],
                     "records": recs})
        p += span
    return {"src": src, "header_variant": "short" if variant else "full",
            "meta_hex": meta.hex(), "objects": objs}


def print_text(db):
    for o in db["objects"]:
        print("@%s pos=%s variant=%d records=%d"
              % (o["name"], o["pos"], o["variant"], len(o["records"])))
        for r in o["records"]:
            extra = " %s" % r["name"] if r["name"] else ""
            print("  f%5d +%-4d %-8s seq=%-3d x=%9.2f y=%8.2f%s"
                  % (r["frame"], r["dur"], r["kind"], r["seq"],
                     r["x"], r["y"], extra))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("odb")
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()
    db = parse_odb(open(args.odb, "rb").read(), args.odb)
    if args.json:
        json.dump(db, sys.stdout, ensure_ascii=False, indent=1)
        print()
    else:
        print_text(db)


if __name__ == "__main__":
    main()
