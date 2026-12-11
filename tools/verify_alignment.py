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
tools/cpk_extract.py 的实现（这是本复审的残余风险，见 docs/11）。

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

    def payload(self, row):
        """按 TOC 偏移导出条目内容（CRILAYLA 则解压），语义与 cpk_extract 一致。"""
        foff = row["FileOffset"] + self.baseline
        fsize, xsize = row["FileSize"], row["ExtractSize"]
        with open(self.path, "rb") as f:
            f.seek(foff)
            probe = f.read(16)
            f.seek(foff)
            if probe.startswith(b"CRILAYLA"):
                return cpk_extract.crilayla_decompress(f.read(fsize))[:xsize]
            return f.read(fsize)[:xsize]


# ---------------------------------------------------------------- cpk 检查

def check_cpk(args):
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
                raw = c.payload(r)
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


def _sig(anim):
    return (tuple(s["f"] for s in anim["segs"]),
            tuple(len(s["layers"]) for s in anim["segs"]))


def check_bake(args):
    idx = mbs_index(args.data_root)
    lines, ok = [], True
    for dp, _ds, fs in os.walk(args.web_root):
        if "scenes" in dp.split(os.sep):
            continue
        for fn in sorted(fs):
            if not fn.endswith(".json") or fn in ("manifest.json", "scene.json"):
                continue
            path = os.path.join(dp, fn)
            jid = os.path.basename(dp)
            data = json.load(open(path))
            src = data.get("src", "")
            mbs_path = find_by_basename(idx, src)
            if not mbs_path:
                ok = False
                lines.append("  [%s] FAIL 找不到源 MBS: %s" % (jid, src))
                continue
            sect = mbs_dump.parse_mbs(open(mbs_path, "rb").read(), mbs_path)["sect"]
            anoms, quads, segn = [], 0, 0
            mapping = BAKE_MAP.get(jid, {})

            # 纹理：JSON 声明 <-> FTX 解码 <-> PNG 尺寸
            ftx = os.path.splitext(mbs_path)[0] + ".ftx"
            texs = ftex_decode.decode_texture(open(ftx, "rb").read())
            want_tex = [None if t["img"] is None else (t["w"], t["h"]) for t in texs]
            got_tex = [None if t is None else (t["w"], t["h"])
                       for t in data.get("textures", [])]
            if want_tex != got_tex:
                anoms.append("textures %s != FTX %s" % (got_tex, want_tex))
            for t in data.get("textures", []):
                if not t:
                    continue
                p = os.path.join(dp, t["file"])
                if not os.path.exists(p):
                    anoms.append("缺纹理文件 %s" % t["file"])
                elif png_size(p) != (t["w"], t["h"]):
                    anoms.append("PNG 尺寸不符 %s" % t["file"])

            for key, anim in data["anims"].items():
                obj_name = mapping.get(key)
                want = anim_from_mbs(sect, obj_name) if obj_name else None
                if want is None:
                    # 映射缺失时按 (段帧数, 每段层数) 结构匹配
                    hits = [o["name"] for o in sect["obj"]
                            if not o["name"] == ""
                            and (lambda a: a and _sig(a) == _sig(anim))(
                                anim_from_mbs(sect, o["name"]))]
                    if len(hits) != 1:
                        anoms.append("%s: 无法唯一匹配源对象（候选 %s）" % (key, hits[:5]))
                        continue
                    obj_name = hits[0]
                    want = anim_from_mbs(sect, obj_name)
                if want != anim:
                    # 逐级定位差异
                    if want["frames"] != anim["frames"]:
                        anoms.append("%s: frames %d != %d"
                                     % (key, anim["frames"], want["frames"]))
                    elif want["timeSum"] != anim["timeSum"]:
                        anoms.append("%s: timeSum %s != %s（frames 仍相等）"
                                     % (key, anim["timeSum"], want["timeSum"]))
                    elif want["segs"] != anim["segs"]:
                        anoms.append("%s: segs 内容不一致 (%d 段)"
                                     % (key, len(anim["segs"])))
                    else:
                        anoms.append("%s: 未知差异" % key)
                segn += len(anim["segs"])
                quads += sum(len(s["layers"]) for s in anim["segs"])
                # 纹理索引/UV 边界（bake 内部一致性）
                for s in anim["segs"]:
                    for L in s["layers"]:
                        if L["tex"] >= len(got_tex) or got_tex[L["tex"]] is None:
                            anoms.append("%s: 非法 tex%d" % (key, L["tex"]))
                # 映射歧义提示（不影响判定：内容必须与首选对象一致）
                alts = [o["name"] for o in sect["obj"]
                        if o["name"] and o["name"] != obj_name
                        and (lambda a: a and _sig(a) == _sig(want))(
                            anim_from_mbs(sect, o["name"]))]
                if alts:
                    print("  [bake] %s/%s 结构签名也可由 %s 解释（若内容不同，"
                          "上面的字段比对已证明 JSON 对应首选对象）"
                          % (jid, key, alts[:3]), file=sys.stderr)

            status = "PASS" if not anoms else "FAIL"
            if anoms:
                ok = False
            lines.append("  [%s] %s src=%s anims=%d segs=%d layers=%d%s"
                         % (jid, status, src, len(data["anims"]), segn, quads,
                            "" if not anoms else " | " + " ; ".join(anoms[:5])))
    return ok, lines


# ---------------------------------------------------------------- scenes 检查

def rig_export(mbs_path, ftx_path=None):
    """按 scene_extract.export_scene 的语义重算单个 rig 的层/纹理。"""
    sect, kept, bounds, _skipped = scene_extract.scene_catalog(mbs_path)
    ftx = ftx_path or (os.path.splitext(mbs_path)[0] + ".ftx")
    texs = ftex_decode.decode_texture(open(ftx, "rb").read())
    texmeta = [None if t["img"] is None else (t["w"], t["h"]) for t in texs]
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


def check_scenes(args):
    lines, ok = [], True
    idx = mbs_index(args.data_root)
    ridx = osb_index(args.data_root)
    scenes_root = os.path.join(args.web_root, "scenes")
    if not os.path.isdir(scenes_root):
        return False, ["  FAIL 缺 scenes 目录"]
    for sid in sorted(os.listdir(scenes_root)):
        scene_dir = os.path.join(scenes_root, sid)
        jp = os.path.join(scene_dir, "scene.json")
        if not os.path.exists(jp):
            continue
        data = json.load(open(jp))
        src = data.get("source", "")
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
    want = {"PS-ADPCM (VAGp, empirical block layout)": 1179, "ATRAC9": 635}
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
