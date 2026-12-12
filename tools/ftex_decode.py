#!/usr/bin/env python3
"""
FTEX → PNG 解码器（Vanillaware PSV 纹理，Odin Sphere Leifthrasir 验证）

布局实测（见 docs/04）：
  FTEX 外层：0x00 "FTEX" / 0x04 payload_size / 0x08 header_size / 0x0C count
    目录项 @0x20 + i*0x30：name[32] + u32(0) + u32 gxt_size + u64 tag
  FTX0 块 @header_size 起：
    +0x00 "FTX0" / +0x04 sz1(GXT 总长) / +0x08 sz2(块头，=0x40)
    下一块步进 sz1 + sz2
  GXT（Vanillaware 变体，单纹理）：
    +0x20 u32 dataOffset（相对 GXT 头）
    +0x24 u32 dataSize
    +0x28 s32 paletteIndex
    +0x34 u32 格式字（SceGxm control word 1）
    +0x38 u16 width   +0x3A u16 height（均向上取二次幂）
  格式字：0x85=DXT1 0x86=DXT3 0x87=DXT5；0x0c001000=U8U8U8U8 BGRA；
          0xa0=SWIZZLED_ARBITRARY+U8（角色遮罩，非二次幂，本工具暂不支持写图）

像素在 GXT 数据区里按 Morton（x 掩码 0xaaaaaa / y 掩码 0x555555）扭纹，
非方形纹理按 min(w,h) 见方分带。参照 rufaswan/Web2D_Games rip-vanillaware
（GPL-3.0）的 FTEX_vita_mura.php 重写为纯 Python。
"""

import argparse
import os
import struct
import sys
import zlib

MASK_X = 0xAAAAAA
MASK_Y = 0x555555


# ---------------------------------------------------------------- 容器

def parse_ftex(data: bytes, src: str = "?"):
    if data[:4] == b"FTEX":
        _, hdr_size, count = struct.unpack_from("<III", data, 4)
        dir_base = 0x20
    else:
        # 历史分支（CPK 16 字节提取事故的假象，重建 dump 后实测 0 样本，
        # 勿作格式依据）：旧 dump 里 PATCH1_RE/GUI/SD_*.ftx 看似外层前 16
        # 字节清零、目录从 0x10 起，块位置仍按正常公式，文件尾有 "FEOC" 标记
        first = None
        q = 0
        while True:
            q = data.find(b"FTX0", q)
            if q < 0:
                break
            if struct.unpack_from("<I", data, q + 8)[0] == 0x40 \
                    and data[q + 0x40:q + 0x44] == b"GXT\0":
                first = q
                break
            q += 4
        if first is None:
            raise ValueError("%s: not FTEX (%r)" % (src, data[:4]))
        hdr_size = first
        count = (first - 0x20) // 0x30
        dir_base = 0x10
    entries = []
    for i in range(count):
        p = dir_base + i * 0x30
        name = data[p:p + 32].split(b"\x00", 1)[0].decode("ascii", "replace")
        gxt_size, = struct.unpack_from("<I", data, p + 0x24)
        entries.append({"name": name, "gxt_size": gxt_size})
    chunks = []
    p = hdr_size
    for i in range(count):
        if data[p:p + 4] != b"FTX0":
            # dummy 槽：声明大小但无有效块，按声明跳过
            raise ValueError("%s[%d]: no FTX0 at %#x" % (src, i, p))
        sz1, sz2 = struct.unpack_from("<II", data, p + 4)
        gxt = p + sz2
        chunks.append({"gxt_off": gxt, "sz1": sz1, "sz2": sz2})
        p += sz1 + sz2
    return entries, chunks


def parse_gxt(g: bytes):
    if g[:4] != b"GXT\x00":
        raise ValueError("not GXT")
    data_off, data_size, pal = struct.unpack_from("<IIi", g, 0x20)
    fmt, = struct.unpack_from("<I", g, 0x34)
    w, h = struct.unpack_from("<HH", g, 0x38)
    return {"off": data_off, "size": data_size, "pal": pal,
            "fmt": fmt, "w": w, "h": h}


