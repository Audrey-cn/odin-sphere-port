#!/usr/bin/env python3
"""ODB 独立第二实现复核 — 按 docs/04 §二 重写，不引用 odb_dump/odb_probe。

校验 docs/04 的 ODB 结构结论（ODB0/ODBP/ODBT/0x80 记录、对象名计数、
类型分布），并逐字节列出文档未覆盖的变体与字段。只读输入，不写任何东西。

  python3 tools/odb_reparse.py data/dump            # 全量汇总
  python3 tools/odb_reparse.py data/dump --files    # 逐文件类别
  python3 tools/odb_reparse.py data/dump --ftx      # 附带 .ftx 外层 magic 扫描
  python3 tools/odb_reparse.py data/dump --selftest # 断言 docs/04 的数字
"""

import argparse
import collections
import glob
import os
import struct

EXPECTED_FILES = 1986
EXPECTED_OBJECTS = 11412
EXPECTED_RECORDS = 191335
EXPECTED_OWNERS = {"dramaman": 2014, "camera": 1918, "player": 954,
                   "gwendolyn": 144, "gwendlyn": 108}
EXPECTED_TYPES = {0x00: 5252, 0x01: 84154, 0x02: 24406, 0x03: 11564,
                  0x04: 6282, 0x05: 4000, 0x06: 1604, 0x07: 40,
                  0x08: 160, 0x09: 4570, 0x0A: 720, 0x0B: 1866,
                  0x0C: 46717}


def u16(d, o):
    return struct.unpack_from("<H", d, o)[0]


def u32(d, o):
    return struct.unpack_from("<I", d, o)[0]


def parse_file(d):
    """返回 (对象列表, 错误列表)。@@0x00..0x30 之外的块按 ODB0 f3 逐个 ODBP 解析。"""
    errs = []
    if d[:4] != b"ODB0":
        return [], ["magic != ODB0"], {"blocks": 0, "meta_gaps": [], "terminator": "?"}
    if len(d) < 0x30:
        return [], ["size < 0x30"], {"blocks": 0, "meta_gaps": [], "terminator": "?"}
    n_blocks = u32(d, 0x0C)
    facts = {"blocks": n_blocks, "meta_gaps": [], "terminator": None}
    if u32(d, 0x08) != 0x20:
        errs.append("ODB0 f2=%#x != 0x20" % u32(d, 0x08))
    if d[0x10:0x14] != b"\x04\x00\x03\x00":
        errs.append("ODB0 +0x10 = %s" % d[0x10:0x14].hex())
    if u32(d, 0x04) != len(d) - 0x30:
        errs.append("ODB0 f1=%d != filesize-0x30=%d"
                    % (u32(d, 0x04), len(d) - 0x30))
    p, objs = 0x20, []
    for bi in range(n_blocks):
        if d[p:p + 4] != b"ODBP":
            errs.append("block %d: no ODBP at %#x" % (bi, p))
            break
        bf1, bf2, n_tables = u32(d, p + 4), u32(d, p + 8), u32(d, p + 0x0C)
        if bf2 != 0x30:
            errs.append("block %d @%#x: f2=%#x != 0x30" % (bi, p, bf2))
        facts["meta_gaps"].append(bf2 - 0x10)
        q, tsum = p + bf2, 0
        for ti in range(n_tables):
            if d[q:q + 4] != b"ODBT":
                errs.append("block %d table %d: no ODBT at %#x" % (bi, ti, q))
                break
            span, cnt, var = u32(d, q + 8), u16(d, q + 0x10), u16(d, q + 0x12)
            px, py = struct.unpack_from("<ff", d, q + 0x18)
            owner = d[q + 0x28:q + 0x38].split(b"\0", 1)[0].decode("latin1")
            extra14 = u32(d, q + 0x14)
            if span != 0x40 + cnt * 0x80:
                errs.append("block %d table %d: span %#x != 0x40+%d*0x80"
                            % (bi, ti, span, cnt))
            recs = []
            for r in range(cnt):
                rp = q + 0x40 + r * 0x80
                typ, frame, dur, seq = struct.unpack_from("<HHHh", d, rp)
                x, y = struct.unpack_from("<ff", d, rp + 0x10)
                nm = d[rp + 0x20:rp + 0x38].split(b"\0", 1)[0].decode("latin1")
                flags = u32(d, rp + 0x3C)
                recs.append({"type": typ, "frame": frame, "dur": dur,
                             "seq": seq, "x": x, "y": y, "name": nm,
                             "flags": flags,
                             "nz": {
                                 "+0x08..10": d[rp + 8:rp + 0x10] != b"\0" * 8,
                                 "+0x18..20": d[rp + 0x18:rp + 0x20] != b"\0" * 8,
                                 "+0x38..3C": d[rp + 0x38:rp + 0x3C] != b"\0" * 4,
                                 "+0x40..80": d[rp + 0x40:rp + 0x80] != b"\0" * 0x40,
                             }})
            objs.append({"name": owner, "variant": var, "pos": (px, py),
                         "extra14": extra14, "records": recs, "block": bi,
                         "nz_20_28": d[q + 0x20:q + 0x28] != b"\0" * 8})
            q += span
            tsum += span
        if tsum != bf1:
            errs.append("block %d @%#x: f1=%d != sum(span)=%d"
                        % (bi, p, bf1, tsum))
        p = q
    if d[p:p + 4] == b"FEOC":
        facts["terminator"] = "FEOC"
        p += 16
    elif d[p:p + 16] == b"\0" * 16:
        facts["terminator"] = "zero16"
        p += 16
    else:
        facts["terminator"] = "?"
        errs.append("no 16B zero/FEOC terminator at %#x" % p)
    if p != len(d):
        errs.append("trailing %d bytes at %#x" % (len(d) - p, p))
    facts["objs"] = objs
    return objs, errs, facts


