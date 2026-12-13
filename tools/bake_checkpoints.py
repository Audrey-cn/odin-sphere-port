#!/usr/bin/env python3
"""Cross-link RE CheckPointIndex to the local route graph. See docs/104-检查点.md."""
import argparse
import json
from pathlib import Path
import struct
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bake_heroes import require
from bake_levels import native
from bake_loot import put
from bake_powers import immediate
from bake_village import fields, read
from build_routes import CHARS, shortest_paths, source
from orb_payload import nodes_of, parse_orb, paths_of

ROOT = Path(__file__).resolve().parents[1]/"data"
SCHEMA = "odin-sphere-port/checkpoints@1"


def destinations(path, orb):
    # 0x81396b1a reads CheckPointNum after the variable array of AiTargetItem IDs.
    # 0x813e8a14 resolves each entry through stage-local portal order.
    raw = path.read_bytes()
    nodes, error = nodes_of(raw[paths_of(raw)[1]:])
    require(not error, path, error)
    header, = [node for node in nodes if node["kind"] == 20]
    data = header["body"] + header["trailer"]
    items, = struct.unpack_from("<H", data, 30)
    pos = 32 + 4*items
    count, = struct.unpack_from("<H", data, pos)
    require(len(data) == pos+2+8*count and count <= 16, path, "CheckPointNum")
    doors = [[] for _ in orb["stages"]]
    for portal in orb["portals"]:
        doors[portal["stage_index"]].append(portal)
    return [doors[j][k] for j, k in struct.iter_unpack("<II", data[pos+2:])]


def run(data_root=ROOT/"dump", web_root=ROOT/"web", verify=False):
    dump, web = Path(data_root), Path(web_root)
    cpk = dump/"cpk"
    paths, _ = native(dump)
    image = (dump/"vpk/eboot.bin").read_bytes()
    require(read(image, 0x816586bc, "16s")[0] == b"CheckPointIndex\0", "ORB field")
    require(read(image, 0x81658454, "14s")[0] == b"CheckPointNum\0" and
            read(image, 0x816c7518, "17s")[0] == b"Os2UI_CheckPoint\0", "checkpoint table / UI")
    require(immediate(image, 0x81199c38) == immediate(image, 0x81199c78) == 0x1030 and
            read(image, 0x8145c4f4, "H")[0] == 0x2e10, "checkpoint bits")
    require(immediate(image, 0x813e9580) == immediate(image, 0x8145ba18) == 0x2a and
            immediate(image, 0x8145b9e2) == 815 and immediate(image, 0x81415240) == 816,
            "map / portal prompts")
    messages = {str(r["id"]): r["text"] for r in fields(cpk, "SystemMsg")
                if r["id"] in (419, 617, 651, 663, 722, 815, 816, 817)}
    require(len(messages) == 8, "SystemMsg")
    graph = json.loads((web/"scenes/route_graph.json").read_bytes())["chars"]
    entries, bits, home_count = {}, set(), 0
    for i, (hero, code) in enumerate(CHARS.items()):
        scenes = graph[hero]["scenes"]
        records = entries[hero] = {}
        require(len(graph[hero]["chapters"]) == 7, hero, "chapter count")
        for chapter in graph[hero]["chapters"]:
            name = chapter["chapter"]
            path = f"Round/{code}/{name}.orb"
            region = paths[i].index(path.upper()) + 1
            file = source(path, cpk)
            orb, status = parse_orb(file)
            require(status == "ok", path, status)
            targets = destinations(file, orb)
            indices = {s["stage"]: j for j, s in enumerate(scenes) if s["chapter"] == name}
            home, = [indices[s["name"]] for s in orb["stages"] if s["flags"][2]]
            base = shortest_paths(scenes, home)
            home_count += len(base)
            found = {}
            for portal in orb["portals"]:
                index = portal["term"]  # u16 after ConPt[ConNum], including the node footer
                if portal["portal_flags"] != 3:
                    require(index == 0xffff, path, "unexpected CheckPointIndex")
                    continue
                node = indices[portal["stage_name"]]
                room = scenes[node]
                door, = [p for p in room["portals"] if p["id"] == portal["name"]]
                require(door["flags"] == 3 and door["portalType"] == 0 and
                        door["target"] is door["targetPortal"] is None and
                        portal["target_stage"] is portal["target_portal"] is None and
                        node not in base and not room["home"] and not room["exit"], path, node, door)
                bit = 0x1030 + 160*i + 16*region + index
                require(index < len(targets) and targets[index] is portal and
                        index not in found and str(node) not in records
                        and bit not in bits, path, node, index)
                bits.add(bit)
                found[index] = node
                records[str(node)] = dict(index=index, id=door["id"])
            require(found[0] == chapter["start"] and sorted(found) == list(range(len(targets))),
                    path, "RoundStart / checkpoint order", found)
        require(sum(p["flags"] == 3 for r in scenes for p in r["portals"]) == len(records),
                hero, "unmatched portal")
    for name in ("PookaTown", "Tutorial", "Ragnarok"):
        path = source(f"Round/{name}.orb", cpk)
        orb, status = parse_orb(path)
        require(status == "ok" and not destinations(path, orb)
                and all(p["portal_flags"] != 3 for p in orb["portals"]),
                name, "unexpected checkpoint")
    counts = {h: len(rows) for h, rows in entries.items()}
    require(home_count == 64, "home area", home_count)
    require(list(counts.values()) == [33, 38, 35, 45, 41], "checkpoint counts", counts)
    put(web/"village/checkpoints.json", dict(schema=SCHEMA, entries=entries, messages=messages), verify)
    return dict(checkpoints=len(bits), byHero=counts, messages=len(messages))


def verify(data_root=ROOT/"dump", web_root=ROOT/"web"):
    return run(data_root, web_root, True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", default=ROOT/"dump")
    parser.add_argument("--web-root", default=ROOT/"web")
    parser.add_argument("--verify", action="store_true")
    args = parser.parse_args()
    print("verified" if args.verify else "wrote", run(args.data_root, args.web_root, args.verify))
