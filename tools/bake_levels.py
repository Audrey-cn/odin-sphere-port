#!/usr/bin/env python3
"""RE first-visit levels and OEB spawn timing. See docs/63-战斗等级.md."""
import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import struct
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bake_finale import IMAGE
from build_routes import CHARS, packs, source
import eboot_extract
import enemy_arrange as ea
import orb_payload as op

ROOT = Path(__file__).resolve().parents[1]/"data"
SCHEMA = "odin-sphere-port/levels@1"
FLAGS = ["WaitPlayer", "MiddleBoss", "RoundClearBoss", "StageChara", "LoopParam", "UseInterval"]


def require(value, *args):
    if not value:
        raise ValueError(args)


def native(dump):
    # Use only the build whose ORB and OEB serializers were examined.
    image = (dump/"vpk/eboot.bin").read_bytes()
    require(sha256(image).hexdigest() == IMAGE, "unknown executable")
    segments = eboot_extract.parse(image)[3]

    def read(address, fmt):
        for seg in segments:
            start = address - seg["vaddr"]
            if 0 <= start <= seg["filesz"] - struct.calcsize(fmt):
                return struct.unpack_from(fmt, image, seg["file"]+start)
        raise ValueError(hex(address))

    def path(address):
        return read(address, "64s")[0].split(b"\0")[0].decode("ascii")

    require(path(read(0x818362b0, "<I")[0]) == "OTHER/ROUNDINFOLIST.RIL", "RIL path")
    # 0x813e1bd6 and 0x813e1c36 handle round IDs 12 and 11 separately.
    require(path(0x81664348) == "ROUND/TUTORIAL.ORB"
            and path(0x81664334) == "ROUND/RAGNAROK.ORB", "special ORB path")
    round_paths = [read(0x81836804 + 36*i, "<9I") for i in range(5)]
    return [[path(v) if v else None for v in row] for row in round_paths], read(0x818368b8, "<IHH")[1]


def round_bases(dump):
    """Resolve the native hero, geographic round and story progress axes."""
    cpk = dump/"cpk"
    ril = source("Other/RoundInfoList.ril", cpk).read_bytes()
    require(len(ril) == 5*9*9*8, "RoundInfoList length")
    rows = list(struct.iter_unpack("<IHH", ril))
    require(all(status in (0, 1, 2) and 1 <= level <= 99 and 0 <= chapter <= 7
                for status, level, chapter in rows), "RIL row")
    paths, tutorial = native(dump)
    starts, finale = {}, set()
    for hero, code in enumerate(CHARS.values()):
        names = {str(p.relative_to(pack)) for pack in packs(cpk)
                 for p in (pack/"Round"/code).glob("*.orb")}
        require(len(names) == 7, code, names)
        levels = []
        for name in sorted(names):
            stage = paths[hero].index(name.upper())
            progress = int(Path(name).stem.split("_")[0])
            # Status 2 selects the main destination in 0x813e1cd6.
            main = [r for r in range(9) if rows[81*hero + 9*r + progress][0] == 2]
            status, level, chapter = rows[81*hero + 9*stage + progress]
            require(main == [stage] and status == 2 and chapter == progress, name, main)
            starts[name] = level
            levels.append(level)
        require(levels == [1, 4, 9, 15, 22, 30, 39], code, levels)
        # 0x813e1ca2 forces the first round's progress-8 record for Ragnarok.
        finale.add(rows[81*hero + 8][1])
    require(finale == {50} and tutorial == 1, "special rooms", tutorial, finale)
    starts["Round/Tutorial.orb"] = tutorial
    starts["Round/Ragnarok.orb"] = finale.pop()
    return starts, sha256(ril).hexdigest()


def level(raw):
    # The native value is zero-based and clamped to [0,98] after both offsets.
    return min(99, max(1, raw))


def unit_data(cpk, rel, raw):
    data = source(rel, cpk).read_bytes()
    units = ea.parse_oeb(data, rel)["units"]
    offset = ea._paths(data)[1] + ea.PRELUDE_SIZE
    out = dict(level=level(raw), units=[], waitFrames=[], intervalFrames=[], flags=[])
    for i, u in enumerate(units):
        while data[offset+4] == 0x12:
            offset += ea.WAVE_SIZE
        require(data[offset+4] == 0x13 and struct.unpack_from("<II", data, offset+0x27)
                == (u["class_id"], u["variant"]), "OEB record", rel, i)
        flags = data[offset+0x3a:offset+0x40]
        require(all(bit in (0, 1) for bit in flags), "OEB bool", rel, i)
        out["flags"].append(sum(bit << k for k, bit in enumerate(flags)))
        wait, interval, camera, delta = struct.unpack_from("<HHfb", data, offset+0x40)
        require(camera == u["extra_x"] and data[offset+0x30] == u["count"], "OEB layout", rel, i)
        out["waitFrames"].append(wait)
        out["intervalFrames"].append(interval)
        out["units"].append(level(raw + delta))
        offset += ea.UNIT_SIZE
    return out, units


