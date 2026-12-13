#!/usr/bin/env python3
"""Bake residents and conversation groups from local OEB and ODB records. See docs/41."""
import argparse
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor
import json
import os
from pathlib import Path
import struct
import sys
from tempfile import TemporaryDirectory

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bake_bosses import action, publish, require, sha
from bake_heroes import motion
from bake_powers import half, immediate, jump, method
from build_routes import source
import enemy_arrange
import enemy_registry
import ftex_decode
import mbs_dump
from odb_dump import parse_odb
from osb_stage_scene import floor_datum, floors_of
from stage_placement_check import floor_y, osb_probe, payload_stage
from verify_bake import Validator

ROOT = Path(__file__).resolve().parents[1]
DUMP = ROOT / "data/dump"
WEB = ROOT / "data/web"
SCHEMA = "odin-sphere-port/npcs@1"

# (NPC class, variant) -> RE resource stem, representative standing pose.
# Resource stems are checked against PCSG00524 at build time. Heroes visiting
# another book use NPC resources. A switch never supplies its own sprite.
SPECS = {
    (2, 0): ("AxeKnight_NPC", "IDLE_B"),
    (3, 0): ("Berserker_NPC", "IDLE_A"),
    (4, 0): ("Brigand_NPC", "IDLE_A"),
    (5, 0): ("Blom", "IDLE"),
    (6, 0): ("Creutz01_NPC", "IDLE_B"),
    (7, 0): ("Dwarf_NPC", "STAND_C"),
    (7, 1): ("Dwarf_NPC", "STAND_A"),
    (8, 0): ("ElfHunter_NPC", "ZA_IDLE"),
    (8, 1): ("ElfHunter_NPC", "TA_IDLE"),
    (9, 0): ("ElfKnight_NPC", "E_IDLE"),
    (10, 0): ("FroggerY_NPC", "F_FROG_IDLE_A"),
    (10, 1): ("FroggerY_NPC", "E_IDLE_A_01"),
    (11, 0): ("Goblin_NPC", "IDLE_A_01"),
    (12, 0): ("Scapeghost", "M_IDLE"),
    (12, 1): ("Scapeghost", "F_IDLE"),
    (13, 0): ("Grizelda_NPC", "STAND_A"),
    (14, 0): ("Gwendlyn_NPC", "STAND_A"),
    (14, 2): ("Gwendlyn_Sword", "S_STAND_A"),
    (15, 0): ("Npc01", "IDLE_A"),
    (15, 1): ("Npc02", "IDLE_A"),
    (16, 0): ("Lilipat", "IDLE_A"),
    (16, 1): ("Matthew", "IDLE_A"),
    (17, 0): ("Melvin01_NPC", "IDLE_A"),
    (18, 0): ("Mercedes_NPC", "STAND_B"),
    (19, 0): ("Meril01", "IDLE_A"),
    (19, 1): ("Milis01", "IDLE_A"),
    (20, 0): ("Oswald_NPC", "STAND_A_2"),
    (21, 0): ("Penitente_NPC", "IDLE"),
    (23, 0): ("Pooka02_NPC", "IDLE_A"),
    (24, 0): ("Pooka03_NPC", "IDLE_A"),
    (25, 0): ("PookaV_NPC", "IDLE_C"),
    (28, 0): ("Sorsal_NPC", "IDLE_C"),
    (29, 0): ("UnicornKnight_NPC", "IDLE"),
    (30, 0): ("ValentineKing01_NPC", "IDLE_A"),
    (31, 0): ("ValkyieCE_NPC", "STAND_A"),
    (31, 1): ("Valkyie_NPC", "STAND_A"),
    (33, 0): ("Warrior_NPC", "IDLE"),
    (35, 0): ("VenderA", "IDLE_A"),
    (36, 0): ("Ghost_Vender", "IDLE"),
    (37, 0): ("Goblin_Vender", "IDLE_D"),
    (38, 0): ("Npc01", "IDLE_A"),
    (38, 1): ("Npc02", "IDLE_A"),
    (39, 0): ("Pooka_Vender", "IDLE_E"),
    (39, 1): ("Pooka_Vender02", "IDLE_E"),
}


