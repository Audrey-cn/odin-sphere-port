#!/usr/bin/env python3
"""Export OSB Mone.Skew / RotZ without re-baking FMBS poses and textures."""
import argparse
from collections import Counter
import json
import math
from pathlib import Path
import struct
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from stage_placement_check import osb_probe, payload_nodes, payload_stage
from osb_stage_scene import floor_datum

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = "odin-sphere-port/stage-affine@1"
OUTPUT = "scenes/stage_affine.json"


def extract(path, counts):
    raw = path.read_bytes()
    table = osb_probe.parse_table(raw, str(path))
    rect, _ = payload_stage(raw, table)
    nodes = payload_nodes(raw, table)
    floors = [struct.unpack_from("<4f", n["body"], 0x1a) for n in nodes if n["kind"] == 8]
    floor = floor_datum(floors)
    if floor is None:
        floor = floors[0][1] if floors else 0
    rows = {}
    # Count every instance even when an object was omitted from scene.json.
    for index, node in enumerate(n for n in nodes if n["kind"] == 9):
        body = node["body"]
        sx, sy, x, y, kx, ky = struct.unpack_from("<6f", body, 0x1a)
        angle, = struct.unpack_from("<f", body, 0x36)
        counts["instances"] += 1
        if not (kx or ky or angle):
            continue
        if (not all(map(math.isfinite, (sx, sy, x, y, kx, ky, angle)))
                or not sx or not sy or abs(angle) > 180 or abs(kx) > 2 or abs(ky) > 2):
            raise ValueError(f"unexpected Mone transform in {path} at {index}")
        counts.update(transformed=1, rotated=int(bool(angle)), skewed=int(bool(kx or ky)),
                      combined=int(bool(angle and (kx or ky))))
        rows[str(index)] = [x - rect[0], y - floor, kx, ky, angle, sx, sy]
    return rows


def build(data_root, web_root):
    folder = Path(data_root) / "cpk/Odin2_RE/Stage"
    files = {}
    for path in folder.rglob("*.osb"):
        key = path.name.lower()
        if key in files:
            raise ValueError(f"ambiguous stage {key}")
        files[key] = path
    manifest = json.loads((Path(web_root) / "scenes/stage_manifest.json").read_bytes())
    counts = Counter()
    scenes = {}
    for scene in manifest["scenes"]:
        if scene["origin"] != "kind9-stage":
            continue
        key = scene["id"].lower()
        file = scene["source"].lower()
        if key in scenes or file not in files:
            raise ValueError(f"duplicate scene or missing source {file}")
        scenes[key] = extract(files[file], counts)
    if len(scenes) != manifest["counts"]["kind9_scenes"] or not counts["transformed"]:
        raise ValueError("incomplete OSB set")
    counts.update(scenes=len(scenes), affected=sum(bool(v) for v in scenes.values()))
    return {"schema": SCHEMA, "counts": dict(counts), "scenes": scenes}


def verify(data_root, web_root):
    doc = json.loads((Path(web_root) / OUTPUT).read_bytes())
    if doc != build(data_root, web_root):
        raise ValueError(f"outdated {OUTPUT}")
    return doc["counts"]


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--data-root", type=Path, default=ROOT / "data/dump")
    cli.add_argument("--web-root", type=Path, default=ROOT / "data/web")
    cli.add_argument("--verify", action="store_true")
    args = cli.parse_args()
    if args.verify:
        print("verified", OUTPUT, verify(args.data_root, args.web_root))
    else:
        doc = build(args.data_root, args.web_root)
        output = args.web_root / OUTPUT
        output.write_text(json.dumps(doc, separators=(",", ":"), allow_nan=False) + "\n")
        print("wrote", output, output.stat().st_size, doc["counts"])


if __name__ == "__main__":
    main()
