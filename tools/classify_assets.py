#!/usr/bin/env python3
"""按内容头部特征对 data/dump/cpk 全库聚簇，并与 CPK TOC 对账。

用法：
    python3 -I tools/classify_assets.py data/dump/cpk [--vpk data/dump/vpk]
                             [--out data/work/classify/report.json]

判定优先级：4 字节 magic → 头部结构特征 → 扩展名兜底（仅用于无 magic 的
小格式）。扩展名只报告、不主导分类；magic 与扩展名冲突会单独列出。
"""

import argparse
import collections
import importlib.util
import json
import os
import struct
import sys

# magic → (class, 显示名, 置信度, 结构状态, 备注)
MAGIC = {
    b"FTEX": ("ftex", "FTEX", "high", "parsed", "Vanillaware 纹理容器（docs/04）"),
    b"ODB0": ("odb", "ODB0", "high", "parsed", "剧情演出时间线 ODB0/ODBP/ODBT（docs/04）"),
    b"FMBS": ("fmbs", "FMBS", "high", "parsed", "quad 精灵动画库（docs/05）"),
    b"FMSB": ("fmsb", "FMSB", "high", "parsed", "字符串表 FMSB（docs/10）"),
    b"OEB\0": ("oeb", "OEB\\0", "medium", "partial", "EnemyArrange：敌配置，含 .ODB 引用与 BULLET/FIREBREATH 等命令串"),
    b"OSB\0": ("osb", "OSB\\0", "high", "parsed", "场景资源绑定（docs/08）"),
    b"ORB\0": ("orb", "ORB\\0", "medium", "partial", "Round/ 回合定义，含 .oeb/.osb/.mbs/.ftx 路径"),
    b"OAB\0": ("oab", "OAB\\0", "low", "header-only", "ABILITY/ 角色能力表；仅识别 magic，未解析"),
    b"OARE": ("oare", "OARE", "medium", "partial", "区域容器，含 OSTG/OLAN 块与 .FTP/.MBP 引用"),
    b"OTBM": ("otbm", "OTBM", "low", "header-only", "OTM/ 角色/MBS 映射候选；仅识别 magic，未解析"),
    b"DRG\0": ("drg", "DRG\\0", "low", "header-only", "DbReg 数据库注册；仅识别 magic，未解析"),
    b"MPD\0": ("mpd", "MPD\\0", "low", "header-only", "GUI 地图数据；仅识别 magic，未解析"),
    b"AFS2": ("cri_awb", "AFS2", "high", "parsed", "CRI AWB 音频归档（docs/09）"),
}

META = {
    "cri_acb": ("@UTF + ACB Format", "high", "parsed", "CRI ACB 音频索引（docs/09）"),
    "cri_acf": ("@UTF + ACF Format", "high", "parsed", "CRI ACF 全局配置，非音频（docs/09）"),
    "ssb": ("无 magic；u16 高位标记表", "medium", "partial", "符号/名字表，0x30 定长记录（docs/04）"),
    "zld": ("无 magic；u32@0=7 + .ARD/.SSB 引用", "low", "heuristic", "OR 关卡加载描述候选"),
    "txt_cp932": ("无 magic；16 零字节 + count@0x10", "high", "parsed", "CP932 对话表（docs/10）"),
    "txt_utf8": ("EF BB BF（UTF-8 BOM）", "high", "parsed", "文档/字幕脚本（docs/10）"),
    "bin_table": ("无 magic；u32 引导表", "low", "unresolved", "Other/ 参数/索引表，语义未知"),
    "mgt_grid": ("无 magic；0x1f=1 掩码网格", "low", "heuristic", "Mandra.mgt，网格候选"),
    "ril_round_info": ("无 magic；u32@0=2 列表", "low", "heuristic", "RoundInfoList.ril"),
    "unknown": ("未匹配", "low", "unresolved", "未归属"),
}

EXPECTED_EXT = {
    "ftex": {"ftx"}, "odb": {"odb"}, "fmbs": {"mbs"}, "fmsb": {"fms"},
    "oeb": {"oeb"}, "osb": {"osb"}, "orb": {"orb"}, "oab": {"oab"},
    "oare": {"ard"}, "otbm": {"otm"}, "drg": {"drg"}, "mpd": {"mpd"},
    "cri_acb": {"acb"}, "cri_acf": {"acf"}, "cri_awb": {"awb"},
}