def actor_id(key):
    # Same MBS, different figures. Keep the existing Yngwie frog ID.
    suffix = "_" + str(key[1]) if key in {(7, 1), (8, 1), (10, 0), (12, 1)} else ""
    return "npc_" + SPECS[key][0].lower() + suffix


def idle_number(image, cls, variant):
    """Resolve the fixed PCSG00524 constructor and idle switch for shared figures."""
    # 0x813d22d6 TBH by NPC class. Within each of these classes the
    # constructors appear in variant order, each preceded by MOV r1,sl.
    a, b = (jump(image, 0x813d22da, i) for i in (cls, cls+1))
    calls = [i+2 for i in range(a, b, 2) if half(image, i) == 0x4651]
    require(0 <= variant < len(calls), "NPC variant", cls, variant)
    pc = calls[variant]
    hi, lo = half(image, pc), half(image, pc+2)
    require(hi & 0xfc00 == 0xf400 and lo & 0xf800 == 0xf800, "backward BL", hex(pc))
    ctor = pc+4 - 0x400000 + ((hi & 1023) << 12) + ((lo & 2047) << 1)
    # MOVW / MOVT r0,#0x817a / ADD r1,r0,#8 / STR r1,[r4]
    at, = [p for p in (ctor+8, ctor+12)
           if [half(image, p+n) for n in (4, 6, 8, 10, 12)] ==
           [0xf2c8, 0x107a, 0xf110, 0x0108, 0x6021]]
    vt = 0x817a0008 + immediate(image, at)
    fn = method(image, vt, 0x1cc)
    require(method(image, vt, 0x24) == 0x812d4f84 and
            [half(image, fn+i) for i in (0, 2, 4, 10)] == [0x1c08, 0xf1b0, 0x01c0, 0xe8df],
            "idle action 0xc0", cls, variant, hex(fn))
    # First case after SUBS r1,r0,#0xc0, in a TBB or TBH table.
    op = half(image, fn+12)
    require(op in (0xf001, 0xf011), "NPC action table", hex(fn))
    target = fn+14 + 2*(half(image, fn+14) & (0xff if op == 0xf001 else 0xffff))
    require(half(image, target) & 0xff00 == 0x2000, "MOVS r0", hex(target))
    return immediate(image, target)


def catalog(dump, registry):
    data = (dump / "vpk/eboot.bin").read_bytes()
    if registry:
        import capstone
        from capstone import arm
        import eboot_extract
        load = eboot_extract.parse(data)[3][0]
        require(load["vaddr"] == 0x81000000, "expected PCSG00524")
        code = data[load["file"]:load["file"] + load["filesz"]]
        cs = capstone.Cs(capstone.CS_ARCH_ARM, capstone.CS_MODE_THUMB)
        cs.detail = cs.skipdata = True
        table = enemy_registry.lookup_tables(code, cs, enemy_registry.registrations(code, cs, arm))
    paths = {}
    for package in ("Odin2_RE", "Odin2_PATCH1_RE"):
        root = dump / "cpk" / package
        files = {}
        for p in root.rglob("*"):
            if p.suffix.lower() not in (".mbs", ".ftx"):
                continue
            key = p.relative_to(root).as_posix().lower()
            require(key not in files, "ambiguous source", p)
            files[key] = p
        paths.update(files)
    jobs = {}
    for (cls, variant), (rig, pose) in SPECS.items():
        group = "character" if cls == 15 or cls >= 35 else "dramaobj"
        key = group + "/resd_" + rig.lower() + ".mbs"
        if registry:
            require(table[True, cls, variant].lower() == key, cls, variant, rig)
        mbs = paths[key]
        ftx = paths[group + "/sd_" + rig.lower() + ".ftx"]
        ident = actor_id((cls, variant))
        number = idle_number(data, cls, variant) if cls in (7, 8, 10, 12, 13, 14, 17, 18, 20) else None
        job = (ident, pose, mbs, ftx, number)
        require(jobs.setdefault(ident, job) == job, "inconsistent binding", ident)
    return jobs


