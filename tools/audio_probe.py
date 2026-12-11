#!/usr/bin/env python3
"""
CRI 音频容器取证（AWB / ACB / ACF），纯标准库。

只解析容器与索引；`--decode-vag` 另提供一个实验性的 PS-ADPCM 解码。
  - AWB (AFS2)：头、ID 表、偏移表；逐个 subfile 读 RIFF/WAVE 的 fmt/fact/data 或 VAGp 头。
  - ACB / ACF (@UTF)：顶层表 + Cue/CueName/Waveform 子表，输出每个 cue 的索引信息。

注意：data/dump/cpk 里的 BOOT 文件被 cpk_extract.py 截掉了前 16 字节
（非 CRILAYLA 分支没有 seek 回 FileOffset），不能直接喂给本工具；
请从 CPK 原始条目导出，见 docs/09-音频格式笔记.md。

用法：
  python3 -I tools/audio_probe.py <file.awb|.acb|.acf> [--limit N] [--export DIR [--decode-vag]]
"""

import argparse
import os
import struct
import sys
from collections import Counter

# CRI UTF 列的存储方式 / 类型（低 4 位）
STORAGE_MASK = 0xF0
STORAGE_CONST = 0x30
STORAGE_ZERO = 0x10

# 类型：0xB 是 data（两 u32），0xA 是字符串偏移
FMT = {
    0x00: (">B", 1), 0x01: (">b", 1), 0x02: (">H", 2), 0x03: (">h", 2),
    0x04: (">L", 4), 0x05: (">l", 4), 0x06: (">Q", 8), 0x08: (">f", 4),
    0x0A: (">L", 4), 0x0B: (">LL", 8),
}

# WAVEFORMATEXTENSIBLE SubFormat GUID → 编码名。只收录已实测对上的。
WAV_GUID = {
    "d242e147ba368d4d88fc61654f8c836c": "ATRAC9",
}

# ACB WaveformTable.EncodeType：本数据集里 10 的载荷是 VAGp，11 的载荷是
# WAV/ATRAC9 —— 该映射是实测相关，不是格式文档。
ENCODE_TYPE = {10: "VAG/PS-ADPCM", 11: "ATRAC9"}


def cstr(buf, off):
    end = buf.find(b"\0", off)
    return buf[off:end if end >= 0 else off + 64].decode("utf-8", "replace")


class UTFTable:
    """CRI @UTF 表。表头偏移量相对 body（@UTF+8）计算。"""

    def __init__(self, data, off):
        if data[off:off + 4] != b"@UTF":
            raise ValueError("偏移 %#x 不是 @UTF" % off)
        self.off = off
        self.body_size = struct.unpack(">I", data[off + 4:off + 8])[0]
        self.body = data[off + 8:off + 8 + self.body_size]
        if len(self.body) != self.body_size:
            raise ValueError("表体越过文件末尾")
        self.version, self.row_offset = struct.unpack(">HH", self.body[:4])
        self.str_off, self.data_off, self.name_off = struct.unpack(">III", self.body[4:16])
        self.ncols, self.row_width = struct.unpack(">HH", self.body[16:20])
        self.nrows = struct.unpack(">I", self.body[20:24])[0]
        self.cols = []
        pos = 24
        for _ in range(self.ncols):
            entry = self.body[pos:pos + 5]
            if len(entry) < 5:
                raise ValueError("列表越界")
            typeid = entry[0]
            noff = int.from_bytes(entry[1:], "big")
            col = {"type": typeid, "name": cstr(self.body, self.str_off + noff), "const": None}
            pos += 5
            if typeid & STORAGE_MASK == STORAGE_CONST:
                fmt, size = _fmt(typeid)
                raw = struct.unpack(fmt, self.body[pos:pos + size])
                pos += size
                col["const"] = (cstr(self.body, self.str_off + raw[0]),) + raw \
                    if typeid & 0x0F == 0x0A else raw
            self.cols.append(col)
        self.name = cstr(self.body, self.str_off + self.name_off) if self.name_off else ""

    def rows(self):
        for r in range(self.nrows):
            off = self.row_offset + r * self.row_width
            row = {}
            for col in self.cols:
                t = col["type"]
                if t & STORAGE_MASK == STORAGE_CONST:
                    row[col["name"]] = col["const"]
                    continue
                if t & STORAGE_MASK == STORAGE_ZERO:
                    row[col["name"]] = (0,)
                    continue
                fmt, size = _fmt(t)
                val = struct.unpack(fmt, self.body[off:off + size])
                off += size
                if t & 0x0F == 0x0A:
                    val = (cstr(self.body, self.str_off + val[0]),) + val
                row[col["name"]] = val
            yield row


