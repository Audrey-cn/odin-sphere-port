#!/usr/bin/env python3
"""
verify_alignment.py — 对既有结论做逐字节 / 逐字段对齐复审（只读，纯标准库风格）

五个检查：
  cpk    CPK TOC + payload <-> data/dump/cpk/<包>/ 全量逐字节（含 CRILAYLA 解压）
  bake   data/web 烘焙 JSON <-> 源 .mbs（frames/段/层/UV/dst/纹理/动画名映射）
  scenes data/web/scenes/*.json <-> 源 rig 汇总（层名/quad/纹理/bounds）
  text   .txt/.fms 的 660 文件 / 27,578 条 <-> CPK TOC + 独立 NUL 切分
  audio  BOOT 音频体积/子流数/时长 <-> CPK 原始条目独立重算

CPK 解析（TOC/UTF/帧）在本文件内独立实现；CRILAYLA 解压共用
tools/cpk_extract.py 的实现。传 --native 时改用独立 C 实现，需要 cc。

用法：
  python3 -I tools/verify_alignment.py --all
  python3 -I tools/verify_alignment.py --pkg Odin2_ORSD --pkg Odin2_PATCH1_OR --check cpk
  python3 -I tools/verify_alignment.py --check bake,scenes,text,audio
  python3 -I tools/verify_alignment.py --selftest

数据路径均可用参数覆盖：--data-root（默认 data/dump）、--web-root（默认 data/web）。
退出码 0 = 全部 PASS，1 = 有 FAIL，2 = 参数错误。
"""

import argparse
import json
import os
import struct
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import audio_probe          # 只复用 WAV/VAG 载荷解析与 @UTF
import cpk_extract          # 只复用 crilayla_decompress
import ftex_decode
import mbs_dump
import osb_probe
import scene_extract

ENCRYPTED_MARKER = b"\x1f\x9e\xf3\xf5"


# ---------------------------------------------------------------- 通用

def r3(x):
    return round(float(x), 3)


def split_records(data, count):
    """按 NUL 切分并去掉尾部空串（条目数应与 count 相等）。"""
    parts = data.split(b"\0")
    while parts and parts[-1] == b"":
        parts.pop()
    return parts


def png_size(path):
    with open(path, "rb") as f:
        d = f.read(33)
    if d[:8] != b"\x89PNG\r\n\x1a\n" or d[12:16] != b"IHDR":
        raise ValueError("not PNG: %s" % path)
    return struct.unpack(">II", d[16:24])


def quad_area(dst):
    a = 0.0
    for i in range(4):
        x1, y1 = dst[i]
        x2, y2 = dst[(i + 1) % 4]
        a += x1 * y2 - x2 * y1
    return abs(a) * 0.5


# ---------------------------------------------------------------- CPK（独立实现）

_TYPE = {
    0x00: (">B", 1), 0x01: (">b", 1), 0x02: (">H", 2), 0x03: (">h", 2),
    0x04: (">L", 4), 0x05: (">l", 4), 0x06: (">Q", 8), 0x08: (">f", 4),
    0x0A: (">L", 4), 0x0B: (">LL", 8),
}


def _decrypt(data):
    c, m = 0x5F, 0x15
    out = bytearray(data)
    for i in range(len(out)):
        out[i] ^= c & 0xFF
        c = (c * m) & 0xFF
    return bytes(out)


def _cstr(buf, off):
    end = buf.find(b"\0", off)
    return buf[off:end if end >= 0 else len(buf)].decode("utf-8", "replace")


def _frame_at(f):
    off = f.tell()
    hdr = f.read(16)
    if len(hdr) < 16:
        return None
    for i in range(4):
        if hdr[i * 4 + 3] == 0:
            name = hdr[:i * 4 + 3].rstrip(b"\0").strip(b" ")
            size = struct.unpack("<L", hdr[(i + 1) * 4:(i + 2) * 4])[0]
            return off, name, size, off + 16
    raise ValueError("0x%X: bad frame header %s" % (off, hdr.hex()))


def utf_rows(data):
    if data.startswith(ENCRYPTED_MARKER):
        data = _decrypt(data)
    if data[:4] != b"@UTF":
        raise ValueError("not @UTF")
    tsize = struct.unpack(">L", data[4:8])[0]
    body = data[8:8 + tsize]
    if len(body) != tsize:
        raise ValueError("@UTF body truncated")
    rows_off, str_off, _data_off, _name_off, ncols, row_width, nrows = \
        struct.unpack(">LLLLHHL", body[:0x18])
    cols = []
    pos = 0x18
    for _ in range(ncols):
        tid, noff = struct.unpack(">BL", body[pos:pos + 5])
        pos += 5
        storage, ftype = tid & 0xF0, tid & 0x0F
        name = _cstr(body, str_off + noff)
        const = None
        if storage == 0x30:
            assert ftype in _TYPE, "列类型 0x%02x 未支持" % tid
            fmt, size = _TYPE[ftype]
            val, = struct.unpack(fmt, body[pos:pos + size])
            pos += size
            const = _cstr(body, str_off + val) if ftype == 0x0A else val
        cols.append((name, storage, ftype, const))
    rows = []
    for r in range(nrows):
        off = rows_off + r * row_width
        row = {}
        for name, storage, ftype, const in cols:
            if storage == 0x30:
                row[name] = const
                continue
            if storage == 0x10:
                row[name] = 0
                continue
            assert ftype in _TYPE, "列类型 0x%02x 未支持" % ftype
            fmt, size = _TYPE[ftype]
            vals = struct.unpack(fmt, body[off:off + size])
            off += size
            if ftype == 0x0A:
                row[name] = _cstr(body, str_off + vals[0])
            elif ftype == 0x0B:
                row[name] = vals
            else:
                row[name] = vals[0]
        rows.append(row)
    return rows


class CPKReader:
    """独立实现的 CPK 读取器：只依赖 TOC 与帧头，不调用 cpk_extract.CPK。"""

    def __init__(self, path):
        self.path = path
        with open(path, "rb") as f:
            fh = _frame_at(f)
            if fh is None or fh[1] != b"CPK":
                raise ValueError("%s: 缺少 CPK 头帧" % path)
            f.seek(fh[3])
            head = f.read(fh[2])
        top = utf_rows(head)[0]
        self.toc_offset = top["TocOffset"]
        self.content_offset = top["ContentOffset"]
        self.file_count = top["Files"]
        self.baseline = min(self.toc_offset, self.content_offset)
        with open(path, "rb") as f:
            f.seek(self.toc_offset)
            fh = _frame_at(f)
            if fh is None or fh[1] != b"TOC":
                raise ValueError("%s: 缺少 TOC 帧" % path)
            f.seek(fh[3])
            toc = f.read(fh[2])
        self.rows = utf_rows(toc)

    def payload(self, row, decode=cpk_extract.crilayla_decompress):
        """按 TOC 偏移导出条目内容（CRILAYLA 则解压），语义与 cpk_extract 一致。"""
        foff = row["FileOffset"] + self.baseline
        fsize, xsize = row["FileSize"], row["ExtractSize"]
        with open(self.path, "rb") as f:
            f.seek(foff)
            probe = f.read(16)
            f.seek(foff)
            if probe.startswith(b"CRILAYLA"):
                return decode(f.read(fsize))[:xsize]
            return f.read(fsize)[:xsize]


# ---------------------------------------------------------------- cpk 检查

def native_decoder():
    """Optional second implementation, built only on explicit request."""
    import ctypes as c
    import subprocess
    import tempfile
    with tempfile.TemporaryDirectory() as temp:
        library = os.path.join(temp, "verify.so")
        subprocess.run(["cc", "-dynamiclib" if sys.platform == "darwin" else "-shared",
                        "-fPIC", "-Wall", "-O3", os.path.join(HERE, "verify_crilayla.c"),
                        "-o", library], check=True)
        decoder = c.CDLL(library).decode
    decoder.argtypes = [c.c_char_p, c.c_size_t, c.c_void_p, c.c_size_t]
    decoder.restype = c.c_int

    def decode(frame):
        size = struct.unpack_from("<I", frame, 8)[0] + 256
        if size > 1 << 30:
            raise ValueError("CRILAYLA frame exceeds 1 GiB")
        out = c.create_string_buffer(size)
        status = decoder(frame, len(frame), out, size)
        if status:
            raise ValueError("CRILAYLA error %d" % status)
        return out.raw
    return decode


