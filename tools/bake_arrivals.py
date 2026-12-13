#!/usr/bin/env python3
"""Read RE CheckPos, ledges, fall zones and entry direction. See docs/106-入口高度.md."""
import argparse
from collections import Counter
from functools import lru_cache
import json
from pathlib import Path
import struct
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bake_heroes import require
from bake_story_flow import COURSES, HEROES
from bake_levels import native
from bake_loot import put
from bake_village import coordinate, read
from build_routes import CHARS, source
from orb_payload import parse_orb, paths_of, STEP_HEAD
from osb_stage_scene import floor_datum, floors_of
from stage_placement_check import floor_y, osb_probe, payload_nodes, payload_stage

ROOT = Path(__file__).resolve().parents[1]/"data"
SCHEMA = "odin-sphere-port/arrivals@1"


def stage_geometry(path):
    data = path.read_bytes()
    table = osb_probe.parse_table(data, path)
    (left, _, right, _), _ = payload_stage(data, table)
    datum = floor_datum(floors_of(data, table))
    if datum is None:
        datum = floor_y(data, table) or 0
    doors, lines = {}, []
    for node in payload_nodes(data, table):
        body = node["body"]
        if node["kind"] == 8:
            a, b, c, d = struct.unpack_from("<4f", body, 26)
            if body[42] & 3 < 2 and c > a:
                lines.append((a-left, datum-b, c-left, datum-d))
        if node["kind"] != 11:
            continue
        name = body[8:24].split(b"\0", 1)[0].decode() or f"PORTAL{len(doors):02d}"
        require(len(body) == 46 and name not in doors, path, name)
        # The first point is the editor position. The second is CheckPos.
        x, y, param = struct.unpack_from("<3f", body, 34)
        mode, = struct.unpack_from("<I", node["tail"])
        doors[name] = x-left, y-datum, param, mode
    return right-left, lines, doors


def sample(lines, x, top):
    # Nearest surface below this point, with no horizontal extrapolation.
    heights = [b+(d-b)*(x-a)/(c-a) for a, b, c, d in lines if a <= x <= c]
    return max((v for v in heights if v <= top), default=None)


