#!/usr/bin/env python3
"""font_export.py — 把 SD_Font 图集与字符索引导出成运行时数据（纯标准库）。

复用 tools/font_map.py 的图集解算（格→字、区点流、缺字、覆盖率），产出：
  data/web/font/SD_Font.png     图集 PNG（左半 = 游戏字形；右半 x+1024 为同集副本）
  data/web/font/glyph_map.json  字符 → 图集格 (col,row,x,y,w,h,adv,baseline)
                                  + 3,723 格全表 + 7 缺字 + RE 语料 574 缺字清单
                                  + 源 FTX / PNG 的 SHA-256

用法：
  python3 tools/font_export.py             # 导出 + 自检
  python3 tools/font_export.py --selftest  # 只自检（不写文件）
"""
import argparse
import hashlib
import json
import os
import shutil
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import font_map as fm  # noqa: E402

ROOT = fm.ROOT
OUT_DIR = os.path.join(ROOT, "data/web/font")
OUT_PNG = os.path.join(OUT_DIR, "SD_Font.png")
OUT_JSON = os.path.join(OUT_DIR, "glyph_map.json")
SRC_PNG = fm.ATLAS_PNG
TWIN_PNG = os.path.join(fm.FONT_DIR, "SD_Font.0.png")
FTX_SOURCES = ["data/dump/cpk/Odin2_RE/OnMemory/SD_Font.ftx",
               "data/dump/cpk/Odin2_ORSD/Font.ftx"]
BASELINE = 22  # 格顶 +22px 为基线（docs/21 §9）
RE_CORPUS = ["Odin2_RE/msgsheet/*.json", "Odin2_RE/ArchiveViewer/*.json"]