def check_cpk(args):
    decode = native_decoder() if args.native else cpk_extract.crilayla_decompress
    vpk = os.path.join(args.data_root, "vpk")
    dump_root = os.path.join(args.data_root, "cpk")
    pkgs = args.pkg or sorted(
        os.path.splitext(f)[0] for f in os.listdir(vpk) if f.upper().endswith(".CPK"))
    lines, ok = [], True
    tot_entries = tot_bytes = tot_raw = tot_cril = 0

    def note(msg):
        nonlocal ok
        ok = False
        lines.append("    FAIL " + msg)

    for pkg in pkgs:
        path = os.path.join(vpk, pkg + ".CPK")
        t0 = time.time()
        try:
            c = CPKReader(path)
        except Exception as e:
            note("%s: 解析失败 %s" % (pkg, e))
            continue
        pkg_dir = os.path.join(dump_root, pkg)
        expected = {}
        for r in c.rows:
            dn = r["DirName"].strip("/")
            rel = os.path.join(dn, r["FileName"]) if dn else r["FileName"]
            expected[rel] = r
        actual = set()
        if os.path.isdir(pkg_dir):
            for dp, _ds, fs in os.walk(pkg_dir):
                for fn in fs:
                    actual.add(os.path.relpath(os.path.join(dp, fn), pkg_dir))
        missing = sorted(set(expected) - actual)
        extra = sorted(actual - set(expected))

        n_raw = n_cril = n_size = n_byte = 0
        sl = getattr(args, "slice", None)
        if sl:
            a, b = (int(x) for x in sl.split(":"))
            rows = c.rows[a:b]
        else:
            a, b, rows = 0, len(c.rows), c.rows
        for r in rows:
            dn = r["DirName"].strip("/")
            rel = os.path.join(dn, r["FileName"]) if dn else r["FileName"]
            p = os.path.join(pkg_dir, rel)
            if rel not in actual:
                continue
            if os.path.getsize(p) != r["ExtractSize"]:
                n_size += 1
                note("%s: %s 大小 %d != ExtractSize %d"
                     % (pkg, rel, os.path.getsize(p), r["ExtractSize"]))
                continue
            foff = r["FileOffset"] + c.baseline
            with open(c.path, "rb") as f:
                f.seek(foff)
                probe = f.read(16)
            if probe.startswith(b"CRILAYLA"):
                n_cril += 1
                raw = c.payload(r, decode)
                with open(p, "rb") as d:
                    same = d.read() == raw
            else:
                n_raw += 1
                # 流式逐块比较：dump = payload[:ExtractSize]
                same = True
                remaining = r["ExtractSize"]
                with open(c.path, "rb") as f, open(p, "rb") as d:
                    f.seek(foff)
                    while remaining > 0:
                        n = min(remaining, 1 << 20)
                        a2, b2 = f.read(n), d.read(n)
                        if a2 != b2:
                            same = False
                            break
                        remaining -= n
                    if same and d.read(1):
                        same = False
            if not same:
                n_byte += 1
                note("%s: %s 字节不一致" % (pkg, rel))
            done = n_raw + n_cril
            if done % 200 == 0:
                print("  [cpk] %s %d/%d" % (pkg, done, len(c.rows)),
                      file=sys.stderr)
        if missing:
            note("%s: dump 缺 %d 个文件（示例 %s）" % (pkg, len(missing), missing[:3]))
        if extra:
            note("%s: dump 多 %d 个文件（示例 %s）" % (pkg, len(extra), extra[:3]))
        lines.append(
            "  [%s] entries=%d/%d raw=%d crilayla=%d size_diff=%d byte_diff=%d "
            "missing=%d extra=%d%s  %.1fs"
            % (pkg, len(rows), c.file_count, n_raw, n_cril, n_size, n_byte,
               len(missing), len(extra),
               "" if not sl else "  slice=%d:%d" % (a, b),
               time.time() - t0))
        if (n_size or n_byte or missing or extra or len(c.rows) != c.file_count):
            ok = False
        tot_entries += len(rows)
        tot_bytes += sum(r["ExtractSize"] for r in rows)
        tot_raw += n_raw
        tot_cril += n_cril
    lines.append("  [合计] entries=%d raw=%d crilayla=%d extract=%.1f MB"
                 % (tot_entries, tot_raw, tot_cril, tot_bytes / 1e6))
    return ok, lines


# ---------------------------------------------------------------- bake 检查

# 烘焙时使用的动作名 -> s9 对象名（HANDOFF 命令 + 结构匹配核对；见 docs/11）
BAKE_MAP = {
    "gwen": {"IDLE": "STAND_A", "WALK": "WALK", "ATTACK": "ATTACK_1_1",
             "ATTACK2": "ATTACK_2_1", "ATTACK3": "ATTACK_3_1",
             "HURT": "KNOCKBACK", "JUMP": "JUMP_1", "GUARD": "GUARD_A"},
    "brigand": {"IDLE": "IDLE_A", "WALK": "MOVE", "ATTACK": "PUNCH",
                "HURT": "KNOCKBACK"},
    "elfknight": {"IDLE": "IDLE_A", "WALK": "MOVE_A", "ATTACK": "ATTACK_A",
                  "HURT": "KNOCKBACK_A"},
    "salamander": {"IDLE": "IDLE_D", "WALK": "MOVE", "ATTACK": "SHOOT_A",
                   "HURT": "KNOCKBACK"},
    "Beehive": {"IDLE": "IDLE_1_C", "WAKE": "WAKE", "BREAK": "DIE"},
    "Onyx": {"IDLE": "IDLE_A", "OPEN": "OPEN_1", "OPEN_END": "OPEN_END",
             "BREAK": "BREAKDOWN"},
    "area08_sikake": {"IDLE": "IDLE_1", "BREAK": "BREAK", "HIT": "HIT"},
    "fire_shot": {"IDLE": "FIRE_SHOT", "BREAK": "FIRE_SHOT_BREAK"},
}


def mbs_index(data_root):
    """(规范化 stem, 扩展名) -> 路径，ORSD 优先。"""
    idx = {}
    for dp, _ds, fs in os.walk(data_root):
        for fn in fs:
            low = fn.lower()
            stem, ext = os.path.splitext(low)
            if ext not in (".mbs", ".ftx"):
                continue
            for pfx in ("resd_", "re_"):
                if stem.startswith(pfx):
                    stem = stem[len(pfx):]
            idx.setdefault((stem, ext), []).append(os.path.join(dp, fn))
    for v in idx.values():
        v.sort(key=lambda p: (0 if "Odin2_ORSD" in p else 1, p))
    return idx


def find_by_basename(idx, name):
    stem, ext = os.path.splitext(name.lower())
    for pfx in ("resd_", "re_"):
        if stem.startswith(pfx):
            stem = stem[len(pfx):]
    return idx.get((stem, ext), [None])[0]


def find_ftx(idx, stem):
    return idx.get((stem, ".ftx"), [None])[0]


def anim_from_mbs(sect, obj_name):
    obj = next((o for o in sect["obj"] if o["name"] == obj_name), None)
    if obj is None:
        return None
    tr = sect["track"][obj["track_id"]]
    segs = []
    for k in range(tr["time_no"]):
        t = sect["time"][tr["time_id"] + k]
        key = sect["key"][t["key_id"]]
        trr = sect["trans"][t["trans_id"]]
        layers = []
        for j in range(key["layer_set"], key["layer_set"] + key["layer_no"]):
            L = sect["layer"][j]
            q = sect["quad"][L["s2_id"]]
            if quad_area(q["dst"]) <= 0.5:
                continue          # 与 web_bake 相同的隐藏槽过滤
            layers.append({
                "tex": L["tex"], "blend": L["blend"], "flags": L["flags"],
                "uv": [[r3(x), r3(y)] for x, y in q["uv"]],
                "dst": [[r3(x), r3(y)] for x, y in q["dst"]],
            })
        segs.append({
            "f": t["frames"], "inKey": t["in_key"], "flags": t["flags"],
            "move": [r3(x) for x in trr["move"]],
            "scale": [r3(x) for x in trr["scale"]],
            "keyRect": [r3(x) for x in key["rect"]],
            "layers": layers,
        })
    return {"frames": sum(s["f"] for s in segs), "timeSum": tr["time_sum"],
            "segs": segs}


