#!/usr/bin/env python3
"""Bake the RE characters referenced by exit-stage OEB units. See docs/39."""

import argparse
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
import enemy_registry
import ftex_decode
import mbs_dump
from scene_extract import apply_trans, bbox_of, layer_rows, quad_area
from verify_bake import Validator

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "data/web"
DUMP = ROOT / "data/dump"
OUT = WEB / "bosses"
SCHEMA = "odin-sphere-port/bosses@1"
ACTIONS = ("IDLE", "WALK", "ATTACK", "HURT", "DIE")

# Resource names verified by --registry. Track choices are Web adaptations,
# not assertions about original AI dispatch. '+' combines simultaneous objects.
SPECS = {
    "Ordyne": ("IDLE", "MOVE_A_2", "ATTACK_A_2", "KNOCKBACK", "DIE"),
    "Oswald": ("N_IDLE", "MOVE_2", "N_ATTACK_1", "KNOCKBACK", "DOWN"),
    "Odet": ("IDLE_AB_SKIRT+IDLE_A", "TURN_MOVE", "ATTACK_D_2", "KNOCKBACK", "DEATH_B"),
    "Onyx": ("IDLE_A", "MOVE_2", "ATTACK_A_2", "KNOCKBACK", "DIE"),
    "Skulldy": ("IDLE", "F_MOVE_2", "MAGIC_A_2", "KNOCKBACK", "DIE"),
    "Brigand": ("IDLE_A", "MOVE_2", "ATTACK_A2", "KNOCKBACK", "DIE_A"),
    "Belial": ("IDLE", "MOVE_2", "ATTACK_A_2", "KNOCKBACK", "DIE"),
    "Verdo": ("IDLE", "F_MOVE_2", "MAGIC_A_2", "KNOCKBACK", "DIE"),
    "Velbet": ("N_IDLE", "MOVE_2", "N_ATTACK1", "KNOCKBACK", "DOWN"),
    "Mercedes": ("N_IDLE", "MOVE_2", "N_ATTACK", "KNOCKBACK", "DIE"),
    "LeavanthanEgg": ("IDLE_A", "MOVE_A_2", "ATTACK_A_2", "KNOCKBACK", "DIE"),
    "Wagner": ("IDLE", "MOVE_2", "ATTACK_A_2", "KNOCKBACK", "DIE"),
    "Darkover": ("BODY_IDLE+HEAD_1_IDLE+HEAD_2_IDLE+HEAD_3_IDLE",
                 None, "LEFT_ATTACK_2", "KNOCKBACK", "DIE"),
    "AxeKnight": ("IDLE_A", "MOVE_2", "ATTACK_A2", "KNOCKBACK", "DIE"),
    "Bugbear": ("IDLE", "MOVE_2", "ATTACK_A2", "KNOCKBACK", "DIE"),
    "Wraith": ("STAND_A", None, "ATTACK_A_2", "KNOCKBACK", "DIE_END"),
    "Penitente": ("IDLE", "MOVE_2", None, "KNOCKBACK", "DIE"),
}


def require(test, *message):
    if not test:
        raise ValueError(message)


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def publish(path, data):
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as tmp:
        json.dump(data, tmp, allow_nan=False, separators=(",", ":"))
    os.replace(tmp.name, path)


def exit_units():
    graph = json.loads((WEB / "scenes/route_graph.json").read_bytes())
    exits = [s for hero in graph["chars"].values() for s in hero["scenes"] if s["exit"]]
    units = [u for s in exits for u in s["units"]]
    require(len(exits) == 35 and len(units) == 46 and all(s["units"] for s in exits), "exit count")
    require(all(u["npc"] is False and u["event"] is None for u in units), "unexpected NPC/event")
    return Counter((u["classId"], u["variant"]) for u in units)


def registry():
    try:
        import capstone
        from capstone import arm
    except ImportError:
        sys.exit("Baking and --registry require Python capstone (tested with 5.0.7).")
    import eboot_extract
    data = (DUMP / "vpk/eboot.bin").read_bytes()
    load = eboot_extract.parse(data)[3][0]
    require(load["vaddr"] == 0x81000000, "unexpected PCSG00524 image")
    code = data[load["file"]:load["file"] + load["filesz"]]
    cs = capstone.Cs(capstone.CS_ARCH_ARM, capstone.CS_MODE_THUMB)
    cs.detail = cs.skipdata = True
    table = enemy_registry.lookup_tables(code, cs, enemy_registry.registrations(code, cs, arm))
    by_key = {}
    for cls, variant in sorted(exit_units()):
        resource = table[False, cls, variant]
        rig = Path(resource).stem.removeprefix("RESD_")
        require(resource == "character/RESD_%s.mbs" % rig and rig in SPECS, resource)
        by_key["%d:%d" % (cls, variant)] = "boss_" + rig.lower()
    require(len(by_key) == 18 and len(set(by_key.values())) == len(SPECS), "registry coverage")
    return by_key