# ---------------------------------------------------------------- Morton

def _compact_bits(value: int, mask: int) -> int:
    """把 value 的低位依次放进 mask 置位的位置（Morton 解交织）。"""
    out = 0
    s = 0
    while value:
        if mask < 1:
            break
        bit_v = value & 1
        bit_m = mask & 1
        value >>= 1
        mask >>= 1
        if bit_m:
            out |= bit_v << s
            s += 1
    return out


def morton_map(w: int, h: int) -> list:
    """输出线性序号 → Morton 扭纹序号的映射；非方形按 min 见方分带。"""
    m = min(w, h)
    out = [0] * (w * h)
    p = 0
    for y in range(0, h, m):
        for x in range(0, w, m):
            for i in range(m * m):
                bx = _compact_bits(i, MASK_X)
                by = _compact_bits(i, MASK_Y)
                out[(y + by) * w + (x + bx)] = p + i
            p += m * m
    return out


# ---------------------------------------------------------------- S3TC

def _c565(c):
    r = (c >> 11) & 0x1F
    g = (c >> 5) & 0x3F
    b = c & 0x1F
    return ((r << 3) | (r >> 2), (g << 2) | (g >> 4), (b << 3) | (b >> 2))


def _color_palette(raw, dxt1: bool):
    c0, c1 = struct.unpack_from("<HH", raw, 0)
    pal = [_c565(c0), _c565(c1)]
    if dxt1 and c0 <= c1:
        pal += [(0, 0, 0), (0, 0, 0)]   # idx2 黑不透，idx3 全透
        alpha_mode = True
    else:
        for k in (2, 3):
            f = (k - 1) / 3   # 色2=(2c0+c1)/3，色3=(c0+2c1)/3
            pal.append(tuple(int(pal[0][j] * (1 - f) + pal[1][j] * f)
                             for j in range(3)))
        alpha_mode = False
    return pal, alpha_mode


