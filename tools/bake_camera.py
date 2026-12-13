#!/usr/bin/env python3
"""Read RE stage camera limits and fixed zoom, keeping runtime bounds Y-up."""
import argparse
from collections import Counter
from hashlib import sha256
import json
import math
from pathlib import Path
import struct
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from osb_stage_scene import floor_datum
from probe_movement import registry
from stage_placement_check import osb_probe, payload_nodes

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = "odin-sphere-port/camera@1"
OUTPUT = "scenes/camera.json"
WIDTH, HEIGHT, INSET = 800, 448, 16


def check_follow(data_root, image):
    """Check the PLAYER registry and the exact Thumb routines traced in docs/110."""
    expected = [
        ("MOVE_X_THREHOLD", 4), ("FRONT_MELEE", 88), ("FRONT_RANGE", 220),
        ("MOVE_TIME_MELEE", 200), ("MOVE_ACC_MELEE", 2), ("MOVE_DCC_MELEE", 196),
        ("MOVE_TIME_RANGE", 300), ("MOVE_ACC_RANGE", 2), ("MOVE_DCC_RANGE", 250),
        ("TARGET_ENEMY_MAX_RANGE", 2000),
    ]
    rows = [(i, j, key, value) for group, i, j, key, value, _ in registry(data_root)
            if group == "PLAYER" and key.startswith("CAMERA_")]
    if rows != [(0x14e+k, 0x148+k, "CAMERA_"+name, v)
                for k, (name, v) in enumerate(expected)]:
        raise ValueError(f"unexpected player camera settings {rows}")
    # Fall projection and follow, easing, room initialization and reset.
    for start, end, digest in (
        (0x322fc6, 0x324378, "97626120609d701b2c83e124daa6ce961ab1d321757317247bd661fa26725f0d"),
        (0x3c8c30, 0x3c8d4e, "d8d183424e4a63eb2367874a2ed10a8ea17446cc79d597a2fecbc0b390d96228"),
        (0x3b4140, 0x3b416a, "ae6ccca14b0c0fb737bb5bbc86130da5a39728a428505fc35b7e3cedcfb8c7d0"),
        (0x3243bc, 0x324478, "3dce78b95fc60d96149758500bc083645377bf7a48b9e45a083f24a098655c30"),
    ):
        if sha256(image[0x10e0+start:0x10e0+end]).hexdigest() != digest:
            raise ValueError(f"unexpected camera code at 0x{0x81000000+start:x}")


def check_program(image):
    # The stage reader binds fields by name. The stage rectangle clamp,
    # player wall and horizontal wrap use distinct flags (docs/103).
    for va, expected in (
        (0x6579d8, b"MinCameraZoom\0"), (0x657a8c, b"MaxCameraZoom\0"),
        (0x657a04, b"CameraWallOff\0"), (0x657b00, b"LoopLane\0"),
        (0x657b2c, b"InvGameZoom\0"),
        (0x38e340, "47f6d81115f1a802"), (0x38e376, "47f6042115f1b202"),
        (0x38e43e, "47f68c2115f1ac02"), (0x38e842, "47f6003115f18502"),
        (0x38e878, "47f62c3115f18802"), (0x3a2388, "c3ff105fc3ef108f"),
        (0x3a23b4, "c4f2e03381ee903b"), (0x3a23c6, "c4f24842e4f98f4c"),
        (0x3a23d6, "1eb190f80d0300b9"), (0x3a2572, "0ef1a800e4f98f0c"),
        (0x3a2598, "fff7f3fe04e000aa"), (0x3a6db0, "9ef8b2005ff4a041"),
        (0x3a6dc6, "89f80c03cdf884a0"), (0x3a7486, "97f88500c8f86473"),
        (0x3a7492, "88f86c0320ee201a"), (0x3a291a, "91ed2b0a704770b5"),
        (0x3a6a9c, "94ed1e0a89ede10a"), (0x3a6906, "686d0c284ed12968"),
        (0x3a69a6, "89f89803d5f81cc0"), (0x3a20f6, "c3ef101f16f56371"),
        (0x3a2106, "02efa14de1f98f2c"), (0x3a2116, "22efa16d44ef202d"),
    ):
        if isinstance(expected, str):
            expected = bytes.fromhex(expected)
        if not image.startswith(expected, va + 0x10e0):
            raise ValueError(f"unexpected camera reader or limit at 0x{va+0x81000000:x}")


