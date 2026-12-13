#!/usr/bin/env python3
"""Extract OSB motion groups, floors and missing rotations for baked kind9 scenes.

Run after stage_library.py. --verify compares the local export to the OSB and
scene.json data, including the original kind9 ordinal retained in layer.name.
"""
import argparse
import hashlib
from collections import Counter, defaultdict
from functools import lru_cache
import json
import math
from pathlib import Path
import struct
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from osb_probe import parse_table
from scene_extract import animation_of, apply_trans, scene_catalog
from stage_placement_check import find_mbs, kind9_records, payload_nodes

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "data/web/scenes"
OUT = WEB / "stage_motion.json"
EXTRA = WEB / "extra_motion.json"


@lru_cache(maxsize=None)
def rotated_tracks(ref):
    """Keep only the omitted tracks in memory. Resolve rigs just as the baker does."""
    path = find_mbs(ref, str(ROOT / "data/dump/cpk"))
    if not path:
        raise ValueError("missing rig %s" % ref)
    sect, objects, _, _ = scene_catalog(path)
    tracks = {}
    for obj in objects:
        if not obj["animated"]:
            continue
        track = obj["track"]
        times = sect["time"][track["time_id"]:track["time_id"] + track["time_no"]]
        if any(abs(v) > 1e-6 for t in times
               for v in sect["trans"][t["trans_id"]]["rotate"][:2]):
            anim = animation_of(sect, obj)
            if anim:
                tracks[obj["obj"]["i"]] = anim
    return tracks


def rotation_patch(doc, data, table, stats):
    """Reuse existing texture indices only when provable from the static quads."""
    layers = {int(layer["name"].rsplit("_", 1)[-1]): layer for layer in doc["layers"]}
    patch = {}
    for n, rec in enumerate(kind9_records(data, table)):
        layer = layers.get(n)
        if not layer or "anim" in layer:
            continue
        ref = table["entries"][rec["mbs_ref"]]["text"]
        anim = rotated_tracks(ref).get(rec["obj"])
        if not anim:
            continue
        sx, sy = rec["scale"]
        x, y = rec["pos"]
        x -= doc["stage"]["rect"][0]
        y -= doc["stage"]["floor_y"] or 0
        ki, ti, _ = anim["times"][0]
        first = anim["keys"][ki]
        if len(first) != len(layer["quads"]):
            raise ValueError("cannot map textures in %s" % layer["name"])
        mx, my, rz, ax, ay, *angles = anim["trans"][ti]
        rx, ry = angles or (0, 0)
        tr = {"move": [mx, my], "rotate": [rx, ry, rz], "scale": [ax, ay]}
        textures = {}
        for row, baked in zip(first, layer["quads"]):
            if (textures.setdefault(row[2], baked["tex"]) != baked["tex"]
                    or row[1] != baked["uv"] or row[3] != baked["blend"]):
                raise ValueError("inconsistent texture map %s" % layer["name"])
            for (a, b), (bx, by) in zip(apply_trans(row[0], tr), baked["dst"]):
                if abs(a * sx + x - bx) > .001 or abs(b * sy + y - by) > .001:
                    raise ValueError("different first pose in %s" % layer["name"])
                stats["corners"] += 1
        keys = [[[dst, uv, textures[tex], blend, color]
                 for dst, uv, tex, blend, color in rows] for rows in anim["keys"]]
        patch[layer["name"]] = {**anim, "keys": keys, "place": {
            "sx": sx, "sy": sy, "x": x, "y": y}}
        stats["extra_layers"] += 1
    return patch


