#!/usr/bin/env python3
"""
CPK 归档解析（CRIWARE FileMajik）

只做两件事：列目录(--list)、按 TOC 精确导出(--extract)。
实现依据：CPK 是"帧序列"容器，帧头 16 字节（类型串 + LE 长度）；
TOC/CPK 头本身是 UTF 表，可能用 5f/15 密钥流异或加密；
文件载荷可能是 CRILAYLA 压缩（LZ 变体，位流从尾部倒读）。

参考实现：kamikat/cpktools（Python 2，已改写为 Python 3 且去掉 bitarray 依赖）。
"""

import argparse
import os
import struct
import sys
from collections import Counter

FRAME_MARKERS = (b"CPK", b"TOC", b"ITOC", b"ETOC", b"CRILAYLA", b"(c)CRI", b"1raw")
ENCRYPTED_MARKER = b"\x1f\x9e\xf3\xf5"

# ---------------------------------------------------------------- 解密

def decrypt(data: bytes) -> bytes:
    """UTF 表的 5f/15 密钥流异或。"""
    c, m = 0x5f, 0x15
    out = bytearray(data)
    for i in range(len(out)):
        out[i] ^= c & 0xFF
        c = (c * m) & 0xFF
    return bytes(out)

# ---------------------------------------------------------------- UTF 表

COL_STORAGE_MASK = 0xF0
COL_STORAGE_PERROW = 0x50
COL_STORAGE_CONST = 0x30
COL_STORAGE_ZERO = 0x10
COL_TYPE_MASK = 0x0F
COL_TYPE_DATA = 0x0B
COL_TYPE_STRING = 0x0A

COL_FMT = {
    0x00: ">B", 0x01: ">b", 0x02: ">H", 0x03: ">h",
    0x04: ">L", 0x05: ">l", 0x06: ">Q", 0x08: ">f",
    0x0A: ">L", 0x0B: ">LL",
}

class Field:
    __slots__ = ("typeid", "nameoffset", "storage", "ftype", "name", "const")

    def __init__(self, typeid, nameoffset):
        self.typeid = typeid
        self.nameoffset = nameoffset
        self.storage = typeid & COL_STORAGE_MASK
        self.ftype = typeid & COL_TYPE_MASK
        self.name = None
        self.const = None

def _fmt_for(ftype):
    if ftype not in COL_FMT:
        raise ValueError(f"未支持的列类型 0x{ftype:02x}")
    return COL_FMT[ftype]

def _cstr(buf, off):
    end = buf.find(b"\x00", off)
    if end < 0:
        end = len(buf)
    return buf[off:end].decode("utf-8", "replace")

class UTFTable:
    """@UTF 表：列定义 + 定宽行 + 字符串池。"""

    def __init__(self, data: bytes):
        if data.startswith(ENCRYPTED_MARKER):
            data = decrypt(data)
        if not data.startswith(b"@UTF"):
            raise ValueError("不是 @UTF 表")
        self.table_size = struct.unpack(">L", data[4:8])[0]
        body = data[8:8 + self.table_size]
        (self.rows_off, self.str_off, self.data_off,
         name_off, self.ncols, self.row_width, self.nrows) = struct.unpack(">LLLLHHL", body[:0x18])
        self.name = _cstr(body, self.str_off + name_off)
        # 列定义
        pos = 0x18
        self.cols = []
        for _ in range(self.ncols):
            typeid, noff = struct.unpack(">BL", body[pos:pos + 5])
            pos += 5
            f = Field(typeid, noff)
            if f.storage == COL_STORAGE_CONST:
                fmt = _fmt_for(f.ftype)
                size = struct.calcsize(fmt)
                f.const = struct.unpack(fmt, body[pos:pos + size])
                pos += size
                if f.ftype == COL_TYPE_STRING:
                    f.const = (_cstr(body, self.str_off + f.const[0]), f.const[0])
            f.name = _cstr(body, self.str_off + noff)
            self.cols.append(f)
        # 行数据
        self.rows = []
        for r in range(self.nrows):
            base = self.rows_off + r * self.row_width
            row, off = {}, base
            for f in self.cols:
                if f.storage == COL_STORAGE_CONST:
                    row[f.name] = f.const
                elif f.storage == COL_STORAGE_ZERO:
                    row[f.name] = (0,)
                else:
                    fmt = _fmt_for(f.ftype)
                    size = struct.calcsize(fmt)
                    val = struct.unpack(fmt, body[off:off + size])
                    off += size
                    if f.ftype == COL_TYPE_STRING:
                        val = (_cstr(body, self.str_off + val[0]), val[0])
                    row[f.name] = val
            self.rows.append(row)

    def col(self, name):
        return self.cols[[c.name for c in self.cols].index(name)]

