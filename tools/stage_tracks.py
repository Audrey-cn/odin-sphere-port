#!/usr/bin/env python3
"""Export omitted FMBS stage tracks without rebaking the primary scene or PNGs.

Run after stage_motion.py. --verify checks each shard against OSB, MBS, FTEX
and the existing primary placements. See docs/50-场景多轨.md.
"""
import argparse
from collections import Counter
from functools import lru_cache
import json
from pathlib import Path
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bake_heroes import transform
from mbs_dump import parse_mbs
from osb_probe import parse_table
from osb_stage_scene import ftx_of
from scene_extract import apply_trans, layer_rows, quad_area
from stage_placement_check import find_mbs, kind9_records, payload_stage
from verify_alignment import _scene_texmeta

ROOT = Path(__file__).resolve().parents[1]
DUMP = ROOT / "data/dump/cpk"
WEB = ROOT / "data/web/scenes"
INDEX = WEB / "stage_tracks.json"
SCHEMA = "odin-sphere-port/stage-tracks@1"


def check(condition, *why):
    if not condition:
        raise ValueError(why)


@lru_cache(maxsize=None)
def catalog(ref):
    path = find_mbs(ref, str(DUMP))
    check(path, "unresolved stage rig", ref)
    return parse_mbs(Path(path).read_bytes(), path)["sect"], _scene_texmeta(ftx_of(path))


def program(section, track):
    """Stop at the first real loop/stop. S8 may carry an unused end pose."""
    offset = track["time_id"]
    rows = section["time"][offset:offset + track["time_no"]]
    seen, order = {}, []
    index = track["time_start"]
    elapsed = 0
    while index < len(rows) and index not in seen:
        row = rows[index]
        seen[index] = (elapsed, len(order))
        if row["frames"]:
            order.append((index, row))
            elapsed += row["frames"]
        if row["flags"] & 4:
            index = track["time_start"] + row["loop_id"]
        elif row["flags"] & 0x808:
            index = len(rows)
        else:
            index += 1
    once, loop = seen.get(index, (-1, -1))
    check((elapsed, once) == (track["time_sum"], track["time_once"]),
          "schedule", elapsed, once, track)
    return order, loop


def timeline(order, loop, times):
    result = dict(times=times, loop=loop,
                  interp=[[r["in_trans"], r["in_key"]] for _, r in order])
    if loop == -1 and order[-1][1]["flags"] & 8:
        result["hideEnd"] = True
    return result


def primary(section, track, parent, baked):
    """Preserve the original key and transform numbering, even for static poses."""
    patch, flags, fog = {}, {}, {}
    old = baked["times"] if baked else [(0, 0, None)]
    if baked:
        order, loop = program(section, track)
        check(len(old) == track["time_no"], "primary track length", track)
        times = [old[i] for i, _ in order]
        if times and (times != old or loop != 0):
            patch.update(timeline(order, loop, times))
    seen = set()
    for i, (ki, ti, frames) in enumerate(old):
        row = section["time"][track["time_id"] + i]
        check(not baked or frames == max(1, row["frames"]), "primary duration", track)
        color = section["trans"][row["trans_id"]]["fog"]
        if color != "#ffffffff":
            fog[str(ti)] = color
        if ki in seen:
            continue
        seen.add(ki)
        key = section["key"][row["key_id"]]
        values = [layer["flags"] for _, layer, _ in layer_rows(section, key)]
        check(len(values) == len(baked["keys"][ki] if baked else parent["quads"]),
              "primary flags", parent["name"], ki)
        if any(v & 6 for v in values):
            flags[str(ki)] = values
    if flags:
        patch["flags"] = flags
    if fog:
        patch["fog"] = fog
    return patch


def tint(color, fog):
    if fog == "#ffffffff":
        return color
    if isinstance(color, list):
        return [tint(c, fog) for c in color]
    return "#" + bytes((c*f + 127)//255 for c, f in
                       zip(bytes.fromhex(color[1:]), bytes.fromhex(fog[1:]))).hex()


def rows_of(section, row, transform_row, textures, sizes, stats):
    rows = []
    for _, layer, q in layer_rows(section, section["key"][row["key_id"]]):
        if layer["flags"] & 2:
            stats["hidden"] += 1
            continue
        if not quad_area(q["dst"]) or (not layer["flags"] & 4 and not quad_area(q["uv"])):
            stats["zeroArea"] += 1
            continue
        color = tint(q["color"], transform_row["fog"])
        colors = color if isinstance(color, list) else [color]
        if all(c.endswith("00") for c in colors):
            stats["transparent"] += 1
            continue
        tex = layer["tex"]
        check(tex in textures, "unmapped texture", row, layer)
        w, h = sizes[tex]
        check(all(0 <= x <= w and 0 <= y <= h for x, y in q["uv"]), "UV", q, w, h)
        rows.append([q["dst"], q["uv"], textures[tex], layer["blend"], color, layer["flags"]])
    return rows


