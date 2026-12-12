#!/usr/bin/env python3
"""
音频导出：ACB cue → AWB 子流 → 运行时资产（VAG 解为 PCM WAV；AT9 需外部解码器）。

复用 audio_probe.py 的容器解析与实验性 VAG 解码；不修改它。
纯标准库；外部解码器按需探测（ffmpeg atrac9 / vgmstream-cli），缺失时逐条记
status=blocked_no_decoder，不静默。

用法：
  python3 -I tools/audio_export.py --root data/work/audio/raw --out data/web/audio
  python3 -I tools/audio_export.py --dry-run
  python3 -I tools/audio_export.py --selftest
"""

import argparse
import hashlib
import json
import os
import shutil
import struct
import subprocess
import sys
import wave

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import audio_probe as A  # noqa: E402

SCHEMA = "os-audio-manifest@1"
ACB_NAMES = ("bgm", "event", "npc_or", "npc_re", "all_or", "all_re")

# 内嵌 AWB 的 ACB 里，cue 的 ReferenceIndex 是 SequenceTable 行号；SequenceTable
# 的 TrackIndex 是相对“reference 数据块”的字节偏移，TrackTable 行号 = SynthTable
# 行号，SynthTable 的 ReferenceItems 给出 WaveformTable 行号。以下四个基址由
# 数据实测定位（见 docs/30），资产固定故可复现；仅 all_* 的额外 cue 需要序列解码。
SEQ_BASES = {"all_or": (164665, 76360), "all_re": (246512, 111770)}

CATEGORY_NOTE = ("name heuristic: bgm/event→bgm; npc_*→voice; S_*/ON_MEMORY_*→sfx; "
                 "其余（角色/敌人名前缀）→voice")


def sha256_bytes(b):
    return hashlib.sha256(b).hexdigest()


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def probe_decoders():
    out = {"ffmpeg": None, "ffmpeg_atrac9": False, "vgmstream": None,
           "afinfo": shutil.which("afinfo"), "ffprobe": shutil.which("ffprobe")}
    out["ffmpeg"] = shutil.which("ffmpeg")
    if out["ffmpeg"]:
        r = subprocess.run([out["ffmpeg"], "-hide_banner", "-decoders"],
                           capture_output=True, text=True)
        out["ffmpeg_atrac9"] = any("atrac9" in ln.lower()
                                   for ln in r.stdout.splitlines())
    out["vgmstream"] = shutil.which("vgmstream-cli")
    return out


def parse_awb(data):
    """AFS2 → [(awb_id, payload)]，payload 从 RIFF/VAGp magic 起。"""
    count = struct.unpack("<I", data[8:12])[0]
    id_size = data[6]
    ids = struct.unpack("<%dH" % count, data[16:16 + id_size * count]) if id_size == 2 else ()
    off_pos = 16 + id_size * count
    offsets = struct.unpack("<%dI" % (count + 1), data[off_pos:off_pos + 4 * (count + 1)])
    subs = []
    for k in range(count):
        off, nxt = offsets[k], offsets[k + 1]
        cand = [p for p in (data.find(b"RIFF", off, min(nxt, off + 1024)),
                            data.find(b"VAGp", off, min(nxt, off + 1024))) if p >= 0]
        m = min(cand)
        if data[m:m + 4] == b"RIFF":
            size = struct.unpack("<I", data[m + 4:m + 8])[0]
            payload = data[m:m + 8 + size]
        else:
            payload = data[m:nxt]
        subs.append({"awb_id": ids[k] if ids else k, "payload": payload,
                     "offset": m, "size": len(payload)})
    return subs


def sub_info(payload):
    """返回 (kind, codec, ch, rate, samples, duration, bytes)。"""
    w = A.wav_info(payload)
    if w and w.get("fmt"):
        f = w["fmt"]
        samples = w.get("fact")
        dur = samples / f["rate"] if samples and f["rate"] else None
        return ("wav", w.get("codec"), f["channels"], f["rate"], samples, dur,
                len(payload))
    v = A.vag_info(payload)
    if v:
        return ("vag", v["codec"], v["channels"], v["rate"], v["samples"],
                v["duration"], len(payload))
    raise ValueError("unknown payload magic %r" % payload[:4])


def acb_tables(raw):
    top = A.UTFTable(raw, 0)
    tr = next(top.rows())
    base = top.off + 8 + top.data_off
    tabs = {}
    for name in ("CueTable", "CueNameTable", "WaveformTable", "SynthTable",
                 "SequenceTable", "TrackTable"):
        val = tr.get(name)
        if val and val[0] and len(val) >= 2 and raw[base + val[0]:base + val[0] + 4] == b"@UTF":
            tabs[name] = A.UTFTable(raw, base + val[0])
    return tr, tabs


