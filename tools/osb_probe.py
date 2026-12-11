#!/usr/bin/env python3
"""
osb_probe.py — .osb 资源引用表取证（纯标准库）

实测结构（590/590 个 RE .osb 全部成立，见 docs/08-osb关卡拼装.md）：

  0x00  char[4]  "OSB\\0"
  0x04  u32      4            （版本/常量）
  0x08  u32      0
  0x0C  u32      0
  0x10  资源表开始（以下偏移都相对这里，base = 0x10）
        u32      count
        u32      size         表总长（含本 8 字节），表结束于 0x10+size
        u32[count] offset      相对 base 的字符串偏移，严格升序
        char[]   strings       NUL 结尾，仅 .mbs / .ftx
  0x10+size 起是关卡道具/灯光记录（CHAIR、PORTAL00、LIGHT…），
            与引用表条目没有一一对应的变换字段。

用法
  python3 -I tools/osb_probe.py data/dump/cpk/Odin2_RE/Stage/Endelphia/Area01_01.osb
"""

import argparse
import struct
import sys

BASE = 0x10


def parse_table(data, path):
    if data[:4] != b"OSB\0":
        raise SystemExit("%s: 不是 OSB（magic=%r）" % (path, data[:4]))
    version = struct.unpack_from("<I", data, 4)[0]
    count, size = struct.unpack_from("<II", data, BASE)
    if not (0 < count < 200 and 8 <= BASE + size <= len(data)):
        raise SystemExit("%s: 资源表头异常 count=%d size=%d" % (path, count, size))
    entries = []
    for i in range(count):
        rel = struct.unpack_from("<I", data, BASE + 8 + 4 * i)[0]
        start = BASE + rel
        end = data.find(b"\0", start, BASE + size)
        if start < BASE or end < 0:
            raise SystemExit("%s: 条目 %d 偏移/字符串越界 rel=%d" % (path, i, rel))
        text = data[start:end].decode("ascii", "replace")
        entries.append({"index": i, "rel": rel, "abs": start, "text": text})
    return {"version": version, "count": count, "size": size,
            "end": BASE + size, "entries": entries}


def kind(text):
    low = text.lower()
    if low.endswith(".mbs"):
        return "mbs"
    if low.endswith(".ftx"):
        return "ftx"
    return "other"


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("osb")
    args = ap.parse_args()

    data = open(args.osb, "rb").read()
    t = parse_table(data, args.osb)

    print("file:   %s" % args.osb)
    print("size:   %d bytes" % len(data))
    print("header: OSB\\0  version=%d" % t["version"])
    print("table:  base=0x%04X  count=%d  size=%d  end=0x%04X"
          % (BASE, t["count"], t["size"], t["end"]))
    print("payload after table: %d bytes" % (len(data) - t["end"]))
    print()
    print("  idx   rel     abs      type   string")
    for e in t["entries"]:
        print("  %3d   0x%04X  0x%04X   %-5s  %s"
              % (e["index"], e["rel"], e["abs"], kind(e["text"]), e["text"]))

    print()
    by_kind = {}
    for e in t["entries"]:
        by_kind.setdefault(kind(e["text"]), []).append(e)
    print("summary: count=%d (%s)"
          % (t["count"], "  ".join("%s=%d" % (k, len(v))
                                  for k, v in sorted(by_kind.items()))))

    seen = {}
    for e in t["entries"]:
        seen.setdefault(e["text"], []).append(e["index"])
    dupes = [(s, ix) for s, ix in seen.items() if len(ix) > 1]
    print("unique:  %d / %d" % (len(seen), t["count"]))
    if dupes:
        for s, ix in dupes:
            print("  duplicate %r at indices %s" % (s, ix))

    mbs = [e for e in by_kind.get("mbs", [])]
    print("mbs refs (in table order): %d" % len(mbs))
    for e in mbs:
        print("  %2d  %s" % (e["index"], e["text"]))


if __name__ == "__main__":
    main()