def sources(rig):
    # Registry paths differ in capitalization from the Vita dump, e.g. AxeKnight.
    folder = DUMP / "cpk/Odin2_RE/Character"
    paths = {}
    for file in folder.iterdir():
        key = file.name.casefold()
        require(key not in paths, "ambiguous source", file)
        paths[key] = file
    return (paths["resd_%s.mbs" % rig.lower()], paths["sd_%s.ftx" % rig.lower()])


def tracks(section, obj):
    start = obj["track_id"]
    return section["track"][start:start + obj["track_no"]]


def segments(section, track):
    start = track["time_id"]
    return section["time"][start:start + track["time_no"]]


def quad_layers(section, time, anchor, *, book_variants=False):
    key = section["key"][time["key_id"]]
    tr = section["trans"][time["trans_id"]]
    if tr["fog"].endswith("00"):
        return []
    layers = []
    for _, layer, quad in layer_rows(section, key):
        if layer["flags"] & 2:  # Empty rects, as in mbs_preview.render_key().
            continue
        dst = apply_trans(quad["dst"], tr)
        if anchor:
            dst = apply_trans(dst, anchor)
        uv = [[round(x, 3), round(y, 3)] for x, y in quad["uv"]]
        if quad_area(dst) <= 0.5 or not quad_area(uv):
            continue
        layers.append(dict(tex=layer["tex"], blend=layer["blend"], flags=layer["flags"],
                           uv=uv, dst=dst))
        if book_variants and layer["attrib"]:
            # Alice's cover layers are one-hot. BOOK6 and BOOK7 do not
            # occur in numerical order, and shared page layers have mask 0.
            mask = layer["attrib"]
            require(mask in (1, 2, 4, 8, 16, 32, 64), "unexpected book mask", mask)
            layers[-1]["variant"] = mask.bit_length() - 1
        if quad["color"] != "#ffffffff":
            layers[-1]["color"] = quad["color"]
        if tr["fog"] != "#ffffffff":
            layers[-1]["tint"] = tr["fog"]
    return layers


def compatible(left, right):
    return len(left) == len(right) and all(
        a["uv"] == b["uv"] and a["tex"] == b["tex"] for a, b in zip(left, right))


def between(left, right, progress):
    result = []
    for a, b in zip(left, right):
        dst = [[round(x + (y - x) * progress, 3) for x, y in zip(p, q)]
               for p, q in zip(a["dst"], b["dst"])]
        result.append(dict(b, dst=dst) if quad_area(dst) > 0.5 else b)
    return result


def action(section, objects, spec):
    actors = [objects[name] for name in spec.split("+")]
    streams = []
    length = 0
    for index, obj in enumerate(actors):
        anchor = None
        if obj["name"].startswith("HEAD_"):
            # Darkover BODY_IDLE's three empty locator tracks follow the body.
            loc = tracks(section, actors[0])[3 + index]
            point, = segments(section, loc)
            require(not section["key"][point["key_id"]]["layer_no"], spec, "head locator")
            anchor = section["trans"][point["trans_id"]]
        for ti, track in enumerate(tracks(section, obj)):
            times = segments(section, track)
            frames = sum(t["frames"] for t in times)
            if index == 0 and ti == obj["main"]:
                length = frames
            if not frames:
                continue
            poses = [(t, quad_layers(section, t, anchor)) for t in times if t["frames"]]
            if any(layers for _, layers in poses):
                streams.append((poses, track["time_once"] >= 0))
    require(streams and length, "empty motion", spec)
    # Ordyne's designated main track animates a glow for 442 frames. His
    # separate knockback body ends much earlier. Use its duration for hit stun.
    if spec == "KNOCKBACK" and length > 400:
        length = max(sum(t["frames"] for t, _ in poses) for poses, loop in streams if not loop)

    # Union of all timed boundaries. Each component advances at its own rate.
    boundaries = {0, length}
    events = []
    for poses, loop in streams:
        frame = 0
        changes = {}
        previous = []
        while frame < length:
            for src, layers in poses:
                if frame >= length:
                    break
                ink = src["in_key"] if compatible(previous, layers) else 0
                changes[frame] = (previous, layers, ink, frame, frame + src["frames"])
                previous = layers
                boundaries.add(frame)
                frame += src["frames"]
            if not loop:
                break
        events.append(changes)

    cuts = sorted(boundaries)
    current = [None] * len(events)
    segs = []
    for start, end in zip(cuts, cuts[1:]):
        interp, layers = [], []
        for i, changes in enumerate(events):
            if start in changes:
                current[i] = changes[start]
            previous, pose, ink, first, limit = current[i]
            if ink and start < limit:
                # A different track may split this interval. Advance only
                # to this cut, not to the end of the longer segment.
                interp.append(ink if first == start and end == limit else 1)
                if end < limit:
                    p = (end - first) / (limit - first)
                    pose = between(previous, pose, p*p*(3-2*p) if ink == 2 else p)
            elif first == start and pose != previous:
                interp.append(0)
            layers.extend(pose)
        require(layers, spec, "invisible pose", start)
        # Never morph unrelated body parts when a track adds/removes slots.
        old = segs[-1]["layers"] if segs else []
        ink = 0
        if interp and min(interp) > 0 and compatible(old, layers):
            ink = min(interp)
        rect = bbox_of([p for q in layers for p in q["dst"]])
        segs.append(dict(f=end-start, inKey=ink, flags=0, move=[0, 0, 0], scale=[1, 1],
                         keyRect=rect, layers=layers))
    return {"frames": length, "segs": segs}