def _merged_action(sect, objects, spec):
    """独立按每段开始帧反查各条可见轨道，核对 docs/39 的合并规则。"""
    from bisect import bisect_right

    def layers(t, anchor):
        key, tr = sect["key"][t["key_id"]], sect["trans"][t["trans_id"]]
        if tr["fog"].endswith("00"):
            return []
        out = []
        for _, layer, q in scene_extract.layer_rows(sect, key):
            if layer["flags"] & 2:
                continue
            dst = scene_extract.apply_trans(q["dst"], tr)
            if anchor:
                dst = scene_extract.apply_trans(dst, anchor)
            uv = [[r3(x), r3(y)] for x, y in q["uv"]]
            if quad_area(dst) > .5 and quad_area(uv):
                out.append(dict(tex=layer["tex"], blend=layer["blend"],
                                flags=layer["flags"], dst=dst, uv=uv))
                if q["color"] != "#ffffffff":
                    out[-1]["color"] = q["color"]
                if tr["fog"] != "#ffffffff":
                    out[-1]["tint"] = tr["fog"]
        return out

    def compatible(a, b):
        return len(a) == len(b) and all(
            (x["tex"], x["uv"]) == (y["tex"], y["uv"]) for x, y in zip(a, b))

    actors = [objects[name] for name in spec.split("+")]
    channels = []
    frames = 0
    for index, obj in enumerate(actors):
        anchor = None
        if obj["name"].startswith("HEAD_"):
            loc = sect["track"][actors[0]["track_id"] + 3 + index]
            t = sect["time"][loc["time_id"]]
            if loc["time_no"] != 1 or sect["key"][t["key_id"]]["layer_no"]:
                raise ValueError(spec + " locator")
            anchor = sect["trans"][t["trans_id"]]
        for j in range(obj["track_no"]):
            track = sect["track"][obj["track_id"] + j]
            start, times, poses = 0, [], []
            for k in range(track["time_no"]):
                t = sect["time"][track["time_id"] + k]
                if t["frames"]:
                    times.append(start)
                    poses.append((t["in_key"], layers(t, anchor)))
                    start += t["frames"]
            if not index and j == obj["main"]:
                frames = start
            if any(pose for _, pose in poses):
                channels.append((start, track["time_once"] >= 0, times, poses))
    if spec == "KNOCKBACK" and frames > 400:
        frames = max(n for n, loop, _, _ in channels if not loop)
    if not frames or not channels:
        raise ValueError(spec + " empty")

    cuts = {frames}
    for n, loop, times, _ in channels:
        for t in times:
            cuts.update(range(t, frames, n if loop else frames))
    cuts = sorted(cuts)
    segs = []
    for a, b in zip(cuts, cuts[1:]):
        keys, rows = [], []
        for n, loop, times, poses in channels:
            pos = a % n if loop else a
            k = bisect_right(times, pos) - 1
            ink, current = poses[k]
            old = poses[k - 1][1] if k or (a >= n and loop) else []
            first = times[k]
            last = times[k + 1] if k + 1 < len(times) else n
            end = pos + b - a
            if ink and pos < last and compatible(old, current):
                keys.append(ink if pos == first and end == last else 1)
                if end < last:
                    p = (end - first) / (last - first)
                    if ink == 2:
                        p = p * p * (3 - 2 * p)
                    for src, dst in zip(old, current):
                        xy = [[r3(x + p * (y - x)) for x, y in zip(u, v)]
                              for u, v in zip(src["dst"], dst["dst"])]
                        rows.append(dict(dst, dst=xy) if quad_area(xy) > .5 else dst)
                    continue
            elif pos == first and old != current:
                keys.append(0)
            rows.extend(current)
        previous = segs[-1]["layers"] if segs else []
        key = min(keys) if keys and compatible(previous, rows) else 0
        xs, ys = zip(*(p for row in rows for p in row["dst"]))
        segs.append(dict(f=b-a, inKey=key, flags=0, move=[0, 0, 0], scale=[1, 1],
                         keyRect=[min(xs), min(ys), max(xs), max(ys)], layers=rows))
    return {"frames": frames, "segs": segs}


def _check_bake_png(path, tex):
    """项目写出的 PNG 为无滤镜 RGBA8，校验每个块的 CRC 和原始像素。"""
    import zlib
    w, h = tex["w"], tex["h"]
    if png_size(path) != (w, h):
        raise ValueError("PNG 尺寸不符 %s" % path)
    blob = path.read_bytes()
    i, compressed = 8, bytearray()
    while i < len(blob):
        size, tag = struct.unpack_from(">I4s", blob, i)
        end = i + 8 + size
        if zlib.crc32(blob[i+4:end]) != struct.unpack_from(">I", blob, end)[0]:
            raise ValueError("PNG CRC %s" % path)
        if tag == b"IHDR" and blob[i+16:end] != bytes([8, 6, 0, 0, 0]):
            raise ValueError("PNG 非 RGBA8 %s" % path)
        if tag == b"IDAT":
            compressed.extend(blob[i+8:end])
        i = end + 4
        if tag == b"IEND":
            break
    stride = 4 * w
    if tag != b"IEND" or i != len(blob) or size:
        raise ValueError("PNG IEND %s" % path)
    raw = zlib.decompress(compressed)
    if len(raw) != (stride + 1) * h or any(raw[::stride + 1]):
        raise ValueError("PNG 行格式 %s" % path)
    if b"".join(raw[j+1:j+1+stride] for j in range(0, len(raw), stride+1)) != tex["img"]:
        raise ValueError("PNG 像素与 FTEX 不一致 %s" % path)


def _audit_bundle(job):
    path, mbs, ftx, mapping, merged, omitted = job
    try:
        data = json.loads(path.read_bytes())
        if data["src"] != mbs.name or data["fps"] != 60:
            raise ValueError("src/fps %s %s" % (data.get("src"), data.get("fps")))
        sect = mbs_dump.parse_mbs(mbs.read_bytes(), str(mbs))["sect"]
        objects = {o["name"]: o for o in sect["obj"] if o["track_no"]}
        missing = {k for k, name in mapping.items()
                   if not name or any(n not in objects for n in name.split("+"))}
        if missing != omitted:
            raise ValueError("源对象缺失 %s，预期 %s" % (sorted(missing), sorted(omitted)))
        diff = set(data["anims"]) ^ (mapping.keys() - missing)
        if diff:
            raise ValueError("动作集合差异 %s" % sorted(diff))
        segs = layers = peak = 0
        slots = set()
        for key, anim in data["anims"].items():
            obj = mapping[key]
            want = (_merged_action(sect, objects, obj) if merged else anim_from_mbs(sect, obj))
            # 单轨必须含 timeSum，多轨没有唯一的 timeSum。两种契约均精确比较。
            if want != anim:
                diff = next(k for k in sorted(set(want) | set(anim))
                            if k not in anim or k not in want or want[k] != anim[k])
                if diff == "segs":
                    first = next((i for i, (x, y) in enumerate(zip(want[diff], anim[diff]))
                                  if x != y), min(len(want[diff]), len(anim[diff])))
                    diff += "[%d]" % first
                raise ValueError("%s (%s) %s 不一致" % (key, obj, diff))
            segs += len(anim["segs"])
            for seg in anim["segs"]:
                peak = max(peak, len(seg["layers"]))
                layers += len(seg["layers"])
                slots.update(row["tex"] for row in seg["layers"])
        if merged and data["maxLayers"] != peak:
            raise ValueError("maxLayers != %d" % peak)
        decoded = ftex_decode.decode_texture(ftx.read_bytes())
        meta = [None if t["img"] is None else dict(file="tex%d.png" % i, w=t["w"], h=t["h"])
                for i, t in enumerate(decoded)]
        if data["textures"] != meta:
            raise ValueError("纹理槽位、文件名或尺寸不符")
        if not slots <= {i for i, t in enumerate(meta) if t}:
            raise ValueError("非法纹理索引")
        pngs = 0
        for tex, row in zip(decoded, meta):
            if row:
                _check_bake_png(path.parent / row["file"], tex)
                pngs += 1
            elif not tex.get("dummy"):
                raise ValueError("不支持的 FTEX %s" % tex["info"])
        counts = (len(data["anims"]), segs, layers, pngs)
        note = (" 未映射=" if merged else " 指定对象缺失=") + ",".join(sorted(missing)) if missing else ""
        return counts, ("  [%s] PASS src=%s anims=%d segs=%d layers=%d png=%d%s" %
                        (path.stem, mbs.name, *counts, note))
    except Exception as e:
        return None, "  [%s] FAIL %s: %s" % (path.stem, type(e).__name__, e)


