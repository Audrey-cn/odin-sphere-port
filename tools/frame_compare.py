#!/usr/bin/env python3
"""
frame_compare.py — 浏览器截帧 vs mbs_preview 单帧 的像素回归比对（纯标准库）

用途
    把“浏览器运行时截帧（test.png）”与“tools/mbs_preview.py 用同一 MBS+FTEX
    渲染出的参考帧（ref.png）”按像素比较。纯 Python 读取 PNG，不依赖 Pillow。

支持的 PNG 子集
    - 8 bit，非隔行
    - color type 0/4（灰度 / 灰度+alpha）
    - color type 2/6（RGB / RGBA）
    - color type 3（调色板 + PLTE；可选 tRNS 透明表）
    - 过滤器 0~4
    其余（16 bit、隔行、其它 color type）明确报错，不猜测。

比对规则
    两边都先按白底 flatten（去掉 alpha 对显示的影响），再比较 RGB。
    - 尺寸不同：对齐左上角，补白到两者的并集尺寸后比较（并集里的非重叠区
      算作差异像素）。
    - diff 像素：任一 RGB 通道不同的像素。
    - diff 比例 > 2%：退出码 1；否则 0。

用法
    python3 -I tools/frame_compare.py ref.png test.png

自测示例
    python3 -I tools/mbs_preview.py data/dump/cpk/Odin2_ORSD/Gwendlyn.mbs \
        --obj STAND_A -o /tmp/frame_a.png
    python3 -I tools/mbs_preview.py data/dump/cpk/Odin2_ORSD/Gwendlyn.mbs \
        --obj STAND_A -o /tmp/frame_b.png
    python3 -I tools/frame_compare.py /tmp/frame_a.png /tmp/frame_b.png

退出码
    0 = 差异 <= 2%；1 = 差异 > 2%；2 = 参数或 PNG 读取错误
"""

import argparse
import struct
import sys
import zlib

PNG_SIG = b"\x89PNG\r\n\x1a\n"
DIFF_THRESHOLD = 0.02


class PNGError(Exception):
    pass


def _paeth(a, b, c):
    p = a + b - c
    pa = abs(p - a)
    pb = abs(p - b)
    pc = abs(p - c)
    if pa <= pb and pa <= pc:
        return a
    if pb <= pc:
        return b
    return c


def _unfilter(raw, width, height, bpp):
    """把 PNG 扫描线还原为逐行字节（已去过滤器）。"""
    stride = width * bpp
    need = height * (stride + 1)
    if len(raw) < need:
        raise PNGError("IDAT too short: %d < %d" % (len(raw), need))
    rows = []
    prev = bytearray(stride)
    off = 0
    for _y in range(height):
        ft = raw[off]
        off += 1
        cur = bytearray(raw[off:off + stride])
        off += stride
        if ft == 0:
            pass
        elif ft == 1:                       # Sub
            for i in range(bpp, stride):
                cur[i] = (cur[i] + cur[i - bpp]) & 0xFF
        elif ft == 2:                       # Up
            for i in range(stride):
                cur[i] = (cur[i] + prev[i]) & 0xFF
        elif ft == 3:                       # Average
            for i in range(stride):
                left = cur[i - bpp] if i >= bpp else 0
                cur[i] = (cur[i] + ((left + prev[i]) >> 1)) & 0xFF
        elif ft == 4:                       # Paeth
            for i in range(stride):
                a = cur[i - bpp] if i >= bpp else 0
                b = prev[i]
                c = prev[i - bpp] if i >= bpp else 0
                cur[i] = (cur[i] + _paeth(a, b, c)) & 0xFF
        else:
            raise PNGError("unsupported PNG filter type %d" % ft)
        rows.append(cur)
        prev = cur
    return rows