def _fmt(typeid):
    ftype = typeid & 0x0F
    if ftype not in FMT:
        raise ValueError("未支持的列类型 0x%02x" % typeid)
    return FMT[ftype]


def v(row, name):
    """取列值的第一项；缺列返回 None。"""
    val = row.get(name)
    return None if val is None else val[0]


def wav_info(payload):
    """解析 RIFF/WAVE 的 fmt/fact/data。返回 dict 或 None。"""
    if payload[:4] != b"RIFF":
        return None
    riff_size = struct.unpack("<I", payload[4:8])[0]
    info = {"riff_size": riff_size, "end": 8 + riff_size,
            "fmt": None, "fact": None, "data_size": None}
    pos = 12
    while pos + 8 <= 8 + riff_size:
        cid = payload[pos:pos + 4]
        size = struct.unpack("<I", payload[pos + 4:pos + 8])[0]
        if cid == b"fmt " and size >= 16:
            tag, ch, rate, avg, align, bits = struct.unpack(
                "<HHIIHH", payload[pos + 8:pos + 24])
            guid = None
            if tag == 0xFFFE and size >= 40:
                g = payload[pos + 8 + 24:pos + 8 + 40]
                # 本数据集把 GUID 按字节原序存（非 Windows 的字段小端序）；
                # 显示按 ATRAC9 规范串（D242E147-...）格式化。
                guid = ("%08X-%04X-%04X-%02X%02X-%02X%02X%02X%02X%02X%02X" % (
                    int.from_bytes(g[0:4], "big"), int.from_bytes(g[4:6], "big"),
                    int.from_bytes(g[6:8], "big"), g[8], g[9],
                    g[10], g[11], g[12], g[13], g[14], g[15]))
                info["guid_key"] = g.hex()
            info["fmt"] = {"tag": tag, "channels": ch, "rate": rate,
                           "avg_bytes": avg, "block_align": align,
                           "bits": bits, "guid": guid}
            info["codec"] = codec_name(tag, info.get("guid_key"), payload)
        elif cid == b"fact" and size >= 4:
            info["fact"] = struct.unpack("<I", payload[pos + 8:pos + 12])[0]
        elif cid == b"data":
            info["data_size"] = size
        pos += 8 + size + (size & 1)
    return info


