#!/usr/bin/env python3
"""SD_Font / Font.ftx 图集字符索引：格 -> 字符、字符 -> 格。详见 docs/21-字体与字形索引.md

图集实测（Font.0.png = SD_Font.ftx 解出的 2048×2048 RGBA）：
  - 字形区：73 行 × 51 格，格 20×26，列距 20（x=1+20*s），
    行 y 分两段：r<=38 为 26*r，r>=39 为 1026+26*(r-39)（1024 页边界跳 36）。
  - 顺序：JIS X 0208 区点流（ku1..ku47，即符号 + 第一水准汉字）。
    奇数 ku 在 c63 之后有一颗 0x7F 空档格（实画成 .notdef 方框）；
    偶数 ku 去掉尾部未分配格；奇数 ku 保留尾部未分配格（画方框）；
    ku13 尾部裁 2 格；ku47（最后一组）尾部留白且无 0x7F 格。
    图集位置 p=(r-1)*51+s 对应区点流下标 p+4（前 4 格是 ku1 c1..c4）。
  - 行 0：ASCII 0x20..0x7E，半角 10px 步进；行 0 尾部另有 ？、。，。
  - 行 74/75：99 个第二水准补充汉字（按文本用量挑选，非 JIS 顺序）。
  - 左右两半（x 与 x+1024）是同一字符集的两套栅格（笔画粗细略有差异）。
  - 个别格画成 .notdef 方框 = 字体缺字：∥ ‘ ’ “ ” 圏 圃；■ 本身就是实心方框。

用法：
  python3 tools/font_map.py             # 自检 + 写 data/work/font/*.json
  python3 tools/font_map.py --selftest  # 只做断言
"""

import argparse
import glob
import hashlib
import json
import os
import re
import statistics
import struct
import sys
import zlib
from collections import Counter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FONT_DIR = os.path.join(ROOT, "data/work/font")
ATLAS_PNG = os.path.join(FONT_DIR, "Font.0.png")
TEXT_DIR = os.path.join(ROOT, "data/work/text")
DUMP_DIR = os.path.join(ROOT, "data/dump/cpk")

GRID_ROWS = 73
SLOTS = 51
CELL_W = 20
CELL_H = 26
X0 = 1
HALF_DX = 1024          # 左右两半同一格相差 1024px（栅格略有 1px 偏移）
STREAM_OFFSET = 4       # 图集格 p ↔ 区点流[p+4]

# 行 0 尾部：ku1 c2..c4（、。，）落在 20px 栅格的 48/49/50 格；另有一颗 ？
TAIL = [("、", 961), ("。", 981), ("，", 1001)]
TAIL_UNCERTAIN = [("？", 951)]

# 字体缺字（格内画成 .notdef 实心方框，无法用于渲染）
MISSING = {
    "∥": (1, 34), "‘": (1, 38), "’": (1, 39), "“": (1, 40), "”": (1, 41),
    "圏": (23, 87), "圃": (42, 64),
}
# ■ 的格与 .notdef 方框完全同形（本字形就是实心方块，可正常使用）
BENIGN_BOX = {"■": (2, 3)}

EXTRA_74 = "煌膠殲鬨掟焉騙愴贄絆傲彷徨穽鬱蛆懺罠魍魎矮詛躾焙獪穹褄唸跪倅蹂躙喘嗚逞癪迸抉憑耄碌腑眷楔攫枷侘辣謳懼傀"
EXTRA_75 = "儡吼闊舐悖曖眩暈腱痺睨孕囮贖磔癇吝嵌咎靄穢悸嬲驕貪孵窩貶鏃爛冤囁撼竦邂逅峙檄闖嘲慄愕躊躇熾燼呟鄙"

# ---------------------------------------------------------------- PNG