def check_bake(args):
    """从构建清单确定必查包和源版本，漏包、未知 JSON、未声明缺项均报错。"""
    from concurrent.futures import ProcessPoolExecutor
    from pathlib import Path
    from bake_characters import RIGS
    from bake_bosses import ACTIONS, SPECS

    web, dump = Path(args.web_root), Path(args.data_root) / "cpk"
    ordinary, re = dump / "Odin2_ORSD", dump / "Odin2_RE/Character"
    jobs = []
    old = {"gwen": "Gwendlyn", "brigand": "Brigand", "elfknight": "ElfKnight",
           "salamander": "Salamander", "fire_shot": "Salamander"}
    for jid, actions in BAKE_MAP.items():
        folder = "projectiles" if jid == "fire_shot" else "" if jid in old else "props"
        stem = old.get(jid, jid)
        jobs.append((web / folder / jid / (jid+".json"), ordinary / (stem+".mbs"),
                     ordinary / (stem+".ftx"), actions, False, set()))
    for spec in RIGS:
        jid, stem = spec["id"], spec["rig"]
        omitted = ({"GUARD"} if jid in ("mercedes", "oswald", "velvet") else
                   {"DIE"} if jid in ("grizzly", "mage", "redcaps", "valkyie") else set())
        jobs.append((web / jid / (jid+".json"), ordinary / (stem+".mbs"),
                     ordinary / (stem+".ftx"), spec["anims"], False, omitted))
    # RE/Character 的同名 MBS 不是 ORSD 旧包，纹理名也有不同的前缀。
    sources = {}
    for p in re.iterdir():
        if p.name.lower() in sources:
            raise ValueError("重名 RE 源 %s" % p)
        sources[p.name.lower()] = p
    for stem, names in SPECS.items():
        jid = "boss_" + stem.lower()
        mapping = dict(zip(ACTIONS, names))
        omitted = ({"WALK"} if stem in ("Darkover", "Wraith") else
                   {"ATTACK"} if stem == "Penitente" else set())
        if {k for k, v in mapping.items() if v is None} != omitted:
            raise ValueError("RE 缺项发生变化 %s" % jid)
        jobs.append((web / "bosses" / jid / (jid+".json"), sources["resd_"+stem.lower()+".mbs"],
                     sources["sd_"+stem.lower()+".ftx"], mapping, True, omitted))

    other = {"odin-sphere-port/" + name + "@1" for name in (
        "web-manifest", "characters", "props", "bosses", "font-glyph-map",
        "hitbox", "text-table", "text-index", "story-events")}
    other.update("odin-sphere-port/"+name+"@1" for name in
                 ("drama","drama-scene","drama-stage","drama-rig","drama-subtitles","hud","footwork","menu","boot","story-flow","techniques","archive","archive-art","finale","movement","loot","loot-catalog","growth","staff-roll","levels","ring","cooking","mix","phozons","phozon-actions","skill-ring","shops","shop-ui","shop-actions","prices","village","village-dishes","village-art","battle-pay","ranks","locks"))
    other.update("odin-sphere-port/"+n+"@1" for n in ("attack-rates","difficulty","dialogue","drama-ui","drama-cards","checkpoints","portal-art","map-icons","camera","arrivals","battle-locks"))
    other.update(("os-bgm@1", "os-audio-manifest@1", "os-audio-manifest@2", "os-audio-runtime@1"))
    required = {j[0] for j in jobs}
    import drama_export
    drama_export.run(verify=True, workers=3, data_root=args.data_root, web_root=args.web_root)

    import bake_menu, bake_footwork, bake_hud, bgm_map, bake_boot, bake_story_flow
    import bake_archive, bake_techniques, bake_finale, probe_movement
    finale=bake_finale.run(data_root=args.data_root, web_root=args.web_root, verify=True)
    required.add(web/"finale"/"manifest.json")
    for spec in finale["characters"]:
        required.update(web/spec["dir"]/file for file in (spec["id"]+".json", "hitbox.json"))
    required.update(web/"techniques"/(hero+".json") for hero in ("gwen","cornelius","mercedes","oswald","velvet"))
    import bake_powers
    bake_powers.verify(args.data_root,args.web_root)
    required.update(web/"powers"/(hero+".json") for hero in ("gwen","cornelius","mercedes","oswald","velvet"))
    for name in ("ice","rapid"):
        required.update(web/"powers"/name/n for n in (name+".json","hitbox.json"))
    import bake_skill_ring, bake_phozons
    bake_skill_ring.verify(args.data_root,args.web_root)
    required.add(web/"skill-ring"/"manifest.json")
    bake_phozons.verify(args.data_root,args.web_root)
    required.update(web/"phozons"/(id+".json") for id in
                    ("gwen","cornelius","mercedes","oswald","velvet","phozons","manifest"))
    import bake_ring
    bake_ring.verify(args.data_root, args.web_root)
    required.add(web/"ring"/"manifest.json")
    import bake_levels
    bake_levels.verify(args.data_root, args.web_root)
    required.add(web/"levels.json")
    import bake_growth, probe_attack_rates
    probe_attack_rates.verify(args.data_root,args.web_root)
    required.add(web/"growth"/"attack-rates.json")
    bake_growth.verify(args.data_root, args.web_root)
    required.add(web/"growth"/"manifest.json")
    import bake_village, bake_village_art, bake_cafe, bake_battle_pay, bake_ranks, bake_reward_chest, bake_locks, bake_checkpoints
    for check in (bake_village, bake_village_art, bake_cafe, bake_battle_pay, bake_ranks, bake_reward_chest, bake_locks, bake_checkpoints):
        check.verify(args.data_root, args.web_root)
    required.update(web/"village"/n for n in ("route.json","art.json","dishes.json","rewards.json","locks.json","ranks.json","ranks.png","reward-chest/reward-chest.json","reward-chest/hitbox.json"))
    for registry in ("art","locks"):
        for spec in json.loads((web/f"village/{registry}.json").read_bytes())["characters"]:
            required.update(web/spec["dir"]/file for file in (spec["id"]+".json","hitbox.json"))
    required.update(web/"battle-map"/n for n in ["manifest.json","markers.png",*(f"{i}.png" for i in range(8))])
    required.update(web/"village"/n for n in ("battle-locks.json","arrivals.json","checkpoints.json","portal-art/manifest.json","portal-art/atlas.png"))
    import bake_shops, bake_shop_ui, bake_prices
    for check in (bake_shops, bake_shop_ui, bake_prices):
        check.verify(args.data_root, args.web_root)
    required.update(web/"shops"/(hero+".json") for hero in ("gwen","cornelius","mercedes","oswald","velvet"))
    required.update(web/"shops"/n for n in ("stock.json","prices.json","ui.json","ui/atlas.png",
                    "item_box/item_box.json","item_box/hitbox.json"))
    import bake_loot
    loot=bake_loot.run(data_root=args.data_root, web_root=args.web_root,verify=True)
    required.update(web/"loot"/name for name in ("manifest.json","catalog.json"))
    for spec in loot["characters"]:
        required.update(web/spec["dir"]/file for file in (Path(spec["dir"]).name+".json","hitbox.json"))
    import bake_mix
    mix=bake_mix.verify(args.data_root,args.web_root)
    required.add(web/"mix"/"manifest.json")
    for spec in mix["characters"]:
        required.update(web/spec["dir"]/file for file in (Path(spec["dir"]).name+".json","hitbox.json"))
    import bake_item_actions
    item_counts = bake_item_actions.verify(args.data_root, args.web_root)
    required.update(web/"item-actions"/(hero+".json") for hero in bake_item_actions.RIGS)
    bottles = json.loads((web/"item-actions"/"gwen.json").read_bytes())["bottles"]
    for spec in bottles.values():
        required.update(web/path/(Path(path).name+".json") for path in spec["dirs"])
    import bake_attic_audio, bake_action_audio, bake_surfaces
    bake_attic_audio.verify(args.data_root,args.web_root)
    bake_action_audio.verify(args.data_root,args.web_root)
    bake_surfaces.verify(args.data_root,args.web_root)
    required.update(web/(name+".json") for name in ("attic-audio","action-audio","surfaces"))
    import bake_flight_stages, bake_shooters
    bake_flight_stages.verify(args.data_root,args.web_root)
    bake_shooters.verify(args.data_root,args.web_root)
    shooter_book=web/"shooters"/"manifest.json"
    required.update((web/"flight-stages.json",shooter_book))
    required.update(web/f for f in json.loads(shooter_book.read_bytes())["supplements"].values())
    import bake_garden, bake_seed_pallet
    bake_garden.verify(args.data_root,args.web_root)
    bake_seed_pallet.verify(args.data_root,args.web_root)
    required.add(web/"seed-pallet"/"manifest.json")
    required.update(web/"garden"/(id+".json") for id in
                    ("gwen","cornelius","mercedes","oswald","velvet","plants/plants","plants/hitbox","manifest"))
    import bake_transmute
    bake_transmute.verify(args.data_root,args.web_root)
    required.add(web/"transmute.json")
    import bake_cooking
    bake_cooking.verify(args.data_root,args.web_root)
    cookbook=web/"cooking"/"manifest.json"
    required.add(cookbook)
    for spec in json.loads(cookbook.read_bytes())["characters"]:
        required.update(web/spec["dir"]/file for file in (spec["id"]+".json","hitbox.json"))
    import bake_foes_extra
    bake_foes_extra.verify(args.data_root,args.web_root)
    extra=web/"extra"/"manifest.json"
    required.add(extra)
    for spec in json.loads(extra.read_bytes())["characters"]:
        required.update(web/spec["dir"]/file for file in (spec["id"]+".json", "hitbox.json"))
    probe_movement.run(data_root=args.data_root, web_root=args.web_root, verify=True)
    bake_techniques.verify(args.data_root, args.web_root)
    bake_archive.run(data_root=args.data_root, web_root=args.web_root, verify=True)
    bake_boot.run(data_root=args.data_root, web_root=args.web_root, verify=True)
    bake_story_flow.run(data_root=args.data_root, web_root=args.web_root, verify=True)
    bake_menu.run(args.data_root, args.web_root, verify=True)
    import bake_drama_ui, bake_dialogue, bake_difficulty
    bake_difficulty.verify(args.data_root,args.web_root)
    required.add(web/'difficulty'/'rig.json')
    card_counts = bake_drama_ui.verify(args.data_root, args.web_root)
    palette_count = bake_dialogue.verify(args.data_root, args.web_root)
    bake_footwork.verify(args.data_root, args.web_root)
    required.update(web / "footwork" / (hero+".json") for hero in bake_footwork.RIGS)
    bake_hud.run(verify=True, data_root=args.data_root, web_root=args.web_root)
    bgm = web/"audio/bgm.json"
    if bgm.exists() and json.loads(bgm.read_bytes()) != bgm_map.generate(Path(args.data_root).parent):
        raise ValueError("BGM table differs from source")
    import bake_heroes
    hero_counts = bake_heroes.verify(args.data_root, args.web_root)
    required.add(web / "heroes" / "manifest.json")
    for hero in bake_heroes.RIGS:
        required.update(web / "heroes" / hero / file for file in (hero+".json", "hitbox.json"))
    foe_counts = bake_heroes.verify_foes(args.data_root, args.web_root)
    foe_manifest = web / "foes" / "manifest.json"
    required.add(foe_manifest)
    for spec in json.loads(foe_manifest.read_bytes())["characters"]:
        kind = spec["id"]
        required.update(web / "foes" / kind / file for file in (kind+".json", "hitbox.json"))
    import bake_npcs
    npc_counts = bake_npcs.verify(args.data_root, args.web_root)
    npc_dir = web / "npcs"
    npc_manifest = npc_dir / "manifest.json"
    required.add(npc_manifest)
    for spec in json.loads(npc_manifest.read_bytes())["characters"]:
        required.add(npc_dir / spec["id"] / (spec["id"]+".json"))
    ok, lines, skipped = True, [], 0
    for path in sorted(web.rglob("*.json")):
        if path.relative_to(web).parts[0] == "scenes" or path in required:
            continue
        try:
            meta = json.loads(path.read_bytes())
            if meta.get("schema") not in other or "anims" in meta:
                raise ValueError("未知 JSON 或未登记的烘焙包")
            skipped += 1
        except (OSError, ValueError, AttributeError) as e:
            ok = False
            lines.append("  [%s] FAIL %s" % (path, e))
    totals = [[0] * 5 for _ in range(2)]
    with ProcessPoolExecutor(max_workers=3) as workers:
        for job, (counts, line) in zip(jobs, workers.map(_audit_bundle, jobs)):
            lines.append(line)
            if counts is None:
                ok = False
            else:
                group = int(job[4])
                totals[group] = [x+y for x, y in zip(totals[group], (1, *counts))]
    for kind, counts in zip(("ORSD 单轨", "RE 合轨"), totals):
        lines.append("  %s 通过 bundles=%d anims=%d segs=%d layers=%d png=%d" % (kind, *counts))
    lines.append("  剧情幕卡与暂停 %s，对话框 %d 档" % (card_counts, palette_count))
    lines.append("  多轨敌方动作和判定盒核验 %s" % foe_counts)
    lines.append("  RE 主角动作和判定盒核验 %s" % hero_counts)
    lines.append("  RE 道具动作、手持点和瓶身核验 %s" % item_counts)
    lines.append("  RE NPC 待机  源动画、清单和文件哈希核验 %s" % npc_counts)
    lines.append("  已识别的非动作 JSON %d 个，仅分类；场景由 scenes 检查" % skipped)
    return ok, lines