def extract(path, counts):
    raw = path.read_bytes()
    nodes = payload_nodes(raw, osb_probe.parse_table(raw, str(path)))
    stage, = (n for n in nodes if n["kind"] == 5)
    body = stage["body"] + stage["tail"]
    x0, y0, x1, y1 = struct.unpack_from("<4f", body, 26)
    low, high = (struct.unpack_from("<f", body, off)[0] for off in (43, 76))
    wall = body[49]
    floors = [struct.unpack_from("<4f", n["body"], 26) for n in nodes if n["kind"] == 8]
    datum = floor_datum(floors)
    if datum is None:
        datum = floors[0][1] if floors else 0
    lanes = [n for n in nodes if n["kind"] == 6]
    main, = (n for n in lanes if n["body"][38])
    loop = main["tail"][1]
    limits = [struct.unpack_from("<4f", n["body"]+n["tail"], 26)
              for n in nodes if n["kind"] == 12]
    zones = len(limits)
    width, height = x1-x0, y1-y0
    if not (all(map(math.isfinite, (width, height, datum, low, high))) and
            width > 2*INSET and height > 0 and 0 < low <= high and wall <= 1 and loop <= 1):
        raise ValueError(f"unexpected camera bounds in {path}")
    result = dict(zoom=[round(low, 6), round(high, 6)], cameraWallOff=bool(wall),
                  loop=bool(loop), zones=zones,
                  bounds=[0, round(datum-y1, 3), round(width, 3), round(datum-y0, 3)])
    counts.update(scenes=1, cameraWallOff=wall, loop=loop, zones=int(bool(zones)))
    if low == high and low < 1:
        if any(n["tail"][4] for n in lanes):
            raise ValueError(f"unhandled inverse zoom lane in {path}")
        # Main LoopLane has a separate horizontal mode. Kind 12 has
        # independent regions. Preserve their authored scale and do not
        # invent extra horizontal padding for these alternative branches.
        inset = 0 if loop or zones else INSET
        factor = low if zones else max(low, HEIGHT / height,
                                        0 if loop else WIDTH / (width - 2*inset))
        result.update(factor=round(factor, 8) if factor>low else result["zoom"][0], inset=inset)
        if limits:
            # The fixed-zoom subset has exactly one horizontal line in
            # each direction. Keep their envelope separate from the OSB
            # stage extents and from the playable floor surface.
            if (zones != 2 or any(v[1] != v[3] for v in limits) or
                    (limits[0][0]-limits[0][2])*(limits[1][0]-limits[1][2]) >= 0):
                raise ValueError(f"unsupported fixed camera limits in {path}")
            xs = [x-x0 for line in limits for x in line[::2]]
            ys = [datum-line[1] for line in limits]
            result["limit"] = [round(v, 3) for v in (min(xs), min(ys), max(xs), max(ys))]
            result["limitInset"] = INSET
        counts.update(fixed=1, adjusted=int(factor>low), fixedLoop=loop,
                      fixedZones=int(bool(zones)), fixedWallOff=wall)
    return result


def build(data_root, web_root):
    data_root = Path(data_root)
    image = (data_root / "vpk/eboot.bin").read_bytes()
    check_program(image)
    check_follow(data_root, image)
    manifest = json.loads((Path(web_root) / "scenes/stage_manifest.json").read_bytes())
    paths = {}
    for path in (data_root / "cpk/Odin2_RE/Stage").rglob("*.osb"):
        key = path.name.lower()
        if key in paths:
            raise ValueError(f"duplicate OSB {key}")
        paths[key] = path
    scenes, counts = {}, Counter()
    for stage in manifest["scenes"]:
        if stage["origin"] != "kind9-stage":
            continue
        key, file = stage["id"].lower(), stage["source"].lower()
        if key in scenes or file not in paths or paths[file].stem.lower() != key:
            raise ValueError(f"duplicate scene or missing OSB {file}")
        scenes[key] = extract(paths[file], counts)
    if len(scenes) != manifest["counts"]["kind9_scenes"]:
        raise ValueError("incomplete camera set")
    sample = scenes["area53_10-m254"]
    if (sample.get("inset") != 16 or abs(sample["factor"]-.66) > 1e-6
            or sample["bounds"] != [0, -250, 2200, 1903]):
        raise ValueError(f"unexpected Nebulapolis platform camera {sample}")
    return dict(schema=SCHEMA, viewport=[WIDTH, HEIGHT], counts=dict(counts), scenes=scenes)


def verify(data_root, web_root):
    doc = json.loads((Path(web_root) / OUTPUT).read_bytes())
    if doc != build(data_root, web_root):
        raise ValueError(f"stale {OUTPUT}")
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
        data = build(args.data_root, args.web_root)
        path = args.web_root / OUTPUT
        path.write_text(json.dumps(data, separators=(",", ":"), allow_nan=False)+"\n")
        print("wrote", OUTPUT, path.stat().st_size, data["counts"])


if __name__ == "__main__":
    main()
