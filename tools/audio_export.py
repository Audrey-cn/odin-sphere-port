#!/usr/bin/env python3
"""Export Vita ACB audio into a private, optional browser audio pack.

The cue graph and all metadata checks are pure Python. Decoding requires
vgmstream-cli (HE-VAG + ATRAC9), with FFmpeg/libmp3lame for streaming packs.
See docs/36-音频接入.md. No game data is included.
"""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tempfile
import wave

sys.path.insert(0, str(Path(__file__).resolve().parent))
import audio_probe as A  # noqa: E402
from bake_attic_audio import ATTIC_CUES

ACB_NAMES = ("all_re", "npc_re", "bgm", "event", "all_or", "npc_or")
CHARACTERS = {"gwen": "GWENDLYN", "cornelius": "POOKA01", "mercedes": "MERCEDES",
              "oswald": "OSWALD", "velvet": "VELBET"}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as src:
        for block in iter(lambda: src.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def parse_awb(data):
    """AFS2. Align starts to the declared boundary. Never scan payloads for magic."""
    magic, ver, width, id_width, _, count, align, _ = struct.unpack_from("<4s4BIHH", data)
    if (magic, ver, width, id_width) != (b"AFS2", 1, 4, 2) or not align:
        raise ValueError("unsupported AFS2 header")
    ids = struct.unpack_from("<%dH" % count, data, 16)
    offsets = struct.unpack_from("<%dI" % (count + 1), data, 16 + 2 * count)
    if len(set(ids)) != count or offsets[0] != 20 + 6 * count or offsets[-1] != len(data):
        raise ValueError("invalid AFS2 IDs or size")
    subs = []
    for awb_id, raw, end in zip(ids, offsets, offsets[1:]):
        off = (raw + align - 1) // align * align
        if off >= end or data[off:off + 4] not in (b"RIFF", b"VAGp"):
            raise ValueError("bad AFS2 extent at %d" % off)
        payload = data[off:end]
        subs.append({"awb_id": awb_id, "offset": off, "payload": payload})
    return subs


def metadata(root, stem):
    raw = (root / (stem + ".acb")).read_bytes()
    tr, tabs = A.acb_tables(raw)
    emb = A.embedded_awb(raw, tr)
    source = emb or (root / (stem + ".awb")).read_bytes()
    subs = {s["awb_id"]: s for s in parse_awb(source)}
    waves = []
    for i, row in enumerate(tabs["WaveformTable"].rows()):
        k = A.v(row, "StreamAwbId" if A.v(row, "Streaming") else "MemoryAwbId")
        payload = subs[k]["payload"]
        if payload[:4] == b"RIFF":
            ri = A.wav_info(payload)
            if ri["codec"] != "ATRAC9" or ri["end"] != len(payload):
                raise ValueError("unexpected RIFF")
            codec, samples = ri["codec"], ri["fact"]
            channels, rate = ri["fmt"]["channels"], ri["fmt"]["rate"]
        else:
            vi = A.vag_info(payload)
            if vi["vag_bad_headers"] or vi["vag_end"] != len(payload):
                raise ValueError("unexpected HE-VAG header")
            codec, samples, channels, rate = vi["codec"], vi["samples"], vi["channels"], vi["rate"]
        waves.append(dict(container=stem, wave=i, awb_id=k, codec=codec, samples=samples,
                          channels=channels, rate=rate, src_bytes=len(payload),
                          src_offset=subs[k]["offset"], src_sha256=digest(payload)))
    return waves, list(A.cue_rows(stem, tabs)), subs


def read_pack(root):
    waves, cues = [], []
    for stem in ACB_NAMES:
        w, c, subs = metadata(root, stem)
        waves.extend(w)
        cues.extend(c)
        del subs
    return waves, cues


def selftest(waves, cues):
    lookup = {c["id"]: c for c in cues}
    assert len(waves) == 2704 and len(cues) == len(lookup) == 2913
    assert Counter(w["codec"] for w in waves) == {"HE-VAG": 1179, "ATRAC9": 1525}
    assert sum(not c["notes"] for c in cues) == 11
    used = {(c["container"], n["wave"]) for c in cues for n in c["notes"]}
    assert len(used) == len(waves)
    assert lookup["bgm/BGM01"]["waveforms"] == []
    assert lookup["bgm/BGM02"]["waveforms"] == [0]
    assert lookup["npc_re/A1_3_5"]["waveforms"] == [15]
    assert lookup["npc_re/A1_1_2"]["waveforms"] == [1, 2]
    assert lookup["npc_re/A1_1_2"]["notes"][1]["ms"] == 9027
    assert len(lookup["all_re/GWENDLYN_DMG"]["notes"]) == 3
    # Sequence indices 316..319 are not WaveformTable indices.
    for i, suffix in enumerate(("bell", "desk", "chair", "nabe")):
        cue = lookup["all_re/RE_Cook3_" + suffix]
        assert (cue["cue_id"], cue["reference_index"], cue["waveforms"]) == (
            103000 + i, 316 + i, [436 + i])
    bite = lookup["all_re/ON_MEMORY_0113"]
    assert (bite["cue_id"], bite["waveforms"]) == (100113, [236])
    by_id = {(w["container"], w["wave"]): w for w in waves}
    for c in cues:
        if c["container"] in ("npc_or", "npc_re", "event") and c["notes"]:
            def end_ms(n):
                w = by_id[c["container"], n["wave"]]
                return n["ms"] + w["samples"] * 1000 / w["rate"]
            end = max(map(end_ms, c["notes"]))
            assert abs(end - c["length_ms"]) < 2, (c["id"], end, c["length_ms"])
    print("selftest: 2704 waves, 2913 cues, 11 empty sequences")


def write_json(path, value):
    with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=path.parent, delete=False) as tmp:
        json.dump(value, tmp, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp.name, path)


