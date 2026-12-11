#!/usr/bin/env python3
"""
FTEX 全量取证扫描（只统计，不写图）

依赖 ftex_decode 的容器/GXT 解析，输出：
  - 外层变体（正常 / 历史补丁零头分支，实测 0 样本 / dummy 槽）
  - GXT 像素格式分布（格式字 → 数量、字节、代表文件）
  - 尺寸分布、调色板使用、解析错误
"""

import argparse
import glob
import os
import struct
import sys
from collections import Counter, defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ftex_decode as fd


def scan(root):
    files = sorted(glob.glob(os.path.join(root, "**", "*.ftx"), recursive=True))
    fmt_n = Counter()
    fmt_bytes = Counter()
    dims = Counter()
    pal = Counter()
    variants = Counter()
    errors = defaultdict(list)
    examples = {}
    n_tex = 0
    dummy_slots = 0

    for path in files:
        rel = os.path.relpath(path, root)
        data = open(path, "rb").read()
        try:
            if data[:4] != b"FTEX":
                # PATCH1_RE/GUI/SD_*.ftx：外层 16 字节清零，目录从 0x10 起，
                # 块位置仍按正常公式，尾部有 "FEOC" 标记
                first = None
                q = 0
                while True:
                    q = data.find(b"FTX0", q)
                    if q < 0:
                        break
                    sz2 = struct.unpack_from("<I", data, q + 8)[0]
                    if sz2 == 0x40 and data[q + 0x40:q + 0x44] == b"GXT\0":
                        first = q
                        break
                    q += 4
                if not data[:16].strip(b"\0") and first:
                    variants["patch-zero-header"] += 1
                    count = (first - 0x20) // 0x30
                    hdr = first
                    entries = []
                    for i in range(count):
                        p = 0x10 + i * 0x30
                        name = data[p:p + 32].split(b"\0", 1)[0].decode("ascii", "replace")
                        entries.append({"name": name})
                    chunks = []
                    p = hdr
                    for i in range(count):
                        if data[p:p + 4] != b"FTX0":
                            raise ValueError("patch: no FTX0 at %#x" % p)
                        sz1, sz2 = struct.unpack_from("<II", data, p + 4)
                        chunks.append({"gxt_off": p + sz2, "sz1": sz1, "sz2": sz2})
                        p += sz1 + sz2
                else:
                    raise ValueError("bad magic %r" % data[:4])
            else:
                variants["normal"] += 1
                entries, chunks = fd.parse_ftex(data)
            for e, c in zip(entries, chunks):
                g = data[c["gxt_off"]:c["gxt_off"] + c["sz1"]]
                if g[:4] != b"GXT\0":
                    dummy_slots += 1
                    continue
                info = fd.parse_gxt(g)
                n_tex += 1
                key = info["fmt"]
                fmt_n[key] += 1
                fmt_bytes[key] += info["size"]
                dims[(info["w"], info["h"])] += 1
                pal["palette" if info["pal"] >= 0 else "none"] += 1
                if key not in examples:
                    examples[key] = (rel, info)
        except Exception as ex:
            errors[type(ex).__name__].append((rel, str(ex)))

    print("files: %d  textures: %d  dummy slots: %d"
          % (len(files), n_tex, dummy_slots))
    print("outer variants:", dict(variants))
    print("palette:", dict(pal))
    print("\n== 格式分布 ==")
    total_b = sum(fmt_bytes.values())
    for key, n in fmt_n.most_common():
        name = fd.FORMATS.get(key, ("UNKNOWN-%08x" % key,))[0]
        b = fmt_bytes[key]
        ex = examples[key][0]
        print("  %#010x %-10s %5d  %10d B %5.1f%%  e.g. %s"
              % (key, name, n, b, 100 * b / total_b, ex))
    print("\n== 非二次幂/特殊格式样例 ==")
    for key, (rel, info) in examples.items():
        if key not in fd.FORMATS:
            print("  %s  %#010x %ux%u size=%d"
                  % (rel, key, info["w"], info["h"], info["size"]))
    print("\n== 尺寸 top 15 ==")
    for (w, h), n in dims.most_common(15):
        print("  %5d x %-5d %d" % (w, h, n))
    if errors:
        print("\n== 错误 ==")
        for k, lst in errors.items():
            print(" ", k, len(lst), lst[:3])


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("root")
    args = ap.parse_args()
    scan(args.root)