def bake(rig):
    mbs, ftx = sources(rig)
    ident = "boss_" + rig.lower()
    dest = OUT / ident
    dest.mkdir(parents=True, exist_ok=True)
    section = mbs_dump.parse_mbs(mbs.read_bytes(), mbs.name)["sect"]
    objects = {o["name"]: o for o in section["obj"] if o["track_no"]}
    actions = dict(zip(ACTIONS, SPECS[rig]))
    anims = {n: action(section, objects, spec) for n, spec in actions.items() if spec}
    max_layers = max(len(seg["layers"]) for anim in anims.values() for seg in anim["segs"])
    textures = []
    files = {}
    for i, texture in enumerate(ftex_decode.decode_texture(ftx.read_bytes())):
        if texture["img"] is None:
            textures.append(None)
            continue
        name = "tex%d.png" % i
        ftex_decode.write_png(dest / name, texture["w"], texture["h"], texture["img"])
        files[name] = sha(dest / name)
        textures.append({"file": name, "w": texture["w"], "h": texture["h"]})
    bundle = dict(src=mbs.name, fps=60, textures=textures, anims=anims, maxLayers=max_layers)
    name = ident + ".json"
    publish(dest / name, bundle)
    files[name] = sha(dest / name)
    entry = dict(id=ident, dir="bosses/" + ident, rig=rig, maxLayers=max_layers,
                 mbs=mbs.name, ftx=ftx.name, mbsSha256=sha(mbs), ftxSha256=sha(ftx),
                 actions={n: {"source": actions[n], "frames": a["frames"]} for n, a in anims.items()},
                 missingActions=[n for n in ACTIONS if n not in anims], files=files,
                 idleRect=anims["IDLE"]["segs"][0]["keyRect"])
    print(ident, "maxLayers", max_layers, "idleRect", entry["idleRect"], flush=True)
    return entry


def verify(manifest, bindings=None):
    require(manifest["schema"] == SCHEMA, "bad schema")
    table = manifest["byClass"]
    if bindings is not None:
        require(bindings == table, "registration mismatch")
    require(set(table) == {"%d:%d" % key for key in exit_units()}, "exit keys")
    chars = manifest["characters"]
    require(len(chars) == len(SPECS) and {c["id"] for c in chars} == set(table.values()), "coverage")
    validator = Validator(str(OUT))
    for c in chars:
        rig = c["rig"]
        ident = "boss_" + rig.lower()
        require(c["id"] == ident and c["dir"] == "bosses/" + ident, ident)
        mbs, ftx = sources(rig)
        require((c["mbsSha256"], c["ftxSha256"]) == (sha(mbs), sha(ftx)), "source hash", rig)
        folder = OUT / ident
        for file, expected in c["files"].items():
            require(sha(folder / file) == expected, rig, file)
        path = folder / (ident + ".json")
        data = json.loads(path.read_bytes())
        expected = {n: spec for n, spec in zip(ACTIONS, SPECS[rig]) if spec}
        require(set(data["anims"]) == set(expected), "missing animation", rig)
        require({key: info["source"] for key, info in c["actions"].items()} == expected,
                "animation mapping", rig)
        require(set(c["files"]) == {path.name} | {t["file"] for t in data["textures"] if t},
                "incomplete manifest", rig)
        peak = 0
        for key, anim in data["anims"].items():
            require(anim["frames"] == c["actions"][key]["frames"] ==
                    sum(seg["f"] for seg in anim["segs"]), "duration", rig, key)
            peak = max(peak, max(len(seg["layers"]) for seg in anim["segs"]))
        require(c["maxLayers"] == peak == data["maxLayers"], "slot count", rig)
        validator.validate_file(str(path))
    bad = [item for item in validator.items if item.level != "note"]
    require(not bad, [(item.where, item.msg) for item in bad[:10]])
    print("verified %d rigs, %d actions, %d segments, %d layers, %d textures" % (
        validator.bundles, validator.anims, validator.segs, validator.layers, validator.textures_with_file))


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--workers", type=int, default=3)
    ap.add_argument("--verify", action="store_true", help="check the local pack without writing")
    ap.add_argument("--registry", action="store_true", help="also verify the registry in --verify")
    args = ap.parse_args()
    path = OUT / "manifest.json"
    if args.verify:
        verify(json.loads(path.read_bytes()), registry() if args.registry else None)
        return
    table = registry()
    print(table, flush=True)
    with ProcessPoolExecutor(max_workers=args.workers) as pool:
        chars = list(pool.map(bake, SPECS))
    manifest = dict(schema=SCHEMA, byClass=table, characters=chars)
    verify(manifest, table)
    publish(path, manifest)


if __name__ == "__main__":
    main()
