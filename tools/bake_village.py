#!/usr/bin/env python3
"""Extract the RE world-map gates, independent Pooka Town and chapter homes. See docs/91."""
import argparse
from collections import Counter
import json
from pathlib import Path
import struct
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import bake_heroes as heroes
from bake_heroes import require
from bake_levels import native
from bake_loot import put
from bake_powers import half, immediate
from build_routes import CHARS, portal_record, shortest_paths, source, stage_units
from eboot_extract import parse as segments
from enemy_arrange import parse_oeb
from mbs_dump import parse_mbs
from orb_payload import parse_orb, paths_of, STEP_HEAD
from osb_stage_scene import floor_datum, floors_of, portals_of
from stage_placement_check import kind9_records, osb_probe, payload_nodes, payload_stage
from story_events import dialogue
from text_probe import parse_fms

ROOT = Path(__file__).resolve().parents[1]/"data"
SCHEMA = "odin-sphere-port/village@1"
ORB = "Round/PookaTown.orb"


def fields(cpk, name):
    return [{"id": row["index"], "text": row["text"]} for row in
            parse_fms(source("msgsheet/"+name+".fms", cpk).read_bytes())["entries"]]


def read(image, address, fmt):
    for seg in segments(image)[3]:
        delta = address-seg["vaddr"]
        if 0 <= delta <= seg["filesz"]-struct.calcsize("<"+fmt):
            return struct.unpack_from("<"+fmt, image, seg["file"]+delta)
    raise ValueError(hex(address))


def case(image, table, i):
    require(half(image, table-4) == 0xe8df, "TBB", hex(table))
    return table+2*read(image, table+i, "B")[0]


def coordinate(image, va):
    # movs rN,#0 / ... / movt rN,#imm16 / vmov s0,rN.
    a, b = read(image, va, "HH")
    require(a & 0xfbf0 == 0xf2c0, "MOVT", hex(va))
    bits = (a & 15) << 12 | (a & 0x400) << 1 | (b & 0x7000) >> 4 | (b & 255)
    return struct.unpack("<f", struct.pack("<HH", 0, bits))[0]


def world_map(cpk, image, messages):
    path = source("GUI/RESD_worldmap.mbs", cpk)
    data = path.read_bytes()
    db = parse_mbs(data, path.name)["sect"]
    obj = db["obj"][0]
    require(obj["name"] == "worldmap" and obj["track_id"] == 0, "world map")
    # All flags are on the same track. Both keyframes must agree, including scale.
    anchors = set()
    for i, track in enumerate(db["track"][:obj["track_no"]]):
        for _, row in heroes.schedule(db, track):
            pts = tuple(tuple(b["poly"][0]) for b in heroes.collisions(data, db, row, i)
                        if b["flags"] == 16)
            if pts:
                require(i == 1 and len(pts) == 18, "map anchors", i)
                anchors.add(pts)
    vertices, = anchors
    points, marker = [], {}
    for i in range(10):
        index = immediate(image, case(image, 0x8146eab8, i))
        x, y = vertices[index]
        directions = list(read(image, 0x816c7f44+4*(i+1), "4b"))
        require(all(0 <= k <= 10 for k in directions), "world map edge", i)
        points.append(dict(round=i+1, index=index, x=x, y=y, directions=directions,
                           label=messages[86+i]))
    for i, hero in enumerate(CHARS):
        branch = case(image, 0x8146eb10, i)
        idx = immediate(image, 0x8146eaec if branch == 0x8146eb16 else branch)
        name = db["obj"][idx]["name"]
        require(name.startswith("c_") and db["obj"][idx+1]["name"] == name+"_set", hero)
        marker[hero] = idx
    flags = dict(main=immediate(image, 0x8146ec9c), open=immediate(image, 0x8146eca0))
    require([db["obj"][n]["name"] for n in flags.values()] == ["FLAG_A", "FLAG_B"], "flags")
    return dict(points=points, marker=marker, flags=flags, altLabel=messages[96],
                alternateWhen=dict(cornelius=5, velvet=1), chapters={}, levels={})