# ---------------------------------------------------------------- scenes 检查

def _scene_texmeta(path):
    """Only the GXT headers are needed to verify the scene texture table."""
    with open(path, "rb") as stream:
        raw = stream.read()
    _, chunks = ftex_decode.parse_ftex(raw, path)
    result = []
    for block in chunks:
        start, size = block["gxt_off"], block["sz1"]
        info = ftex_decode.parse_gxt(raw[start:start + min(64, size)])
        if start + size > len(raw) or info["off"] + info["size"] > size:
            raise ValueError("truncated GXT: " + path)
        shape = info["w"], info["h"]
        if shape == (4, 4):
            result.append(None)
        elif info["fmt"] not in ftex_decode.FORMATS:
            raise ValueError("unsupported GXT format: " + path)
        else:
            result.append(tuple(ftex_decode.ceil_pow2(x) for x in shape))
    return result


def rig_export(mbs_path, ftx_path=None):
    """按 scene_extract.export_scene 的语义重算单个 rig 的层/纹理。"""
    sect, kept, bounds, _skipped = scene_extract.scene_catalog(mbs_path)
    ftx = ftx_path or (os.path.splitext(mbs_path)[0] + ".ftx")
    texmeta = _scene_texmeta(ftx)
    layers = []
    for e in kept:
        o = e["obj"]
        nm = o["name"] if o["name"] else "obj%02d" % o["i"]
        if e["bg_plate"]:
            nm = "BG_" + nm
        elif e["parallax"] >= 0.85:
            nm = "FG_" + nm
        else:
            nm = "MID_" + nm
        quads = [{
            "dst": [[r3(p[0]), r3(p[1])] for p in q["dst"]],
            "uv": [[r3(p[0]), r3(p[1])] for p in q["uv"]],
            "tex": q["tex"], "blend": q["blend"],
            "color": scene_extract._color_of(q),
        } for q in e["quads"]]
        L = {"name": nm, "parallax": e["parallax"], "quads": quads}
        if e["animated"]:
            L["animated"] = True
        layers.append(L)
    return layers, texmeta, bounds


def merge_rigs(rigs, tex_fmt="tex%03d.png"):
    """rigs: [(显示名 stem, mbs, ftx)]；tex_fmt % 全局索引 = 纹理文件名。"""
    textures, null_slot = [], None
    layers, bounds = [], None
    for stem, mbs_path, ftx_path in rigs:
        L, T, B = rig_export(mbs_path, ftx_path)
        texmap = {}
        used = sorted({q["tex"] for l in L for q in l["quads"]})
        for local in used:
            t = T[local] if local < len(T) else None
            if t is None:
                if null_slot is None:
                    null_slot = len(textures)
                    textures.append(None)
                texmap[local] = null_slot
            else:
                gi = len(textures)
                textures.append({"file": tex_fmt % gi, "w": t[0], "h": t[1]})
                texmap[local] = gi
        for l in L:
            quads = [dict(q, tex=texmap[q["tex"]]) for q in l["quads"]]
            L2 = {"name": stem + "_" + l["name"], "parallax": l["parallax"],
                  "quads": quads}
            if l.get("animated"):
                L2["animated"] = True
            layers.append(L2)
        if B is not None:
            b = (B[0], B[1], B[2], B[3])
            bounds = b if bounds is None else (
                min(bounds[0], b[0]), min(bounds[1], b[1]),
                max(bounds[2], b[2]), max(bounds[3], b[3]))
    return layers, textures, bounds


def osb_index(data_root):
    idx = {}
    for dp, _ds, fs in os.walk(data_root):
        for fn in fs:
            if fn.lower().endswith(".osb"):
                idx.setdefault(fn.lower(), os.path.join(dp, fn))
    return idx


def _check_baseline_scenes(scenes_root, idx, ridx):
    """docs/11 §4.1: four scene@1 rigs only, before kind9 placement."""
    lines, ok = [], True
    for sid, expected in (("area01_01", "Area01_01.osb"), ("area03_03", "Area03_03.osb"),
                          ("area04_a04", "area04_a04.mbs"), ("area10_05", "area10_05.mbs")):
        scene_dir = os.path.join(scenes_root, sid)
        jp = os.path.join(scene_dir, "scene.json")
        with open(jp, "rb") as stream:
            data = json.load(stream)
        src = data.get("source", "")
        if data.get("schema") != "odin-sphere-port/scene@1" or src != expected:
            raise ValueError("%s: expected scene@1 from %s" % (sid, expected))
        stems, cur_missing = [], []
        if src.lower().endswith(".osb"):
            osb = ridx.get(src.lower())
            if not osb:
                ok = False
                lines.append("  [%s] FAIL 找不到 OSB: %s" % (sid, src))
                continue
            refs = [e["text"] for e in osb_probe.parse_table(
                open(osb, "rb").read(), osb)["entries"]
                if e["text"].lower().endswith(".mbs")]
            for ref in refs:
                base = os.path.basename(ref)
                stem_file = base.lower()          # 命名沿用 osb_assemble：带 .mbs
                for pfx in ("resd_", "re_"):
                    if stem_file.startswith(pfx):
                        stem_file = stem_file[len(pfx):]
                stem = os.path.splitext(stem_file)[0]
                mbs_path = find_by_basename(idx, base)
                ftx_path = find_ftx(idx, stem)
                if not mbs_path or not ftx_path:
                    cur_missing.append(base)
                stems.append((stem_file, mbs_path, ftx_path))
            prefix_stem = True
        else:
            mbs_path = find_by_basename(idx, src)
            if not mbs_path:
                ok = False
                lines.append("  [%s] FAIL 找不到源 MBS: %s" % (sid, src))
                continue
            stem = os.path.splitext(src)[0]
            ftx_path = find_ftx(idx, stem)
            stems = [(stem, mbs_path, ftx_path)]
            L, T, B = rig_export(mbs_path, ftx_path)
            want_layers = L
            want_tex = [None if t is None else
                        {"file": "tex%d.png" % i, "w": t[0], "h": t[1]}
                        for i, t in enumerate(T)]
            want_bounds = B
            prefix_stem = False

        if cur_missing:
            ok = False
            lines.append("  [%s] FAIL 缺 rig: %s" % (sid, cur_missing[:5]))
            continue
        if prefix_stem:
            want_layers, want_tex, want_bounds = merge_rigs(stems)

        anoms = []
        got_layers = data.get("layers", [])
        if len(got_layers) != len(want_layers):
            anoms.append("层数 %d != 源 %d" % (len(got_layers), len(want_layers)))
        for i, (g, w) in enumerate(zip(got_layers, want_layers)):
            if g.get("name") != w["name"]:
                anoms.append("层[%d] 名 %r != %r" % (i, g.get("name"), w["name"]))
            if g.get("parallax") != w["parallax"]:
                anoms.append("层[%d] parallax %s != %s" % (i, g.get("parallax"), w["parallax"]))
            if bool(g.get("animated")) != bool(w.get("animated")):
                anoms.append("层[%d] animated 标记不一致" % i)
            if g.get("quads") != w["quads"]:
                anoms.append("层[%d] quad 内容不一致 (%d vs %d)"
                             % (i, len(g.get("quads", [])), len(w["quads"])))
            if len(anoms) > 8:
                break
        if want_tex != [None if t is None else {"file": t["file"], "w": t["w"], "h": t["h"]}
                        for t in data.get("textures", [])]:
            anoms.append("纹理表不一致 (%d vs %d)"
                         % (len(data.get("textures", [])), len(want_tex)))
        gb = data.get("bounds")
        if want_bounds is not None:
            wb = {"x1": scene_extract._f(want_bounds[0]),
                  "x2": scene_extract._f(want_bounds[2]),
                  "y_top": scene_extract._f(want_bounds[1]),
                  "y_bottom": scene_extract._f(want_bounds[3])}
            if gb != wb:
                anoms.append("bounds %s != 源 %s" % (gb, wb))
        for t in data.get("textures", []):
            if not t:
                continue
            p = os.path.join(scene_dir, t["file"])
            if not os.path.exists(p):
                anoms.append("缺纹理 %s" % t["file"])
            elif png_size(p) != (t["w"], t["h"]):
                anoms.append("PNG 尺寸不符 %s" % t["file"])

        nq = sum(len(L.get("quads", [])) for L in got_layers)
        nwq = sum(len(L["quads"]) for L in want_layers)
        ntex = len([t for t in data.get("textures", []) if t])
        if anoms:
            ok = False
        lines.append("  [%s] %s source=%s rigs=%d layers=%d/%d quads=%d/%d "
                     "textures=%d/%d%s"
                     % (sid, "PASS" if not anoms else "FAIL", src, len(stems),
                        len(got_layers), len(want_layers), nq, nwq,
                        ntex, len([t for t in want_tex if t]),
                        "" if not anoms else " | " + " ; ".join(anoms[:6])))
    return ok, lines