def extract(path, doc, stats, by_mode, floor_stats):
    data = path.read_bytes()
    table = parse_table(data, str(path))
    nodes = payload_nodes(data, table)
    stage = doc["stage"]
    left = stage["rect"][0]
    floor = stage["floor_y"] or 0
    groups, wrap, floors, floor_types = [], [], [], []
    mode = active = actor_at = main_start = None
    tints, mirrors = {}, {}
    count = 0
    for node in nodes:
        body = node["body"]
        kind = node["kind"]
        if kind == 5:
            if mode is not None:
                raise ValueError("%s: duplicate kind5" % path)
            mode = body[42]
            rect = struct.unpack_from("<4f", body, 0x1a)
            if any(abs(a - b) > 0.001 for a, b in zip(rect, stage["rect"])):
                raise ValueError("%s: different OSB and scene coordinates" % path)
            by_mode[mode]["scenes"] += 1
        elif kind == 6:
            px, py, period, main = struct.unpack_from("<3fB", body, 0x1a)
            # The node's 8 trailing bytes contain data (as with the ORB nodes).
            loop = node["tail"][1]
            if (loop not in (0, 1) or main not in (0, 1)
                    or not all(math.isfinite(v) for v in (px, py, period))
                    or (loop and period <= 0)):
                raise ValueError("%s: invalid kind6 coefficients" % path)
            # Draw the playable ground before placing the actors. Some main
            # bands are empty, which still cuts the layer list at that ordinal.
            if main_start is not None and actor_at is None:
                actor_at=count
            if main:
                if main_start is not None or (px,py)!=(1,1):
                    raise ValueError("%s: ambiguous actor plane" % path)
                main_start = count
            active = [count, round(px, 6), round(py, 6), round(period, 3)]
            stats["kind6"] += 1
        elif kind == 9:
            if active is None or mode is None or len(body) < 0x46:
                raise ValueError("%s: invalid kind9 at %d" % (path, count))
            # Empty kind6 groups do not occupy an interval. Count every kind9
            # even if its rig or texture did not produce a baked layer.
            if active[0] == count:
                groups.append(active)
                wrap.append(loop)
                by_mode[mode]["groups"] += 1
                by_mode[mode]["wrap"] += loop
                by_mode[mode]["period1280"] += int(period == 1280)
            # OSB +42/+43 are two independent bytes. 58/59 in
            # Area51_a_10 place the same vignette on opposite edges.
            flip_x,flip_y=body[0x42:0x44]
            if flip_x or flip_y:
                if max(flip_x,flip_y)>1:
                    raise ValueError("%s: invalid reflection" % path)
                px,py=struct.unpack_from("<2f",body,0x22)
                mirrors[str(count)] = [flip_x,flip_y,px-left,py-floor]
                stats.update(flip_x=flip_x,flip_y=flip_y)
            multiply, fog = body[58:62], body[62:66]
            if multiply != bytes([255]*4) or fog[3]:
                tints[str(count)] = [multiply.hex(),fog.hex()]
            count += 1
        elif kind == 8:
            x1, y1, x2, y2 = struct.unpack_from("<4f", body, 0x1a)
            floors.append([round(x1 - left, 3), round(y1 - floor, 3),
                           round(x2 - left, 3), round(y2 - floor, 3)])
            floor_types.append(body[42])
            tally = floor_stats[body[42] & 3]
            tally["segments"] += 1
            tally["reversed"] += int(x2 < x1)
            tally["vertical"] += int(abs(x2 - x1) < 1)
            tally["shallow"] += int(abs(y2 - y1) < abs(x2 - x1))
            tally["old_platform"] += int(abs(y2 - y1) <= 2 and abs(x2 - x1) >= 20)

    if count != doc["instances"]["kind9"] or not groups:
        raise ValueError("%s: instance count differs from scene.json" % path)
    previous = -1
    for layer in doc["layers"]:
        index = int(layer["name"].rsplit("_", 1)[-1])
        if not previous < index < count:
            raise ValueError("%s: invalid source index %d" % (path, index))
        previous = index
    stats.update(scenes=1, kind9=count, layers=len(doc["layers"]), groups=len(groups),
                 wraps=sum(wrap), floors=len(floors), platforms=len(doc["platforms"]))
    if main_start is None:
        raise ValueError("%s: missing main group" % path)
    if actor_at is None:
        actor_at=count
    stats.update(actor_planes=1, foreground=count-actor_at, instance_tints=len(tints))
    motion = {"mode": mode, "groups": groups, "wrap": wrap, "actorAt": actor_at, "mainStart":main_start, "tints": tints, "mirrors":mirrors,
              "floors": floors, "floorTypes": floor_types}
    return motion, rotation_patch(doc, data, table, stats)


def build():
    manifest = json.loads((WEB / "stage_manifest.json").read_text(encoding="utf-8"))
    files = {}
    for path in (ROOT / "data/dump/cpk/Odin2_RE/Stage").rglob("*.osb"):
        key = path.name.lower()
        if key in files:
            raise ValueError("ambiguous source %s" % path.name)
        files[key] = path
    scenes, extras, digests = {}, {}, {}
    stats, by_mode, floors = Counter(), defaultdict(Counter), defaultdict(Counter)
    for scene in manifest["scenes"]:
        if scene.get("origin") != "kind9-stage":
            continue
        key = scene["id"].lower()
        doc = json.loads((WEB / scene["dir"] / "scene.json").read_bytes())
        if key in scenes or key != doc["id"].lower():
            raise ValueError("duplicate or mismatched id %s" % key)
        path = files[doc["source"].lower()]
        scenes[key], patch = extract(path, doc, stats, by_mode, floors)
        texture_keys = []
        for tex in doc["textures"]:
            if not tex:
                texture_keys.append(None)
                continue
            path = WEB / scene["dir"] / tex["file"]
            info = path.stat()
            identity = (info.st_dev, info.st_ino) if info.st_ino else path
            if identity not in digests:
                digests[identity] = hashlib.sha256(path.read_bytes()).hexdigest()
            texture_keys.append(digests[identity])
            stats["texture_slots"] += 1
        scenes[key]["textureKeys"] = texture_keys
        if patch:
            extras[key] = patch
    stats["texture_hashes"] = len(set(digests.values()))
    if not scenes or len(scenes) != manifest["counts"]["kind9_scenes"]:
        raise ValueError("incomplete stage library")
    print("coverage", dict(stats), "extra scenes", len(extras))
    for mode, counts in sorted(by_mode.items()):
        print("mode", mode, dict(counts))
    for kind, counts in sorted(floors.items()):
        print("floor", kind, dict(counts))
    return {OUT: {"schema": "odin-sphere-port/stage-motion@1", "scenes": scenes},
            EXTRA: {"schema": "odin-sphere-port/extra-motion@1", "scenes": extras}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify", action="store_true", help="compare existing motion index to source")
    args = parser.parse_args()
    for output, index in build().items():
        if args.verify:
            if json.loads(output.read_bytes()) != index:
                raise ValueError("stale %s, run stage_motion.py" % output)
        else:
            output.write_text(json.dumps(index, separators=(",", ":"), allow_nan=False), encoding="utf-8")
        print("verified" if args.verify else "wrote", output.relative_to(ROOT), output.stat().st_size, "bytes")


if __name__ == "__main__":
    main()
