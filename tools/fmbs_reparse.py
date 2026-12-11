#!/usr/bin/env python3
"""FMBS (.mbs) 独立第二实现复核 — 只按 docs/05 的结论重写，不引用 mbs_dump/mbs_preview。

校验 docs/05 的头部/节表/全量计数/blend 分布结论；把文档未解释的头部字节
按类别统计。只读输入，不写任何东西。

  python3 tools/fmbs_reparse.py data/dump              # 全量汇总
  python3 tools/fmbs_reparse.py data/dump --files      # 逐文件类别
  python3 tools/fmbs_reparse.py data/dump --selftest   # 断言 docs/05 的数字
"""

import argparse
import collections
import glob
import os
import struct

# docs/05 §二：节名, 头内指针偏移 p, count 偏移 c, count 宽度, 记录长 k
SECTIONS = [
    ("rect", 0xC8, 0x5A, 2, 0x50),
    ("layer", 0xD0, 0x50, 4, 0x10),
    ("hit", 0xD8, 0x5C, 2, 0x08),
    ("key", 0xE0, 0x62, 2, 0x1C),
    ("trans", 0xE8, 0x5E, 2, 0x24),
    ("time", 0xF0, 0x60, 2, 0x20),
    ("obj", 0xF8, 0x64, 2, 0x30),
    ("track", 0x100, 0x66, 2, 0x18),
    ("sb", 0x108, 0x6A, 2, 0x14),
    ("quad", 0x118, 0x6E, 2, 0x78),
]

# docs/05 声称的全量数字
EXPECTED_FILES = 1518
EXPECTED_TOTALS = {"rect": 36325, "layer": 3534841, "hit": 90662,
                   "key": 313874, "trans": 160930, "time": 1057437,
                   "obj": 99991, "track": 138529, "sb": 6142,
                   "quad": 2343000}
EXPECTED_BLEND = {0: 3199870, 1: 275588, 2: 48418, 6: 10965}

# 头部非文档字节区（docs/05 只给出节表与 version；其余按实测归类）
FIELD_LABELS = [
    (0x04, 4, "u32, 实测 == filesize-0x130"),
    (0x08, 4, "u32, 恒 0x120（头长）"),
    (0x0C, 4, "u32, 恒 0"),
    (0x10, 4, "u32, 恒定"),
    (0x16, 2, "u16, 0x0030/0x0230 两值"),
    (0x18, 4, "u32, 恒定"),
    (0x1C, 4, "u32, 恒 0"),
    (0x20, 0x30, "构建元数据 3 条 16B"),
    (0x54, 4, "u32, 恒 0"),
    (0x58, 2, "u16, 恒 0"),
    (0x68, 2, "u16, 1..43178"),
    (0x6C, 2, "u16, 恒 0"),
    (0x80, 0x40, "char[64], 源包名/文件名"),
    (0xC0, 8, "恒 0"),
]


def u16(d, o):
    return struct.unpack_from("<H", d, o)[0]


def u32(d, o):
    return struct.unpack_from("<I", d, o)[0]


def parse_header(d):
    """按 docs/05 校验头与节表；返回 (节字典, 错误字符串或 None)。"""
    if len(d) < 0x120:
        return None, "size < 0x120"
    if d[:4] != b"FMBS":
        return None, "magic != FMBS"
    if u16(d, 0x14) != 0x72:
        return None, "version != 0x72"
    secs, prev_end, present = {}, 0x120, []
    for nm, p, c, w, k in SECTIONS:
        ptr = u32(d, p)
        cnt = u16(d, c) if w == 2 else u32(d, c)
        if ptr == 0:
            if cnt:
                return None, "%s: count %d with null pointer" % (nm, cnt)
        elif ptr < 0x120 or ptr + cnt * k > len(d):
            return None, "%s: %#x + %d*%#x overflows %#x" % (nm, ptr, cnt, k, len(d))
        else:
            present.append((ptr, cnt, k, nm))
        secs[nm] = (ptr, cnt, k)
    # 实测不变式：各节自 0x120 起按文件偏移连续排列（与节表顺序无关）
    for ptr, cnt, k, nm in sorted(present):
        if ptr != prev_end:
            return None, "%s: gap/overlap at %#x (expected %#x)" % (nm, ptr, prev_end)
        prev_end = ptr + cnt * k
    return secs, None