def decode_dxt(data: bytes, w: int, h: int, version: int):
    """version 1/3/5；先解块（输入序），再按 Morton 摆放。返回 RGBA。"""
    bw, bh = w // 4, h // 4
    n = bw * bh
    decoded = bytearray(n * 64)
    bp = 8 if version == 1 else 16
    for b in range(n):
        blk = data[b * bp:(b + 1) * bp]
        if version == 1:
            pal, alpha_mode = _color_palette(blk, True)
            color_raw = blk
            alpha = [255] * 16
        else:
            pal, _ = _color_palette(blk[8:16], False)
            color_raw = blk[8:16]
            if version == 3:
                alpha = [(((blk[i // 2] >> ((i & 1) * 4)) & 0xF) * 17)
                         for i in range(16)]
            else:
                a0, a1 = blk[0], blk[1]
                av = [a0, a1]
                if a0 > a1:
                    for k in range(2, 8):
                        av.append(((7 - (k - 1)) * a0 + (k - 1) * a1) // 7)
                else:
                    for k in range(2, 6):
                        av.append(((5 - (k - 1)) * a0 + (k - 1) * a1) // 5)
                    av += [0, 255]
                bits = int.from_bytes(blk[2:8], "little")
                alpha = [av[(bits >> (3 * i)) & 7] for i in range(16)]
        idx_raw = color_raw[4:8]
        idx = int.from_bytes(idx_raw, "little")
        transparent = version == 1 and struct.unpack_from(
            "<H", color_raw, 0)[0] <= struct.unpack_from("<H", color_raw, 2)[0]
        base = b * 64
        for j in range(16):
            ci = (idx >> (2 * j)) & 3
            r, g, bl = pal[ci]
            a = 0 if (transparent and ci == 3) else alpha[j]
            q = base + j * 4
            decoded[q:q + 4] = bytes((r, g, bl, a))
    # Morton 块序重排
    img = bytearray(w * h * 4)
    block_map = morton_map(bw, bh)
    for out_id, in_id in enumerate(block_map):
        bx, by = out_id % bw, out_id // bw
        for j in range(16):
            sx, sy = j % 4, j // 4
            di = ((by * 4 + sy) * w + (bx * 4 + sx)) * 4
            si = (in_id * 16 + j) * 4
            img[di:di + 4] = decoded[si:si + 4]
    return bytes(img)


def decode_bgra8888(data: bytes, w: int, h: int):
    pix = bytearray(w * h * 4)
    for i in range(w * h):
        b, g, r, a = data[i * 4:i * 4 + 4]
        pix[i * 4:i * 4 + 4] = bytes((r, g, b, a))
    img = bytearray(w * h * 4)
    for out_id, in_id in enumerate(morton_map(w, h)):
        img[out_id * 4:out_id * 4 + 4] = pix[in_id * 4:in_id * 4 + 4]
    return bytes(img)


# ---------------------------------------------------------------- PNG

def _png_chunk(tag: bytes, payload: bytes) -> bytes:
    c = tag + payload
    return struct.pack(">I", len(payload)) + c + struct.pack(">I", zlib.crc32(c) & 0xFFFFFFFF)


def write_png(path: str, w: int, h: int, rgba: bytes):
    raw = bytearray()
    stride = w * 4
    for y in range(h):
        raw.append(0)
        raw += rgba[y * stride:(y + 1) * stride]
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)  # 8-bit RGBA
    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n")
        f.write(_png_chunk(b"IHDR", ihdr))
        f.write(_png_chunk(b"IDAT", zlib.compress(bytes(raw), 1)))  # 整关批量：体积换速度
        f.write(_png_chunk(b"IEND", b""))


# ---------------------------------------------------------------- 主流程

FORMATS = {
    0x85000000: ("dxt1", 1),
    0x86000000: ("dxt3", 3),
    0x87000000: ("dxt5", 5),
    0x0C001000: ("bgra8888", 0),
}


def ceil_pow2(x):
    return 1 << (x - 1).bit_length()


def decode_texture(data: bytes):
    entries, chunks = parse_ftex(data)
    out = []
    for e, c in zip(entries, chunks):
        g = data[c["gxt_off"]:c["gxt_off"] + c["sz1"]]
        info = parse_gxt(g)
        w = ceil_pow2(info["w"])
        h = ceil_pow2(info["h"])
        pix = g[info["off"]:info["off"] + info["size"]]
        if info["w"] == 4 and info["h"] == 4:
            # 占位 dummy 槽（ArchiveFrame 等）：4x4 哨兵纹理，不产出图像
            out.append({"entry": e, "info": info, "img": None, "dummy": True})
            continue
        spec = FORMATS.get(info["fmt"])
        if spec is None:
            out.append({"entry": e, "info": info, "img": None})
            continue
        name, ver = spec
        if ver:
            img = decode_dxt(pix, w, h, ver)
        else:
            img = decode_bgra8888(pix, w, h)
        out.append({"entry": e, "info": info, "w": w, "h": h,
                    "format": name, "img": img})
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("ftx")
    ap.add_argument("-o", "--outdir", default="data/web/ftx")
    args = ap.parse_args()
    data = open(args.ftx, "rb").read()
    base = os.path.splitext(os.path.basename(args.ftx))[0]
    os.makedirs(args.outdir, exist_ok=True)
    for i, t in enumerate(decode_texture(data)):
        if t["img"] is None:
            if t.get("dummy"):
                print("[%d] %s  dummy slot, skipped" % (i, t["entry"]["name"]))
            else:
                print("[%d] %s  UNSUPPORTED fmt=%#010x %ux%u"
                      % (i, t["entry"]["name"], t["info"]["fmt"],
                         t["info"]["w"], t["info"]["h"]))
            continue
        out = os.path.join(args.outdir, "%s.%d.png" % (base, i))
        write_png(out, t["w"], t["h"], t["img"])
        print("[%d] %s  %s %ux%u -> %s"
              % (i, t["entry"]["name"], t["format"], t["w"], t["h"], out))


if __name__ == "__main__":
    main()