def added_layer(section, track, textures, sizes, parent, place, number, stats):
    order, loop = program(section, track)
    keys, trans, times = [], [], []
    key_ids, trans_ids = {}, {}
    quads = []
    for _, row in order:
        tr = transform(section, row)
        key = (row["key_id"], tr["fog"])
        if key not in key_ids:
            key_ids[key] = len(keys)
            keys.append(rows_of(section, row, tr, textures, sizes, stats))
        tr_id = (row["trans_id"], row["flags"] & 1)
        if tr_id not in trans_ids:
            trans_ids[tr_id] = len(trans)
            rx, ry, rz = tr["rotate"]
            values = tr["move"][:2] + [rz] + tr["scale"]
            if rx or ry:
                values += [rx, ry]
            trans.append(values)
        ki, ti = key_ids[key], trans_ids[tr_id]
        times.append([ki, ti, row["frames"]])
        # An intentionally empty opening key still occupies its authored time.
        # Use the first visible pose only for bounds/wrap and the still preview.
        if not quads and tr["scale"][0] and tr["scale"][1]:
            for dst, uv, tex, blend, color, flags in keys[ki]:
                points = [[x*place["sx"] + place["x"], y*place["sy"] + place["y"]]
                          for x, y in apply_trans(dst, tr)]
                if quad_area(points) > 0:
                    quads.append(dict(dst=points, uv=uv, tex=tex, blend=blend, color=color, flags=flags))
    if not quads:
        stats["noVisiblePose"] += 1
        return None
    stem, index = parent["name"].rsplit("_", 1)
    result = dict(name=f"{stem}_track{number}_{index}", parallax=parent["parallax"], quads=quads)
    if len(times) > 1 or order[-1][1]["flags"] & 8:
        result["anim"] = dict(keys=keys, trans=trans, place=place, **timeline(order, loop, times))
        stats["animated"] += 1
    stats["tracks"] += 1
    stats["quads"] += sum(map(len, keys))
    return result


def extract(path, doc, extra, stats):
    raw = path.read_bytes()
    table = parse_table(raw, str(path))
    records = kind9_records(raw, table)
    left = payload_stage(raw, table)[0][0]
    floor = doc["stage"]["floor_y"] or 0
    mappings, layers, primary_time = {}, {}, {}
    slots = 0
    for parent in doc["layers"]:
        name = parent["name"]
        n = int(name.rsplit("_", 1)[1])
        rec = records[n]
        ref = table["entries"][rec["mbs_ref"]]["text"]
        section, sizes = catalog(ref)
        if ref not in mappings:
            mapping = mappings[ref] = {}
            for i, size in enumerate(sizes):
                if size is None:
                    continue
                tex = doc["textures"][slots]
                check(size == (tex["w"], tex["h"]), "texture dimensions", ref, i, tex)
                mapping[i] = slots
                slots += 1
        mapping = mappings[ref]
        obj = section["obj"][rec["obj"]]
        start = obj["track_id"]
        track = section["track"][start]
        patch = primary(section, track, parent, parent.get("anim") or extra.get(name))
        if patch:
            primary_time[name] = patch
            stats["primaryTime"] += "times" in patch
            stats["primaryFlags"] += "flags" in patch
            stats["primaryFog"] += "fog" in patch
        if obj["track_no"] <= 1:
            continue
        sx, sy = rec["scale"]
        x, y = rec["pos"]
        place = dict(sx=sx, sy=sy, x=x-left, y=y-floor)
        first = section["time"][track["time_id"]]
        source_rows = layer_rows(section, section["key"][first["key_id"]])
        check(len(source_rows) == len(parent["quads"]), "first pose", name)
        for (_, layer, q), baked in zip(source_rows, parent["quads"]):
            check((mapping[layer["tex"]], q["uv"], layer["blend"], q["color"]) ==
                  (baked["tex"], baked["uv"], baked["blend"], baked["color"]), "parent texture", name)
            tr = section["trans"][first["trans_id"]]
            for (u, v), (px, py) in zip(apply_trans(q["dst"], tr), baked["dst"]):
                check(abs(u*sx+x-left-px) < .001 and abs(v*sy+y-floor-py) < .001,
                      "parent position", name, n)
        for number in range(1, obj["track_no"]):
            track = section["track"][start+number]
            new = added_layer(section, track, mapping, sizes, parent, place, number, stats)
            if new:
                layers.setdefault(name, []).append(new)
    check(slots == len(doc["textures"]), "texture count", path)
    stats["objects"] += len(layers)
    return {"schema": SCHEMA, "layers": layers, "primaryTime": primary_time}


def output(path, obj, verify):
    raw = json.dumps(obj, separators=(",", ":"), allow_nan=False).encode()
    if verify:
        check(path.read_bytes() == raw, "stale output", path)
    else:
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
            f.write(raw)
        Path(f.name).replace(path)
    return len(raw)


def build(verify=False):
    manifest = json.loads((WEB / "stage_manifest.json").read_bytes())
    extra = json.loads((WEB / "extra_motion.json").read_bytes())["scenes"]
    files = {}
    for path in (DUMP / "Odin2_RE/Stage").rglob("*.osb"):
        key = path.name.lower()
        check(key not in files, "duplicate OSB", path)
        files[key] = path
    scenes, stats = {}, Counter()
    for item in manifest["scenes"]:
        if item["origin"] != "kind9-stage":
            continue
        scene = item["id"].lower()
        doc = json.loads((WEB / item["dir"] / "scene.json").read_bytes())
        check(scene == doc["id"].lower() and scene not in scenes, "scene", scene)
        shard = extract(files[doc["source"].lower()], doc, extra.get(scene, {}), stats)
        stats["scenes"] += 1
        if shard["layers"] or shard["primaryTime"]:
            scenes[scene] = f"stage_tracks/{scene}.json"
            size = output(WEB / scenes[scene], shard, verify)
            stats["bytes"] += size
            stats["largest"] = max(size, stats["largest"])
            stats["shards"] += 1
    check(stats["scenes"] == manifest["counts"]["kind9_scenes"], "incomplete library")
    output(INDEX, {"schema": SCHEMA, "scenes": scenes}, verify)
    return dict(stats)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify", action="store_true", help="verify existing output, no writes")
    args = parser.parse_args()
    print("verified" if args.verify else "wrote", build(args.verify))
