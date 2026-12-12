#!/usr/bin/env python3
"""text_export.py — 把 RE 繁中文本导出成运行时 JSON（纯标准库）。

复用的解析器：tools/text_probe.py（.fms / .txt 容器、编码、NUL 条目）。
产出：
  data/web/text/text_index.json         表清单（表名/条数/编码/来源/文件路径）
  data/web/text/re/msgsheet/<表>.json   RE 78 个 .fms（UI/剧情/道具/技能…）
  data/web/text/re/archive/<文件>.json  RE 133 篇 ArchiveViewer 文档（整篇一条）
  data/web/text/re/staffroll/<文件>.json RE 2 篇 StaffRoll 字幕脚本
OR 日文（245 txt + 1 PATCH1）与 BOOT / PATCH1_RE 只做索引，不导出全文。

用法：
  python3 tools/text_export.py             # 导出 + 自检
  python3 tools/text_export.py --selftest  # 只自检（不写文件）
"""
import argparse
import hashlib
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import text_probe as tp  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DUMP = os.path.join(ROOT, "data/dump/cpk")
OUT = os.path.join(ROOT, "data/web/text")

# (dump 子目录, 输出子目录, 表名前缀) —— 只导出 RE 繁中
EXPORT_DIRS = [
    ("Odin2_RE/msgsheet", "re/msgsheet", "msgsheet"),
    ("Odin2_RE/ArchiveViewer", "re/archive", "archive"),
    ("Odin2_RE/StaffRoll", "re/staffroll", "staffroll"),
]
INDEX_ONLY = ["Odin2_OR", "Odin2_PATCH1_OR", "Odin2_BOOT", "Odin2_PATCH1_RE"]