def read_png(path):
    """读取最小 PNG 子集，返回 (width, height, rgba bytearray)。"""
    try:
        with open(path, "rb") as fp:
            data = fp.read()
    except OSError as e:
        raise PNGError("cannot read %s: %s" % (path, e))

    if data[:8] != PNG_SIG:
        raise PNGError("%s: not a PNG (bad signature)" % path)

    pos = 8
    width = height = bitdepth = ctype = interlace = None
    palette = None
    trns = None
    idat = bytearray()
    seen_ihdr = False

    while pos < len(data):
        if pos + 8 > len(data):
            raise PNGError("%s: truncated chunk header" % path)
        length = struct.unpack_from(">I", data, pos)[0]
        ctyp = data[pos + 4:pos + 8]
        start = pos + 8
        end = start + length
        if end + 4 > len(data):
            raise PNGError("%s: truncated chunk %r" % (path, ctyp))
        chunk = data[start:end]
        pos = end + 4                              # 跳过 CRC
        if ctyp == b"IHDR":
            if length != 13:
                raise PNGError("%s: bad IHDR length" % path)
            (width, height, bitdepth, ctype,
             _comp, _filt, interlace) = struct.unpack(">IIBBBBB", chunk)
            seen_ihdr = True
        elif ctyp == b"PLTE":
            if length % 3:
                raise PNGError("%s: PLTE length not divisible by 3" % path)
            palette = [tuple(chunk[i:i + 3]) for i in range(0, length, 3)]
        elif ctyp == b"tRNS":
            trns = bytes(chunk)
        elif ctyp == b"IDAT":
            idat += chunk
        elif ctyp == b"IEND":
            break
        # 其余 chunk 忽略

    if not seen_ihdr:
        raise PNGError("%s: missing IHDR" % path)
    if bitdepth != 8:
        raise PNGError("%s: unsupported bit depth %d (only 8-bit)" % (path, bitdepth))
    if interlace != 0:
        raise PNGError("%s: interlaced PNG not supported" % path)
    if ctype not in (0, 2, 3, 4, 6):
        raise PNGError("%s: unsupported color type %d" % (path, ctype))
    if ctype == 3 and not palette:
        raise PNGError("%s: palette image missing PLTE" % path)
    if width <= 0 or height <= 0:
        raise PNGError("%s: invalid size %dx%d" % (path, width, height))

    try:
        raw = zlib.decompress(bytes(idat))
    except zlib.error as e:
        raise PNGError("%s: bad zlib stream: %s" % (path, e))

    channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[ctype]
    rows = _unfilter(raw, width, height, channels)
    rgba = bytearray(width * height * 4)

    if ctype == 6:                              # RGBA
        flat = b"".join(bytes(r) for r in rows)
        rgba[:] = flat[:width * height * 4]
    elif ctype == 2:                            # RGB (+ 可选 tRNS 色键)
        key = None
        if trns is not None and len(trns) >= 6:
            key = tuple(struct.unpack(">HHH", trns[:6]))
        n = width * height
        for p in range(n):
            y, x = divmod(p, width)
            src = x * 3
            r, g, b = rows[y][src], rows[y][src + 1], rows[y][src + 2]
            dst = p * 4
            rgba[dst] = r
            rgba[dst + 1] = g
            rgba[dst + 2] = b
            rgba[dst + 3] = 0 if key == (r, g, b) else 255
    elif ctype == 3:                            # 调色板
        alphas = trns if trns is not None else b""
        n = width * height
        for p in range(n):
            y, x = divmod(p, width)
            idx = rows[y][x]
            if idx >= len(palette):
                raise PNGError("%s: palette index %d out of range (%d entries)"
                               % (path, idx, len(palette)))
            r, g, b = palette[idx]
            dst = p * 4
            rgba[dst] = r
            rgba[dst + 1] = g
            rgba[dst + 2] = b
            rgba[dst + 3] = alphas[idx] if idx < len(alphas) else 255
    elif ctype == 0:                            # 灰度 (+ 可选 tRNS 色键)
        key = None
        if trns is not None and len(trns) >= 2:
            key = struct.unpack(">H", trns[:2])[0]
        n = width * height
        for p in range(n):
            y, x = divmod(p, width)
            v = rows[y][x]
            dst = p * 4
            rgba[dst] = rgba[dst + 1] = rgba[dst + 2] = v
            rgba[dst + 3] = 0 if key == v else 255
    else:                                       # ctype 4: 灰度 + alpha
        n = width * height
        for p in range(n):
            y, x = divmod(p, width)
            src = x * 2
            v, a = rows[y][src], rows[y][src + 1]
            dst = p * 4
            rgba[dst] = rgba[dst + 1] = rgba[dst + 2] = v
            rgba[dst + 3] = a

    return width, height, rgba