def read_png(path):
    """极简 PNG 读取：8bit RGBA、非隔行。返回 (w, h, bytearray RGBA)。"""
    data = open(path, "rb").read()
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError("%s: not PNG" % path)
    q = 8
    w = h = None
    idat = bytearray()
    while q < len(data):
        length = struct.unpack(">I", data[q:q + 4])[0]
        tag = data[q + 4:q + 8]
        payload = data[q + 8:q + 8 + length]
        if tag == b"IHDR":
            w, h, depth, ctype, _, _, interlace = struct.unpack(">IIBBBBB", payload)
            if depth != 8 or ctype != 6 or interlace:
                raise ValueError("%s: 只支持 8bit RGBA 非隔行" % path)
        elif tag == b"IDAT":
            idat += payload
        elif tag == b"IEND":
            break
        q += 12 + length
    raw = zlib.decompress(bytes(idat))
    px = bytearray(w * h * 4)
    stride = w * 4
    prev = bytearray(stride)
    q = 0
    for y in range(h):
        f = raw[q]; q += 1
        line = bytearray(raw[q:q + stride]); q += stride
        if f == 1:
            for i in range(4, stride):
                line[i] = (line[i] + line[i - 4]) & 255
        elif f == 2:
            for i in range(stride):
                line[i] = (line[i] + prev[i]) & 255
        elif f == 3:
            for i in range(stride):
                a = line[i - 4] if i >= 4 else 0
                line[i] = (line[i] + ((a + prev[i]) >> 1)) & 255
        elif f == 4:
            for i in range(stride):
                a = line[i - 4] if i >= 4 else 0
                b = prev[i]
                c = prev[i - 4] if i >= 4 else 0
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                line[i] = (line[i] + pr) & 255
        elif f != 0:
            raise ValueError("%s: 未知 PNG filter %d" % (path, f))
        px[y * stride:(y + 1) * stride] = line
        prev = line
    return w, h, px

# ---------------------------------------------------------------- 区点流

def decode_kuten(ku, cell):
    """JIS X 0208 区点 -> cp932 字符；未分配返回 None。"""
    lead = 0x81 + (ku - 1) // 2 if ku < 63 else 0xE0 + (ku - 63) // 2
    if ku & 1:
        trail = cell + 0x3F if cell <= 63 else cell + 0x40
    else:
        trail = cell + 0x9E
    if not 0x40 <= trail <= 0xFC:
        return None
    try:
        return bytes((lead, trail)).decode("cp932")
    except UnicodeDecodeError:
        return None


def kuten_stream():
    """图集字形区的区点流（与像素位置一一对应，剔除符号行与补充块）。"""
    entries = []  # (ku, cell, char|None, kind)  kind: glyph/box/hole/blank
    for ku in range(1, 48):
        cells = [decode_kuten(ku, c) for c in range(1, 95)]
        assigned = [c for c in range(1, 95) if cells[c - 1]]
        if not assigned:
            continue
        first, last = assigned[0], assigned[-1]
        if ku == 47:  # 最后一组：未分配格留白，且无 0x7F 空档格
            for c in range(first, 95):
                ch = cells[c - 1]
                entries.append((ku, c, ch, "glyph" if ch else "blank"))
            continue
        end = (92 if ku == 13 else 94) if ku & 1 else last
        for c in range(first, end + 1):
            ch = cells[c - 1]
            entries.append((ku, c, ch, "glyph" if ch else "box"))
            if ku & 1 and c == 63:
                entries.append((ku, c, None, "hole"))
    return entries


def row_y(r):
    return 26 * r if r <= 38 else 1026 + 26 * (r - 39)


def kuten_of(ch):
    """字符 -> (ku, cell)（cp932 双字节，否则 None）。"""
    try:
        b = ch.encode("cp932")
    except UnicodeEncodeError:
        return None
    if len(b) != 2:
        return None
    lead = b[0]
    hi = lead - 0x81 if lead <= 0x9F else lead - 0xC1
    base = hi * 2 + 1
    for ku in (base, base + 1):
        for c in range(1, 95):
            if decode_kuten(ku, c) == ch:
                return ku, c
    return None


