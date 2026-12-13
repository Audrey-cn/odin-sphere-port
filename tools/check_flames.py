#!/usr/bin/env python3
"""Trace opaque-black flame tiles from local FTEX, OSB and FMBS to web tracks."""
import argparse
from collections import Counter
from functools import lru_cache
from hashlib import sha256
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from frame_compare import read_png
from ftex_decode import decode_texture
from mbs_dump import parse_mbs
from osb_probe import parse_table
from scene_extract import layer_rows
from stage_placement_check import kind9_records
from stage_tracks import program, tint

ROOT = Path(__file__).resolve().parents[1]
ATLAS = "1626733398374eb957079623934ee9ddecb526d7a5059a6eaac2cf49deea2c19"
SLOT = "SD_Area58_a_arranged012.gxt"


def check(ok, *why):
    if not ok:
        raise ValueError(why)


def read(path):
    return json.loads(path.read_bytes())


def box(uv):
    u, v = zip(*uv)
    return tuple(round(n) for n in (min(u), min(v), max(u), max(v)))


def luminous(image, rect):
    """Cross-check only. The runtime does not need a per-pixel classifier."""
    width, height, data = image
    x, y, right, bottom = rect
    if right <= x or bottom <= y:
        return False
    check(0 <= x < right <= width and 0 <= y < bottom <= height, "UV", rect)

    def pixel(i, j):
        start = (j*width+i)*4
        return data[start:start+4]

    if any(pixel(i, j) != b"\0\0\0\xff"
           for i in (x, right-1) for j in (y, bottom-1)):
        return False
    peak = 0
    for j in range(y, bottom):
        for i in range(x, right):
            r, g, b, a = pixel(i, j)
            value = max(r, g, b)
            if a != 255 or value > 16 and (i in (x, right-1) or j in (y, bottom-1)):
                return False
            peak = max(peak, value)
    return peak > 200


def source(root):
    folder = root / "Area"
    path = folder / "RESD_Area58_a.mbs"
    sec = parse_mbs(path.read_bytes(), str(path))["sect"]
    tex = decode_texture((folder / "SD_Area58_a.ftx").read_bytes())[1]
    check(tex["entry"]["name"] == SLOT and tex["format"] == "dxt5", "FTEX slot")
    image = tex["w"], tex["h"], tex["img"]
    rects = set()
    layers = [layer for layer in sec["layer"] if layer["tex"] == 1]
    check(len(layers) == 17, "FMBS slot", len(layers))
    for layer in layers:
        check((layer["blend"], layer["flags"]) == (6, 1), "mixed atlas", layer)
        uv = sec["quad"][layer["s2_id"]]["uv"]
        rects.add(box(uv))
    check(len(rects) == 16 and all(luminous(image, r) for r in rects), "unexpected flame tiles")
    uses = {}
    for obj in sec["obj"]:
        group = []
        for offset in range(obj["track_no"]):
            track = sec["track"][obj["track_id"] + offset]
            order, _ = program(sec, track)
            timeline = []
            for _, row in order:
                quads = layer_rows(sec, sec["key"][row["key_id"]])
                pose = []
                for _, layer, q in quads:
                    if layer["tex"] != 1:
                        continue
                    color = tint(q["color"], sec["trans"][row["trans_id"]]["fog"])
                    # The ground flames wait on transparent poses before and after the spark.
                    if any(c[-2:] != "00" for c in (color if isinstance(color, list) else [color])):
                        pose.append((q["uv"], color))
                timeline.append((row["frames"], pose))
            if any(pose for _, pose in timeline):
                check(offset > 0, "unexpected primary", obj["name"])
                group.append((offset, timeline))
        if group:
            uses[obj["i"]] = obj["name"], group
    check(len(uses) == 7 and uses[2][0] == "tourou_c", "objects", list(uses))
    first = sec["time"][sec["track"][21]["time_id"]]
    check((first["i"], first["key_id"], first["trans_id"]) == (251, 38, 18), "tourou_c")
    [(i, layer, quad)] = layer_rows(sec, sec["key"][38])
    check((i, layer["s2_id"], box(quad["uv"])) == (165, 132, (1, 75, 73, 203)),
          "tourou_c flame")
    return image, rects, uses