def _scene_expect(condition, where):
    if not condition:
        raise ValueError(where)


def _scene_manifest(path, schema):
    with open(path, "rb") as stream:
        manifest = json.load(stream)
    entries = manifest["scenes"]
    by_id = {e["id"].lower(): e for e in entries}
    dirs = {e["dir"].lower() for e in entries}
    _scene_expect(manifest["schema"] == "odin-sphere-port/" + schema, path + ": schema")
    _scene_expect(len(by_id) == len(dirs) == len(entries) == 469, path + ": coverage/duplicates")
    return by_id, manifest["counts"]


def _scene_doc(root, row, legacy):
    import hashlib
    directory = os.path.join(root, row["dir"])
    with open(os.path.join(directory, "scene.json"), "rb") as stream:
        raw = stream.read()
    if legacy:
        _scene_expect(hashlib.sha256(raw).hexdigest() == row["served_sha256"], "served_sha256")
    doc = json.loads(raw)
    for key in ("id", "schema", "bounds"):
        _scene_expect(doc[key] == row[key], "manifest " + key)
    bounds = doc["bounds"]
    _scene_expect(bounds["x1"] < bounds["x2"] and bounds["y_top"] < bounds["y_bottom"], "bounds")
    _scene_expect(len(doc["layers"]) == row["layers"] > 0, "layers")
    _scene_expect(sum(len(l["quads"]) for l in doc["layers"]) == row["quads"] > 0, "quads")
    textures = [t for t in doc["textures"] if t is not None]
    _scene_expect(len(textures) == row["textures"] > 0, "textures")
    for tex in textures:
        name = tex["file"]
        _scene_expect(name == os.path.basename(name) and
                      png_size(os.path.join(directory, name)) == (tex["w"], tex["h"]), name)
    return doc


def _stage_catalog(ref, idx):
    """All RE stage references in this release resolve to unique RESD rigs."""
    import osb_stage_scene as stage
    name = os.path.basename(ref).lower()
    _scene_expect(name.startswith("re_") and name.endswith(".mbs"), ref)
    paths = [p for p in idx.get((name[3:-4], ".mbs"), ())
             if os.path.basename(p).lower() == "resd_" + name[3:]]
    _scene_expect(len(paths) == 1, "missing or ambiguous RESD rig " + ref)
    path = paths[0]
    sect, objects, _, _ = scene_extract.scene_catalog(path)
    kept = {}
    for obj in objects:
        entry = obj["obj"]
        label = entry["name"] or "obj%02d" % entry["i"]
        tag = "BG" if obj["bg_plate"] else "FG" if obj["parallax"] >= .85 else "MID"
        anim = scene_extract.animation_of(sect, obj) if obj["animated"] else None
        kept[entry["i"]] = (tag + "_" + label, obj["parallax"], obj["quads"], anim)
    return kept, _scene_texmeta(stage.ftx_of(path))


def _check_stage(doc, osb, catalog, extra, totals):
    """Reconstruct kind9 layer order and transforms, with no image decompression."""
    import osb_stage_scene as stage
    import stage_placement_check as placement
    with open(osb, "rb") as stream:
        data = stream.read()
    table = osb_probe.parse_table(data, osb)
    refs = {r["index"]: r["text"] for r in table["entries"]}
    records = placement.kind9_records(data, table)
    rect, _ = placement.payload_stage(data, table)
    floors = stage.floors_of(data, table)
    floor = stage.floor_datum(floors)
    if floor is None:
        floor = placement.floor_y(data, table)
    x0, y0 = rect[0], floor or 0
    _scene_expect(doc["stage"] == {"rect": [r3(x) for x in rect], "floor_y": floor}, "stage")
    _scene_expect(doc["bounds"] == {"x1": 0, "x2": round(rect[2]-x0, 1),
                  "y_top": round(min(rect[1]-y0, 0), 1),
                  "y_bottom": round(max(rect[3]-y0, 0), 1)}, "stage bounds")
    _scene_expect(doc["portals"] == stage.portals_of(data, table, x0, y0), "portal lines")
    textures, mappings = [], {}
    placed = skipped = animated = 0
    supplemental = set()
    for index, rec in enumerate(records):
        ref = refs[rec["mbs_ref"]]
        objects, sizes = catalog(ref)
        if rec["obj"] not in objects:
            skipped += 1
            continue
        if ref not in mappings:
            mapping = mappings[ref] = {}
            for local, size in enumerate(sizes):
                if size is not None:
                    mapping[local] = len(textures)
                    textures.append({"file": "tex%03d.png" % len(textures), "w": size[0], "h": size[1]})
        mapping = mappings[ref]
        tag, parallax, source, anim = objects[rec["obj"]]
        layer = doc["layers"][placed]
        placed += 1
        name = "%s_%s_%d" % (os.path.splitext(os.path.basename(ref))[0], tag, index)
        _scene_expect(layer["name"] == name and layer["parallax"] == parallax, name)
        sx, sy = rec["scale"]
        px, py = rec["pos"]
        _scene_expect(len(layer["quads"]) == len(source), name + " quad count")
        for baked, q in zip(layer["quads"], source):
            dst = [[x*sx + px - x0, y*sy + py - y0] for x, y in q["dst"]]
            _scene_expect(baked["tex"] == mapping[q["tex"]] and baked["uv"] == q["uv"]
                          and baked["blend"] == q["blend"] and baked["color"] == q["color"]
                          and baked["dst"] == dst, name + " quad")
        # The renderer reads embedded animation first, then the docs/38 patch.
        actual = layer.get("anim")
        animated += actual is not None
        if anim:
            keys = [[[dst, uv, mapping[tex], blend, color] for dst, uv, tex, blend, color in key]
                    for key in anim["keys"]]
            # stage_motion.py reads the rounded scene rect. Inline placement
            # uses the original f32. Keep both comparisons exact.
            left = x0
            if actual is None:
                supplemental.add(name)
                actual = extra.get(name)
                left = doc["stage"]["rect"][0]
            expected = dict(anim, keys=keys, place={"sx": sx, "sy": sy, "x": px-left, "y": py-y0})
            _scene_expect(actual == expected, name + " animation")
        else:
            _scene_expect(actual is None and name not in extra, name + " unexpected animation")
    _scene_expect(placed == len(doc["layers"]) and textures == doc["textures"], "layers/textures")
    _scene_expect(supplemental == set(extra), "unused extra motion entries")
    stats = doc["instances"]
    for key, value in (("kind9", len(records)), ("placed", placed), ("anim", animated),
                       ("no_obj", skipped), ("no_tex", 0), ("no_res", 0)):
        _scene_expect(stats.get(key, 0) == value, "instances." + key)
    totals.update(kind9=len(records), layers=placed, skipped=skipped, inline=animated,
                  animation=animated+len(supplemental),
                  textures=len(textures), quads=sum(len(l["quads"]) for l in doc["layers"]))