def classify(path):
    """返回 (class, magic 显示名, 头部签名 hex, 置信度, 状态, 备注)。"""
    with open(path, "rb") as f:
        head = f.read(32)
        m = head[:4]
        if m in MAGIC:
            name, disp, conf, status, note = MAGIC[m]
            return name, disp, m.hex(), conf, status, note
        if m == b"@UTF":
            f.seek(0)
            blob = f.read(65536)
            if b"ACF Format" in blob:
                name = "cri_acf"
            elif b"ACB Format" in blob:
                name = "cri_acb"
            else:
                name = "cri_acb" if os.path.splitext(path)[1].lower() == ".acb" else "cri_acf"
            disp, conf, status, note = META[name]
            return name, disp, m.hex(), conf, status, note
        if head.startswith(b"\xef\xbb\xbf"):
            disp, conf, status, note = META["txt_utf8"]
            return "txt_utf8", disp, head[:3].hex(), conf, status, note
        if len(head) >= 20 and head[:16] == b"\0" * 16 and struct.unpack("<I", head[16:20])[0]:
            disp, conf, status, note = META["txt_cp932"]
            return "txt_cp932", disp, head[:4].hex(), conf, status, note
        if len(head) >= 4 and head[1] == 0x80 and head[2:4] == b"\0\0":
            disp, conf, status, note = META["ssb"]
            return "ssb", disp, head[:4].hex(), conf, status, note
        if m == b"\x07\0\0\0":
            f.seek(0)
            blob = f.read(4096)
            if b".ARD" in blob or b".SSB" in blob:
                disp, conf, status, note = META["zld"]
                return "zld", disp, m.hex(), conf, status, note
        if len(head) >= 32 and head[31] == 1 and head[:31] == b"\0" * 31:
            disp, conf, status, note = META["mgt_grid"]
            return "mgt_grid", disp, head[:4].hex(), conf, status, note
        if m == b"\x02\0\0\0":
            disp, conf, status, note = META["ril_round_info"]
            return "ril_round_info", disp, m.hex(), conf, status, note
        ext = os.path.splitext(path)[1].lower()
        if ext == ".bin":
            disp, conf, status, note = META["bin_table"]
            return "bin_table", disp, m.hex(), conf, status, note
        disp, conf, status, note = META["unknown"]
        return "unknown", disp, m.hex(), conf, status, note