def spawn_gate(cpk, osb, room, marked):
    """0x813a26b8 scans paired OSB portals when the loader has no explicit arrival."""
    require(Path(osb).stem == room["id"], osb, room["stage"])
    data = source(osb, cpk).read_bytes()
    table = osb_probe.parse_table(data, osb)
    portals = {p["id"]: p for p in room["portals"]}
    seen, fallback = set(), None
    for nd in payload_nodes(data, table):
        if nd["kind"] != 11:
            continue
        key = nd["body"][8:24].split(b"\0")[0].decode()
        if key not in portals:
            continue
        mode, = struct.unpack_from("<I", nd["tail"])
        require(key not in seen and mode == portals[key]["portalType"], osb, key)
        seen.add(key)
        if fallback is None and key != "PORTAL_CLEAR" and mode != 3:
            fallback = key
    require(seen == portals.keys() and (marked or fallback) in seen, osb, "entry", marked)
    return marked or fallback


def chapter_data(dump, web, world, paths):
    cpk = dump/"cpk"
    ril = list(struct.iter_unpack("<IHH", source("Other/RoundInfoList.ril", cpk).read_bytes()))
    graph = json.loads((web/"scenes/route_graph.json").read_bytes())["chars"]
    require(len(ril) == 405, "RIL")
    unlock, homes, gates = {}, {}, {}
    world["gates"], world["first"], world["spawn"] = {}, {}, {}
    counts = Counter()
    fallbacks = []
    for i, (hero, code) in enumerate(CHARS.items()):
        require(paths[i][8] == ORB.upper(), hero, "round 9")
        rows = [[ril[81*i+9*r+p] for r in range(9)] for p in range(9)]
        states = [[r[0] for r in chapter] for chapter in rows]
        world["chapters"][hero] = states
        world["levels"][hero] = [[r[1] for r in chapter] for chapter in rows]
        unlock[hero] = [p for p in range(9) if states[p][8]]
        homes[hero] = []
        gates[hero], world["gates"][hero] = [], []
        world["first"][hero], world["spawn"][hero] = {}, {}
        rooms = graph[hero]["scenes"]
        for p, chapter in enumerate(graph[hero]["chapters"], 1):
            main, = [r for r in range(9) if states[p][r] == 2]
            name = "Round/"+code+"/"+chapter["chapter"]+".orb"
            require(paths[i][main] == name.upper() and rows[p][main][2] == p, name, "route")
            # The in-chapter home is a separate group with its own middle door and OEBs.
            path = source(name, cpk)
            orb, status = parse_orb(path)
            require(status == "ok", name)
            raw = path.read_bytes()
            refs, first_node = paths_of(raw)
            # 0x8139f89c starts from the home stage and marks its connected component.
            chapter_nodes = {s["stage"]: j for j, s in enumerate(rooms)
                             if s["chapter"] == chapter["chapter"]}
            home, = [chapter_nodes[s["name"]] for s in orb["stages"] if s["flags"][2]]
            start, = [chapter_nodes[s["name"]] for s in orb["stages"] if s["flags"][1]]
            require(start == chapter["start"] and rooms[home]["home"], name, "RoundStart/HomePoint")
            for stage in orb["stages"]:
                if stage["flags"][6]:
                    require(str(p) not in world["first"][hero], name, "duplicate FirstRoundStart")
                    world["first"][hero][str(p)] = chapter_nodes[stage["name"]]
            group = shortest_paths(rooms, home)
            entries = []
            marked = {}
            for port in orb["portals"]:
                kind = port["portal_flags"]
                stage = orb["stages"][port["stage_index"]]
                idx = chapter_nodes[stage["name"]]
                q, = [door for door in rooms[idx]["portals"] if door["id"] == port["name"]]
                require(q["target"] == chapter_nodes.get(port["target_stage"]) and q["flags"] == kind
                        and q["targetPortal"] == port["target_portal"], name, idx, "portal")
                counts[kind, port["target_stage"] is not None] += 1
                # 0x81399fce..0x8139a15c. PortalDst is a full u32 before
                # StageStartPortal, AppearOnly, AppearLeftDir and KeyLabel.
                pos = first_node+port["raw_offset"]+STEP_HEAD+0x54
                dst, spawn, appear, left, key = struct.unpack_from("<IBBB16s", raw, pos)
                require(dst == kind and spawn in (0,1), name, idx, "PortalDst")
                if spawn:
                    require(idx not in marked, name, idx, "duplicate StageStartPortal")
                    marked[idx] = q["id"]
                if kind not in (1, 2):
                    continue
                require(port["target_stage"] is None and not stage["flags"][5], name, idx, "gate")
                require(not (appear or left or any(key)), name, idx, "portal key")
                gate = dict(node=idx, portal=q["id"], round=main+1, chapter=p, home=idx in group)
                if kind == 1:
                    entries.append(gate)
                else:
                    require(q["portalType"] == 0, name, idx, "village gate")
                    gates[hero].append(gate)
            require(len(entries) == 2 and [e["node"] for e in entries if not e["home"]]
                    == [chapter["start"]], name, "base and field world exits")
            world["gates"][hero].extend(entries)
            for stage in orb["stages"]:
                idx = chapter_nodes[stage["name"]]
                if idx not in (home, start) and not stage["flags"][6]:
                    continue
                osb = refs[stage["path_indices"]["osb"]].replace(chr(92), "/")
                gate = spawn_gate(cpk, osb, rooms[idx], marked.get(idx))
                world["spawn"][hero][str(idx)] = gate
                if idx not in marked:
                    fallbacks.append((hero, idx, gate))
                if idx == start:
                    require(any(g["node"] == idx and g["portal"] == gate for g in entries),
                            name, idx, "start gate")
                if stage["flags"][6]:
                    require(chapter["path"][1] == idx and
                            any(q["target"] == start for q in rooms[idx]["portals"]),
                            name, idx, "return to RoundStart")
            for idx, node in enumerate(rooms):
                if node["chapter"] != chapter["chapter"] or node["id"] != "Area40":
                    continue
                rooms_by_door = {q["id"]: q["target"] for q in node["portals"]}
                require(node["home"] and not node["entry"] and p in unlock[hero]
                        and rooms_by_door["PORTAL01"] is not None, name, idx)
                for door, scene, service in (("PORTAL00","Area37",2), ("PORTAL02","Area36",3)):
                    room = rooms[rooms_by_door[door]]
                    stage, = [s for s in orb["stages"] if s["name"] == room["stage"]]
                    back, = room["portals"]
                    require(room["id"] == scene and back["target"] == idx
                            and back["targetPortal"] == door and stage["flags"][7] == service,
                            name, scene)
                homes[hero].append(idx)
    require([len(a) for a in unlock.values()] == [4,3,5,5,6] and
            [len(a) for a in homes.values()] == [0,2,0,0,6], "chapter counts")
    require([len(v) for v in gates.values()] == [5,1,6,6,0] and
            sum(r["home"] for rows in gates.values() for r in rows) == 15, "village gates")
    require(counts == {(0,True):1804, (0,False):295, (1,False):70, (2,False):18, (3,False):192}
            and sum(map(len, world["first"].values())) == 2, "world links", counts)
    require(sum(map(len, world["spawn"].values())) == 72 and
            fallbacks == [("mercedes",75,"PORTAL00"), ("velvet",115,"PORTAL01")],
            "stage entry defaults", fallbacks)
    return unlock, homes, gates