def extra_chars():
    assert len(EXTRA_74) == 51 and len(EXTRA_75) == 48
    return ([(74, s, ch) for s, ch in enumerate(EXTRA_74)] +
            [(75, s, ch) for s, ch in enumerate(EXTRA_75)])


def atlas_cells():
    stream = kuten_stream()
    cells = []
    for r in range(1, GRID_ROWS + 1):
        for s in range(SLOTS):
            p = (r - 1) * SLOTS + s
            ku, cell, ch, kind = stream[p + STREAM_OFFSET]
            d = {
                "r": r, "s": s, "ku": ku, "cell": cell,
                "x": X0 + CELL_W * s, "y": row_y(r),
                "kind": kind, "char": ch,
                "half2_x": X0 + CELL_W * s + HALF_DX,
            }
            if ch:
                d["codepoint"] = "U+%04X" % ord(ch)
                if ch in MISSING:
                    d["missing"] = True
                elif ch in BENIGN_BOX:
                    d["note"] = "字形即实心方块；与 .notdef 同形"
            cells.append(d)
    return stream, cells


def ascii_cells():
    out = []
    for code in range(0x20, 0x7F):
        ch = chr(code)
        out.append({
            "char": ch, "codepoint": "U+%04X" % code,
            "r": 0, "s": None, "x": X0 + 10 * (code - 0x20), "y": 0,
            "w": 10, "h": CELL_H, "adv": 10,
            "half2_x": X0 + 10 * (code - 0x20) + HALF_DX,
            "kind": "space" if code == 0x20 else "glyph",
        })
    return out


# ---------------------------------------------------------------- 像素判定

def ink_box(px, w, h, x0, y0, cw=CELL_W, ch=CELL_H):
    xs = []
    ys = []
    n = 0
    for y in range(y0, min(y0 + ch, h)):
        base = y * w
        for x in range(x0, min(x0 + cw, w)):
            if px[(base + x) * 4 + 3] > 32:
                xs.append(x - x0)
                ys.append(y - y0)
                n += 1
    if not n:
        return 0, None
    bb = (min(xs), min(ys), max(xs), max(ys))
    return n, bb


def classify_cell(px, w, h, x0, y0):
    n, bb = ink_box(px, w, h, x0, y0)
    if not n:
        return "blank", n, bb
    bw = bb[2] - bb[0] + 1
    bh = bb[3] - bb[1] + 1
    fill = n / float(bw * bh)
    if fill >= 0.9 and 10 <= bw <= 17 and 14 <= bh <= 21 and n > 150:
        return "box", n, bb
    return "glyph", n, bb

# ---------------------------------------------------------------- 自检