def _load_cpk():
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "cpk_extract.py")
    spec = importlib.util.spec_from_file_location("cpk_extract", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def toc_stats(vpk_dir):
    """读 TOC：每包 (entries, sum ExtractSize)。"""
    cpk_mod = _load_cpk()
    rows = []
    for fn in sorted(os.listdir(vpk_dir)):
        if not fn.upper().endswith(".CPK"):
            continue
        cpk = cpk_mod.CPK(os.path.join(vpk_dir, fn))
        rows.append((fn[:-4], len(cpk.entries),
                     sum(r["ExtractSize"][0] for r in cpk.entries)))
    return rows


def walk_disk(root):
    stats = collections.defaultdict(lambda: [0, 0])
    total_n = total_b = 0
    for dp, _, fs in os.walk(root):
        rel = os.path.relpath(dp, root)
        pkg = rel.split(os.sep)[0]
        for f in fs:
            p = os.path.join(dp, f)
            n = os.path.getsize(p)
            stats[pkg][0] += 1
            stats[pkg][1] += n
            total_n += 1
            total_b += n
    return stats, total_n, total_b


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("root", help="dump 目录，如 data/dump/cpk")
    ap.add_argument("--vpk", help="CPK 目录；默认 root 同级的 vpk/")
    ap.add_argument("--out", default=os.path.join(
        os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
        "data", "work", "classify", "report.json"))
    args = ap.parse_args()

    root = os.path.abspath(args.root)
    vpk = os.path.abspath(args.vpk) if args.vpk else os.path.join(
        os.path.dirname(root), "vpk")

    classes = {}
    mismatches = []
    n_files = n_bytes = 0
    for dp, _, fs in os.walk(root):
        for f in sorted(fs):
            p = os.path.join(dp, f)
            rel = os.path.relpath(p, root)
            ext = os.path.splitext(f)[1].lower()
            name, disp, sig, conf, status, note = classify(p)
            size = os.path.getsize(p)
            n_files += 1
            n_bytes += size
            c = classes.setdefault(name, {
                "class": name, "magic": disp, "confidence": conf,
                "structure_status": status, "notes": note,
                "files": 0, "bytes": 0,
                "ext": collections.Counter(), "headers": collections.Counter(),
                "example": None,
            })
            c["files"] += 1
            c["bytes"] += size
            c["ext"][ext] += 1
            c["headers"][sig] += 1
            if c["example"] is None:
                c["example"] = rel
            if name in EXPECTED_EXT and ext.lstrip(".") not in EXPECTED_EXT[name]:
                mismatches.append({"path": rel, "class": name,
                                   "ext": ext, "expected": sorted(EXPECTED_EXT[name])})

    unknown = classes.get("unknown", {"files": 0, "bytes": 0})

    toc = toc_stats(vpk) if os.path.isdir(vpk) else []
    toc_n = sum(r[1] for r in toc)
    toc_b = sum(r[2] for r in toc)
    disk, disk_n, disk_b = walk_disk(root)
    pkg_rows = []
    for pkg, entries, extract in toc:
        d = disk.get(pkg, [0, 0])
        pkg_rows.append({"package": pkg, "toc_files": entries, "toc_bytes": extract,
                         "disk_files": d[0], "disk_bytes": d[1],
                         "file_delta": d[0] - entries, "byte_delta": d[1] - extract})

    out_classes = []
    for c in sorted(classes.values(), key=lambda x: -x["bytes"]):
        c["pct_bytes"] = round(c["bytes"] * 100.0 / n_bytes, 4)
        c["ext"] = dict(sorted(c["ext"].items(), key=lambda x: -x[1]))
        c["headers"] = dict(c["headers"].most_common())
        out_classes.append(c)

    status = collections.Counter()
    status_bytes = collections.Counter()
    for c in classes.values():
        status[c["structure_status"]] += c["files"]
        status_bytes[c["structure_status"]] += c["bytes"]

    report = {
        "input": {"root": root, "files": n_files, "bytes": n_bytes,
                  "mb": round(n_bytes / 1e6, 3)},
        "toc": {"vpk": vpk, "packages": pkg_rows,
                "files": toc_n, "bytes": toc_b,
                "file_delta": n_files - toc_n, "byte_delta": n_bytes - toc_b},
        "classes": out_classes,
        "magic_ext_mismatches": mismatches,
        "unknown": {"files": unknown["files"], "bytes": unknown["bytes"]},
        "structure_status": {k: {"files": status[k], "bytes": status_bytes[k]}
                            for k in sorted(status)},
    }

    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)

    out_size = os.path.getsize(args.out)

    print(f"扫描: {n_files} 文件 / {n_bytes} 字节 ({n_bytes/1e6:.2f} MB)")
    print(f"类别: {len(classes)} 个（unknown {unknown['files']} 文件 / {unknown['bytes']} 字节）")
    print(f"magic↔扩展名冲突: {len(mismatches)}")
    print(f"TOC 对账: 条目 {toc_n} (差 {n_files - toc_n}) / "
          f"字节 {toc_b} (差 {n_bytes - toc_b})")
    for r in pkg_rows:
        print(f"  {r['package']:16} TOC {r['toc_files']:5}/{r['toc_bytes']:10}  "
              f"磁盘 {r['disk_files']:5}/{r['disk_bytes']:10}  "
              f"差 {r['file_delta']}/{r['byte_delta']}")
    print(f"输出: {args.out} ({out_size} 字节)")

    # 自检：归属全覆盖且字节总和与 TOC 零误差
    assert sum(c["files"] for c in classes.values()) == n_files
    assert sum(c["bytes"] for c in classes.values()) == n_bytes
    if toc:
        assert n_files == toc_n, "条目数与 TOC 不一致"
        assert n_bytes == toc_b, "字节数与 TOC 不一致"
        assert all(r["file_delta"] == 0 and r["byte_delta"] == 0 for r in pkg_rows)
    return 0


if __name__ == "__main__":
    sys.exit(main())