def vag_info(payload):
    """解析 VAGp（PS-ADPCM 变体）。头 0x30，data_size 在 +0x0C，采样率在 +0x10。"""
    if payload[:4] != b"VAGp":
        return None
    data_size = struct.unpack(">I", payload[0x0C:0x10])[0]
    rate = struct.unpack(">I", payload[0x10:0x14])[0]
    name = payload[0x20:0x30].split(b"\0", 1)[0].decode("ascii", "replace")
    samples = data_size // 16 * 28 if data_size % 16 == 0 else None
    # 实测：块头在块内偏移 1（高 nibble=shift，低 nibble=filter），
    # 2..15 是 14 字节 nibble 数据，偏移 0 的字节语义未知（记为 unknown）。
    bad = 0
    for b in range(data_size // 16):
        hdr = payload[0x30 + b * 16 + 1]
        if (hdr & 0x0F) > 4 or (hdr >> 4) > 12:
            bad += 1
    return {"codec": "PS-ADPCM (VAGp, empirical block layout)", "channels": 1,
            "rate": rate, "samples": samples,
            "duration": samples / rate if samples and rate else None,
            "bitrate_kbps": data_size * 8 / (samples / rate) / 1000
            if samples and rate else None,
            "vag_end": 0x30 + data_size, "vag_name": name,
            "vag_version": struct.unpack(">I", payload[4:8])[0],
            "vag_bad_headers": bad, "vag_unknown_byte0": True}


def vag_to_pcm(payload):
    """VAGp -> 16-bit mono PCM（实验性：块布局见 docs/09，未经独立解码器对拍）。

    实测布局：每 16 字节块 = [未知字节][header][14 字节 nibble]；
    header 低 nibble = filter（0/2 为主，6/7 出现在块尾/循环标记），
    高 nibble = shift；nibble 顺序为高 4 位在前（整字节 nibble 交换过）。
    """
    coef = ((0.0, 0.0), (15 / 16, 0.0), (115 / 64, -52 / 64),
            (98 / 64, -55 / 64), (122 / 64, -60 / 64))
    data_size = struct.unpack(">I", payload[0x0C:0x10])[0]
    if data_size % 16:
        raise ValueError("VAG data_size %d 不是 16 的倍数" % data_size)
    out = bytearray()
    p1 = p2 = 0
    for b in range(data_size // 16):
        base = 0x30 + b * 16
        hdr = payload[base + 1]           # 实测块头位置
        shift, filt = hdr >> 4, hdr & 0x0F  # nibble 角色与教科书相反
        if filt > 4 or shift > 12:
            filt, shift = 0, 12           # 未知块头（标记块）：当静音处理
        c1, c2 = coef[filt]
        for j in range(28):
            nib = (payload[base + 2 + j // 2] >> ((1 - (j & 1)) * 4)) & 0x0F
            s = (nib - 16 if nib & 8 else nib) << 12
            s = (s >> shift) + p1 * c1 + p2 * c2
            s = -32768 if s < -32768 else (32767 if s > 32767 else int(s))
            out += struct.pack("<h", s)
            p2, p1 = p1, s
    return bytes(out)


def codec_name(tag, guid_key, payload):
    if payload[:4] == b"RIFF" and tag == 0xFFFE:
        return WAV_GUID.get(guid_key or "", "unknown(WAVEFORMATEXTENSIBLE %s)" % guid_key)
    if tag == 0x0001:
        return "PCM"
    if tag == 0x0003:
        return "IEEE float"
    return "unknown(WAV tag 0x%04X)" % tag


def probe_awb(path, data, limit, export, decode_vag):
    if data[:4] != b"AFS2":
        raise ValueError("不是 AFS2")
    ver, offset_size, id_size, unknown = data[4], data[5], data[6], data[7]
    count = struct.unpack("<I", data[8:12])[0]
    align = struct.unpack("<I", data[12:16])[0]
    if offset_size not in (2, 4) or id_size not in (0, 2, 4):
        raise ValueError("未支持的 offset_size=%d id_size=%d" % (offset_size, id_size))
    id_fmt = {0: None, 2: "<%dH", 4: "<%dI"}[id_size]
    ids = struct.unpack(id_fmt % count, data[16:16 + id_size * count]) if id_fmt else ()
    off_pos = 16 + id_size * count
    off_fmt = "<%d%s" % (count + 1, "H" if offset_size == 2 else "I")
    offsets = struct.unpack(off_fmt, data[off_pos:off_pos + offset_size * (count + 1)])
    header_size = off_pos + offset_size * (count + 1)

    print("kind: AWB (CRI AFS2)")
    print("header: magic=AFS2 version=%d offset_size=%d id_size=%d unknown[0x07]=%d"
          % (ver, offset_size, id_size, unknown))
    print("        subfiles=%d unknown_u32[0x0c]=%d (RIFF starts are 16-byte aligned)"
          % (count, align))
    print("offsets: %d entries, absolute; header_size=%#x first=%#x last=%#x file_size=%#x"
          % (len(offsets), header_size, offsets[0], offsets[-1], len(data)))

    subs = []
    for k in range(count):
        off, nxt = offsets[k], offsets[k + 1]
        marks = [(t, data.find(t, off, min(nxt, off + 1024)))
                 for t in (b"RIFF", b"VAGp")]
        m, magic = min(((p, t) for t, p in marks if p >= 0), default=(None, None))
        pad = m - off if m is not None else None
        sub = {"index": k, "id": ids[k] if ids else k, "off": off, "size": nxt - off,
               "pad": pad, "codec": "unknown", "channels": None, "rate": None,
               "samples": None, "duration": None, "bitrate_kbps": None,
               "payload": None, "kind": "unknown", "end_ok": True}
        if magic == b"RIFF":
            payload = data[m:min(nxt, m + 8 + struct.unpack("<I", data[m + 4:m + 8])[0])]
            info = wav_info(payload)
            if info:
                sub.update(info)
                sub.update(kind="wav", payload=payload,
                           end_ok=m + info["end"] == nxt)
                if info["fmt"]:
                    f = info["fmt"]
                    sub["channels"], sub["rate"] = f["channels"], f["rate"]
                    sub["bitrate_kbps"] = f["avg_bytes"] * 8 / 1000
                    if info["fact"]:
                        sub["samples"] = info["fact"]
                        sub["duration"] = info["fact"] / f["rate"]
        elif magic == b"VAGp":
            payload = data[m:nxt]
            info = vag_info(payload)
            if info:
                sub.update(info)
                sub.update(kind="vag", payload=payload,
                           end_ok=m + info["vag_end"] == nxt)
        subs.append(sub)

    kinds = Counter(s["codec"] for s in subs)
    print("subfile codecs:", dict(kinds))
    vag_bad = sum(s.get("vag_bad_headers", 0) for s in subs)
    if vag_bad:
        print("VAG unknown/marker block headers: %d (decoder treats them as silence)" % vag_bad)
    print("channels:", dict(Counter("%s/ch%d" % (s["codec"], s["channels"])
                                    for s in subs if s["channels"])))
    rates = sorted({s["rate"] for s in subs if s["rate"]})
    print("sample rates:", "%d distinct (%d..%d Hz)" % (len(rates), rates[0], rates[-1])
          if len(rates) > 8 else rates)
    print("subfiles:")
    shown = subs if limit == 0 else subs[:limit]
    for s in shown:
        if s.get("codec") and s["codec"] != "unknown":
            dur = "%.3fs" % s["duration"] if s["duration"] else "unknown"
            smp = s["samples"] if s["samples"] is not None else "unknown"
            print("  [%3d] id=%-4d off=%#-9x size=%-9d pad=%-2s %-7s ch=%s rate=%s "
                  "samples=%s dur=%s %s"
                  % (s["index"], s["id"], s["off"], s["size"], s["pad"],
                     s["codec"], s["channels"], s["rate"], smp, dur,
                     "%.1fkbps" % s["bitrate_kbps"] if s["bitrate_kbps"] else ""))
        else:
            print("  [%3d] id=%-4d off=%#-9x size=%-9d pad=%-2s codec=unknown"
                  % (s["index"], s["id"], s["off"], s["size"], s["pad"]))
    if len(shown) < len(subs):
        print("  ... (%d more, --limit 0 for all)" % (len(subs) - len(shown)))

    errors = []
    if offsets[0] != header_size:
        errors.append("first offset %#x != header size %#x" % (offsets[0], header_size))
    if offsets[-1] != len(data):
        errors.append("last offset %#x != file size %#x" % (offsets[-1], len(data)))
    if any(offsets[i] >= offsets[i + 1] for i in range(len(offsets) - 1)):
        errors.append("offset table not monotonic")
    errors += ["subfile %d: payload end != next offset" % s["index"]
               for s in subs if s["kind"] != "unknown" and not s["end_ok"]]
    print("verify:", "ok" if not errors else "; ".join(errors))
    total_dur = sum(s["duration"] or 0 for s in subs)
    total_bytes = sum(s["size"] for s in subs)
    print("summary: %d subfiles, %.1f MiB payload, %.2f h audio"
          % (len(subs), total_bytes / 1048576, total_dur / 3600))

    if export:
        os.makedirs(export, exist_ok=True)
        stem = os.path.splitext(os.path.basename(path))[0]
        written = 0
        for s in subs:
            if s["kind"] == "unknown":
                continue
            base = os.path.join(export, "%s_%04d" % (stem, s["id"]))
            if s["kind"] == "wav":
                # RIFF 载荷本身就是完整 WAV；写出即“解封装”，不含解码。
                with open(base + ".wav", "wb") as f:
                    f.write(s["payload"])
            elif decode_vag:
                import wave
                pcm = vag_to_pcm(s["payload"])
                with wave.open(base + ".wav", "wb") as w:
                    w.setnchannels(1)
                    w.setsampwidth(2)
                    w.setframerate(s["rate"])
                    w.writeframes(pcm)
            else:
                with open(base + ".vag", "wb") as f:
                    f.write(s["payload"])
            written += 1
        print("export: %d files -> %s (WAV=ATRAC9 passthrough, VAG=%s)"
              % (written, export, "decoded PCM" if decode_vag else "raw"))


def probe_utf(path, data, limit):
    top = UTFTable(data, 0)
    # 把 top-level 行的 child table 指针取出来（值是 data 段内的相对偏移）
    top_row = next(top.rows())
    data_base = top.off + 8 + top.data_off
    print("kind: %s (CRI @UTF)" % ("ACB" if "CueTable" in top_row else "ACF/config"))
    print("header: magic=@UTF version=%d table_size=%d columns=%d rows=%d data_offset=%d"
          % (top.version, top.body_size, top.ncols, top.nrows, top.data_off))
    if "VersionString" in top_row:
        print("version_string: %r" % (v(top_row, "VersionString"),))
    if "Name" in top_row:
        print("name: %r" % (v(top_row, "Name"),))
    if top_row.get("AwbFile") and top_row["AwbFile"][1]:
        rel, size = top_row["AwbFile"][:2]
        print("embedded AWB: at file offset %#x, %d bytes (extract and probe as .awb)"
              % (data_base + rel, size))

    tables = {}
    for name in ("CueTable", "CueNameTable", "WaveformTable"):
        if name in top_row and top_row[name][0]:
            try:
                tables[name] = UTFTable(data, data_base + top_row[name][0])
            except ValueError as ex:
                print("  %s: parse error %s" % (name, ex))
    for name, t in tables.items():
        print("  %-14s off=%#-8x rows=%-4d cols=%s"
              % (name, t.off, t.nrows, [c["name"] for c in t.cols]))
    if "WaveformTable" not in tables:
        return

    waves = list(tables["WaveformTable"].rows())
    cues = list(tables["CueTable"].rows()) if "CueTable" in tables else []
    names = list(tables["CueNameTable"].rows()) if "CueNameTable" in tables else []
    by_cue = {v(r, "CueIndex"): v(r, "CueName") for r in names}

    enc = Counter((v(w, "EncodeType"), v(w, "Streaming"), v(w, "NumChannels"))
                  for w in waves)
    print("waveforms: %d; (EncodeType, Streaming, Channels): %s" % (len(waves), dict(enc)))
    print("encode types:", {k: ENCODE_TYPE.get(k, "unknown") for k in set(e[0] for e in enc)},
          "(mapping inferred from payload magic)")
    rates = sorted({v(w, "SamplingRate") for w in waves if v(w, "SamplingRate")})
    print("sample rates:", "%d distinct (%d..%d Hz)" % (len(rates), rates[0], rates[-1])
          if len(rates) > 8 else rates)

    print("cues:")
    n = len(cues)
    shown = n if limit == 0 else min(limit, n)
    for i in range(shown):
        cue = cues[i]
        name = by_cue.get(i, "unknown")
        ref_type, ref_idx = v(cue, "ReferenceType"), v(cue, "ReferenceIndex")
        length = v(cue, "Length")
        length_s = "unknown" if length in (None, 0xFFFFFFFF) else "%dms" % length
        if ref_type == 3 and ref_idx is not None and 0 <= ref_idx < len(waves):
            w = waves[ref_idx]
            samples, rate = v(w, "NumSamples"), v(w, "SamplingRate")
            dur = "%.3fs" % (samples / rate) if samples and rate else "unknown"
            codec = ENCODE_TYPE.get(v(w, "EncodeType"), "unknown(EncodeType=%s)" % v(w, "EncodeType"))
            print("  [%3d] %-14s cueId=%-5s ref=type%d,idx%d len=%s  %s ch=%s %sHz "
                  "samples=%s dur=%s streamAwbId=%s"
                  % (i, name, v(cue, "CueId"), ref_type, ref_idx, length_s, codec,
                     v(w, "NumChannels"), rate, samples, dur, v(w, "StreamAwbId")))
        else:
            print("  [%3d] %-14s cueId=%-5s ref=type%s,idx%s len=%s  codec=unknown(ref)"
                  % (i, name, v(cue, "CueId"), ref_type, ref_idx, length_s))
    if shown < n:
        print("  ... (%d more, --limit 0 for all)" % (n - shown))

    errors = []
    if len(cues) != len(names):
        errors.append("CueTable rows %d != CueNameTable rows %d" % (len(cues), len(names)))
    print("verify:", "ok" if not errors else "; ".join(errors))
    if "CueTable" in tables and len(waves) != len(cues):
        print("note: cues=%d waveforms=%d (unreferenced waves possible)"
              % (len(cues), len(waves)))
    total_dur = sum((v(w, "NumSamples") or 0) / v(w, "SamplingRate")
                    for w in waves if v(w, "SamplingRate"))
    print("summary: %d cues, %d waveforms, %.2f h audio at %s"
          % (len(cues), len(waves), total_dur / 3600,
             "%d distinct (%d..%d Hz)" % (len(rates), rates[0], rates[-1])
             if len(rates) > 8 else rates))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("file")
    ap.add_argument("--limit", type=int, default=12,
                    help="每个列表打印前 N 条；0 = 全部（默认 12）")
    ap.add_argument("--export", help="AWB: 写出每个 subfile（WAV=原样，VAG=原始 .vag）")
    ap.add_argument("--decode-vag", action="store_true",
                    help="配合 --export：把 VAG 解成 PCM WAV（实验性布局）")
    args = ap.parse_args()

    with open(args.file, "rb") as f:
        data = f.read()
    print("=== %s ===" % args.file)
    print("size: %d bytes" % len(data))
    if data[:4] == b"AFS2":
        probe_awb(args.file, data, args.limit, args.export, args.decode_vag)
    elif data[:4] == b"@UTF":
        probe_utf(args.file, data, args.limit)
    else:
        sys.exit("bad magic %r\n"
                 "若是 data/dump/cpk 导出的文件：前 16 字节已被截断，"
                 "请从 CPK 原始条目导出（见 docs/09）。" % data[:4])


if __name__ == "__main__":
    main()