def sha256_of(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


def walk(root):
    base = os.path.join(DUMP, root)
    for dirpath, _, names in os.walk(base):
        for n in sorted(names):
            if os.path.splitext(n)[1].lower() in (".txt", ".fms"):
                yield os.path.join(dirpath, n)


def rel_source(path):
    return os.path.relpath(path, ROOT)


def entries_of(rec):
    if rec["kind"] in ("fms", "txt_table"):
        return [{"id": e["index"], "text": e["text"]} for e in rec["entries"]]
    return [{"id": 0, "text": rec["text"]}]


def scan():
    """解析全部 .txt/.fms，返回 [(root, path, rec)]。"""
    recs = []
    for root in [d[0] for d in EXPORT_DIRS] + INDEX_ONLY:
        for path in walk(root):
            recs.append((root, path, tp.probe(path)))
    return recs


def stats_of(recs):
    st = {}
    for root, _, rec in recs:
        s = st.setdefault(root, {"files": 0, "entries": 0, "kinds": {}, "encodings": {}})
        s["files"] += 1
        s["entries"] += rec["count"] or 0
        k = rec["kind"] + ("/" + rec["variant"] if rec["variant"] else "")
        s["kinds"][k] = s["kinds"].get(k, 0) + 1
        s["encodings"][rec["encoding"]] = s["encodings"].get(rec["encoding"], 0) + 1
    return st


def export(recs):
    os.makedirs(OUT, exist_ok=True)
    written = 0
    tables = []
    for root, path, rec in recs:
        if not any(root == d[0] for d in EXPORT_DIRS):
            continue
        outsub, prefix = next((d[1], d[2]) for d in EXPORT_DIRS if d[0] == root)
        stem = os.path.splitext(os.path.basename(path))[0]
        table = prefix + "/" + stem
        entries = entries_of(rec)
        o = {
            "schema": "odin-sphere-port/text-table@1",
            "table": table,
            "kind": rec["kind"],
            "encoding": rec["encoding"],
            "source": rel_source(path),
            "count": rec["count"] if rec["count"] is not None else len(entries),
            "entries": entries,
        }
        dest = os.path.join(OUT, outsub, stem + ".json")
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        with open(dest, "w", encoding="utf-8") as f:
            json.dump(o, f, ensure_ascii=False, separators=(",", ":"))
        written += os.path.getsize(dest)
        tables.append({"table": table, "kind": rec["kind"], "encoding": rec["encoding"],
                       "count": o["count"], "file": os.path.relpath(dest, OUT),
                       "source": o["source"]})

    st = stats_of(recs)
    index = {
        "schema": "odin-sphere-port/text-index@1",
        "primary": "RE（Odin2_RE）繁体中文，UTF-8",
        "source_root": "data/dump/cpk",
        "tables": tables,
        "totals": {
            "tables": len(tables),
            "fms_entries": sum(t["count"] for t in tables if t["kind"] == "fms"),
            "documents": sum(1 for t in tables if t["kind"] == "txt_doc"),
            "bytes": written,
        },
        "index_only": {
            "reason": "日文原版 / 与 RE 重复 / BOOT 小表：只索引，不导出正文",
            "modules": {r: st[r] for r in INDEX_ONLY},
        },
        "duplicates": duplicate_check(),
    }
    with open(os.path.join(OUT, "text_index.json"), "w", encoding="utf-8") as f:
        json.dump(index, f, ensure_ascii=False, indent=1)
    print("wrote data/web/text/text_index.json  tables=%d fms_entries=%d documents=%d %.0f KB"
          % (index["totals"]["tables"], index["totals"]["fms_entries"],
             index["totals"]["documents"], written / 1024.0))
    return index


def duplicate_check():
    """PATCH1_RE 文本与 RE 同名文件逐字节比较。"""
    re = {os.path.relpath(p, os.path.join(DUMP, "Odin2_RE")): sha256_of(p)
          for p in walk("Odin2_RE")}
    pc = {os.path.relpath(p, os.path.join(DUMP, "Odin2_PATCH1_RE")): sha256_of(p)
          for p in walk("Odin2_PATCH1_RE")}
    common = sorted(set(re) & set(pc))
    same = [r for r in common if re[r] == pc[r]]
    return {"Odin2_PATCH1_RE": {"vs": "Odin2_RE", "text_files": len(pc),
                                "identical": len(same),
                                "differing": [r for r in common if re[r] != pc[r]]}}


def selftest(recs):
    st = stats_of(recs)
    assert len(recs) == 660, len(recs)
    expected = {
        "Odin2_OR": (245, 7792), "Odin2_PATCH1_OR": (1, 2186),
        "Odin2_BOOT": (1, 28), "Odin2_PATCH1_RE": (200, 8786),
        "Odin2_RE/msgsheet": (78, 8786), "Odin2_RE/ArchiveViewer": (133, 0),
        "Odin2_RE/StaffRoll": (2, 0),
    }
    for root, (files, entries) in expected.items():
        assert (st[root]["files"], st[root]["entries"]) == (files, entries), (root, st[root])
    assert sum(s["entries"] for s in st.values()) == 27578, sum(s["entries"] for s in st.values())
    d = duplicate_check()["Odin2_PATCH1_RE"]
    assert d["identical"] == 200 and not d["differing"], d

    # 抽样 20 条（10 条 RE 导出表 + 10 条 OR 日文表）：重新编码后必须逐字节出现在源文件里
    groups = [
        [r for r in recs if r[0] == "Odin2_RE/msgsheet"],
        [r for r in recs if r[0] == "Odin2_OR"],
    ]
    samples = []
    for group, want in ((groups[0], 10), (groups[1], 10)):
        step = max(1, len(group) // want)
        for i, (_, path, rec) in enumerate(group[::step][:want]):
            raw = open(path, "rb").read()
            ent = next((e for e in rec["entries"][i:] if e["text"]),
                       next((e for e in rec["entries"] if e["text"]), rec["entries"][0]))
            needle = ent["text"].encode(rec["encoding"])
            off = raw.find(needle)
            assert off >= 0, (path, ent["text"][:30])
            samples.append({"file": os.path.relpath(path, ROOT), "entry": ent["index"],
                            "chars": len(ent["text"]), "offset": off})
    assert len(samples) == 20

    if os.path.exists(os.path.join(OUT, "text_index.json")):
        idx = json.load(open(os.path.join(OUT, "text_index.json"), encoding="utf-8"))
        assert idx["totals"]["tables"] == 213, idx["totals"]
        assert idx["totals"]["fms_entries"] == 8786, idx["totals"]
        for t in idx["tables"]:
            p = os.path.join(OUT, t["file"])
            assert os.path.exists(p), p
            json.load(open(p, encoding="utf-8"))
    print("selftest OK  files=660 entries=27578 (OR 245/7792, RE fms 78/8786, "
          "PATCH1 200 identical)")
    print("text samples 20/20 (entry bytes located in source file):")
    for i, s in enumerate(samples, 1):
        print("  %2d %s #%d %d chars @%d" % (i, s["file"], s["entry"], s["chars"], s["offset"]))


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--selftest", action="store_true", help="只自检，不写文件")
    args = ap.parse_args()
    recs = scan()
    if not args.selftest:
        export(recs)
    selftest(recs)


if __name__ == "__main__":
    main()