def selftest(px_w, px_h, px):
    stream, cells = atlas_cells()
    assert (px_w, px_h) == (2048, 2048), "图集尺寸 %dx%d" % (px_w, px_h)
    assert len(stream) >= GRID_ROWS * SLOTS + STREAM_OFFSET
    assert len(cells) == GRID_ROWS * SLOTS, len(cells)
    assert sum(1 for c in cells if c["kind"] == "blank") == 24, "ku47 尾部应有 24 格留白"

    # 每格类别与像素一致；缺字格是唯一的 glyph->box 例外
    miss_seen = set()
    for c in cells:
        kind, n, bb = classify_cell(px, px_w, px_h, c["x"], c["y"])
        exp = c["kind"]
        if exp in ("box", "hole"):
            assert kind == "box", (c, kind, n, bb)
        elif exp == "blank":
            assert kind == "blank", (c, kind, n, bb)
        else:  # glyph
            if c.get("missing"):
                assert kind == "box", (c, kind, n, bb)
                miss_seen.add(c["char"])
            elif c["char"] in BENIGN_BOX:
                assert kind == "box", (c, kind, n, bb)
            else:
                assert kind == "glyph", (c, kind, n, bb)
    assert miss_seen == set(MISSING), miss_seen

    # 行 0 ASCII/尾部锚点
    for x in (891, 901):                       # y z
        assert ink_box(px, px_w, px_h, x, 0)[0] > 0
    for _, x in TAIL + TAIL_UNCERTAIN:
        assert ink_box(px, px_w, px_h, x, 0)[0] > 0
    assert ink_box(px, px_w, px_h, X0 + 10 * (0x41 - 0x20), 0)[0] > 0  # A

    # 具体字形锚点（行的分格位置）
    def cell_at(r, s):
        return cells[(r - 1) * SLOTS + s]
    assert cell_at(1, 0)["char"] == "．"
    assert cell_at(9, 1)["char"] == "マ" and cell_at(9, 2)["char"] == "ミ"
    assert cell_at(9, 3)["kind"] == "hole"
    assert cell_at(9, 4)["char"] == "ム"
    assert cell_at(29, 39)["char"] == "圏" and cell_at(29, 39).get("missing")
    assert cell_at(64, 26)["char"] == "圃" and cell_at(64, 26).get("missing")

    # 补充块：全为 cp932 第二水准、互不重复
    ex = extra_chars()
    assert len(ex) == 99
    chars = [ch for _, _, ch in ex]
    assert len(set(chars)) == 99
    for _, _, ch in ex:
        kc = kuten_of(ch)
        assert kc and 48 <= kc[0] <= 84, (ch, kc)
    # 右半是同字符集副本（抽样两行）
    for r in (15, 40):
        for s in range(0, 12):
            c = cell_at(r, s)
            if c["kind"] == "glyph":
                a = ink_box(px, px_w, px_h, c["x"], c["y"])[0]
                b = ink_box(px, px_w, px_h, c["half2_x"], c["y"])[0]
                assert (a > 0) == (b > 0), (c, a, b)

# ---------------------------------------------------------------- 语料覆盖率

CONTROL_RE = re.compile("@[A-Za-z_][A-Za-z0-9_]*\\s*\\((?:[^()]|[(][^()]*[)])*\\)", re.S)
TAG_RE = re.compile("@[A-Za-z_][A-Za-z0-9_]*")
COMMENT_RE = re.compile("//[^\\n]*")


def clean_text(t):
    t = COMMENT_RE.sub("", t)
    t = CONTROL_RE.sub("", t)
    t = TAG_RE.sub("", t)
    return t


def corpus_text(patterns):
    parts = []
    files = []
    for pat in patterns:
        for f in sorted(glob.glob(pat, recursive=True)):
            files.append(f)
            d = json.load(open(f, encoding="utf-8"))
            for e in d.get("entries") or []:
                if isinstance(e, dict) and e.get("text"):
                    parts.append(clean_text(e["text"]))
            if not d.get("entries") and d.get("text"):
                parts.append(clean_text(d["text"]))
    return "".join(parts), len(files)


WS = " \t\r\n　﻿"


def build_charmap(cells):
    """字符 -> 格。缺字（'.notdef'）不进入可渲染表。"""
    m = {}
    for c in cells:
        ch = c["char"]
        if not ch or c.get("missing"):
            continue
        m.setdefault(ch, {"x": c["x"], "y": c["y"], "w": CELL_W, "h": CELL_H,
                          "adv": CELL_W, "half2_x": c["half2_x"],
                          "source": "grid", "ku": c["ku"], "cell": c["cell"]})
    for c in ascii_cells():
        m.setdefault(c["char"], {"x": c["x"], "y": c["y"], "w": c["w"], "h": c["h"],
                                 "adv": c["adv"], "half2_x": c["half2_x"],
                                 "source": "ascii"})
    for ch, x in TAIL:
        m.setdefault(ch, {"x": x, "y": 0, "w": CELL_W, "h": CELL_H,
                          "adv": CELL_W, "half2_x": x + HALF_DX, "source": "row0_tail"})
    for ch, x in TAIL_UNCERTAIN:
        m.setdefault(ch, {"x": x, "y": 0, "w": 10, "h": CELL_H,
                          "adv": 10, "half2_x": x + HALF_DX, "source": "row0_tail?",
                          "uncertain": True})
    for r, s, ch in extra_chars():
        m.setdefault(ch, {"x": X0 + CELL_W * s, "y": row_y(r), "w": CELL_W,
                          "h": CELL_H, "adv": CELL_W,
                          "half2_x": X0 + CELL_W * s + HALF_DX,
                          "source": "extra", "r": r, "s": s})
    return m