def conversation(cpk, web, oeb, left, width):
    db = parse_oeb(source(oeb, cpk).read_bytes(), oeb)
    path, = db["paths"]
    shared = fields(cpk, "DramaMsg_GLOBAL")
    common = fields(cpk, "DramaMsg_COMMON")
    table = "msgsheet/DramaMsg_GLOBAL"
    require(len(common) == 7 and common == shared[:7] and len(shared) == 10 and shared ==
            json.loads((web/"text/re"/(table+".json")).read_bytes())["entries"], "G6 sheets")
    event = dialogue(source(path.replace("\\", "/"), cpk), db["units"], left, width, shared)
    require(event["id"] == "G6_1_1" and event["trigger"] == "vendor_pooka" and
            [r["id"] for r in event["lines"]] == [7,8,9], "G6_1_1")
    return dict(table=table, **event)


def room_data(cpk, web, image, orb, refs, i, stage, indices, messages):
    ids = stage["path_indices"]
    osb, oeb = refs[ids["osb"]], refs[ids["oeb"]]
    data = source(osb, cpk).read_bytes()
    table = osb_probe.parse_table(data, osb)
    (left, _, right, _), _ = payload_stage(data, table)
    floor = floor_datum(floors_of(data, table))
    ident = Path(osb).stem
    scene = json.loads((web/"scenes"/("k9_"+ident.lower())/"scene.json").read_bytes())
    require(scene["id"] == ident and scene["portals"] == portals_of(data, table, left, floor)
            and scene["stage"]["floor_y"] == floor, osb, "OSB projection")
    types = {nd["body"][8:24].split(b"\0")[0].decode(): struct.unpack_from("<I", nd["tail"])[0]
             for nd in payload_nodes(data, table) if nd["kind"] == 11}
    portals = [portal_record(q, scene, indices, stage["flags"][0])
               for q in orb["portals"] if q["stage_index"] == i]
    for q in portals:
        q["portalType"] = types[q["id"]]
    units = stage_units(oeb, left, floor, cpk)
    mode = stage["flags"][7]
    require((ident, mode) == [("Area36",3),("Area37",2),("Area40",0)][i], ident, mode)
    node = dict(id=ident, osb=Path(osb).name, chapter=Path(ORB).stem, stage=stage["name"],
                anchor=[round(v, 3) for v in stage["anchor"]], drama_sheet=stage["drama_sheet"],
                oeb=oeb, entry=bool(stage["flags"][1]), home=bool(stage["flags"][2]), exit=False,
                typeRaw=stage["type_raw"], levelRaw=stage["level_raw"], spawns=[], units=units,
                portals=portals, service={3:"cafe",2:"dishes",0:None}[mode], events=[],
                label=messages[961+i].removeprefix("@s(1)"))
    if not mode:
        vendor, = units
        require((vendor["classId"], vendor["variant"], vendor["event"]) == (39,0,0)
                and refs[ids["fms"]] == "msgsheet/DramaMsg_COMMON.fms", "Pooka shop")
        node["events"] = [conversation(cpk, web, oeb, left, right-left)]
        return node
    require(not units, oeb, "expected dynamically created server")

    def point(x, y):
        return dict(x=round(x-left, 3), y=round(y-floor, 3), raw=[x,y])

    # Two separate branches in 0x813ea728 allocate class 40, never an OEB spawn.
    cid, variant, x, y = ((0x813ea740,0x813ea742,0x813ea758,0x813ea76c) if mode == 3 else
                          (0x813ea7ce,0x813ea7d2,0x813ea7e8,0x813ea7fc))
    node["cook"] = dict(classId=immediate(image, cid), variant=immediate(image, variant),
                        **point(coordinate(image, x), coordinate(image, y)))
    node["furniture"] = {p["name"]: point(*p["pos"]) for p in kind9_records(data, table)
                         if p["name"] in ("TABLE","CHAIR")}
    require(node["cook"]["classId"] == 40 and node["cook"]["variant"] == mode-1 and
            ("CHAIR" in node["furniture"]) == (mode == 3) and "TABLE" in node["furniture"], ident)
    if mode == 3:
        node["chair"] = {h: immediate(image, case(image, 0x813ea792, j))
                         for j, h in enumerate(CHARS)}
    return node


