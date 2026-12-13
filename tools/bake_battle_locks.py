#!/usr/bin/env python3
"""Classify regular RE rooms by the native battle lock paths. See docs/107."""
import argparse
from collections import Counter
import json
from pathlib import Path
import struct
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bake_heroes import require
from bake_levels import native
from bake_loot import put
from bake_transmute import source_reader
from build_routes import CHARS, source
from orb_payload import name_slot, nodes_of, parse_orb, paths_of, u16, u32
from stage_placement_check import osb_probe, payload_stage

ROOT = Path(__file__).resolve().parents[1]/"data"
SCHEMA = "odin-sphere-port/battle-locks@1"
FLAGS = ["EnemyNum", "AcrossPosX", "CharaDie", "DisablePortalLock", "StartLock"]


def check_code(dump):
    read = source_reader(dump/"vpk/eboot.bin")
    # Order of the five strings passed to the bitset reader at 0x81395a6c.
    offsets = [0x81658204, 0x81658210, 0x8165821c, 0x81658228, 0x8165823c]
    require([read(a, "24s")[0].split(b"\0")[0].decode() for a in offsets] == FLAGS, "wave flags")
    for pc, words in (
        (0x813b8784, (0x63ae,)),                    # clear battle state
        (0x813b884c, (0xf8d7, 0x98)),              # nonempty group
        (0x813b885c, (0x6fb8, 0xf010, 4)),         # CharaDie deferred
        (0x813b88f6, (0xf897, 0x86)),              # count MiddleBoss units
        (0x813b8990, (0xf1b8, 0xf02)),             # boss stage
        (0x813b899e, (0x2903, 0xd008, 0xf890, 0xb0)),  # exclude Rest, read PortalLock
        (0x813b89d2, (0xf7ff, 0xfe62)),            # initial start
        (0x813f4bda, (0x2a13,)),                   # label must resolve to kind 19
        (0x813f4c0e, (0x6fa0, 0xf010, 0x10)),      # StartLock mask
        (0x813f4c2c, (0xf7c3, 0xfd35)),            # triggered start
        (0x813b871c, (0x63a9,)),                   # state = 1
        (0x813b93a0, (0x2801, 0xd103)),            # clear requires active battle
        (0x813e623e, (0xf7d2, 0xfee4)),            # portal query checks battle state
    ):
        require(read(pc, f"<{len(words)}H") == words, hex(pc))


def groups(cpk, file, room, levels, osb):
    """Read the first group as well as later ones, including the 8-byte trailers."""
    data = source(file, cpk).read_bytes()
    nodes, error = nodes_of(data[paths_of(data)[1]:])
    require(data[:4] == b"OEB\0" and not error and [n["kind"] for n in nodes[:3]] == [4,17,18],
            file, error)
    waves, labels = [], {}
    units = room["units"]
    middle = index = pending = 0
    for n in nodes[2:]:
        d = n["body"] + n["trailer"]
        kind = n["kind"]
        name = name_slot(d, 8)
        if kind == 18:
            require(pending == 0 and len(d) == 57, file, "wave layout")
            pending = u32(d, 0)
            bits, x, _, remaining, label, delay = struct.unpack_from("<IffB16sH", d, 26)
            require(bits < 32, file, bits)
            row = dict(flags=bits, count=pending, startLock=bool(bits & 16))
            if bits & 1:
                row["enemyNum"] = remaining
            if bits & 2:
                raw = source(osb, cpk).read_bytes()
                (left, _, right, _), _ = payload_stage(raw, osb_probe.parse_table(raw, osb))
                require(left < x < right and not levels["loopStage"], file, "AcrossPosX")
                row["crossX"] = round(x - left, 3)
            if bits & 4:
                # Single-letter labels are valid here (e.g. GWE 22).
                row["label"] = label.split(b"\0")[0].decode("ascii")
                require(row["label"], file, "empty CharaDie")
            if delay:
                row["delay"] = delay
            if name:
                labels.setdefault(name, []).append((kind, len(waves), None))
            waves.append(row)
            continue
        require(kind == 19 and pending and len(d) == 144 and index < len(units), file, index)
        u = units[index]
        require((u32(d, 0x1b), u32(d, 0x1f), d[0x24], bool(d[0x75]), len(waves)-1) ==
                (u["classId"], u["variant"], u["count"], u["npc"], u["wave"]), file, index)
        flags = d[0x2e:0x34]
        require(max(flags) <= 1 and sum(v << j for j, v in enumerate(flags)) ==
                levels["flags"][index], file, "unit flags", index)
        if flags[1]:
            middle += u["count"]
        if name:
            labels.setdefault(name, []).append((kind, index, u16(d, 0x53)))
        pending -= 1
        index += 1
    require(pending == 0 and len(waves) == u32(nodes[1]["body"], 0) and
            index == len(units) == len(levels["flags"]), file, "group counts")
    for i, wave in enumerate(waves):
        if "label" not in wave:
            continue
        targets = labels.get(wave["label"], [])
        if len(targets) != 1 or targets[0][0] != 19:
            require(len(targets) == 1 and targets[0][0] == 18, file, targets)
            wave["unresolved"] = "groupLabel"
            continue
        _, idx, flag = targets[0]
        require(units[idx]["wave"] < i, file, "trigger order")
        wave.update(unitIndex=idx, classId=units[idx]["classId"])
        if flag != 0xffff:
            wave["saveFlag"] = flag
    return waves, middle