def reason_of(ch, charmap):
    if ch in MISSING:
        return "JIS 已分配，但图集该格画成 .notdef 方框（字体缺字）"
    kc = kuten_of(ch)
    if kc:
        if kc[0] <= 47:
            return "JIS 第一水准（ku%d c%d），但不在图集可映射格" % kc
        return "JIS 第二水准 ku%d c%d；不在 99 字补充块" % kc
    return "不在 JIS X 0208（cp932 不可编码），应为繁体中文等"


def coverage(text, charmap):
    cnt = Counter(text)
    visible = Counter({ch: n for ch, n in cnt.items() if ch not in WS})
    unmapped = [(ch, n) for ch, n in visible.items() if ch not in charmap]
    mapped_occ = sum(n for ch, n in visible.items() if ch in charmap)
    total = sum(visible.values())
    return {
        "occurrences": total,
        "unique": len(visible),
        "mapped_occurrences": mapped_occ,
        "mapped_unique": len(visible) - len(unmapped),
        "weighted_coverage": round(mapped_occ / total, 4) if total else 0,
        "unique_coverage": round((len(visible) - len(unmapped)) / len(visible), 4) if visible else 0,
        "unmapped": sorted(unmapped, key=lambda kv: -kv[1]),
    }

# ---------------------------------------------------------------- 副字体网格测量

def measure_grid(path):
    w, h, px = read_png(path)
    ink_rows = []
    for y in range(h):
        any_ink = False
        for x in range(0, w, 2):
            if px[((y * w) + x) * 4 + 3] > 32:
                any_ink = True
                break
        if any_ink:
            ink_rows.append(y)
    bands = []
    if ink_rows:
        s = p = ink_rows[0]
        for y in ink_rows[1:]:
            if y - p > 1:
                bands.append((s, p))
                s = y
            p = y
        bands.append((s, p))
    row_pitch = None
    if len(bands) > 2:
        row_pitch = statistics.median(bands[i + 1][0] - bands[i][0] for i in range(len(bands) - 1))
    col_pitch = None
    starts = []
    if bands:
        y0, y1 = bands[min(3, len(bands) - 1)]
        cols = [x for x in range(w) if any(px[((y * w) + x) * 4 + 3] > 32 for y in range(y0, y1 + 1))]
        s = p = cols[0]
        for x in cols[1:]:
            if x - p > 1:
                starts.append((s, p))
                s = x
            p = x
        starts.append((s, p))
        if len(starts) > 2:
            col_pitch = statistics.median(starts[i + 1][0] - starts[i][0] for i in range(len(starts) - 1))
    return {
        "image": os.path.relpath(path, ROOT),
        "size": [w, h],
        "row_band_tops": [b[0] for b in bands],
        "row_band_count": len(bands),
        "row_pitch_px": row_pitch,
        "col_pitch_px": col_pitch,
        "first_band_glyph_starts": [s[0] for s in starts[:6]],
        "glyph_starts_in_sample_band": len(starts),
        "note": "测量值：行带=有墨的水平带，列距=样本行带内墨块起点差的中位数",
    }