def mp3(ffmpeg, inputs, dest):
    args = [ffmpeg, "-nostdin", "-v", "error", "-xerror", "-y"]
    for src, ms in inputs:
        args += ["-i", str(src)]
    if len(inputs) > 1 or inputs[0][1]:
        # All 17 multi-note npc_re cues use one track with absolute times
        # computed from 2001 waits. Do not concatenate away the silence.
        graph = "".join("[%d:a]adelay=%d:all=1[d%d];" % (i, ms, i)
                        for i, (_, ms) in enumerate(inputs))
        graph += "".join("[d%d]" % i for i in range(len(inputs)))
        graph += "amix=inputs=%d:normalize=0" % len(inputs)
        args += ["-filter_complex", graph]
    subprocess.run(args + ["-c:a", "libmp3lame", "-q:a", "5", str(dest)],
                   capture_output=True, check=True, timeout=180)


def convert(w, payload, out, args):
    stem = w["container"]
    suffix = ".wav" if stem.startswith("all_") else ".mp3"
    path = Path("decoded") / stem / ("%04d" % w["wave"] + suffix)
    dest = out / path
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        pcm = Path(tmp) / "decoded.wav"
        A.decode_wave(payload, pcm, args.vgmstream)
        with wave.open(str(pcm)) as data:
            actual = data.getnchannels(), data.getframerate(), data.getnframes()
            expected = w["channels"], w["rate"], w["samples"]
            if actual != expected or data.getsampwidth() != 2:
                raise ValueError("%s: %r != %r" % (path, actual, expected))
        result = pcm
        if suffix == ".mp3":
            result = Path(tmp) / "encoded.mp3"
            mp3(args.ffmpeg, [(pcm, 0)], result)
        os.replace(result, dest)
    w.update(output=path.as_posix(), output_sha256=sha256_file(dest),
             output_bytes=dest.stat().st_size)