def scan(root):
    paths = sorted(glob.glob(os.path.join(root, "**", "*.ODB"), recursive=True))
    rep = {
        "files": len(paths), "ok": 0, "fail": [],
        "files_odb0": 0, "files_short": 0, "blocks": 0,
        "objects": 0, "objects_main": 0, "objects_extra": 0,
        "records": 0, "owners": collections.Counter(),
        "owners_main": collections.Counter(), "owners_extra": collections.Counter(),
        "variants": collections.Counter(), "types": collections.Counter(),
        "flags_ff": collections.Counter(), "flags_nz": collections.Counter(),
        "flags_top": collections.defaultdict(collections.Counter),
        "ranges": collections.defaultdict(lambda: [1 << 30, -1, 1 << 30, -1]),
        "terminators": collections.Counter(), "odb0_f3": collections.Counter(),
        "meta_gaps": collections.Counter(),
        "obdp_f1_ok": 0, "obdp_blocks": 0, "odb0_f1_ok": 0,
        "extra14": collections.Counter(), "nz": collections.Counter(),
        "names_nonascii": 0, "per_file": [],
    }
    for path in paths:
        d = open(path, "rb").read()
        if d[:4] == b"ODB0":
            rep["files_odb0"] += 1
        else:
            rep["files_short"] += 1
        objs, errs, facts = parse_file(d)
        if errs:
            rep["fail"].append((path, errs))
            continue
        rep["ok"] += 1
        rep["blocks"] += facts["blocks"]
        rep["odb0_f3"][facts["blocks"]] += 1
        rep["terminators"][facts["terminator"]] += 1
        for g in facts["meta_gaps"]:
            rep["meta_gaps"][g] += 1
            rep["obdp_blocks"] += 1
        rep["odb0_f1_ok"] += u32(d, 0x04) == len(d) - 0x30
        for o in objs:
            rep["objects"] += 1
            rep["owners"][o["name"]] += 1
            if o["block"] == 0:
                rep["objects_main"] += 1
                rep["owners_main"][o["name"]] += 1
            else:
                rep["objects_extra"] += 1
                rep["owners_extra"][o["name"]] += 1
            rep["variants"][o["variant"]] += 1
            rep["extra14"][o["extra14"]] += 1
            rep["nz"]["odbt+0x20..28"] += o["nz_20_28"]
            for r in o["records"]:
                rep["records"] += 1
                rep["types"][r["type"]] += 1
                rr = rep["ranges"][r["type"]]
                rr[0] = min(rr[0], r["frame"])
                rr[1] = max(rr[1], r["frame"])
                rr[2] = min(rr[2], r["dur"])
                rr[3] = max(rr[3], r["dur"])
                if r["flags"]:
                    rep["flags_nz"][r["type"]] += 1
                    rep["flags_top"][r["type"]][r["flags"]] += 1
                if r["flags"] == 0xFF:
                    rep["flags_ff"][r["type"]] += 1
                if r["name"] and not all(32 <= b < 127 for b in
                                         r["name"].encode("latin1")):
                    rep["names_nonascii"] += 1
                for k, v in r["nz"].items():
                    rep["nz"][k] += v
        # sum(span) == ODBP f1 另行统计
        rep["obdp_f1_ok"] += check_obdp_f1(d, facts)
        rep["per_file"].append((path, facts, len(objs),
                                sum(len(o["records"]) for o in objs)))
    return rep


def check_obdp_f1(d, facts):
    """��读一遍块表，确认 ODBP f1 == 各 ODBT span 之和。"""
    p = 0x20
    ok = 0
    for _ in range(facts["blocks"]):
        if d[p:p + 4] != b"ODBP":
            break
        n = u32(d, p + 0x0C)
        q = p + u32(d, p + 8)
        tsum = 0
        for _ in range(n):
            if d[q:q + 4] != b"ODBT":
                break
            tsum += u32(d, q + 8)
            q += u32(d, q + 8)
        ok += tsum == u32(d, p + 4)
        p = q
    return ok