def run(data_root=ROOT/"dump", web_root=ROOT/"web", verify=False):
    dump, web = Path(data_root), Path(web_root)
    cpk = dump/"cpk"
    paths, _ = native(dump)
    image = (dump/"vpk/eboot.bin").read_bytes()
    messages = {r["id"]:r["text"] for r in fields(cpk, "SystemMsg")}
    world = world_map(cpk, image, messages)
    unlock, homes, gates = chapter_data(dump, web, world, paths)
    require(immediate(image, 0x813e617c) == immediate(image, 0x8146f698) == 9 and
            immediate(image, case(image, 0x813e9126, 2)) == 133 and
            immediate(image, 0x8146fa80) == 135, "portal / map prompts")
    for addr, name in ((0x816584a0,b"RoundStart"), (0x816584ac,b"HomePoint"),
                       (0x816584d0,b"Hidden"), (0x816584d8,b"FirstRoundStart"),
                       (0x81658664,b"PortalDst"), (0x81658684,b"AppearOnly")):
        require(read(image, addr, "16s")[0].split(b"\0")[0] == name, "stage field", name)
    require(read(image, 0x817e84bc+0x5c, "I")[0] == 0x813e1549, "round reset")
    require(read(image, 0x81658670, "17s")[0] == b"StageStartPortal\0" and
            read(image, 0x81658730, "13s")[0] == b"PORTAL_CLEAR\0", "stage entry names")
    for i in range(len(CHARS)):
        require(read(image, 0x8183737c+92*i, "23I") == (1,3)+(2,4,6)*7, "drama groups", i)
    path = source(ORB, cpk)
    orb, status = parse_orb(path)
    require(status == "ok" and len(orb["stages"]) == 3 and len(orb["portals"]) == 5, ORB)
    refs = [s.replace("\\", "/") for s in paths_of(path.read_bytes())[0]]
    indices = {s["name"]:i for i, s in enumerate(orb["stages"])}
    scenes = [room_data(cpk, web, image, orb, refs, i, s, indices, messages)
              for i, s in enumerate(orb["stages"])]
    start, = [i for i, s in enumerate(scenes) if s["entry"]]
    outer, = [q for q in scenes[start]["portals"] if q["target"] is None]
    require(scenes[start]["home"] and outer["flags"] == 1, "entrance")
    for i, node in enumerate(scenes):
        for q in node["portals"]:
            if q["target"] is None:
                require(q is outer, "unbound portal")
                continue
            back, = [r for r in scenes[q["target"]]["portals"] if r["id"] == q["targetPortal"]]
            require(back["target"] == i and back["targetPortal"] == q["id"], "broken link", i)
    out = dict(schema=SCHEMA, source=ORB, round=9, start=start, entrance=outer["id"],
               scenes=scenes, homes=homes, gates=gates, unlock=unlock, world=world,
               messages={str(i):messages[i] for i in
                         (125,130,133,135,146,147,148,151,152,413,414,811,812)})
    put(web/"village/route.json", out, verify)
    return dict(scenes=len(scenes), homes=sum(map(len, homes.values())), unlock=unlock,
                points=len(world["points"]), entrance=outer["id"],
                spawn=sum(map(len, world["spawn"].values())),
                worldGates=sum(map(len, world["gates"].values())), gates=sum(map(len, gates.values())))


def verify(data_root=ROOT/"dump", web_root=ROOT/"web"):
    return run(data_root, web_root, True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", default=ROOT/"dump")
    parser.add_argument("--web-root", default=ROOT/"web")
    parser.add_argument("--verify", action="store_true")
    args = parser.parse_args()
    print("verified" if args.verify else "wrote", run(args.data_root, args.web_root, args.verify))