GRID_NOTES = {
    "Font.0.png": "主图集（与 SD_Font.0.png 像素一致）。精确网格：r<=38 y=26r，r>=39 y=1026+26(r-39)；51*20px；行 0 ASCII 10px 步进。",
    "SD_font_a.0.png": "SD 字体 A 第 1 页（42px 格距，约 24×24 格/页）。内容序为同族区点顺序，未做逐格反推。",
    "SD_font_a.1.png": "SD 字体 A 第 2 页。",
    "SD_font_a.2.png": "SD 字体 A 第 3 页。",
    "SD_font_a.3.png": "SD 字体 A 第 4 页（22 行）。",
    "SD_font_b.0.png": "SD 字体 B 第 1 页（32px 格距，32×32 格/页）。",
    "SD_font_b.1.png": "SD 字体 B 第 2 页；OCR 抽样显示第一水准汉字按区点顺序排列，个别字被替换/插入（如 悖、愴、慄、憑、懺 等与主图集补充块重叠的字）。",
    "SD_font_b.2.png": "SD 字体 B 第 3 页（仅 6 行）。",
    "SD_font_c.0.png": "SD 字体 C（小号 UI，12 行，符号+拉丁区，42px 格距）。",
    "Skill_Font.0.png": "技能名字体（大号，格距 ~65-69px，非规则 20px 体系）。",
    "Skill_Font.1.png": "技能名字体第 2 页（3 行）。",
}

# PNG -> 来源 FTX（同一 FTX 可解出多页；两个 FTX 可解出像素一致的同一页）
FTX_OF = {
    "Font.0.png": ["data/dump/cpk/Odin2_ORSD/Font.ftx",
                   "data/dump/cpk/Odin2_RE/OnMemory/SD_Font.ftx"],
    "SD_Font.0.png": ["data/dump/cpk/Odin2_ORSD/Font.ftx",
                      "data/dump/cpk/Odin2_RE/OnMemory/SD_Font.ftx"],
    "SD_font_a.0.png": ["data/dump/cpk/Odin2_BOOT/SD_font_a.ftx"],
    "SD_font_a.1.png": ["data/dump/cpk/Odin2_BOOT/SD_font_a.ftx"],
    "SD_font_a.2.png": ["data/dump/cpk/Odin2_BOOT/SD_font_a.ftx"],
    "SD_font_a.3.png": ["data/dump/cpk/Odin2_BOOT/SD_font_a.ftx"],
    "SD_font_b.0.png": ["data/dump/cpk/Odin2_BOOT/SD_font_b.ftx"],
    "SD_font_b.1.png": ["data/dump/cpk/Odin2_BOOT/SD_font_b.ftx"],
    "SD_font_b.2.png": ["data/dump/cpk/Odin2_BOOT/SD_font_b.ftx"],
    "SD_font_c.0.png": ["data/dump/cpk/Odin2_BOOT/SD_font_c.ftx"],
    "Skill_Font.0.png": ["data/dump/cpk/Odin2_ORSD/Skill_Font.ftx"],
    "Skill_Font.1.png": ["data/dump/cpk/Odin2_ORSD/Skill_Font.ftx"],
    "SD_Skill_Font.0.png": ["data/dump/cpk/Odin2_RE/GUI/SD_Skill_Font.ftx"],
    "SD_Skill_Font.1.png": ["data/dump/cpk/Odin2_RE/GUI/SD_Skill_Font.ftx"],
}

# PATCH1_RE 的 GUI 纹理里没有字体图集（2026-12 实测页面积/格式；内容为 UI 图）
PATCH1_GUI = [
    {"ftx": "Odin2_PATCH1_RE/GUI/SD_Bookshelf.ftx", "pages": ["512x256 dxt5"]},
    {"ftx": "Odin2_PATCH1_RE/GUI/SD_ChrSelect.ftx", "pages": ["2048x2048 dxt5", "2048x1024 dxt5"]},
    {"ftx": "Odin2_PATCH1_RE/GUI/SD_Enemy_Icon.ftx", "pages": ["1024x1024 dxt5"]},
    {"ftx": "Odin2_PATCH1_RE/GUI/SD_Installation.ftx", "pages": ["256x512 dxt5", "256x512 dxt5"]},
    {"ftx": "Odin2_PATCH1_RE/GUI/SD_Interface.ftx", "pages": ["1024x512 dxt5", "1024x512 dxt5", "256x128 dxt5", "256x128 dxt5"]},
    {"ftx": "Odin2_PATCH1_RE/GUI/SD_title.ftx", "pages": ["1024x1024 dxt5", "512x512 dxt5", "1024x512 dxt5", "128x128 dxt5", "1024x512 dxt5", "1024x1024 dxt5", "1024x1024 dxt5", "512x256 dxt5", "256x256 dxt5", "1024x1024 dxt5", "1024x1024 dxt5"]},
]