def scan(root):
    paths = sorted(glob.glob(os.path.join(root, "**", "*.mbs"), recursive=True))
    rep = {
        "files": len(paths), "ok": 0, "fail": [],
        "totals": collections.Counter(), "blend": collections.Counter(),
        "fields": {off: collections.Counter() for off, _, _ in FIELD_LABELS},
        "u04_size_ok": 0, "name_ok": 0, "residual_nonzero": [],
        "presence": collections.Counter(), "flag16": collections.Counter(),
        "u68": collections.Counter(), "tex": collections.Counter(),
        "quad_same": 0, "quad_diff": 0, "rect_z_bad": 0,
        "flags_time": collections.Counter(), "obj_names": collections.Counter(),
        "per_file": [],
    }
    for path in paths:
        d = open(path, "rb").read()
        secs, err = parse_header(d)
        if err:
            rep["fail"].append((path, err))
            continue
        rep["ok"] += 1
        for nm, _, _, _, _ in SECTIONS:
            rep["totals"][nm] += secs[nm][1]

        for off, size, _ in FIELD_LABELS:
            if size == 2:
                rep["fields"][off][u16(d, off)] += 1
            else:
                rep["fields"][off][d[off:off + size].hex()] += 1

        rep["u04_size_ok"] += u32(d, 0x04) == len(d) - 0x130
        raw = d[0x80:0xC0]
        name = raw.split(b"\0", 1)[0]
        rep["name_ok"] += bool(name) and all(32 <= b < 127 for b in name) \
            and raw[len(name):] == b"\0" * (0x40 - len(name))
        rep["flag16"][u16(d, 0x16)] += 1
        rep["u68"][u16(d, 0x68)] += 1
        present = tuple(nm for nm, _, _, _, _ in SECTIONS
                        if secs[nm][0] and nm != "sb")
        rep["presence"][present + (("sb",) if secs["sb"][0] else ())] += 1
        rep["per_file"].append((path, present, u16(d, 0x16), u16(d, 0x68),
                                name.decode("latin1")))

        # 文档未解释的字节：文档覆盖 + 上述归类之外必须全 0
        covered = set(range(0, 4)) | {0x14, 0x15}
        for _, p, c, w, _ in SECTIONS:
            covered |= set(range(p, p + 4)) | set(range(c, c + w))
        for off, size, _ in FIELD_LABELS:
            covered |= set(range(off, off + size))
        residual = [i for i in range(0x120) if i not in covered and d[i]]
        if residual:
            rep["residual_nonzero"].append((path, residual[:8]))

        # 节内容断言（docs/05 §三）
        sp, cnt, _ = secs["layer"]
        for i in range(cnt):
            r = sp + i * 0x10
            rep["blend"][d[r + 6]] += 1
            rep["tex"][d[r + 7]] += 1
        sp, cnt, _ = secs["rect"]
        for i in range(cnt):
            r = sp + i * 0x50
            if any(struct.unpack_from("<f", d, r + o)[0] != 0
                   for o in (0x28, 0x34, 0x40, 0x4C)):
                rep["rect_z_bad"] += 1
        sp, cnt, _ = secs["quad"]
        for i in range(cnt):
            r = sp + i * 0x78
            cols = [d[r + o:r + o + 4] for o in (0x1C, 0x30, 0x44, 0x58)]
            if cols[0] == cols[1] == cols[2] == cols[3]:
                rep["quad_same"] += 1
            else:
                rep["quad_diff"] += 1
        sp, cnt, _ = secs["time"]
        for i in range(cnt):
            rep["flags_time"][u32(d, sp + i * 0x20 + 8)] += 1
        sp, cnt, _ = secs["obj"]
        for i in range(cnt):
            rep["obj_names"][d[sp + i * 0x30 + 0x10:sp + i * 0x30 + 0x28]
                             .split(b"\0", 1)[0]] += 1
    return rep