def print_report(rep, files_mode=False, ftx=None):
    print("files: %d (ODB0 %d, short %d), parsed OK %d, failures %d"
          % (rep["files"], rep["files_odb0"], rep["files_short"],
             rep["ok"], len(rep["fail"])))
    for path, errs in rep["fail"][:10]:
        print("  FAIL %s: %s" % (path, errs[:3]))
    print("ODB0 f3 (ODBP block count): %s"
          % {k: v for k, v in sorted(rep["odb0_f3"].items())})
    print("ODBP blocks: %d; header->ODBT gap: %s bytes (docs '48B' = ODBP 16B header + gap)"
          % (rep["obdp_blocks"], dict(rep["meta_gaps"])))
    print("objects: %d (docs layout first-ODBP %d + extension %d), records: %d"
          % (rep["objects"], rep["objects_main"], rep["objects_extra"],
             rep["records"]))
    print("ODB0 f1 == filesize-0x30: %d/%d; ODBP f1 == sum(span): %d/%d"
          % (rep["odb0_f1_ok"], rep["files"], rep["obdp_f1_ok"],
             rep["obdp_blocks"]))
    print("terminator: %s" % dict(rep["terminators"]))
    print("owners main top: %s"
          % [(k, v) for k, v in rep["owners_main"].most_common(12)])
    print("extension owners: %s"
          % [(k, v) for k, v in rep["owners_extra"].most_common(5)])
    print("types: %s" % {hex(k): v for k, v in sorted(rep["types"].items())})
    print("variant @ODBT+0x12: %s (negative=%d)"
          % (dict(sorted(rep["variants"].items())),
             sum(v for k, v in rep["variants"].items() if k >= 0x8000)))
    print("record ranges (type: frame, duration): %s"
          % {hex(t): (r[0], r[1], r[2], r[3]) for t, r in sorted(rep["ranges"].items())})
    print("records with +0x3C == 0xFF by type: %s; nonzero by type: %s"
          % ({hex(k): v for k, v in rep["flags_ff"].items()},
             {hex(k): v for k, v in rep["flags_nz"].items()}))
    print("  type 0x0C top +0x3C values: %s"
          % [hex(k) for k, _ in rep["flags_top"][0x0C].most_common(5)])
    print("undocumented ODBT+0x14 values: %s"
          % {(("0xffffffff" if k == 0xFFFFFFFF else hex(k))): v
             for k, v in rep["extra14"].most_common(4)})
    print("nonzero undocumented record/table byte regions: %s"
          % dict(rep["nz"]))
    print("record names non-ASCII: %d" % rep["names_nonascii"])
    if ftx:
        print("ftx outer magic: %s (files %d)"
              % ({k.decode("latin1"): v for k, v in ftx.items()},
                 sum(ftx.values())))
    if files_mode:
        print("\nper-file categories:")
        for path, facts, nobj, nrec in rep["per_file"]:
            print("  %s blocks=%d tables=%d records=%d term=%s"
                  % (os.path.relpath(path), facts["blocks"],
                     nobj, nrec, facts["terminator"]))


def scan_ftx(root):
    files = glob.glob(os.path.join(root, "**", "*.ftx"), recursive=True)
    c = collections.Counter()
    for f in files:
        c[open(f, "rb").read(4)] += 1
    return c


def selftest(rep, ftx=None):
    assert rep["files"] == EXPECTED_FILES, rep["files"]
    assert not rep["fail"], rep["fail"][:3]
    assert rep["ok"] == EXPECTED_FILES
    assert rep["files_odb0"] == EXPECTED_FILES and rep["files_short"] == 0
    assert rep["objects_main"] == EXPECTED_OBJECTS, rep["objects_main"]
    assert rep["objects_extra"] == 4, rep["objects_extra"]
    assert rep["records"] == EXPECTED_RECORDS, rep["records"]
    for k, v in EXPECTED_OWNERS.items():
        assert rep["owners_main"][k] == v, (k, rep["owners_main"][k], v)
    assert dict(rep["types"]) == EXPECTED_TYPES, dict(rep["types"])
    assert not any(k >= 0x8000 for k in rep["variants"])
    assert dict(rep["meta_gaps"]) == {0x20: rep["obdp_blocks"]}
    assert dict(rep["terminators"]) == {"FEOC": 1986}
    assert rep["obdp_f1_ok"] == rep["obdp_blocks"]
    assert rep["odb0_f1_ok"] == EXPECTED_FILES
    if ftx is not None:
        assert sum(ftx.values()) == 2613 and dict(ftx) == {b"FTEX": 2613}
    print("SELFTEST PASS: 1986 headers, objects/records/owners/types, "
          "span/terminator invariants%s"
          % (", ftx 2613/2613 FTEX" if ftx is not None else ""))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("root", nargs="?", default="data/dump")
    ap.add_argument("--files", action="store_true")
    ap.add_argument("--ftx", action="store_true")
    ap.add_argument("--selftest", action="store_true")
    args = ap.parse_args()
    ftx = scan_ftx(args.root) if args.ftx else None
    rep = scan(args.root)
    print_report(rep, args.files, ftx)
    if args.selftest:
        selftest(rep, ftx)


if __name__ == "__main__":
    main()