def group_members(cpk, info, room, raw, event, index, speakers):
    """The switch is the trigger. Its two ODB speakers have separate OEB positions."""
    eid = event["id"]
    path = source("Stage/" + info["family"] + "/" + info["source"], cpk)
    data = path.read_bytes()
    table = osb_probe.parse_table(data, path)
    x0 = round(payload_stage(data, table)[0][0], 3)
    y0 = floor_datum(floors_of(data, table))
    if y0 is None:
        y0 = floor_y(data, table) or 0
    members = []
    for name in speakers - {"player"}:
        matches = [(j, u) for j, u in enumerate(raw["units"]) if u["name"] == name]
        require(len(matches) == 1, "non-unique speaker", eid, name)
        j, u = matches[0]
        require(u["npc"] and u["name_slot"] == "character" and u["fixed"] and u["count"] == 1
                and u["event_index"] in (None, index), "unbound speaker", eid, name)
        key = (u["class_id"], u["variant"])
        x, y = round(u["x"]-x0, 3), round(u["y"]-y0, 3)
        placed = room["units"][j]
        require((placed["name"], placed["x"], placed["y"]) == (name, x, y),
                "speaker placement", eid, name)
        side = u["mode"]
        members.append(dict(id=actor_id(key), name=name, x=x, y=y, side=side,
                            face=1 if side == 1 else -1))
    members.sort(key=lambda m: m["x"])
    require([m["side"] for m in members] == [1, 2] and
            members[0]["x"] < event["x"] < members[1]["x"], "group layout", eid)
    return members


def bind(dump, web):
    graph = json.loads((web / "scenes/route_graph.json").read_bytes())["chars"]
    story = json.loads((web / "text/story_events.json").read_bytes())["chapters"]
    library = json.loads((web / "scenes/stage_manifest.json").read_bytes())["scenes"]
    stages = {r["id"]: r for r in library if r.get("origin") == "kind9-stage"}
    votes, stats = defaultdict(set), Counter()
    groups, switches = {}, {}
    items = []
    for route in graph.values():
        for i, room in enumerate(route["scenes"]):
            row = story[route["code"]][room["chapter"]].get(room["stage"])
            if not row:
                continue
            require(row["id"] == room["id"], room["stage"])
            rel = room["oeb"]
            path = source(rel, dump / "cpk")
            raw = enemy_arrange.parse_oeb(path.read_bytes(), str(path))
            for event in row["events"]:
                eid = event["id"]
                indices = {j for j, p in enumerate(raw["paths"])
                           if Path(p.replace("\\", "/")).stem == eid}
                units = [u for u in raw["units"] if u["event_index"] in indices]
                name = event["trigger"]
                require(len(indices) == 1 and any(u["name"] == name for u in units), eid, rel)
                index, = indices
                odb = source(raw["paths"][index].replace("\\", "/"), dump / "cpk")
                body = odb.read_bytes()
                tracks = parse_odb(body, str(odb))["objects"]
                speakers = {t["name"] for t in tracks if any(r["type"] == 2 for r in t["records"])}
                require(speakers == {line["speaker"] for line in event["lines"]}, "speaker tracks", eid)
                if "switch" in name.lower():
                    require(eid not in groups and eid not in votes and
                            any(u["class_id"] == 1 and u["name"] == name for u in units), eid)
                    groups[eid] = group_members(dump / "cpk", stages[room["id"]], room, raw,
                                                event, index, speakers)
                    # 0x811a4d60 tests the presence of a player track, even
                    # when it is silent. ODBP records the whole clip length.
                    players = [t for t in tracks if t["name"] == "player"]
                    turns = [r["frame"] for t in players for r in t["records"]
                             if r["type"] == 12 and r["name"] == "TURNSWITCH"]
                    frames, = struct.unpack_from("<H", body, body.index(b"ODBP")+0x12)
                    require(len(players) <= 1 and turns in ([], [0]) and
                            event["lines"][0]["frame"] == 0 and
                            max(l["frame"]+l["dur"] for l in event["lines"]) <= frames,
                            "group timing", eid)
                    switches[eid] = dict(auto=not players, turn=bool(turns), frames=frames)
                    stats["ambient" if not players else "manual"] += 1
                    stats["switch"] += 1
                else:
                    unit, = units
                    require(unit["npc"] and unit["name_slot"] == "character", eid, unit["name"])
                    key = unit["class_id"], unit["variant"]
                    if name not in speakers:
                        # The frog is a named ODB participant, but only the
                        # player speaks. Do not change any line attribution.
                        require((eid, name, key) == ("C5_1_5", "froggerA", (10, 0))
                                and speakers == {"player"} and
                                any(t["name"] == name and not t["records"] for t in tracks), eid)
                        stats["silent"] += 1
                    votes[eid].add(actor_id(key))
                items.append((eid, room["home"], i in route["recommended"], name.startswith("vendor")))
    mapping = {eid: next(iter(s)) for eid, s in sorted(votes.items()) if len(s) == 1}
    for eid, home, guided, vendor in items:
        stats.update(events=1, home=home, guided=guided, vendor=vendor)
        if eid in mapping or eid in groups:
            stats.update(mapped=1, mappedHome=home, mappedGuided=guided, mappedVendor=vendor)
    require(stats["events"] == stats["mapped"] == 249 and len(votes) == len(mapping) == 224
            and len(groups) == 19 and not groups.keys() & mapping.keys()
            and (stats["ambient"], stats["manual"]) == (9, 10),
            "unexpected story coverage", stats)
    return mapping, groups, switches, dict(stats)