def cue_file(c, by_id, out, args, subs):
    if not c["notes"]:
        return
    inputs = [(by_id[c["container"], n["wave"]]["output"], n["ms"]) for n in c["notes"]]
    # In the embedded banks, tracks can be alternatives, layers or timed notes.
    # Expose the first sample only for explicitly named action cues.
    if c["container"].startswith("all_") or (len(inputs) == 1 and not inputs[0][1]):
        c["file"] = inputs[0][0]
        return
    if len({n["track"] for n in c["notes"]}) != 1 or c["sequence_type"] != 0:
        raise ValueError("unsupported streamed cue " + c["id"])
    path = Path("decoded") / c["container"] / ("cue-%04d.mp3" % c["reference_index"])
    with tempfile.TemporaryDirectory(dir=out / path.parent) as tmp:
        mixed = Path(tmp) / "cue.mp3"
        # Re-decode the few composite cues to avoid a second lossy encode.
        sources = []
        for i, note in enumerate(c["notes"]):
            pcm = Path(tmp) / ("%d.wav" % i)
            wave_id = by_id[c["container"], note["wave"]]["awb_id"]
            A.decode_wave(subs[wave_id]["payload"], pcm, args.vgmstream)
            sources.append((pcm, note["ms"]))
        mp3(args.ffmpeg, sources, mixed)
        os.replace(mixed, out / path)
    c.update(file=path.as_posix(), mix_sha256=sha256_file(out / path))