def md5_of(path):
    h = hashlib.md5()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


# ---------------------------------------------------------------- 主流程

def build(do_coverage=True):
    px_w, px_h, px = read_png(ATLAS_PNG)
    selftest(px_w, px_h, px)
    stream, cells = atlas_cells()

    index = {
        "atlas": {
            "name": "SD_Font / Font",
            "png": os.path.relpath(ATLAS_PNG, ROOT),
            "ftx": [
                {"path": "data/dump/cpk/Odin2_RE/OnMemory/SD_Font.ftx",
                 "md5": md5_of(os.path.join(DUMP_DIR, "Odin2_RE/OnMemory/SD_Font.ftx"))},
                {"path": "data/dump/cpk/Odin2_ORSD/Font.ftx",
                 "md5": md5_of(os.path.join(DUMP_DIR, "Odin2_ORSD/Font.ftx"))},
            ],
            "size": [px_w, px_h],
            "pixel_identical_pages": ["Font.0.png", "SD_Font.0.png"],
        },
        "grid": {
            "rows": GRID_ROWS, "slots_per_row": SLOTS, "cell": [CELL_W, CELL_H],
            "x_origin": X0, "x_pitch": CELL_W,
            "row_y_rule": "r<=38: y=26*r; r>=39: y=1026+26*(r-39)",
            "stream_offset": STREAM_OFFSET,
            "half2_dx": HALF_DX,
            "row0_ascii": {"x": "1+10*(code-0x20)", "adv": 10, "chars": "U+0020..U+007E"},
            "row0_tail": {"chars": [ch for ch, _ in TAIL],
                          "x": [x for _, x in TAIL],
                          "uncertain": {"char": TAIL_UNCERTAIN[0][0], "x": TAIL_UNCERTAIN[0][1]}},
        },
        "cells": cells,
        "ascii": ascii_cells(),
        "tail": [{"char": ch, "x": x, "y": 0, "w": CELL_W, "h": CELL_H}
                 for ch, x in TAIL],
        "extra_block": [
            {"r": r, "s": s, "x": X0 + CELL_W * s, "y": row_y(r),
             "w": CELL_W, "h": CELL_H, "char": ch,
             "codepoint": "U+%04X" % ord(ch), "ku": (kuten_of(ch) or (None, None))[0],
             "cell": (kuten_of(ch) or (None, None))[1]}
            for r, s, ch in extra_chars()
        ],
        "missing_glyphs": [
            {"char": ch, "codepoint": "U+%04X" % ord(ch), "ku": ku, "cell": cell}
            for ch, (ku, cell) in MISSING.items()
        ],
        "benign_box_glyph": [
            {"char": ch, "ku": ku, "cell": cell, "note": "字形即实心方块，与 .notdef 同形，可正常使用"}
            for ch, (ku, cell) in BENIGN_BOX.items()
        ],
    }
    charmap = build_charmap(cells)
    index["charmap"] = charmap

    with open(os.path.join(FONT_DIR, "index_Font.json"), "w", encoding="utf-8") as f:
        json.dump(index, f, ensure_ascii=False, indent=1)
    print("wrote index_Font.json  cells=%d charmap=%d" % (len(cells), len(charmap)))

    # 全字体图集网格 + 来源 FTX 清单
    grids = []
    png_md5 = {}
    for png in sorted(glob.glob(os.path.join(FONT_DIR, "*.png"))):
        base = os.path.basename(png)
        g = measure_grid(png)
        g["note"] = GRID_NOTES.get(base, "")
        g["png_md5"] = md5_of(png)
        png_md5[base] = g["png_md5"]
        g["ftx"] = []
        for rel in FTX_OF.get(base, []):
            p = os.path.join(ROOT, rel)
            g["ftx"].append({"path": rel, "md5": md5_of(p) if os.path.exists(p) else None})
        grids.append(g)
    # 像素一致的重复页（同内容不同来源/文件名）
    by_md5 = {}
    for base, m in png_md5.items():
        by_md5.setdefault(m, []).append(base)
    duplicates = [v for v in by_md5.values() if len(v) > 1]
    inventory = {
        "images": grids,
        "pixel_duplicate_pngs": duplicates,
        "patch1_gui": {"note": "PATCH1_RE 的 GUI 纹理中没有字体图集；以下为页面积清单",
                       "files": PATCH1_GUI},
    }
    with open(os.path.join(FONT_DIR, "grids.json"), "w", encoding="utf-8") as f:
        json.dump(inventory, f, ensure_ascii=False, indent=1)
    print("wrote grids.json  images=%d duplicates=%d" % (len(grids), len(duplicates)))

    if not do_coverage:
        return

    corpora = {
        "RE": ["Odin2_RE/msgsheet/*.json", "Odin2_RE/ArchiveViewer/*.json"],
        "RE_PATCH1": ["Odin2_PATCH1_RE/msgsheet/*.json", "Odin2_PATCH1_RE/ArchiveViewer/*.json"],
        "RE_extended": ["Odin2_RE/msgsheet/*.json", "Odin2_RE/ArchiveViewer/*.json",
                        "Odin2_RE/StaffRoll/*.json", "Odin2_BOOT/msgsheet/*.json"],
        "OR": ["Odin2_OR/**/*.json"],
        "OR_PATCH1": ["Odin2_PATCH1_OR/**/*.json"],
    }
    report = {"primary": "RE（Odin2_RE/msgsheet + ArchiveViewer，UTF-8）", "corpora": {}}
    chinese = None
    for label, pats in corpora.items():
        text, nfiles = corpus_text([os.path.join(TEXT_DIR, p) for p in pats])
        cov = coverage(text, charmap)
        report["corpora"][label] = {"files": nfiles, **{k: v for k, v in cov.items() if k != "unmapped"}}
        if label == "RE":
            chinese = cov
        if label in ("OR", "OR_PATCH1"):
            top = cov["unmapped"][:10]
            report["corpora"][label]["unmapped_top"] = [
                {"char": ch, "count": n, "reason": reason_of(ch, charmap)} for ch, n in top]
    if chinese:
        report["unmapped"] = [
            {"char": ch, "count": n, "codepoints": "U+%04X" % ord(ch),
             "reason": reason_of(ch, charmap)}
            for ch, n in chinese["unmapped"]
        ]
        report["missing_glyphs"] = [{"char": ch, "codepoint": "U+%04X" % ord(ch)}
                                    for ch in MISSING]
    with open(os.path.join(FONT_DIR, "unmapped.json"), "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=1)
    for label in corpora:
        c = report["corpora"][label]
        print("%-12s files=%-4d unique=%-5d mapped_unique=%-5d weighted=%.4f unique_cov=%.4f"
              % (label, c["files"], c["unique"], c["mapped_unique"],
                 c["weighted_coverage"], c["unique_coverage"]))
    print("wrote unmapped.json  primary_unmapped=%d" % len(report.get("unmapped", [])), )


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--selftest", action="store_true", help="只跑断言，不写文件")
    ap.add_argument("--no-coverage", action="store_true", help="跳过语料覆盖率")
    args = ap.parse_args()
    if args.selftest:
        px_w, px_h, px = read_png(ATLAS_PNG)
        selftest(px_w, px_h, px)
        print("selftest OK")
        return
    build(do_coverage=not args.no_coverage)


if __name__ == "__main__":
    main()