# ---------------------------------------------------------------- 帧

def read_frame_header(f):
    """返回 (offset, 类型名, 长度字段, 数据起始偏移)；读到 EOF 返回 None。

    帧头 16 字节，形如 b'CPK \\0\\0\\0' + LE 长度 + 填充。类型名取到第一个
    以 0 结尾的 4 字节组为止（早期实现用 str.strip，对 \\0 不生效，故这里显式剥离）。
    """
    offset = f.tell()
    hdr = f.read(16)
    if len(hdr) < 16:
        return None
    for i in range(4):
        if hdr[i * 4 + 3] == 0:
            raw = hdr[:i * 4 + 3]
            name = raw.rstrip(b"\x00").strip(b" ")
            size = struct.unpack("<L", hdr[(i + 1) * 4:(i + 2) * 4])[0]
            return offset, name, size, offset + 16
    raise ValueError(f"0x{offset:X} 处无法识别帧头: {hdr.hex()}")

# ---------------------------------------------------------------- CRILAYLA

class BitReader:
    """按位读；数据先整体反转，再从高位往低位读（与原实现一致）。"""

    __slots__ = ("buf", "pos", "nbits")

    def __init__(self, data: bytes):
        self.buf = data[::-1]
        self.pos = 0
        self.nbits = len(self.buf) * 8

    def bit(self):
        if self.pos >= self.nbits:
            return -1
        byte = self.buf[self.pos >> 3]
        b = (byte >> (7 - (self.pos & 7))) & 1
        self.pos += 1
        return b

    def bits(self, n):
        v = 0
        for _ in range(n):
            b = self.bit()
            if b < 0:
                raise EOFError("位流结束")
            v = (v << 1) | b
        return v

    def to_bytes(self):
        """从当前位位置读 8 位（MSB 优先）为一个字节。"""
        return self.bits(8)

def _deflate_levels():
    """上游是无限生成器：2/3/5/8 之后一直是 8。写成有限序列会在长匹配处截断。"""
    for v in (2, 3, 5, 8):
        yield v
    while True:
        yield 8

def crilayla_decompress(data: bytes) -> bytes:
    """CRILAYLA -> 原始字节。输入为完整帧载荷（含 0x110 头）。"""
    if not data.startswith(b"CRILAYLA"):
        raise ValueError("不是 CRILAYLA 帧")
    uncompressed_size, datasize = struct.unpack("<LL", data[8:16])
    comp = data[16:16 + datasize]
    raw_header = data[16 + datasize:16 + datasize + 0x100]
    r = BitReader(comp)
    out = bytearray()
    try:
        while True:
            head = r.bit()
            if head < 0:
                break
            if head == 1:
                offset = r.bits(13) + 3
                refc = 3
                for lv in _deflate_levels():
                    v = r.bits(lv)
                    refc += v
                    if v != (1 << lv) - 1:
                        break
                while refc > 0:
                    start = len(out) - offset
                    if start < 0:
                        raise ValueError("CRILAYLA 反向引用越界")
                    chunk = out[start:start + refc]
                    if not chunk:
                        raise ValueError("CRILAYLA 反向引用为空")
                    out.extend(chunk)
                    refc -= len(chunk)
            else:
                out.append(r.bits(8))
    except EOFError:
        # 最后一段 match 会读过量；位流耗尽即终止
        pass
    if len(out) < uncompressed_size:
        raise ValueError(f"解压长度不足 {len(out)} < {uncompressed_size}")
    return raw_header + bytes(out[:uncompressed_size][::-1])

# ---------------------------------------------------------------- CPK