def check_scenes(args):
    """Historical four-source test, static file inventory and current stage library."""
    from collections import Counter
    from functools import lru_cache
    root = os.path.join(args.web_root, "scenes")
    idx, ridx = mbs_index(args.data_root), osb_index(args.data_root)
    ok, lines = _check_baseline_scenes(root, idx, ridx)
    old, old_counts = _scene_manifest(os.path.join(root, "manifest.json"), "scene-library@1")
    current, counts = _scene_manifest(os.path.join(root, "stage_manifest.json"), "stage-library@1")
    _scene_expect(old.keys() == current.keys() and old_counts["served_scenes"] == len(old),
                  "stage library does not cover the old scene IDs")
    retained = {"area30", "area04_a04", "area10_05"}
    _scene_expect((counts["scenes"], counts["kind9_scenes"], counts["kept_old"],
                   counts["failed"]) == (469, 466, 3, 0), "stage library counts")
    import stage_affine
    transforms = stage_affine.verify(args.data_root, args.web_root)
    _scene_expect(transforms["scenes"] == counts["kind9_scenes"], "static transform coverage")
    lines.append("  [OSB Skew / RotZ] %s" % transforms)
    import bake_camera
    lines.append("  [OSB camera] %s" % bake_camera.verify(args.data_root, args.web_root))
    import bake_portal_art, bake_map_icons, bake_arrivals, bake_battle_locks
    lines.append("  [BattleLocks] %s" % bake_battle_locks.verify(args.data_root, args.web_root))
    lines.append("  [Arrivals] %s" % bake_arrivals.verify(args.data_root, args.web_root))
    lines.append("  [Battle map] %s" % bake_map_icons.verify(args.data_root, args.web_root))
    lines.append("  [Portal UI] %s" % bake_portal_art.verify(args.data_root, args.web_root))
    import check_flames
    flames = check_flames.verify(args.data_root, args.web_root)
    lines.append("  [SD_Area58_a flames] %s" % flames)
    extra_file = os.path.join(root, "extra_motion.json")
    extra = {}
    if os.path.exists(extra_file):
        with open(extra_file, "rb") as stream:
            extra = json.load(stream)["scenes"]
        _scene_expect(set(extra) <= current.keys() - retained, "unknown extra motion scene")

    @lru_cache(maxsize=None)
    def catalog(ref):
        return _stage_catalog(ref, idx)

    totals = Counter()
    for label, entries in (("legacy", old), ("stage", current)):
        failed = 0
        for sid, row in entries.items():
            try:
                legacy = label == "legacy"
                if not legacy and sid in retained:
                    _scene_expect(row == old[sid], "retained entry mismatch")
                    continue
                version = 1 if legacy and sid != "area30" else 2
                _scene_expect(row["schema"] == "odin-sphere-port/scene@%d" % version, "schema")
                _scene_expect(row["dir"] == ("" if legacy else "k9_") + sid, "directory")
                doc = _scene_doc(root, row, legacy)
                if not legacy:
                    _scene_expect(row["origin"] == "kind9-stage" and
                                  doc["source"] == row["source"] == doc["id"] + ".osb", "OSB source")
                    _scene_expect(row["platform_count"] == len(doc["platforms"]) and
                                  row["spawn_count"] == len(doc["spawns"]) and
                                  row["files"] == len(doc["textures"]) + 1, "manifest counts")
                    _check_stage(doc, ridx[doc["source"].lower()], catalog, extra.get(sid, {}), totals)
            except (ValueError, OSError, KeyError, IndexError, TypeError, struct.error) as error:
                ok = False
                failed += 1
                if failed <= 8:
                    lines.append("  [%s/%s] FAIL %s" % (label, sid, error))
        lines.append("  [%s] %d/%d entries checked%s" %
                     (label, len(entries)-failed, len(entries),
                      " (JSON SHA-256, manifest, PNG dimensions)" if label == "legacy"
                      else " (466 kind9 + 3 retained)"))
    lines.append("  [kind9] rigs=%d placed=%d/%d no_obj=%d quads=%d textures=%d "
                 "animations=%d (inline=%d) | GXT/PNG dimensions only" %
                 (catalog.cache_info().currsize, totals["layers"], totals["kind9"],
                  totals["skipped"], totals["quads"], totals["textures"],
                  totals["animation"], totals["inline"]))
    return ok, lines


# ---------------------------------------------------------------- text 检查

TEXT_EXPECTED = {
    ("Odin2_OR", ""): (245, 304567, 7792),
    ("Odin2_PATCH1_OR", ""): (1, 108317, 2186),
    ("Odin2_RE", "ArchiveViewer"): (133, 486635, 0),
    ("Odin2_PATCH1_RE", "ArchiveViewer"): (122, 406393, 0),
    ("Odin2_RE", "StaffRoll"): (2, 14334, 0),
    ("Odin2_RE", "msgsheet"): (78, 317056, 8786),
    ("Odin2_PATCH1_RE", "msgsheet"): (78, 317056, 8786),
    ("Odin2_BOOT", "msgsheet"): (1, 2768, 28),
}


def text_entry_count(path):
    """独立解析：返回 (条目数, 容器类型)；文档类返回 (0, doc)。"""
    b = open(path, "rb").read()
    if b[:3] == b"\xef\xbb\xbf":
        b.decode("utf-8-sig")          # 严格解码，失败即抛
        return 0, "doc"
    if b[:4] == b"FMSB":
        cnt = struct.unpack("<L", b[0x14:0x18])[0]
        start = 0x20 + cnt * 4
        table = b[0x20:start]
        if len(table) != cnt * 4 or any(table):
            raise ValueError("FMSB 条目表非全零/越界")
        fe = b.rfind(b"FEOC")
        if fe < start:
            raise ValueError("FMSB 缺 FEOC")
        b[start:fe].decode("utf-8")    # docs/10：UTF-8，严格
        parts = split_records(b[start:fe], cnt)
        if len(parts) != cnt:
            raise ValueError("FMSB count=%d 但 NUL 切分=%d" % (cnt, len(parts)))
        return cnt, "fms/FMSB"
    # .txt 对话表 A：0x40 头，count@0x10
    if not any(b[0:0x10]) and not any(b[0x14:0x40]):
        cnt = struct.unpack("<L", b[0x10:0x14])[0]
        b[0x40:].decode("cp932")     # docs/10：CP932（非 shift_jis），严格
        parts = split_records(b[0x40:], cnt)
        if len(parts) != cnt:
            raise ValueError("txt count=%d 但 NUL 切分=%d" % (cnt, len(parts)))
        return cnt, "txt/A"
    raise ValueError("未知文本容器")


def check_text(args):
    lines, ok = [], True
    dump_root = os.path.join(args.data_root, "cpk")
    vpk = os.path.join(args.data_root, "vpk")
    groups = {}
    for pkg in sorted(os.listdir(dump_root)):
        pkg_dir = os.path.join(dump_root, pkg)
        if not os.path.isdir(pkg_dir):
            continue
        for dp, _ds, fs in os.walk(pkg_dir):
            for fn in fs:
                if os.path.splitext(fn)[1].lower() not in (".txt", ".fms"):
                    continue
                p = os.path.join(dp, fn)
                rel = os.path.relpath(p, pkg_dir)
                top = rel.split(os.sep)[0] if os.sep in rel else ""
                key = (pkg, top)
                g = groups.setdefault(key, {"files": 0, "bytes": 0, "entries": 0,
                                            "kinds": {}, "bad": 0})
                g["files"] += 1
                g["bytes"] += os.path.getsize(p)
                try:
                    n, kind = text_entry_count(p)
                except Exception as e:
                    g["bad"] += 1
                    note = "%s: %s" % (rel, e)
                    lines.append("    FAIL " + note)
                    ok = False
                    continue
                g["entries"] += n
                g["kinds"][kind] = g["kinds"].get(kind, 0) + 1

    # TOC 侧独立复算（文件数/体积）
    toc_groups = {}
    for pkg in sorted(os.path.splitext(f)[0] for f in os.listdir(vpk)
                      if f.upper().endswith(".CPK")):
        c = CPKReader(os.path.join(vpk, pkg + ".CPK"))
        for r in c.rows:
            fn = r["FileName"]
            if os.path.splitext(fn)[1].lower() not in (".txt", ".fms"):
                continue
            dn = r["DirName"].strip("/")
            top = dn.split("/")[0] if dn else ""
            k = (pkg, top)
            t = toc_groups.setdefault(k, [0, 0])
            t[0] += 1
            t[1] += r["ExtractSize"]
    for k, (n, size) in sorted(toc_groups.items()):
        g = groups.get(k)
        if g is None or (g["files"], g["bytes"]) != (n, size):
            ok = False
            lines.append("    FAIL %s TOC %d/%d B 与磁盘 %s 不符"
                         % (k, n, size, None if g is None else (g["files"], g["bytes"])))

    total = [0, 0, 0]
    for k, exp in sorted(TEXT_EXPECTED.items()):
        g = groups.get(k)
        got = (g["files"], g["bytes"], g["entries"]) if g else (0, 0, 0)
        if got != exp:
            ok = False
        total[0] += got[0]
        total[1] += got[1]
        total[2] += got[2]
        lines.append("  [%s/%s] %s files=%d/%d bytes=%d/%d entries=%d/%d"
                     % (k[0], k[1] or "-", "PASS" if got == exp else "FAIL",
                        got[0], exp[0], got[1], exp[1], got[2], exp[2]))
    if (total[0], total[1], total[2]) != (660, 1957126, 27578):
        ok = False
    lines.append("  [合计] %s files=%d/660 bytes=%d/1957126 entries=%d/27578"
                 % ("PASS" if (total[0], total[1], total[2]) == (660, 1957126, 27578)
                    else "FAIL", total[0], total[1], total[2]))
    return ok, lines


# ---------------------------------------------------------------- audio 检查

AUDIO_TOTALS = {"awb": (4, 742664720), "acb": (6, 20904832), "acf": (1, 21376)}


