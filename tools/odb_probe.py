#!/usr/bin/env python3
"""
ODB 取证探针（第二版：按实测 chunk/记录结构解析）

ODB（场景对象库，cutscene/stage direction）：
  ODB0 @0x00   16B 头：f1=尾载荷大小, f2=ODBP 偏移(0x20), f3=1
  ODBP @0x20   16B 头：f1=尾载荷大小, f2=0x30, f3=后续 ODBT 个数
               48B 表（7 项？）
  ODBT[n]     每块：
    +0x00 "ODBT"  +0x04 0  +0x08 chunk_span  +0x0C 0
    +0x10 u16 count  +0x12 s16 (-1 或变体号)
    +0x18 f32 posX  +0x1C f32 posY
    +0x28 name[16]  对象名
    count 条 0x80 记录 @+0x40：
    +0x00 u16 type  +0x02 u16 f2  +0x04 u16 f3  +0x06 s16 f4
    +0x10 f32 v1（可能还有 +0x14 v2）
    +0x20 name[?]   命令名
    +0x3C u32 flags
  末尾 16B 零尾
"""

import argparse
import glob
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from odb_dump import parse_odb
from collections import Counter, defaultdict


def parse(path):
    d = open(path, "rb").read()
    try:
        return parse_odb(d, path)
    except ValueError:
        return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("root")
    ap.add_argument("--names", action="store_true", help="列对象名/命令名")
    args = ap.parse_args()
    files = sorted(glob.glob(os.path.join(args.root, "**", "*.ODB"), recursive=True))
    type_n = Counter()
    type_names = defaultdict(Counter)
    type_f2 = defaultdict(list)
    type_f3 = defaultdict(list)
    owners = Counter()
    cmds = Counter()
    flags_n = Counter()
    variants = Counter()
    bad = 0
    n_obj = 0
    n_rec = 0
    v1_by_type = defaultdict(list)
    for f in files:
        db = parse(f)
        if db is None:
            bad += 1
            continue
        variants[db["header_variant"]] += 1
        for o in db["objects"]:
            n_obj += 1
            owners[o["name"]] += 1
            for r in o["records"]:
                n_rec += 1
                typ = r["type"]
                type_n[typ] += 1
                nm = r["name"]
                if nm:
                    type_names[typ][nm] += 1
                    cmds[nm] += 1
                if len(type_f2[typ]) < 200000:
                    type_f2[typ].append(r["frame"])
                    type_f3[typ].append(r["dur"])
                    if abs(r["x"]) > 0.01:
                        v1_by_type[typ].append(r["x"])
                flags_n[r["flags"] or 0] += 1
    print("files %d  bad %d  objects %d  records %d" % (len(files), bad, n_obj, n_rec))
    print("\n== 记录类型 ==")
    for t, n in type_n.most_common():
        f2s = type_f2[t]
        f3s = type_f3[t]
        v1s = v1_by_type[t]
        v1r = ("%.1f..%.1f" % (min(v1s), max(v1s))) if v1s else "-"
        print("type %#06x n=%-7d f2 %d..%d  f3 %d..%d  v1 %s  names=%s"
              % (t, n, min(f2s), max(f2s), min(f3s), max(f3s), v1r,
                 dict(type_names[t].most_common(6))))
    print("\n== 对象名 top 40 ==")
    for n, c in owners.most_common(40):
        print("  %-20s %d" % (n, c))
    print("\n== 命令名 top 40 ==")
    for n, c in cmds.most_common(40):
        print("  %-20s %d" % (n, c))
    print("\nvariant:", dict(variants))
    print("flags:", {hex(k): v for k, v in flags_n.most_common(8)})


if __name__ == "__main__":
    main()