class CPK:
    def __init__(self, path):
        self.path = path
        self.size = os.path.getsize(path)
        with open(path, "rb") as f:
            fh = read_frame_header(f)
            if fh is None or fh[1] != b"CPK":
                raise ValueError("缺少 CPK 头帧")
            f.seek(fh[3])
            head = f.read(fh[2])
        t = UTFTable(head)
        row0 = t.rows[0]
        self.toc_offset = row0["TocOffset"][0]
        self.content_offset = row0["ContentOffset"][0]
        self.file_count = row0["Files"][0]
        self.baseline = min(self.toc_offset, self.content_offset)
        # 读 TOC
        with open(path, "rb") as f:
            f.seek(self.toc_offset)
            fh = read_frame_header(f)
            if fh is None or fh[1] != b"TOC":
                raise ValueError(f"缺少 TOC 帧（解析到 {fh[1] if fh else None}）")
            f.seek(fh[3])
            toc_raw = f.read(fh[2])
        self.toc = UTFTable(toc_raw)
        self.entries = self.toc.rows

    def stat_by_ext(self):
        c = Counter()
        b = Counter()
        for r in self.entries:
            name = r["FileName"][0]
            ext = os.path.splitext(name)[1].lower() or "(无扩展名)"
            c[ext] += 1
            b[ext] += r["ExtractSize"][0]
        return c, b

    def extract(self, outdir, verbose=True, limit=None):
        os.makedirs(outdir, exist_ok=True)
        written = 0
        total = 0
        with open(self.path, "rb") as f:
            for i, r in enumerate(self.entries):
                if limit and i >= limit:
                    break
                dirname = r["DirName"][0].strip("/")
                fname = r["FileName"][0]
                fsize = r["FileSize"][0]
                xsize = r["ExtractSize"][0]
                foff = r["FileOffset"][0] + self.baseline
                f.seek(foff)
                hdr = f.read(16)
                if hdr.startswith(b"CRILAYLA"):
                    f.seek(foff)
                    payload = f.read(fsize)
                    # 解压结果已含 0x100 字节原始头，与 ExtractSize 等长
                    data = crilayla_decompress(payload)[:xsize]
                else:
                    f.seek(foff)   # 读完 16 字节探测头后必须回到文件起点
                    data = f.read(fsize)[:xsize]
                dest_dir = os.path.join(outdir, dirname) if dirname else outdir
                os.makedirs(dest_dir, exist_ok=True)
                with open(os.path.join(dest_dir, fname), "wb") as o:
                    o.write(data)
                written += 1
                total += len(data)
                if verbose and (written % 200 == 0):
                    print(f"  {written}/{len(self.entries)}  {len(data)/1e6:.2f} MB", file=sys.stderr)
        return written, total

def fmt_size(n):
    for u in ("B", "KB", "MB", "GB"):
        if n < 1024 or u == "GB":
            return f"{n:.1f} {u}" if u != "B" else f"{n} B"
        n /= 1024

def main():
    ap = argparse.ArgumentParser(description="CPK 归档解析（CRIWARE）")
    ap.add_argument("cpk")
    ap.add_argument("--list", action="store_true", help="列出目录")
    ap.add_argument("--stats", action="store_true", help="按扩展名统计")
    ap.add_argument("--extract", metavar="DIR", help="导出到目录")
    ap.add_argument("--limit", type=int, default=None, help="限制导出条数（调试）")
    args = ap.parse_args()

    cpk = CPK(args.cpk)
    print(f"文件: {os.path.basename(args.cpk)}  体积: {fmt_size(cpk.size)}")
    print(f"TOC: 0x{cpk.toc_offset:X}  Content: 0x{cpk.content_offset:X}  baseline: 0x{cpk.baseline:X}")
    print(f"TOC 表名: {cpk.toc.name}  声明条目: {cpk.file_count}  实际条目: {len(cpk.entries)}")
    if cpk.toc.cols:
        print("TOC 列: " + ", ".join(f"{c.name}[0x{c.typeid:02x}]" for c in cpk.toc.cols))

    if args.list:
        for r in cpk.entries[:200]:
            print(f"  {r['ExtractSize'][0]:>10}  {r['DirName'][0].strip('/')}/{r['FileName'][0]}")
        if len(cpk.entries) > 200:
            print(f"  ... 共 {len(cpk.entries)} 条")

    if args.stats:
        c, b = cpk.stat_by_ext()
        print(f"\n{'扩展名':<14}{'数量':>8}{'字节':>14}{'占比':>8}")
        tot = sum(b.values()) or 1
        for ext, size in b.most_common():
            print(f"{ext:<14}{c[ext]:>8}{size:>14}{size/tot*100:>7.1f}%")
        print(f"{'合计':<14}{sum(c.values()):>8}{tot:>14}")

    if args.extract:
        n, total = cpk.extract(args.extract, limit=args.limit)
        print(f"\n已导出 {n} 个文件，{fmt_size(total)} -> {args.extract}")

if __name__ == "__main__":
    main()