def action_bank(cues):
    """Resolve all_re by cue names, retaining each track's original note times.

    All named, nonempty all_re cues can be addressed by OTM playback.
    Only the common and current hero subsets are preloaded in the browser.
    """
    by_name = {c["name"]: c for c in cues if c["container"] == "all_re"}
    recipes = {}

    def use(name):
        if name in recipes:
            return name
        cue = by_name[name]
        if cue["sequence_type"] not in (0, 3, 4, 6) or not cue["notes"]:
            raise ValueError("unsupported action sequence " + name)
        # Type 0 uses all tracks, including simultaneous layers. For 3/4
        # alternate by track. In this bank the two type 6 branches are equal.
        variants = {}
        for n in cue["notes"]:
            key = n["track"] if cue["sequence_type"] else 0
            variants.setdefault(key, []).append([n["wave"], n["ms"]])
        recipes[name] = list(variants.values())
        if cue["sequence_type"] == 6:
            if not all(v == recipes[name][0] for v in variants.values()):
                raise ValueError("unequal sequence branches " + name)
            recipes[name] = recipes[name][:1]
        return name

    for name, cue in by_name.items():
        if cue["notes"]:
            use(name)

    common = {
        "select": ["ON_MEMORY_0804"], "confirm": ["ON_MEMORY_0805"],
        "cancel": ["ON_MEMORY_0806"], "clear": ["ON_MEMORY_0817"],
        "menu": ["ON_MEMORY_0800"], "door": ["RE_GIMM_metal_door_open"],
        **{key: [name] for key,name in ATTIC_CUES.items()},
        "cookBell": ["RE_Cook3_bell"], "cookDesk": ["RE_Cook3_desk"],
        "cookChair": ["RE_Cook3_chair"], "cookPot": ["RE_Cook3_nabe"],
        # ORSD HT_EAT_A2 uses s8 sound 66 for the bite. 0x81183c02
        # indexes 0x8187e328 + 32*id, initialized at 0x81184a34 with
        # cue 100113. Keep the separate, later s8 sound 67 out of this hit.
        "eat": ["ON_MEMORY_0113"], "eatRE": ["ON_MEMORY_0114"], "slurp": ["Susuru"],
        "door_Valentine": ["RE_GIMM_varentine_door1", "RE_GIMM_varentine_door2"],
        "door_Nebulapolis": ["RE_GIMM_nebyura_door1"], "door_Titania": ["RE_GIMM_taitania_door"],
        "open": ["RE_OBJ_box_open"], "break": ["RE_OBJ_break"],
        "step": ["S_DEFAULT_S100", "S_DEFAULT_S101"],
        "run": ["S_DEFAULT_S102", "S_DEFAULT_S103"],
        "dash": ["S_DEFAULT_S110"], "jump": ["S_DEFAULT_S115"],
        "land": ["S_DEFAULT_S120"], "guard": ["ON_MEMORY_0507"],
        "hit": ["ON_MEMORY_0504"], "kill": ["ON_MEMORY_0503"],
        "enemyAttack": ["ON_MEMORY_0550", "ON_MEMORY_0551"],
    }
    # (weapon cue, exertion cue, first grounded/airborne RE contact frame).
    # Verified against all 30 baked hitbox clips in tools/accept_audio.mjs.
    # Mercedes fires projectiles from a flags=3 marker, never a melee box.
    attacks = {
        "gwen": [(104, 167, 7, 7), (105, 169, 12, 12), (106, 171, 14, 13)],
        "cornelius": [(104, 215, 12, 9), (105, 217, 12, 9), (106, 221, 16, 9)],
        "mercedes": [(257, 268, 0, 0), (257, 270, 0, 0), (257, 268, 0, 0)],
        "oswald": [(104, 317, 9, 8), (105, 319, 7, 7), (106, 320, 9, 8)],
        "velvet": [(350, 374, 2, 4), (351, 369, 6, 8), (352, 373, 7, 8)],
    }
    actors = {}
    for actor, prefix in CHARACTERS.items():
        actors[actor] = {
            "attack": [[use("%s_%04d" % (prefix, se)),
                        use("%s_%04d" % (prefix, voice)), ground, air]
                       for se, voice, ground, air in attacks[actor]],
            "hurt": use(prefix + "_DMG"), "ko": use(prefix + "_DOWN"),
            "wake": use(prefix + "_WAKE"),
        }
    # Avoid giving unrelated characters a borrowed voice. Unresolved actions
    # use the shared weapon/impact sample without character speech.
    enemies = {
        "elfknight": ("ELFKNIGHT", None, 1500, 1502),
        "brigand": ("BRIGAND", 3001, 3008, 3000),
        "salamander": ("SALAMANDER", 3050, 3051, 3051),
        "elfhunter": ("ELFHUNTER", 1050, 1051, 1052),
        "axeknight": ("AXEKNIGHT", 1952, 1955, 1957),
        "berserker": ("BERSERKER", 1401, 1403, 1402),
        "grizzly": ("GRIZZLY", 953, 950, 950),
        "warrior": ("WARRIOR", 3256, 3250, 3252),
        "valkyie": ("VALKYIE", 1902, 1906, 1907),
        "geist": ("GEIST", 2156, 2158, 2157),
        "gargoyle": ("GARGOYLE", None, 2251, 2252),
        "ordyne": ("ORDYNE", 2513, 2511, 2512),
        "odet": ("ODET", 2559, 2553, 2556),
        "wraith": ("WRAITH", 2809, 2812, 2813),
        "onyx": ("ONYX", 2900, 2905, 2907),
        "bugbear": ("BUGBEAR", 1700, None, 1702),
    }
    foes = {}
    for enemy, (prefix, attack, hurt, down) in enemies.items():
        foes[enemy] = {k: use("%s_%04d" % (prefix, v))
                       for k, v in (("enemyAttack", attack), ("hit", hurt), ("kill", down))
                       if v is not None}
    for enemy, actor in (("oswald", "oswald"), ("mercedes", "mercedes"), ("velbet", "velvet")):
        a = actors[actor]
        foes[enemy] = {"enemyAttack": a["attack"][0][2], "hit": a["hurt"], "kill": a["ko"]}
    return {"common": {k: [use(n) for n in v] for k, v in common.items()},
            "actors": actors, "foes": foes, "cues": recipes}