def embedded_awb(raw, tr):
    val = tr.get("AwbFile")
    if not val or not val[1]:
        return None
    top = A.UTFTable(raw, 0)
    base = top.off + 8 + top.data_off
    return raw[base + val[0]:base + val[0] + val[1]]


def sequence_waves(raw, tabs, ref, bases):
    """ReferenceIndex → SequenceTable → TrackTable → SynthTable → WaveformTable."""
    qrows = list(tabs["SequenceTable"].rows())
    trows = list(tabs["TrackTable"].rows())
    srows = list(tabs["SynthTable"].rows())
    if ref >= len(qrows):
        return None
    qb, sb = bases
    off, size = qrows[ref]["TrackIndex"][:2]
    if not size:
        return []
    if qb + off + size > len(raw):
        return None
    ids = struct.unpack("<%dH" % (size // 2), raw[qb + off:qb + off + size])
    waves = []
    for t in ids:
        if t >= len(trows) or t >= len(srows):
            return None
        o2, s2 = srows[t]["ReferenceItems"][:2]
        w = struct.unpack("<H", raw[sb + o2:sb + o2 + 2])[0]
        waves.append(w)
    return waves


def cue_category(stem, name):
    if stem in ("bgm", "event"):
        return "bgm"
    if stem in ("npc_or", "npc_re"):
        return "voice"
    if not name:
        return "sfx" if stem.startswith("all_") else "voice"
    if name.startswith("S_") or name.startswith("ON_MEMORY"):
        return "sfx"
    return "voice"


def load(root):
    """解析 6 个 ACB + 4 个外部 AWB，返回 containers / waves / cues。"""
    dec = probe_decoders()
    have_at9 = dec.get("ffmpeg_atrac9") or dec.get("vgmstream")
    containers, waves, cues = [], [], []

    awb_cache = {}
    for stem in ("bgm", "event", "npc_or", "npc_re"):
        path = os.path.join(root, stem + ".awb")
        data = open(path, "rb").read()
        awb_cache[stem] = parse_awb(data)
        containers.append({"file": stem + ".awb", "bytes": len(data),
                           "sha256": sha256_bytes(data),
                           "subflows": len(awb_cache[stem])})

    for stem in ACB_NAMES:
        path = os.path.join(root, stem + ".acb")
        raw = open(path, "rb").read()
        tr, tabs = acb_tables(raw)
        containers.append({"file": stem + ".acb", "bytes": len(raw),
                           "sha256": sha256_bytes(raw),
                           "cues": tabs["CueTable"].nrows,
                           "waveforms": tabs["WaveformTable"].nrows,
                           "embedded_awb": bool(tr.get("AwbFile") and tr["AwbFile"][1])})
        subs = None
        if tr.get("AwbFile") and tr["AwbFile"][1]:
            emb = embedded_awb(raw, tr)
            subs = parse_awb(emb)
        else:
            subs = awb_cache.get(stem)
            if subs is None:
                raise SystemExit("流式 ACB %s 找不到同名 AWB" % stem)
        sub_by_id = {s["awb_id"]: s for s in subs}

        wr = list(tabs["WaveformTable"].rows())
        sr = list(tabs["CueTable"].rows())
        nr = {A.v(r, "CueIndex"): A.v(r, "CueName") for r in tabs["CueNameTable"].rows()}
        bases = SEQ_BASES.get(stem)

        # waveform → 首个引用它的 cue 分类（决定落盘 pack）
        wave_cat = {}
        for i, c in enumerate(sr):
            name = nr.get(i, "")
            cat = cue_category(stem, name)
            ref = A.v(c, "ReferenceIndex")
            seq = None
            if ref >= len(wr) and bases:
                seq = sequence_waves(raw, tabs, ref, bases)
            tracks = seq if seq else ([ref] if ref < len(wr) else [])
            for w in tracks:
                if w < len(wr):
                    wave_cat.setdefault(w, cat)

        for wi, wrow in enumerate(wr):
            streaming = A.v(wrow, "Streaming")
            sub_id = A.v(wrow, "StreamAwbId") if streaming else A.v(wrow, "MemoryAwbId")
            sub = sub_by_id.get(sub_id)
            entry = {"container": stem + ".acb", "wave": wi, "awb_id": sub_id,
                     "streaming": bool(streaming)}
            if sub is None:
                entry.update(codec=None, status="unresolved_awb_id",
                             note="awb id %s not in container" % sub_id)
            else:
                kind, codec, ch, rate, samples, dur, nbytes = sub_info(sub["payload"])
                entry.update(kind=kind, codec=codec, channels=ch, rate=rate,
                             samples=samples, duration_s=round(dur, 4) if dur else None,
                             src_bytes=nbytes, src_offset=sub["offset"],
                             src_sha256=sha256_bytes(sub["payload"]),
                             duration_acb=(round(A.v(wrow, "NumSamples") /
                                                 A.v(wrow, "SamplingRate"), 4)
                                           if A.v(wrow, "SamplingRate") and
                                           A.v(wrow, "NumSamples") else None),
                             encode_type=A.v(wrow, "EncodeType"))
                entry["pack"] = wave_cat.get(wi, cue_category(stem, ""))
                if codec == "PS-ADPCM (VAGp, empirical block layout)":
                    entry["status"] = "exportable_vag"
                elif codec and "ATRAC9" in codec:
                    entry["status"] = "exportable_at9" if have_at9 else "blocked_no_decoder"
                else:
                    entry["status"] = "unresolved_codec"
                entry["payload"] = sub["payload"]  # 仅内存中，写出后删除
            waves.append(entry)

        for i, c in enumerate(sr):
            name = nr.get(i, "")
            cat = cue_category(stem, name)
            ref = A.v(c, "ReferenceIndex")
            seq = None
            if ref >= len(wr) and bases:
                seq = sequence_waves(raw, tabs, ref, bases)
            if seq:
                tracks, mapping = seq, "sequence"
            elif ref < len(wr):
                tracks, mapping = [ref], "reference"
            else:
                tracks, mapping = [], "unresolved"
            cu = {"id": "%s/%s" % (stem, name or "#%d" % i),
                  "name": name, "cue_id": A.v(c, "CueId"), "category": cat,
                  "container": stem + ".acb", "reference_type": A.v(c, "ReferenceType"),
                  "reference_index": ref,
                  "cue_length_ms": (None if A.v(c, "Length") in (None, 0, 0xFFFFFFFF)
                                    else A.v(c, "Length")),
                  "waveforms": [w for w in tracks if w < len(wr)],
                  "mapping": mapping,
                  "category_basis": CATEGORY_NOTE}
            cues.append(cu)
    return dec, containers, waves, cues


def export(root, out, limit, dry_run):
    dec, containers, waves, cues = load(root)
    outputs = {}
    failures = []
    os.makedirs(out, exist_ok=True)
    n = 0
    for w in waves:
        if limit and n >= limit:
            break
        payload = w.pop("payload")
        status = w.get("status")
        w["output"] = None
        if status == "blocked_no_decoder":
            failures.append({"wave": "%s/%d" % (w["container"], w["wave"]),
                             "reason": "ATRAC9 decoder missing (ffmpeg atrac9 / vgmstream-cli)"})
            continue
        if status not in ("exportable_vag", "exportable_at9"):
            failures.append({"wave": "%s/%d" % (w["container"], w["wave"]),
                             "reason": status})
            continue
        pack = w["pack"]
        os.makedirs(os.path.join(out, pack), exist_ok=True)
        base = "%s_%04d" % (os.path.splitext(w["container"])[0], w["wave"])
        dst = os.path.join(out, pack, base + ".wav" if status == "exportable_vag" else ".ogg")
        if not dry_run:
            try:
                if status == "exportable_vag":
                    pcm = A.vag_to_pcm(payload)
                    with wave.open(dst, "wb") as f:
                        f.setnchannels(1)
                        f.setsampwidth(2)
                        f.setframerate(w["rate"])
                        f.writeframes(pcm)
                else:
                    _decode_at9(payload, dst, dec)
            except Exception as ex:  # 逐条记录，不中断整批
                failures.append({"wave": "%s/%d" % (w["container"], w["wave"]),
                                 "reason": "export failed: %s" % ex})
                if os.path.exists(dst):
                    os.remove(dst)
                continue
        w["output"] = os.path.relpath(dst, out)
        if not dry_run:
            sizes = os.path.getsize(dst)
            w["output_bytes"] = sizes
            w["output_sha256"] = sha256_file(dst)
        outputs[w["output"]] = w
        n += 1

    for w in waves:
        if "payload" in w:
            w.pop("payload")

    # cue → 文件（按 primary waveform 的第一个 track）
    for c in cues:
        c["files"] = []
        for wi in c["waveforms"]:
            wo = next((x for x in waves if x["container"] == c["container"]
                       and x["wave"] == wi), None)
            if wo and wo.get("output"):
                c["files"].append(wo["output"])
        if c["mapping"] == "unresolved":
            c["status"] = "unresolved"
            failures.append({"cue": c["id"], "reason": "no waveform mapping (ref %s)"
                             % c["reference_index"]})
        elif not c["files"]:
            c["status"] = "blocked_no_decoder" if any(
                w["status"] == "blocked_no_decoder" for w in waves
                if w["container"] == c["container"] and w["wave"] in c["waveforms"]
            ) else "no_output"
        else:
            c["status"] = "exported"

    manifest = {
        "schema": SCHEMA,
        "source_root": os.path.relpath(root, os.path.dirname(os.path.dirname(root)))
        if os.path.isabs(root) else root,
        "decoders": dec,
        "license_note": "Odin Sphere Leifthrasir game assets; NOT redistributable; "
                        "kept in data/ (gitignored).",
        "containers": containers,
        "packs": {
            "bgm": {"required": True, "dir": "bgm", "load_order": 1},
            "sfx": {"required": True, "dir": "sfx", "load_order": 2},
            "voice": {"required": False, "dir": "voice", "load_order": 3,
                      "note": "optional voice pack; missing dir falls back to no voice"},
        },
        "waveforms": waves,
        "cues": cues,
        "failures": failures,
        "summary": {
            "waves": len(waves),
            "cues": len(cues),
        },
    }
    counts = {}
    for w in waves:
        counts[w.get("status")] = counts.get(w.get("status"), 0) + 1
    manifest["summary"]["wave_status"] = counts
    manifest["summary"]["exported_files"] = len(outputs)
    manifest["summary"]["failures"] = len(failures)
    path = os.path.join(out, "audio_manifest.json")
    if not dry_run:
        with open(path, "w") as f:
            json.dump(manifest, f, ensure_ascii=False, indent=1)
    return manifest, path


def _decode_at9(payload, dst, dec):
    """ffmpeg/vgmstream 外部解码；调用失败抛错并由调用方逐条记录。"""
    tmp = dst + ".at9.wav"
    with open(tmp, "wb") as f:
        f.write(payload)
    try:
        if dec.get("ffmpeg_atrac9"):
            r = subprocess.run([dec["ffmpeg"], "-y", "-loglevel", "error",
                                "-i", tmp, "-c:a", "libopus", "-b:a", "64k", dst],
                               capture_output=True, text=True)
        else:
            r = subprocess.run([dec["vgmstream"], "-o", dst, tmp],
                               capture_output=True, text=True)
        if r.returncode:
            raise RuntimeError((r.stderr or r.stdout).strip()[:300])
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)


def selftest(root):
    dec, containers, waves, cues = load(root)
    assert len(containers) == 10, len(containers)
    by = {c["file"]: c for c in containers}
    assert by["event.acb"]["cues"] == 214
    assert by["npc_or.acb"]["cues"] == 259
    assert by["bgm.acb"]["waveforms"] == 90
    assert by["event.acb"]["waveforms"] == 214
    assert by["npc_or.acb"]["waveforms"] == 259
    assert by["all_or.acb"]["waveforms"] == 743
    assert by["all_re.acb"]["waveforms"] == 1071
    assert len(waves) == 743 + 1071 + 214 + 259 + 327 + 90, len(waves)
    assert len(cues) == 847 + 1187 + 214 + 259 + 310 + 96, len(cues)
    vag = [w for w in waves if w["status"] == "exportable_vag"]
    assert len(vag) == 1179, len(vag)
    at9 = [w for w in waves if w.get("codec") and "ATRAC9" in w["codec"]]
    assert len(at9) == 1525, len(at9)
    # VAG 解码帧数 = 28 * 块数；抽一条与 manifest 对账
    w = next(x for x in vag if x["samples"])
    assert len(A.vag_to_pcm(w["payload"])) == w["samples"] * 2
    # 映射自检：event 214/214 direct，all_or 额外 cue 有序列映射
    ev = [c for c in cues if c["container"] == "event.acb"]
    assert all(c["mapping"] == "reference" for c in ev)
    ao = [c for c in cues if c["container"] == "all_or.acb"
          and c["reference_index"] >= 743]
    assert sum(1 for c in ao if c["mapping"] == "sequence") >= 103
    print("selftest: ok — containers=%d waves=%d cues=%d vag=%d at9=%d"
          % (len(containers), len(waves), len(cues), len(vag), len(at9)))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default="data/work/audio/raw")
    ap.add_argument("--out", default="data/web/audio")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--limit", type=int, default=0, help="只导出前 N 个 waveform")
    ap.add_argument("--selftest", action="store_true")
    args = ap.parse_args()
    if args.selftest:
        selftest(args.root)
        return
    manifest, path = export(args.root, args.out, args.limit, args.dry_run)
    s = manifest["summary"]
    print("containers: %d, waves: %d, cues: %d"
          % (len(manifest["containers"]), s["waves"], s["cues"]))
    print("wave status:", s["wave_status"])
    print("exported files: %d, failures: %d" % (s["exported_files"], s["failures"]))
    print("decoders:", manifest["decoders"])
    print("manifest:", "(dry-run)" if args.dry_run else path)


if __name__ == "__main__":
    main()