def flatten_white(width, height, rgba):
    """按白底合成，返回只有 RGB 的 bytearray。"""
    out = bytearray(width * height * 3)
    for p in range(width * height):
        i = p * 4
        o = p * 3
        a = rgba[i + 3]
        if a == 255:
            out[o] = rgba[i]
            out[o + 1] = rgba[i + 1]
            out[o + 2] = rgba[i + 2]
        else:
            inv = 255 - a
            out[o] = (rgba[i] * a + 255 * inv + 127) // 255
            out[o + 1] = (rgba[i + 1] * a + 255 * inv + 127) // 255
            out[o + 2] = (rgba[i + 2] * a + 255 * inv + 127) // 255
    return out


def pad_rgb(canvas, width, height, out_w, out_h):
    """左上角对齐，补白到 out_w×out_h。"""
    if width == out_w and height == out_h:
        return canvas
    out = bytearray(b"\xff") * (out_w * out_h * 3)
    for y in range(height):
        src = y * width * 3
        dst = y * out_w * 3
        out[dst:dst + width * 3] = canvas[src:src + width * 3]
    return out


def compare(ref_path, test_path):
    rw, rh, rr = read_png(ref_path)
    tw, th, tr = read_png(test_path)
    rc = pad_rgb(flatten_white(rw, rh, rr), rw, rh, max(rw, tw), max(rh, th))
    tc = pad_rgb(flatten_white(tw, th, tr), tw, th, max(rw, tw), max(rh, th))
    out_w, out_h = max(rw, tw), max(rh, th)
    total = out_w * out_h
    diff = 0
    maxd = 0
    for p in range(0, total * 3, 3):
        d0 = rc[p] - tc[p]
        if d0 < 0:
            d0 = -d0
        d1 = rc[p + 1] - tc[p + 1]
        if d1 < 0:
            d1 = -d1
        d2 = rc[p + 2] - tc[p + 2]
        if d2 < 0:
            d2 = -d2
        if d0 or d1 or d2:
            diff += 1
        m = d0 if d0 >= d1 else d1
        if d2 > m:
            m = d2
        if m > maxd:
            maxd = m
    return {
        "ref_size": (rw, rh),
        "test_size": (tw, th),
        "canvas": (out_w, out_h),
        "diff": diff,
        "total": total,
        "ratio": diff / total if total else 0.0,
        "max_channel_diff": maxd,
    }


def main():
    ap = argparse.ArgumentParser(
        description="Compare two PNGs (white-flattened RGB); fail if diff > 2%.")
    ap.add_argument("ref", help="参考帧 PNG（mbs_preview 输出）")
    ap.add_argument("test", help="待测帧 PNG（浏览器截帧）")
    args = ap.parse_args()

    try:
        res = compare(args.ref, args.test)
    except PNGError as e:
        print("ERROR: %s" % e, file=sys.stderr)
        return 2

    print("ref:  %s (%dx%d)" % (args.ref, res["ref_size"][0], res["ref_size"][1]))
    print("test: %s (%dx%d)" % (args.test, res["test_size"][0], res["test_size"][1]))
    if res["ref_size"] != res["test_size"]:
        print("note: sizes differ; compared on white-padded union canvas %dx%d"
              % res["canvas"])
    print("diff pixels: %d / %d (%.3f%%)"
          % (res["diff"], res["total"], res["ratio"] * 100.0))
    print("max channel diff: %d" % res["max_channel_diff"])
    ok = res["ratio"] <= DIFF_THRESHOLD
    print("RESULT: %s (diff %.3f%% %s %.2f%%)"
          % ("PASS" if ok else "FAIL", res["ratio"] * 100.0,
             "<=" if ok else ">", DIFF_THRESHOLD * 100.0))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