def runtime_index(cues):
    files = {c["id"]: c["file"] for c in cues if "file" in c}
    index = {"schema": "os-audio-runtime@1", "sfx": {}, "voice": {}}
    for action, cue in (("open", "RE_OBJ_box_open"), ("break", "RE_OBJ_break")):
        if "all_re/" + cue in files:
            index["sfx"][action] = files["all_re/" + cue]
    for char, prefix in CHARACTERS.items():
        sounds = {}
        for action, suffix in (("hurt", "_DMG"), ("ko", "_DOWN")):
            key = "all_re/" + prefix + suffix
            if key in files:
                sounds[action] = files[key]
        if sounds:
            index["voice"][char] = sounds
    for key, stem in (("bgm", "bgm"), ("event", "event"), ("npc", "npc_re")):
        index[key] = {c["name"]: c["file"] for c in cues if c["container"] == stem and "file" in c}
    index["loops"] = {c["name"]: c["loop"] for c in cues if "loop" in c}
    index["actions"] = action_bank(cues)
    return index


def export(args):
    out = args.out / "samples" if args.limit else args.out
    if args.limit > 2704:
        raise SystemExit("sample limit exceeds source pack")
    if not args.vgmstream or not args.ffmpeg:
        raise SystemExit("Use --vgmstream PATH and --ffmpeg PATH. Metadata checks need neither.")
    waves, cues = [], []
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        for stem in ACB_NAMES:
            w, c, subs = metadata(args.root, stem)
            if args.limit:
                w = w[:args.limit - len(waves)]
            (out / "decoded" / stem).mkdir(exist_ok=True, parents=True)
            def run(item):
                convert(item, subs[item["awb_id"]]["payload"], out, args)
            list(pool.map(run, w))
            waves.extend(w)
            if args.limit and len(waves) >= args.limit:
                print("sample files written:", len(waves), "(no index changed)")
                return
            by_id = {(stem, x["wave"]): x for x in w}
            for cue in c:
                cue_file(cue, by_id, out, args, subs)
            del subs
            cues.extend(c)
            print(stem, "waves", len(w), "cues", len(c), flush=True)
    selftest(waves, cues)
    manifest = {"schema": "os-audio-manifest@2", "waveforms": waves, "cues": cues,
                "license_note": "Private local game audio only. Do not redistribute.",
                "decoders": {name: sha256_file(path) for name, path in
                             (("vgmstream", args.vgmstream), ("ffmpeg", args.ffmpeg))}}
    write_json(out / "decoded/audio_manifest.json", manifest)
    write_json(out / "runtime.json", runtime_index(cues))


def check_lengths(args, manifest):
    """Independently read PCM frames and decode every MP3 through FFmpeg."""
    if not args.ffmpeg:
        raise SystemExit("--check-lengths requires --ffmpeg PATH")
    durations = {w["output"]: w["samples"] / w["rate"] for w in manifest["waveforms"]}
    durations.update({c["file"]: c["length_ms"] / 1000
                      for c in manifest["cues"] if "mix_sha256" in c})

    def measure(entry):
        rel, expected = entry
        path = args.out / rel
        if path.suffix == ".wav":
            with wave.open(str(path)) as f:
                count = f.getnframes()
                if len(f.readframes(count)) != count * f.getnchannels() * f.getsampwidth():
                    raise ValueError("truncated PCM: " + rel)
                actual = count / f.getframerate()
        else:
            result = subprocess.run([args.ffmpeg, "-nostdin", "-v", "error", "-xerror",
                                     "-progress", "pipe:1", "-i", str(path), "-f", "null", "-"],
                                    check=True, capture_output=True, text=True, timeout=180)
            stamps = [line.split("=", 1)[1] for line in result.stdout.splitlines()
                      if line.startswith("out_time_us=")]
            actual = int(stamps[-1]) / 1_000_000
        delta = abs(actual - expected)
        if delta > 0.002:
            raise ValueError("%s: duration %.6f, expected %.6f" % (rel, actual, expected))
        return delta

    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        worst = max(pool.map(measure, durations.items()))
    print("duration check: %d files, maximum error %.3f ms" % (len(durations), worst * 1000))