def awb_stats(data):
    """独立 AFS2 解析：偏移表 + 每个 subfile 的 RIFF/VAGp。"""
    if data[:4] != b"AFS2":
        raise ValueError("not AFS2")
    osz, idsz = data[5], data[6]
    count = struct.unpack("<L", data[8:12])[0]
    offs_pos = 16 + idsz * count
    fmt = "<%d%s" % (count + 1, "H" if osz == 2 else "I")
    offsets = struct.unpack(fmt, data[offs_pos:offs_pos + osz * (count + 1)])
    header = offs_pos + osz * (count + 1)
    errs = []
    if offsets[0] != header:
        errs.append("first offset %#x != header %#x" % (offsets[0], header))
    if offsets[-1] != len(data):
        errs.append("last offset %#x != size %#x" % (offsets[-1], len(data)))
    if any(offsets[i] >= offsets[i + 1] for i in range(count)):
        errs.append("offsets not monotonic")
    kinds, dur = {}, 0.0
    for k in range(count):
        lo, hi = offsets[k], offsets[k + 1]
        marks = [p for t in (b"RIFF", b"VAGp")
                 for p in [data.find(t, lo, min(hi, lo + 1024))] if p >= 0]
        m = min(marks) if marks else None
        if m is None:
            errs.append("subfile %d: no RIFF/VAGp" % k)
            continue
        if data[m:m + 4] == b"RIFF":
            payload = data[m:min(hi, m + 8 + struct.unpack("<L", data[m + 4:m + 8])[0])]
            info = audio_probe.wav_info(payload)
            codec = info.get("codec") if info else "bad"
            kinds[codec] = kinds.get(codec, 0) + 1
            if info and info.get("fact") and info.get("fmt"):
                dur += info["fact"] / info["fmt"]["rate"]
                if m + info["end"] != hi:
                    errs.append("subfile %d: RIFF end != next offset" % k)
        else:
            info = audio_probe.vag_info(data[m:hi])
            codec = info.get("codec", "bad") if info else "bad"
            kinds[codec] = kinds.get(codec, 0) + 1
            if info and info.get("duration"):
                dur += info["duration"]
                if m + info["vag_end"] != hi:
                    errs.append("subfile %d: VAG end != next offset" % k)
    return {"count": count, "kinds": kinds, "duration": dur, "errors": errs}


def acb_tables(data):
    top = audio_probe.UTFTable(data, 0)
    row = next(top.rows())
    base = top.off + 8 + top.data_off
    return row, base


def embedded_awb(data):
    row, base = acb_tables(data)
    awb = row.get("AwbFile")
    if not awb or len(awb) < 2 or not awb[1]:
        return None
    return data[base + awb[0]:base + awb[0] + awb[1]]


def acb_wave_duration(data):
    """docs/09 的口径：WaveformTable.NumSamples / SamplingRate。"""
    row, base = acb_tables(data)
    if "WaveformTable" not in row:
        return 0.0
    waves = list(audio_probe.UTFTable(data, base + row["WaveformTable"][0]).rows())
    return sum((audio_probe.v(w, "NumSamples") or 0)
               / max(1, audio_probe.v(w, "SamplingRate") or 1) for w in waves)


def check_audio(args):
    lines, ok = [], True
    boot = CPKReader(os.path.join(args.data_root, "vpk", "Odin2_BOOT.CPK"))
    audio = [r for r in boot.rows
             if os.path.splitext(r["FileName"])[1].lower() in (".awb", ".acb", ".acf")]
    byext = {}
    for r in audio:
        ext = os.path.splitext(r["FileName"])[1].lower().lstrip(".")
        byext.setdefault(ext, []).append(r)
    for ext, (n, size) in AUDIO_TOTALS.items():
        got = (len(byext.get(ext, [])),
               sum(r["ExtractSize"] for r in byext.get(ext, [])))
        if got != (n, size):
            ok = False
        lines.append("  [体积/%s] %s files=%d/%d bytes=%d/%d"
                     % (ext, "PASS" if got == (n, size) else "FAIL",
                        got[0], n, got[1], size))
    for ext in sorted(byext):
        for r in byext[ext]:
            lines.append("    %s %d B" % (r["FileName"], r["ExtractSize"]))

    streaming = {"count": 0, "kinds": {}, "duration": 0.0, "errors": []}
    for r in byext.get("awb", []):
        st = awb_stats(boot.payload(r))
        streaming["count"] += st["count"]
        streaming["duration"] += st["duration"]
        streaming["errors"] += st["errors"]
        for k, v in st["kinds"].items():
            streaming["kinds"][k] = streaming["kinds"].get(k, 0) + v
    if streaming["count"] != 890:
        ok = False
    lines.append("  [流式 AWB] %s subfiles=%d/890 kinds=%s dur=%.4fh (docs 10.6814h)"
                 % ("PASS" if streaming["count"] == 890 and not streaming["errors"] else "FAIL",
                    streaming["count"], streaming["kinds"],
                    streaming["duration"] / 3600))

    emb = {"count": 0, "kinds": {}, "duration": 0.0, "errors": [], "wave": 0.0}
    for r in byext.get("acb", []):
        data = boot.payload(r)
        awb = embedded_awb(data)
        if awb is None:
            continue          # 纯索引 ACB：波形在外部 .awb，不重复计时
        emb["wave"] += acb_wave_duration(data)
        st = awb_stats(awb)
        emb["count"] += st["count"]
        emb["duration"] += st["duration"]
        emb["errors"] += st["errors"]
        for k, v in st["kinds"].items():
            emb["kinds"][k] = emb["kinds"].get(k, 0) + v
    want = {"HE-VAG": 1179, "ATRAC9": 635}
    if emb["count"] != 1814 or emb["kinds"] != want:
        ok = False
    emb_h = emb["wave"] / 3600
    if abs(emb_h - 0.4019) > 0.001:
        ok = False
    lines.append("  [内嵌 AWB] %s subfiles=%d/1814 kinds=%s "
                 "WaveformTable 时长=%.4fh (docs 0.4019h) / 载荷口径=%.4fh"
                 % ("PASS" if emb["count"] == 1814 and emb["kinds"] == want
                    and abs(emb_h - 0.4019) <= 0.001 and not emb["errors"] else "FAIL",
                    emb["count"], emb["kinds"], emb_h, emb["duration"] / 3600))
    total_dur = (streaming["duration"] + emb["wave"]) / 3600
    if abs(total_dur - 11.0832) > 0.001:
        ok = False
    lines.append("  [总时长] %.4fh (docs 11.0832h)" % total_dur)
    if abs(streaming["duration"] / 3600 - 10.6814) > 0.002:
        ok = False
    return ok, lines


# ---------------------------------------------------------------- 自检

def selftest():
    assert split_records(b"\0a\0b\0\0", 3) == [b"", b"a", b"b"]
    assert split_records(b"a\0\0\0", 1) == [b"a"]
    # 最小 PNG 头
    png = (b"\x89PNG\r\n\x1a\n" + b"\0\0\0\x0d" + b"IHDR"
           + struct.pack(">II", 7, 9) + b"\0\0\0\0")
    assert png_size_bytes(png) == (7, 9)
    assert r3(1.23456) == 1.235
    print("selftest PASS")


def png_size_bytes(d):
    if d[:8] != b"\x89PNG\r\n\x1a\n" or d[12:16] != b"IHDR":
        raise ValueError("not PNG")
    return struct.unpack(">II", d[16:24])


# ---------------------------------------------------------------- 入口

def main():
    ap = argparse.ArgumentParser(description="历史结论对齐复审（只读）")
    ap.add_argument("--native", action="store_true", help="使用独立的 C 解码器复核 CRILAYLA，需 cc")
    ap.add_argument("--all", action="store_true", help="全部检查 + 全部包（默认）")
    ap.add_argument("--pkg", action="append", help="只检查指定 CPK 包（可重复）")
    ap.add_argument("--check", default="all",
                    help="all 或逗号分隔：cpk,bake,scenes,text,audio")
    ap.add_argument("--range", dest="slice", metavar="A:B",
                    help="cpk 分片：只对 TOC 条目 [A,B) 做字节校验（路径/条目集合仍全量）")
    ap.add_argument("--data-root", default="data/dump")
    ap.add_argument("--web-root", default="data/web")
    ap.add_argument("--selftest", action="store_true")
    args = ap.parse_args()

    if args.selftest:
        selftest()
        return 0
    checks = (["cpk", "bake", "scenes", "text", "audio"]
              if args.check == "all" else [c.strip() for c in args.check.split(",")])
    unknown = [c for c in checks if c not in ("cpk", "bake", "scenes", "text", "audio")]
    if unknown:
        print("未知检查: %s" % unknown, file=sys.stderr)
        return 2

    results = []
    for name in checks:
        t0 = time.time()
        try:
            ok, lines = {
                "cpk": check_cpk, "bake": check_bake, "scenes": check_scenes,
                "text": check_text, "audio": check_audio,
            }[name](args)
        except Exception as e:
            ok, lines = False, ["  FAIL %s: %s" % (name, e)]
        print("== %s %s (%.1fs)" % (name, "PASS" if ok else "FAIL", time.time() - t0))
        for ln in lines:
            print(ln)
        results.append((name, ok))

    passed = sum(1 for _, ok in results if ok)
    print("\nRESULT: %s (%d/%d 检查通过)"
          % ("PASS" if passed == len(results) else "FAIL", passed, len(results)))
    return 0 if passed == len(results) else 1


if __name__ == "__main__":
    sys.exit(main())