def print_report(rep, files_mode=False):
    print("files: %d, header OK: %d, failures: %d"
          % (rep["files"], rep["ok"], len(rep["fail"])))
    for path, err in rep["fail"][:10]:
        print("  FAIL %s: %s" % (path, err))
    print("section totals: " + "  ".join(
        "%s=%d" % (nm, rep["totals"][nm]) for nm, _, _, _, _ in SECTIONS))
    print("layers by blend: %s (sum %d)"
          % (dict(sorted(rep["blend"].items())), sum(rep["blend"].values())))
    print("layer tex distinct: %d, range %s..%s"
          % (len(rep["tex"]), min(rep["tex"], default="-"),
             max(rep["tex"], default="-")))
    print("quad 4-corner colors: same %d, differ %d; rect z!=0: %d"
          % (rep["quad_same"], rep["quad_diff"], rep["rect_z_bad"]))
    print("time flags top: %s"
          % {hex(k): v for k, v in rep["flags_time"].most_common(8)})
    print("obj names top: %s"
          % [(k.decode("latin1"), v) for k, v in rep["obj_names"].most_common(8)])
    print()
    print("header bytes not covered by docs/05:")
    print("  0x04 == filesize-0x130: %d/%d" % (rep["u04_size_ok"], rep["files"]))
    for off, size, label in FIELD_LABELS:
        vals = rep["fields"][off]
        ex = [k if size == 2 else k for k in list(vals)[:4]]
        print("  %#04x..%#04x %-28s nz=%d distinct=%d ex=%s"
              % (off, off + size - 1, label,
                 rep["files"] - vals.get("00" * size, 0) if size != 2 else
                 rep["files"] - vals.get(0, 0), len(vals), ex))
    print("  name printable+NUL padded: %d/%d" % (rep["name_ok"], rep["files"]))
    print("  residual undocumented nonzero bytes: %d files"
          % len(rep["residual_nonzero"]))
    print()
    print("section presence/order categories:")
    for sig, n in rep["presence"].most_common():
        print("  %4d  %s" % (n, "+".join(sig)))
    print("flag@0x16: %s" % {hex(k): v for k, v in rep["flag16"].items()})
    u68 = rep["u68"]
    print("u16@0x68: distinct=%d range %d..%d" % (len(u68), min(u68), max(u68)))
    if files_mode:
        print("\nper-file categories:")
        for path, present, flag, u68v, name in rep["per_file"]:
            print("  %s sections=%s flag=%#x u68=%d name=%s"
                  % (os.path.relpath(path), "+".join(present) or "-", flag,
                     u68v, name))


def selftest(rep):
    assert rep["files"] == EXPECTED_FILES, rep["files"]
    assert not rep["fail"], rep["fail"][:3]
    assert rep["ok"] == EXPECTED_FILES
    for nm, want in EXPECTED_TOTALS.items():
        assert rep["totals"][nm] == want, (nm, rep["totals"][nm], want)
    assert dict(rep["blend"]) == EXPECTED_BLEND, dict(rep["blend"])
    assert sum(rep["blend"].values()) == EXPECTED_TOTALS["layer"]
    assert set(rep["tex"]) == set(range(60))
    assert rep["rect_z_bad"] == 0
    assert rep["u04_size_ok"] == EXPECTED_FILES
    assert rep["name_ok"] == EXPECTED_FILES
    assert not rep["residual_nonzero"]
    assert rep["quad_same"] + rep["quad_diff"] == EXPECTED_TOTALS["quad"]
    print("SELFTEST PASS: 1518 headers, totals, blend, layer/quad invariants")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("root", nargs="?", default="data/dump")
    ap.add_argument("--files", action="store_true")
    ap.add_argument("--selftest", action="store_true")
    args = ap.parse_args()
    rep = scan(args.root)
    print_report(rep, args.files)
    if args.selftest:
        selftest(rep)


if __name__ == "__main__":
    main()