def run(data_root=ROOT/"dump", web_root=ROOT/"web", verify=False):
    dump, web = Path(data_root), Path(web_root)
    cpk = dump/"cpk"
    paths, _ = native(dump)
    image = (dump/"vpk/eboot.bin").read_bytes()
    for addr, label in ((0x81657ef4, b"CheckPos"), (0x81657f00, b"Param0"),
                        (0x81657f08, b"PortalType"), (0x8165847c, b"LoopStage"),
                        (0x81658684, b"AppearOnly"), (0x81658690, b"AppearLeftDir")):
        require(read(image, addr, "16s")[0].split(b"\0")[0] == label, hex(addr), label)
    step, above = (coordinate(image, addr) for addr in (0x813e9ddc, 0x813e9e48))
    require((step, above) == (50, 100), "entry offsets")

    def project(file, q, raw, offset, stage, width, lines, doors):
        key = q["name"]
        raw_x, y, param, kind = doors[key]
        pos = offset + q["raw_offset"] + STEP_HEAD
        only, left = raw[pos+0x59:pos+0x5b]
        require(only in (0, 1) and left in (0, 1), file, key)
        x = raw_x % width if stage["flags"][0] else raw_x
        face = -1 if kind == 2 or (kind != 1 and left) else 1
        dx = int(face*step) if kind in (1, 2) else 0
        floor = sample(lines, x+dx, -y+(above if kind < 3 else 0))
        require(floor is not None, file, key, x+dx, -y)
        if kind < 3:
            require(abs(floor+y) <= 50.01, file, key, floor, y)
        else:
            require(floor < -y, file, key, "expected air", floor, -y)
        row = dict(type=kind, x=round(x, 3), y=round(y, 3), dx=dx,
                   face=face, param=round(param, 3), floor=round(floor, 3))
        if only:
            row["only"] = True
        if raw_x != x:
            row["rawX"] = round(raw_x, 3)
        return row

    graph = json.loads((web/"scenes/route_graph.json").read_bytes())["chars"]
    geometry = lru_cache(None)(stage_geometry)
    entries, counts = {}, Counter()
    wraps = arrivals = 0
    for i, (hero, code) in enumerate(CHARS.items()):
        route = graph[hero]
        rooms = route["scenes"]
        by_room = entries[hero] = {}
        for chapter in route["chapters"]:
            name = chapter["chapter"]
            file = f"Round/{code}/{name}.orb"
            require(file.upper() in paths[i], file)
            path = source(file, cpk)
            orb, status = parse_orb(path)
            require(status == "ok", file, status)
            raw = path.read_bytes()
            refs, offset = paths_of(raw)
            indices = {r["stage"]: j for j, r in enumerate(rooms) if r["chapter"] == name}
            for q in orb["portals"]:
                stage = orb["stages"][q["stage_index"]]
                index = indices[stage["name"]]
                room = rooms[index]
                key = q["name"]
                door, = [d for d in room["portals"] if d["id"] == key]
                filename = refs[stage["path_indices"]["osb"]].replace("\\", "/")
                require(Path(filename).stem == room["id"], hero, index, filename)
                width, lines, doors = geometry(source(filename, cpk))
                raw_x, y, param, kind = doors[key]
                require(door["portalType"] == kind and (kind == 3) == (param > 0),
                        hero, index, key, kind, param)
                row = project(file, q, raw, offset, stage, width, lines, doors)
                if "rawX" in row:
                    wraps += 1
                if kind == 4 and door["target"] is not None:
                    require(row.get("only"), hero, index, key, "airborne entrance")
                    arrivals += 1
                if kind == 3:
                    back, = [d for d in rooms[door["target"]]["portals"]
                             if d["id"] == door["targetPortal"]]
                    require(back["portalType"] == 4 and back["target"] == index
                            and back["targetPortal"] == key, hero, index, key, "fall destination")
                group = by_room.setdefault(str(index), {})
                require(key not in group, hero, index, key)
                group[key] = row
                counts[kind] += 1
        for j, room in enumerate(rooms):
            require(set(by_room.get(str(j), {})) == {d["id"] for d in room["portals"]},
                    hero, j, "missing arrival")
    require(counts == {0:1508, 1:421, 2:401, 3:19, 4:30} and (wraps, arrivals) == (106, 20),
            "portal inventory", counts, wraps, arrivals)
    # Tutorial uses a different ORB and node numbers. Only include the
    # playable pre-chapter lessons, never the interludes in that file.
    file = "Round/Tutorial.orb"
    path = source(file, cpk)
    orb, status = parse_orb(path)
    require(status == "ok", file)
    raw = path.read_bytes()
    refs, offset = paths_of(raw)
    lessons = {}
    for hero, course in zip(HEROES, COURSES):
        rooms = lessons[hero] = []
        for name in course.split():
            stage, = [s for s in orb["stages"] if s["name"] == name]
            filename = refs[stage["path_indices"]["osb"]].replace(chr(92), "/")
            geom = geometry(source(filename, cpk))
            group = {q["name"]: project(file, q, raw, offset, stage, *geom)
                     for q in orb["portals"] if q["stage_name"] == name}
            require(group, file, name)
            rooms.append(group)
    require(sum(len(g) for rooms in lessons.values() for g in rooms) == 17, file)
    put(web/"village/arrivals.json", dict(schema=SCHEMA, entries=entries, tutorials=lessons), verify)
    return dict(portals=sum(counts.values()), falls=counts[3], airborne=arrivals, wrapped=wraps)


def verify(data_root=ROOT/"dump", web_root=ROOT/"web"):
    return run(data_root, web_root, True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", default=ROOT/"dump")
    parser.add_argument("--web-root", default=ROOT/"web")
    parser.add_argument("--verify", action="store_true")
    args = parser.parse_args()
    print("verified" if args.verify else "wrote", run(args.data_root, args.web_root, args.verify))