def compare_routes(web, refs):
    graph = json.loads((web/"scenes/route_graph.json").read_bytes())["chars"]
    flow = json.loads((web/"story-flow.json").read_bytes())
    groups = [[r for hero in graph.values() for r in hero["scenes"]],
              [r for course in flow["tutorials"].values() for r in course], flow["finale"]["battles"]]
    require(list(map(len, groups)) == [909, 9, 5], "runtime coverage")
    seen = set()
    for rooms in groups:
        for room in rooms:
            rel = room["oeb"]
            require(rel not in seen, "duplicate runtime OEB", rel)
            seen.add(rel)
            stage, units = refs[rel]
            require((stage["name"], stage["type_raw"], stage["level_raw"], len(units))
                    == (room["stage"], room["typeRaw"], room["levelRaw"], len(room["units"])),
                    "MAPSTAGE mismatch", rel)
            for i, (u, v) in enumerate(zip(units, room["units"])):
                require((u["class_id"], u["variant"], u["npc"], u["wave"], u["count"])
                        == (v["classId"], v["variant"], v["npc"], v["wave"], v["count"]),
                        "unit order mismatch", rel, i)
    omitted = refs.keys() - seen
    require(len(omitted) == 6 and all(r.startswith("EnemyArrange/Tutorial_") for r in omitted),
            "unmatched rooms", omitted)


def build(data_root, web_root=None):
    dump = Path(data_root)
    cpk = dump/"cpk"
    starts, digest = round_bases(dump)
    drg = source("DbReg/DbReg.drg", cpk).read_bytes()
    interval, = struct.unpack_from("<f", drg, 4+4*0x19c2)
    require(drg[:4] == b"DRG\0" and interval == 90, "spawn interval DRG")
    rooms, refs = {}, {}
    counts = Counter()
    for name, base in starts.items():
        data = source(name, cpk).read_bytes()
        paths, start = op.paths_of(data)
        nodes, error = op.nodes_of(data[start:])
        require(data[:4] == b"ORB\0" and not error, name, error)
        for node in nodes:
            if node["kind"] != 21:
                continue
            stage, error = op.parse_mapstage(node)
            require(not error, name, error)
            body = node["body"]
            block = op.slot_start(body)-65
            require(block == 0x2c + 2*body[0x2b], name, "stage record")
            difficulty, battle, delta = struct.unpack_from("<II8xh", body, block+29)
            require((difficulty, battle) == (stage["type_raw"], stage["level_raw"]), name)
            rel = paths[stage["path_indices"]["oeb"]].replace("\\", "/")
            require(rel not in rooms, "OEB reused", rel)
            out, units = unit_data(cpk, rel, base + delta)
            loop = bool(stage["flag_2a"])
            out["loopStage"] = loop
            out["portalLock"] = bool(stage["flags"][0])
            # 0x813eb5b2 sets scene mask bit 0. 0x813f5f2a applies the DRG
            # override unless the unit explicitly enables UseInterval.
            out["effectiveIntervalFrames"] = [
                int(interval) if (loop or battle == 2) and not (bits & 32) else original
                for bits, original in zip(out["flags"], out["intervalFrames"])]
            if name.endswith("Tutorial.orb"):
                require(out["level"] == 1, rel)
            elif name.endswith("Ragnarok.orb"):
                require(out["level"] == 50 and out["units"] == [50] and out["flags"][0] & 4, rel)
            elif battle == 2:
                chapter = int(Path(name).stem[0])
                require(out["level"] == [3, 8, 14, 21, 29, 38, 48][chapter-1], rel)
                counts["chapterEnds"] += 1
            counts["records"] += len(units)
            counts["unitOffsets"] += sum(v != out["level"] for v in out["units"])
            rooms[rel] = out
            refs[rel] = stage, units
    require(len(rooms) == 929 and counts == dict(chapterEnds=35, records=3108, unitOffsets=1),
            "unexpected coverage", len(rooms), counts)
    if web_root is not None:
        compare_routes(Path(web_root), refs)
    return dict(schema=SCHEMA, rilSha256=digest, flagBits=FLAGS, rooms=rooms)


def verify(data_root=ROOT/"dump", web_root=ROOT/"web"):
    output = build(data_root, web_root)
    actual = json.loads((Path(web_root)/"levels.json").read_bytes())
    require(actual == output, "levels.json differs from original RIL / ORB / OEB")
    return output


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify", action="store_true")
    parser.add_argument("--data-root", type=Path, default=ROOT/"dump")
    parser.add_argument("--web-root", type=Path, default=ROOT/"web")
    args = parser.parse_args()
    if args.verify:
        result = verify(args.data_root, args.web_root)
    else:
        result = build(args.data_root)
        args.web_root.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=args.web_root, delete=False) as tmp:
            tmp.write(json.dumps(result, separators=(",", ":"), allow_nan=False).encode())
        Path(tmp.name).replace(args.web_root/"levels.json")
    rooms = result["rooms"]
    print("verified" if args.verify else "built", len(rooms), "OEBs,",
          sum(len(r["units"]) for r in rooms.values()), "records")


if __name__ == "__main__":
    main()