def verify(args):
    manifest = json.loads((args.out / "decoded/audio_manifest.json").read_text())
    waves, cues = read_pack(args.root)
    selftest(waves, cues)
    def check_rows(expected, actual):
        if len(expected) != len(actual):
            raise ValueError("incorrect number of manifest rows")
        for a, b in zip(expected, actual):
            if any(v != b.get(k) for k, v in a.items()):
                raise ValueError("metadata mismatch %s" % a)
    check_rows(waves, manifest["waveforms"])
    check_rows(cues, manifest["cues"])
    hashes = {w["output"]: w["output_sha256"] for w in manifest["waveforms"]}
    hashes.update({c["file"]: c["mix_sha256"] for c in manifest["cues"] if "mix_sha256" in c})
    if len(hashes) != 2722:
        raise ValueError("expected 2704 waveforms and 18 timed mixes")
    for path, expected in hashes.items():
        if sha256_file(args.out / path) != expected:
            raise ValueError("output mismatch: " + path)
    for c in manifest["cues"]:
        notes = c["notes"]
        if not notes:
            if c.get("file") is not None:
                raise ValueError("empty cue points to audio " + c["id"])
            continue
        stem = c["container"]
        if stem.startswith("all_") or (len(notes) == 1 and not notes[0]["ms"]):
            expected = "decoded/%s/%04d.%s" % (stem, notes[0]["wave"],
                                              "wav" if stem.startswith("all_") else "mp3")
        else:
            expected = "decoded/%s/cue-%04d.mp3" % (stem, c["reference_index"])
        if c.get("file") != expected or expected not in hashes:
            raise ValueError("wrong waveform or missing cue " + c["id"])
    if args.check_lengths:
        check_lengths(args, manifest)
    runtime = runtime_index(manifest["cues"])
    if args.reindex:
        write_json(args.out / "runtime.json", runtime)
    elif json.loads((args.out / "runtime.json").read_text()) != runtime:
        raise ValueError("stale runtime index, run --reindex")
    print("action cues", len(runtime["actions"]["cues"]))
    print("verified", len(hashes), "files,", {k: len(v) for k, v in runtime.items() if isinstance(v, dict)})


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--root", type=Path, default=Path("data/dump/cpk/Odin2_BOOT/Sound"))
    ap.add_argument("--out", type=Path, default=Path("data/web/audio"))
    ap.add_argument("--workers", type=int, default=3)
    ap.add_argument("--limit", type=int, default=0, help="write N samples only, no manifest")
    local = Path("data/work/tools/vgmstream-cli")
    ap.add_argument("--vgmstream", default=os.environ.get("VGMSTREAM_CLI") or
                    shutil.which("vgmstream-cli") or (str(local) if local.is_file() else None))
    ap.add_argument("--ffmpeg", default=os.environ.get("FFMPEG") or shutil.which("ffmpeg"))
    ap.add_argument("--check-lengths", action="store_true", help="with --verify: read all audio")
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--selftest", action="store_true")
    mode.add_argument("--dry-run", action="store_true")
    mode.add_argument("--verify", action="store_true")
    mode.add_argument("--reindex", action="store_true",
                      help="verify the existing decoded pack and refresh only runtime.json")
    args = ap.parse_args()
    if args.check_lengths and not args.verify:
        ap.error("--check-lengths requires --verify")
    for key in ("vgmstream", "ffmpeg"):
        path = getattr(args, key)
        if path:
            setattr(args, key, shutil.which(path))
    if args.limit < 0 or args.workers < 1:
        ap.error("expected --workers >= 1, --limit >= 0")
    if args.selftest or args.dry_run:
        waves, cues = read_pack(args.root)
        selftest(waves, cues)
        print("waves", Counter(w["codec"] for w in waves))
        print("empty sequences", [c["id"] for c in cues if not c["notes"]])
    elif args.verify or args.reindex:
        verify(args)
    else:
        export(args)


if __name__ == "__main__":
    main()
