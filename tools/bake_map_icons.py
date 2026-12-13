#!/usr/bin/env python3
"""Bake the local battle-map atlas rectangles, cursor and room geometry. See docs/105."""
import argparse
from collections import Counter
import json
import math
from pathlib import Path
import struct
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import bake_hud as hud
from bake_cooking import load
from bake_heroes import pose, require
from bake_loot import put
from bake_transmute import source_reader
from build_routes import CHARS, source
from osb_stage_scene import floor_datum
from stage_placement_check import osb_probe, payload_nodes
import orb_payload as orb

ROOT = Path(__file__).resolve().parents[1] / "data"
SCHEMA = "odin-sphere-port/map-icons@1"


def frames(cpk):
    raw = source("GUI/HD_Maps.mpd", cpk).read_bytes()
    require(struct.unpack_from("<4s7I", raw) == (b"MPD\0", len(raw)-32, 32, 0, 59, 0, 0, 0), "MPD header")
    result = []
    for i, flags, left, top, right, bottom, u, v, s, t in struct.iter_unpack("<II4f4H", raw[32:]):
        require(i == len(result) and flags == 0 and 0 <= u < s <= 2048 and 0 <= v < t <= 1024, i)
        require(not ((u | v | s | t) & 1) and right-left == (s-u)/2 and bottom-top == (t-v)/2, i)
        result.append([u//2, v//2, (s-u)//2, (t-v)//2, int(left), int(top)])
    require(len(result) == 59 and result[52][:4] == [987,311,36,35], "map frame count/point")
    return result


def markers(cpk):
    _, _, db = load(cpk, "GUI", "Interface")
    tex = hud.ftx.decode_texture(source("GUI/SD_Interface.ftx",cpk).read_bytes())
    images = {}
    for i, name in ((598, "M_MARKER"), (599, "M_CURSOR")):
        o = db["obj"][i]
        require(o["name"] == name and o["track_no"] == (2 if i == 598 else 1), name)
        for k in range(2):
            layers = []
            for n in range(o["track_no"]):
                tr = db["track"][o["track_id"]+n]
                require(tr["time_sum"] == 60 and tr["b14"] == n, name)
                layers.extend(pose(db, db["time"][tr["time_id"]+k]))
            require({q["blend"] for q in layers} == {0,1}, name)
            for blend in (0,1):
                rows = [(q["dst"], q["uv"], q["tex"], q.get("color","#ffffffff"),
                         q.get("tint","#ffffffff")) for q in layers if q["blend"] == blend]
                result = hud.raster(tex, rows, 2)
                if blend:
                    # Additive black contributes no light, even for opaque
                    # source texels. Store the same premultiplied colour with
                    # minimum coverage, including on isolated SVG layers.
                    rgba = result[-1]
                    for j in range(0,len(rgba),4):
                        r,g,b,a = rgba[j:j+4]
                        peak = max(r,g,b)
                        rgba[j+3] = round(peak*a/255)
                        if peak:
                            for m,c in enumerate((r,g,b)):
                                rgba[j+m] = round(255*c/peak)
                images[f"{name}_{k}_{blend}"] = result
    return hud.pack(images)


def geometry(stage, node, texture):
    # 8139836c selects the MPD pair from the playfield dimensions. LoopStage
    # and PortalLock differ at four chapter bosses, so use the former here.
    left, top, right, bottom = stage["rect"].values()
    w, h = right-left, bottom-top
    require(w > 0 and h > 0, stage["name"], w, h)
    loop = bool(stage["flag_2a"])
    if stage["level_raw"] == 2:
        frame, size = 9, [64,64]
    elif loop:
        frame = int(w >= 4000) + int(w >= 8000)
        size = [(32,48,64)[frame]] * 2
    else:
        col = int(w >= 2000) + int(w >= 6000)
        frame = 3 + 3*int(h >= 2000) + col
        size = [(58,111,163)[col], 111 if h >= 2000 else 48]
    body = node["body"]
    at = orb.slot_start(body) - 65
    rotate, treasure = struct.unpack_from("<ff", body, at+37)
    item = orb.u32(body, at+57)
    require(math.isfinite(rotate) and math.isfinite(treasure), stage["name"])
    record = dict(texture=texture, frame=frame, size=size, rect=[round(a,4) for a in (left,top,right,bottom)],
                  rotate=round(rotate,5), treasure=round(treasure,5), flags=stage["extra_ids"],
                  hidden=bool(stage["flags"][5]), ports={})
    if item and loop and frame != 9:
        record["item"] = item
    return record


def stage_origin(path):
    # The port subtracts this datum when baking units, floors and the
    # player spawn. The original MPD projection expects unshifted positions.
    raw = path.read_bytes()
    nodes = payload_nodes(raw, osb_probe.parse_table(raw, str(path)))
    stage, = (n for n in nodes if n["kind"] == 5)
    left = struct.unpack_from("<f", stage["body"], 26)[0]
    floors = [struct.unpack_from("<4f", n["body"], 26) for n in nodes if n["kind"] == 8]
    datum = floor_datum(floors)
    if datum is None:
        datum = floors[0][1] if floors else 0
    return [round(left,3), round(datum,3)]


def collect(cpk, web):
    graph = json.loads((web/"scenes/route_graph.json").read_bytes())["chars"]
    rooms, origins = {}, {}
    for hero, code in CHARS.items():
        route = graph[hero]
        for chapter in route["chapters"]:
            rel = f"Round/{code}/{chapter['chapter']}.orb"
            raw = source(rel, cpk).read_bytes()
            refs, start = orb.paths_of(raw)
            nodes, err = orb.nodes_of(raw[start:])
            require(not err and nodes[1]["kind"] == 20, rel)
            texture = orb.u16(nodes[1]["body"], 28)
            require(texture < 8, rel, texture)
            linked = {s["stage"]: s for s in route["scenes"] if s["chapter"] == chapter["chapter"]}
            for node in nodes[2:]:
                if node["kind"] == 21:
                    stage, err = orb.parse_mapstage(node)
                    require(not err, rel, err)
                    room = linked[stage["name"]]
                    oeb = refs[stage["path_indices"]["oeb"]].replace("\\","/")
                    require(room["oeb"] == oeb and oeb not in rooms and
                            (room["levelRaw"],room["typeRaw"]) == (stage["level_raw"],stage["type_raw"]) and
                            room["anchor"] == [round(v,3) for v in stage["anchor"]], rel, oeb)
                    record = rooms[oeb] = geometry(stage,node,texture)
                    osb = refs[stage["path_indices"]["osb"]].replace("\\","/")
                    if osb not in origins:
                        origins[osb] = stage_origin(source(osb, cpk))
                    record["origin"] = origins[osb]
                else:
                    require(node["kind"] == 22, rel)
                    p, err = orb.parse_portal(node)
                    require(not err, rel, err)
                    q, = [q for q in room["portals"] if q["id"] == p["name"]]
                    # Use ORB coordinates. The route file uses the OSB door's
                    # floor, which need not be the same y on the paper map.
                    require(q["flags"] == p["portal_flags"] and (q["target"] is None) ==
                            (p["target_stage"] is None), oeb, p["name"])
                    pts = [[round(x,4),round(y,4)] for x,y in p["points"]]
                    record["ports"][q["id"]] = pts
    require(len(rooms) == 909 and sum(len(r["ports"]) for r in rooms.values()) == 2379, "routes")
    require(sum("item" in r for r in rooms.values()) == 317 and
            sum(bool(r["flags"]) for r in rooms.values()) == 179, "rewards/treasure")
    return rooms


def run(data_root=ROOT/"dump", web_root=ROOT/"web", verify=False):
    dump, web = Path(data_root), Path(web_root)
    cpk, out = dump/"cpk", web/"battle-map"
    read = source_reader(dump/"vpk/eboot.bin")
    require(read(0x815a144c,"<2H") == (0xf890,0x8c) and
            read(0x813983ea,"<2H") == (0xf8d0,0x20cc), "LoopStage / StageBattle")
    for address, frame in ((0x8139bdfc,20), (0x8139be04,21), (0x8139be08,22),
                           (0x8139bea0,30), (0x8139beb0,34), (0x813f3e56,35), (0x813f3e66,39)):
        require(read(address,"<H")[0] & 0xf8ff == 0x2000 + frame, hex(address))
    icons = frames(cpk)
    rooms = collect(cpk,web)
    sprites, atlas = markers(cpk)
    put(out/"markers.png", atlas, verify)
    for texture in range(8):
        path = source(f"GUI/SD_Maps{texture:02}.ftx", cpk)
        tex, = hud.ftx.decode_texture(path.read_bytes())
        require((tex["w"],tex["h"]) == (1024,512), path)
        put(out/f"{texture}.png", hud.png(1024,512,tex["img"]), verify)
    data = dict(schema=SCHEMA, rooms=rooms, frames=icons, markers=sprites,
                atlasSize=struct.unpack_from(">II",atlas,16))
    put(out/"manifest.json", data, verify)
    return dict(rooms=len(rooms), frames=len(icons), markers=len(sprites), textures=8,
                shapes=dict(sorted(Counter(r["frame"] for r in rooms.values()).items())))


def verify(data_root=ROOT/"dump", web_root=ROOT/"web"):
    return run(data_root, web_root, True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", default=ROOT/"dump", type=Path)
    parser.add_argument("--web-root", default=ROOT/"web", type=Path)
    parser.add_argument("--verify", action="store_true")
    args = parser.parse_args()
    print("verified" if args.verify else "wrote", run(args.data_root,args.web_root,args.verify))