def bundle(job, out, write):
    ident, pose, mbs, ftx, number = job
    dest = out / ident
    body = mbs.read_bytes()
    section = mbs_dump.parse_mbs(body, mbs.name)["sect"]
    objects = {o["name"]: o for o in section["obj"] if o["track_no"]}
    if number is not None:
        require(objects.get(pose) is section["obj"][number], "native idle", ident, pose, number)
    idle = action(section, objects, pose)
    anims, extra = {"IDLE":idle}, {}
    # Reuse the character atlas for the vendor's conversation, presentation
    # and payment. Keep 38:0 and 38:1 compatible with their non-store NPCs.
    if ident in {"npc_" + stem.lower() for (code,_), (stem,_) in SPECS.items() if 35 <= code <= 39}:
        # 0x812be990 selects 0xec and waits for the counter to exceed 30.
        # The next state reads flag 16, vertex 0 at 0x812be876..87a.
        # Replay through tick 31 inclusive, respecting each track's loop.
        payment = objects["PAYMENT_A"] if "PAYMENT_A" in objects else objects["PAYMENT"]
        _, hit = motion(body, section, payment, limit=32)
        points = []
        for seg in hit["segs"]:
            point, = [b["poly"][0] for b in seg["boxes"] if b["flags"] == 16]
            points.append(point)
        require(points and all(p[0]*points[0][0] > 0 for p in points), ident, "payment facing")
        extra["payment"] = points[-1]
        for name in objects:
            if name.startswith(("IDLE_SEEK","SEEK","SHOW","PAYMENT","THANKS","WELCOME",
                                "TALK_A","IDLE_SHOW","RETURN",pose+"_TALK")):
                anims[name] = action(section,objects,name)
    segs = [seg for clip in anims.values() for seg in clip["segs"]]
    peak = max(len(seg["layers"]) for seg in segs)
    needed = {row["tex"] for seg in segs for row in seg["layers"]}
    files, textures = {}, []
    if write:
        dest.mkdir(parents=True, exist_ok=True)
    texture = ftx.read_bytes()
    _, chunks = ftex_decode.parse_ftex(texture)
    decoded = ftex_decode.decode_texture(texture) if write else None
    for i, chunk in enumerate(chunks):
        if i not in needed:
            textures.append(None)
            continue
        name = "tex%d.png" % i
        if write:
            t = decoded[i]
            ftex_decode.write_png(dest / name, t["w"], t["h"], t["img"])
        info = ftex_decode.parse_gxt(texture[chunk["gxt_off"]:chunk["gxt_off"]+chunk["sz1"]])
        textures.append(dict(file=name, w=ftex_decode.ceil_pow2(info["w"]), h=ftex_decode.ceil_pow2(info["h"])))
        files[name] = sha(dest / name)
    require(needed and max(needed) < len(textures), "missing texture slot", ident)
    data = dict(src=mbs.name, fps=60, textures=textures, anims=anims, maxLayers=peak)
    path = dest / (ident + ".json")
    if write:
        publish(path, data)
    else:
        require(json.loads(path.read_bytes()) == data, "stale bundle", ident)
    files[path.name] = sha(path)
    return dict(id=ident, dir="npcs/" + ident, idleRect=idle["segs"][0]["keyRect"], maxLayers=peak,
                pose=pose, mbs=mbs.name, ftx=ftx.name, mbsSha256=sha(mbs), ftxSha256=sha(ftx),
                files=files, **extra)