def check_rooms(root, folder, motion, shards, image, rects, uses):
    stats = Counter()
    matched = {name for name, row in motion.items() if ATLAS in row["textureKeys"]}
    files = {p.stem.lower(): p for p in (root / "Stage").rglob("*.osb")}
    for name in sorted(matched):
        path = files[name]
        raw = path.read_bytes()
        table = parse_table(raw, str(path))
        records = kind9_records(raw, table)
        textures = motion[name]["textureKeys"]
        check(textures.count(ATLAS) == 1, name, "slot")
        slot = textures.index(ATLAS)
        base = folder / ("k9_" + name)
        scene = read(base / "scene.json")
        png = base / scene["textures"][slot]["file"]
        check(sha256(png.read_bytes()).hexdigest() == ATLAS, name, "PNG digest")
        check(read_png(png) == image, name, "FTEX to PNG")
        layers = read(folder / shards[name])["layers"]
        parents = {int(l["name"].rsplit("_", 1)[1]): l["name"] for l in scene["layers"]}
        for index, rec in enumerate(records):
            ref = table["entries"][rec["mbs_ref"]]["text"]
            if ref.lower() != "area/re_area58_a.mbs" or rec["obj"] not in uses:
                continue
            label, tracks = uses[rec["obj"]]
            parent = parents[index]
            check(parent.endswith("_" + label + "_" + str(index)), name, parent)
            children = {l["name"]: l for l in layers[parent]}
            for n, expected in tracks:
                key = f"{parent.rsplit('_', 1)[0]}_track{n}_{index}"
                anim = children[key]["anim"]
                seen = set()
                for rows in anim["keys"]:
                    for _, uv, tex, blend, _, flags in rows:
                        check((tex, blend, flags) == (slot, 6, 1), key, "layer")
                        seen.add(box(uv))
                        stats["keyQuads"] += 1
                actual = [(frames, [(q[1], q[4]) for q in anim["keys"][ki]])
                          for ki, _, frames in anim["times"]]
                check(actual == expected and seen <= rects, name, key, "FMBS time or UV")
                if label.startswith("tourou"):
                    check(len(seen) == 13, name, key)
                    stats["lanternTracks"] += 1
                else:
                    check(label == "yuka_honou" and len(seen) == 3, name, key)
                    stats["floorTracks"] += 1
        if name == "area58_a_18":
            check(records[118]["obj"] == 2 and slot == 3, "MER 126 reference")
        stats["rooms"] += 1
    check(stats == dict(rooms=18, lanternTracks=451, floorTracks=392, keyQuads=7431),
          "atlas coverage", stats)
    return dict(stats)


def scan(folder, motion, shards, rects):
    # Classify each (atlas, UV bounds) once. No need to decode all 466 rooms'
    # atlases eagerly, or to keep hundreds of MB in memory.
    extra = read(folder / "extra_motion.json")["scenes"]
    unique = {}
    count = 0

    @lru_cache(maxsize=8)
    def texture(path):
        return read_png(path)

    for name, file in shards.items():
        base = folder / ("k9_" + name)
        scene = read(base / "scene.json")
        tracks = read(folder / file)["layers"]
        for parent in scene["layers"]:
            for layer in [parent, *tracks.get(parent["name"], [])]:
                anim = layer.get("anim") or extra.get(name, {}).get(layer["name"])
                if anim:
                    rows = ((r[1], r[2], r[3]) for pose in anim["keys"] for r in pose)
                else:
                    rows = ((q["uv"], q["tex"], q["blend"]) for q in layer["quads"])
                for uv, slot, blend in rows:
                    if blend != 6:
                        continue
                    count += 1
                    pair = motion[name]["textureKeys"][slot], box(uv)
                    if pair not in unique:
                        path = base / scene["textures"][slot]["file"]
                        unique[pair] = luminous(texture(path), pair[1])
    matches = {pair for pair, match in unique.items() if match}
    check((len(shards), count, len(unique)) == (466, 234289, 990), "incomplete scan",
          len(shards), count, len(unique))
    check(matches == {(ATLAS, r) for r in rects}, "other candidates", matches)
    return dict(scenes=len(shards), blend6=count, uniqueUV=len(unique), matches=len(matches))


def verify(data_root, web_root, scan_all=False):
    root = Path(data_root) / "cpk/Odin2_RE"
    folder = Path(web_root) / "scenes"
    motion = read(folder / "stage_motion.json")["scenes"]
    shards = read(folder / "stage_tracks.json")["scenes"]
    image, rects, uses = source(root)
    result = check_rooms(root, folder, motion, shards, image, rects, uses)
    result.update(png=ATLAS, rgba=sha256(image[2]).hexdigest(), uv=sorted(rects))
    if scan_all:
        result["scan"] = scan(folder, motion, shards, rects)
    return result


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--data-root", type=Path, default=ROOT / "data/dump")
    cli.add_argument("--web-root", type=Path, default=ROOT / "data/web")
    cli.add_argument("--scan-all", action="store_true", help="scan all stage blend 6 UVs")
    args = cli.parse_args()
    print(json.dumps(verify(args.data_root, args.web_root, args.scan_all)))