def run(data_root=ROOT/"dump", web_root=ROOT/"web", verify=False):
    dump, web = Path(data_root), Path(web_root)
    cpk = dump/"cpk"
    check_code(dump)
    paths, _ = native(dump)
    graph = json.loads((web/"scenes/route_graph.json").read_bytes())["chars"]
    levels = json.loads((web/"levels.json").read_bytes())["rooms"]
    locks = json.loads((web/"village/locks.json").read_bytes())
    rooms, counts, triggers, keys = {}, Counter(), Counter(), Counter()
    for i, (hero, code) in enumerate(CHARS.items()):
        route = graph[hero]
        require(len(route["chapters"]) == 7, hero)
        for chapter in route["chapters"]:
            name = chapter["chapter"]
            rel = f"Round/{code}/{name}.orb"
            require(rel.upper() in paths[i], rel)
            path = source(rel, cpk)
            orb, status = parse_orb(path)
            require(status == "ok", path, status)
            refs, _ = paths_of(path.read_bytes())
            by_stage = {s["stage"]: (n, s) for n, s in enumerate(route["scenes"]) if s["chapter"] == name}
            for stage in orb["stages"]:
                node, room = by_stage[stage["name"]]
                file, osb = (refs[stage["path_indices"][k]].replace("\\", "/") for k in ("oeb", "osb"))
                stats = levels[file]
                portal = bool(stage["flags"][0])
                battle = stage["level_raw"]
                require(file == room["oeb"] and file not in rooms and battle == room["levelRaw"]
                        and portal == stats["portalLock"] and bool(stage["flag_2a"]) == stats["loopStage"]
                        and room["exit"] == (battle == 2), hero, node, file)
                waves, middle = groups(cpk, file, room, stats, osb)
                active = battle != 3 and (portal or battle == 2 or middle > 0)
                # +0x98 is the number of individual actors, not the number of
                # eligible kills at +0x9c. CharaDie groups register later.
                require(not active or any(u["count"] and not waves[u["wave"]]["flags"] & 4
                                          for u in room["units"]), file, "missing initial group")
                starts = [w for w in waves if w["startLock"]]
                require(not starts or not (active or stats["loopStage"]), file, "conflicting StartLock")
                mode = "battle" if active else "trigger" if starts else "open"
                rooms[file] = dict(mode=mode, portalLock=portal, stageBattle=battle,
                                   middle=middle, waves=waves)
                counts[mode] += 1
                counts["waves"] += len(waves)
                if mode == "open" and any(u["classId"] >= 24 and not u["npc"] for u in room["units"]):
                    counts["openWithUnits"] += 1
                if any(p["portalType"] == 3 for p in room["portals"]):
                    require(mode == "open", file, "shaft")
                    counts["shafts"] += 1
                if room["exit"]:
                    require(mode == "battle", file, "chapter end")
                    counts["ends"] += 1
                for w in starts:
                    triggers["first" if w is waves[0] else "later"] += 1
                    if "crossX" in w:
                        triggers["cross"] += 1
                    elif w.get("classId") == 7 and "saveFlag" in w:
                        triggers["chest"] += 1
                    else:
                        require(w.get("unresolved") == "groupLabel", file, w)
                        triggers["unresolved"] += 1
                for item in locks["sources"][hero].get(str(node), []):
                    if item["kind"] == "reward":
                        require(mode == "battle", file, "key award")
                    keys[mode+"."+item["kind"]] += item["count"]
                keys[mode+".door"] += len(locks["doors"][hero].get(str(node), {}))
    require(counts == dict(open=538, battle=352, trigger=19, waves=1150, openWithUnits=138,
                           shafts=19, ends=35), counts)
    require(triggers == dict(first=1, later=18, chest=17, cross=1, unresolved=1), triggers)
    require(+keys == {"battle.reward":35, "battle.chest":1, "open.chest":7, "open.shop":5,
                      "open.other":4, "open.door":26, "battle.door":20}, keys)
    put(web/"village/battle-locks.json", dict(schema=SCHEMA, flagBits=FLAGS, rooms=rooms), verify)
    return dict(rooms=len(rooms), **counts, starts=dict(triggers), keys=dict(+keys))


def verify(data_root=ROOT/"dump", web_root=ROOT/"web"):
    return run(data_root, web_root, True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", default=ROOT/"dump")
    parser.add_argument("--web-root", default=ROOT/"web")
    parser.add_argument("--verify", action="store_true")
    args = parser.parse_args()
    print("verified" if args.verify else "wrote", run(args.data_root, args.web_root, args.verify))