def _bake(pair):
    job, out = pair
    return bundle(job, out, True)


def plan(dump, web, registry):
    jobs = catalog(dump, registry)
    mapping, groups, switches, stats = bind(dump, web)
    actors = {actor["id"] for members in groups.values() for actor in members}
    require(set(mapping.values()) | actors == jobs.keys(), "NPC rig coverage")
    return jobs, dict(schema=SCHEMA, byEvent=mapping, groups=groups, switches=switches), stats


def verify(data_root=DUMP, web_root=WEB, registry=False, *, out=None):
    dump, web = Path(data_root), Path(web_root)
    out = web / "npcs" if out is None else Path(out)
    jobs, manifest, stats = plan(dump, web, registry)
    data = json.loads((out / "manifest.json").read_bytes())
    actors = [bundle(jobs[key], out, False) for key in sorted(jobs)]
    require(data == dict(manifest, characters=actors), "NPC manifest mismatch")
    validator = Validator(str(out))
    for row in actors:
        validator.validate_file(str(out / row["id"] / (row["id"] + ".json")))
    errors = [(i.where, i.msg) for i in validator.items if i.level != "note"]
    require(not errors, errors[:6])
    return dict(stats, distinct=len(manifest["byEvent"])+len(manifest["groups"]),
                rigs=len(actors), textures=validator.textures_with_file,
                segments=validator.segs, layers=validator.layers)


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--verify", action="store_true", help="read-only source and file check")
    ap.add_argument("--registry", action="store_true", help="also check the game registry (needs Capstone)")
    ap.add_argument("--out", type=Path, default=WEB / "npcs",
                    help="NPC output or verification directory (default data/web/npcs)")
    args = ap.parse_args()
    if not args.verify:
        jobs, manifest, stats = plan(DUMP, WEB, True)
        print(stats, flush=True)
        out = args.out
        out.mkdir(parents=True, exist_ok=True)
        # Finish all encodes before touching the runtime files. Swap files
        # individually so that a pre-existing hard link cannot be overwritten.
        with TemporaryDirectory(dir=out) as tmp:
            with ProcessPoolExecutor(max_workers=3) as workers:
                actors = list(workers.map(_bake, [(jobs[k], Path(tmp)) for k in sorted(jobs)]))
            for actor in actors:
                dest = out / actor["id"]
                dest.mkdir(exist_ok=True)
                for name, digest in actor["files"].items():
                    if not (dest / name).exists() or sha(dest / name) != digest:
                        os.replace(Path(tmp) / actor["id"] / name, dest / name)
        publish(out / "manifest.json", dict(manifest, characters=actors))
    print(verify(registry=args.registry, out=args.out))


if __name__ == "__main__":
    main()