def sha256_of(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def build_charmap(cells):
    """字符 -> 格；顺序与 font_map.build_charmap 一致（先到先得）。"""
    m = {}

    def add(ch, **v):
        m.setdefault(ch, v)

    for c in cells:
        if not c["char"] or c.get("missing"):
            continue
        add(c["char"], col=c["s"], row=c["r"], x=c["x"], y=c["y"],
            w=fm.CELL_W, h=fm.CELL_H, adv=fm.CELL_W, baseline=BASELINE,
            source="grid", ku=c["ku"], cell=c["cell"])
    for c in fm.ascii_cells():
        add(c["char"], col=c["s"] if c["s"] is not None else ord(c["char"]) - 0x20,
            row=0, x=c["x"], y=0, w=10, h=fm.CELL_H, adv=10,
            baseline=BASELINE, source="ascii")
    for ch, x in fm.TAIL:
        add(ch, col=(x - fm.X0) // fm.CELL_W, row=0, x=x, y=0,
            w=fm.CELL_W, h=fm.CELL_H, adv=fm.CELL_W, baseline=BASELINE,
            source="row0_tail")
    for ch, x in fm.TAIL_UNCERTAIN:
        add(ch, col=(x - fm.X0) // 10, row=0, x=x, y=0, w=10, h=fm.CELL_H,
            adv=10, baseline=BASELINE, source="row0_tail?", uncertain=True)
    for r, s, ch in fm.extra_chars():
        add(ch, col=s, row=r, x=fm.X0 + fm.CELL_W * s, y=fm.row_y(r),
            w=fm.CELL_W, h=fm.CELL_H, adv=fm.CELL_W, baseline=BASELINE,
            source="extra", ku=fm.kuten_of(ch)[0], cell=fm.kuten_of(ch)[1])
    return m


def re_unmapped(charmap):
    text, nfiles = fm.corpus_text([os.path.join(fm.TEXT_DIR, p) for p in RE_CORPUS])
    cov = fm.coverage(text, charmap)
    return {
        "corpus": "RE（Odin2_RE/msheet + ArchiveViewer，UTF-8 繁中）",
        "files": nfiles,
        "occurrences": cov["occurrences"],
        "unique": cov["unique"],
        "mapped_unique": cov["mapped_unique"],
        "weighted_coverage": cov["weighted_coverage"],
        "unique_coverage": cov["unique_coverage"],
        "count": len(cov["unmapped"]),
        "chars": [{"char": ch, "codepoint": "U+%04X" % ord(ch), "count": n,
                   "reason": fm.reason_of(ch, charmap)}
                  for ch, n in cov["unmapped"]],
    }


def build():
    stream, cells = fm.atlas_cells()
    charmap = build_charmap(cells)
    px_w, px_h, px = fm.read_png(SRC_PNG)
    return {
        "schema": "odin-sphere-port/font-glyph-map@1",
        "atlas": {
            "png": "data/web/font/SD_Font.png",
            "size": [px_w, px_h],
            "sha256": sha256_of(SRC_PNG),
            "source": [{"path": p, "sha256": sha256_of(os.path.join(ROOT, p))}
                       for p in FTX_SOURCES],
            "pixel_identical_pages": ["Font.0.png", "SD_Font.0.png"],
            "note": "左半 x∈[0,1024) 为索引坐标；右半同一字符集副本，x+1024。",
        },
        "metrics": {
            "cell": [fm.CELL_W, fm.CELL_H],
            "fullwidth_adv": fm.CELL_W,
            "halfwidth_adv": 10,
            "line_height": fm.CELL_H,
            "baseline": BASELINE,
            "notdef_policy": "不渲染或替换 U+FFFD；见 missing_glyphs",
        },
        "grid": {
            "rows": fm.GRID_ROWS, "slots_per_row": fm.SLOTS,
            "x_origin": fm.X0, "x_pitch": fm.CELL_W,
            "row_y_rule": "r<=38: y=26*r; r>=39: y=1026+26*(r-39)",
            "stream_offset": fm.STREAM_OFFSET, "half2_dx": fm.HALF_DX,
            "row0_ascii": "U+0020..U+007E, x=1+10*(code-0x20), adv=10",
        },
        "charmap": charmap,
        "cells": [{"r": c["r"], "s": c["s"], "x": c["x"], "y": c["y"],
                   "kind": c["kind"], "char": c["char"], "ku": c["ku"],
                   "cell": c["cell"],
                   **({"codepoint": c["codepoint"]} if c.get("codepoint") else {}),
                   **({"missing": True} if c.get("missing") else {})}
                  for c in cells],
        "missing_glyphs": [
            {"char": ch, "codepoint": "U+%04X" % ord(ch), "ku": ku, "cell": cell}
            for ch, (ku, cell) in fm.MISSING.items()],
        "benign_box_glyph": [
            {"char": ch, "ku": ku, "cell": cell, "note": "字形即实心方块，可正常使用"}
            for ch, (ku, cell) in fm.BENIGN_BOX.items()],
        "unmapped": re_unmapped(charmap),
    }, (px_w, px_h, px)


def export(gm):
    os.makedirs(OUT_DIR, exist_ok=True)
    shutil.copyfile(SRC_PNG, OUT_PNG)
    with open(OUT_JSON, "w", encoding="utf-8") as f:
        json.dump(gm, f, ensure_ascii=False, separators=(",", ":"))
    print("wrote %s (%d cells, %d chars, %d unmapped, %.0f KB)"
          % (os.path.relpath(OUT_JSON, ROOT), len(gm["cells"]), len(gm["charmap"]),
             gm["unmapped"]["count"], os.path.getsize(OUT_JSON) / 1024.0))
    print("wrote %s (%.2f MB, sha256 %s)"
          % (os.path.relpath(OUT_PNG, ROOT), os.path.getsize(OUT_PNG) / 1048576.0,
             gm["atlas"]["sha256"]))


def crop_sha256(px, w, x, y, cw=20, ch=26):
    h = hashlib.sha256()
    for yy in range(y, min(y + ch, len(px) // (w * 4))):
        h.update(px[(yy * w + x) * 4:(yy * w + x + cw) * 4])
    return h.hexdigest()


def selftest(gm, px_w, px_h, px):
    fm.selftest(px_w, px_h, px)  # 逐格像素分类（3723 格）
    assert len(gm["cells"]) == 3723, len(gm["cells"])
    assert len(gm["charmap"]) == 3749, len(gm["charmap"])
    assert len(gm["missing_glyphs"]) == 7
    u = gm["unmapped"]
    assert (u["unique"], u["mapped_unique"], u["count"]) == (2122, 1548, 574), u
    assert u["weighted_coverage"] == 0.8771 and u["unique_coverage"] == 0.7295, u
    assert gm["atlas"]["sha256"] == sha256_of(SRC_PNG)
    assert sha256_of(TWIN_PNG) == gm["atlas"]["sha256"], "Font.0.png != SD_Font.0.png"
    for s in gm["atlas"]["source"]:
        assert os.path.getsize(os.path.join(ROOT, s["path"])) > 0, s

    # 抽样 20 个字形：坐标在界内、有墨、裁片字节哈希可复核
    chars = ["．", "？", "、", "。", "，", "あ", "ぁ", "マ", "亜", "撃",
             "■", "A", "a", "~", "の", "ア", "漢", "字", "魔", "！"]
    samples = []
    for ch in chars:
        g = gm["charmap"].get(ch)
        assert g, ch
        x, y, w, h = g["x"], g["y"], g["w"], g["h"]
        assert 0 <= x < px_w and 0 <= y < px_h, (ch, x, y)
        n, bb = fm.ink_box(px, px_w, px_h, x, y, w, h)
        if ch not in ("　", " "):
            assert n > 0, (ch, n)
        samples.append({"char": ch, "x": x, "y": y, "ink": n,
                        "crop_sha256": crop_sha256(px, px_w, x, y, w, h)})
    assert len(samples) == 20
    print("selftest OK  cells=3723 charmap=3749 missing=7 unmapped=574 "
          "(cov %.2f%% / %.2f%%)" % (u["weighted_coverage"] * 100, u["unique_coverage"] * 100))
    print("glyph samples 20/20 (crop sha256 = atlas PNG bytes at col,row):")
    for i, s in enumerate(samples, 1):
        print("  %2d %s %s x=%d y=%d ink=%d sha256=%s" % (
            i, s["char"], "missing" if s["ink"] == 0 else "glyph",
            s["x"], s["y"], s["ink"], s["crop_sha256"][:16]))
    if os.path.exists(OUT_PNG):
        assert sha256_of(OUT_PNG) == gm["atlas"]["sha256"], "exported PNG differs"
    if os.path.exists(OUT_JSON):
        d = json.load(open(OUT_JSON, encoding="utf-8"))
        assert (len(d["cells"]), len(d["charmap"]), d["unmapped"]["count"]) == (3723, 3749, 574)
        assert d["atlas"]["sha256"] == gm["atlas"]["sha256"]


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--selftest", action="store_true", help="只自检，不写文件")
    args = ap.parse_args()
    gm, (px_w, px_h, px) = build()
    if not args.selftest:
        export(gm)
    selftest(gm, px_w, px_h, px)


if __name__ == "__main__":
    main()
