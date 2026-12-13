#!/usr/bin/env python3
"""
build_routes.py — 五主角兼容线性列表与独立的 ORB 舞台图

输出 data/web/scenes/routes.json：
  {chars: {gwen: {code:"GWE", scenes:[{id,osb,chapter}]}}}

兼容列表按 ORB 路径池顺序，供 ?route=gwen&step=N 浏览，不能代表实际连接。
--graph 从原始 ORB 的 MAPSTAGE/PORTAL 构建 route_graph.json。与 --verify
组合可重解原始文件逐字段核验，见 docs/37。
"""

import argparse
from collections import deque
from functools import lru_cache
import glob
import json
import os
import re
import sys
import struct
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import enemy_arrange  # noqa: E402
import enemy_registry  # noqa: E402
import orb_payload    # noqa: E402
import osb_probe  # noqa: E402
from stage_placement_check import payload_nodes  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ROUNDS = os.path.join(ROOT, "data/work/enemy_arrange/rounds")
OUT = os.path.join(ROOT, "data/web/scenes/routes.json")
CHARS = {"gwen": "GWE", "cornelius": "COR", "mercedes": "MER",
         "oswald": "OSW", "velvet": "VEL"}
SCENES = Path(OUT).parent
GRAPH = SCENES / "route_graph.json"
DUMP = Path(ROOT) / "data/dump/cpk"


def packs(dump):
    return Path(dump) / "Odin2_PATCH1_RE", Path(dump) / "Odin2_RE"


def source(rel, dump=DUMP):
    """The patch overrides individual files, including one whole chapter."""
    if rel.startswith("/") or ".." in rel.split("/"):
        raise ValueError(rel)
    for pack in packs(dump):
        if (pack / rel).is_file():
            return pack / rel
    raise FileNotFoundError(rel)


@lru_cache(maxsize=None)
def stage_data(directory):
    # Only keep metadata. The full set of layers is hundreds of MB.
    scene = json.loads((SCENES / directory / "scene.json").read_bytes())
    return {k: scene[k] for k in ("id", "stage", "bounds", "portals", "spawns")}


@lru_cache(maxsize=None)
def door_types(family, filename):
    # OSB kind 11: the final float in the body is Param0. PortalType is a
    # separate dword at the start of its eight-byte trailer, not an ORB flag.
    path = source("Stage/" + family + "/" + filename)
    data = path.read_bytes()
    result = {}
    for node in payload_nodes(data, osb_probe.parse_table(data, path)):
        if node["kind"] != 11:
            continue
        body = node["body"]
        name = body[8:24].split(b"\0", 1)[0].decode("ascii") or "PORTAL%02d" % len(result)
        kind, = struct.unpack_from("<I", node["tail"])
        if name in result or len(body) != 46 or kind > 4:
            raise ValueError((path, name, kind, len(body)))
        result[name] = kind
    return result


def stage_units(oeb, x0, y0, dump=DUMP):
    if not oeb:
        return []
    data = enemy_arrange.parse_oeb(source(oeb, dump).read_bytes(), oeb)
    units = []
    for u in data["units"]:
        # (0,0) represents no explicit position, not the OSB stage origin.
        positioned = u["x"] != 0 or u["y"] != 0
        units.append({"classId": u["class_id"], "mode": u["mode"], "wave": u["wave"],
                      "delay_frames": u["delay_frames"], "name": u["name"],
                      "event": u["event_index"], "kind": enemy_registry.enemy_kind(u),
                      "npc": u["npc"], "variant": u["variant"], "count": u["count"],
                      "fixed": u["fixed"],
                      "x": round(u["x"] - x0, 3) if positioned else None,
                      "y": round(u["y"] - y0, 3) if positioned else None})
    return units


def portal_record(p, scene, indices, wraps):
    # Keep the exact named OSB endpoint. Web play currently uses one tile
    # and a bounded player, so mark any horizontal projection explicitly.
    lines = [v for v in scene["portals"] if v["id"] == p["name"]]
    if len(lines) != 1:
        raise ValueError((scene["id"], p["name"], "OSB line count", len(lines)))
    raw_x, y = lines[0]["foot_scene"]
    width = scene["bounds"]["x2"]
    x = raw_x
    if not 0 <= raw_x <= width:
        x = (raw_x % width if wraps and abs(raw_x - width) > 0.5
             else max(0, min(raw_x, width)))
    target = p["target_stage"]
    return {"id": p["name"], "x": round(x, 3), "y": y,
            **({"rawX": raw_x} if raw_x != x else {}),
            "target": indices[target] if target else None,
            "targetPortal": p["target_portal"], "flags": p["portal_flags"]}


def shortest_paths(scenes, start):
    paths = {start: [start]}
    queue = deque([start])
    while queue:
        i = queue.popleft()
        # Preserve every reciprocal link. At equal distance prefer ordinary
        # thresholds over the high end of a vertical opening (Ringford).
        for portal in sorted(scenes[i]["portals"], key=lambda p: p.get("portalType") == 4):
            target = portal["target"]
            if target is not None and target not in paths:
                paths[target] = paths[i] + [target]
                queue.append(target)
    return paths


def append_chapter(scenes, path, library):
    orb, status = orb_payload.parse_orb(str(path))
    if status != "ok":
        raise ValueError((path, status))
    refs = [s.replace("\\", "/") for s in orb_payload.paths_of(path.read_bytes())[0]]
    indices = {s["name"]: len(scenes) + i for i, s in enumerate(orb["stages"])}
    if len(indices) != len(orb["stages"]):
        raise ValueError((path, "duplicate stage"))
    # The same OSB may be reused with several distinct arrangements in one chapter.
    for i, s in enumerate(orb["stages"]):
        ids = s["path_indices"]
        osb = Path(refs[ids["osb"]]).name
        oeb = refs[ids["oeb"]] if ids["oeb"] is not None else None
        manifest = library[osb[:-4].lower()]
        scene = stage_data(manifest["dir"])
        types = door_types(manifest["family"], manifest["source"])
        if scene["id"].lower() != osb[:-4].lower():
            raise ValueError((osb, scene["id"]))
        portals = [portal_record(p, scene, indices, s["flags"][0])
                   for p in orb["portals"] if p["stage_index"] == i]
        for portal in portals:
            portal["portalType"] = types[portal["id"]]
        units = stage_units(oeb, scene["stage"]["rect"][0], scene["stage"]["floor_y"] or 0)
        scenes.append({
            "id": scene["id"], "osb": osb, "chapter": path.stem, "stage": s["name"],
            "anchor": [round(v, 3) for v in s["anchor"]],
            "drama_sheet": s["drama_sheet"], "oeb": oeb,
            "entry": bool(s["flags"][1]), "home": bool(s["flags"][2]),
            "exit": (s["type_raw"], s["level_raw"]) == (4, 2),
            "typeRaw": s["type_raw"], "levelRaw": s["level_raw"],
            "spawns": enemy_registry.fixed_spawns(units, scene["bounds"]["x2"]),
            "units": units, "portals": portals,
        })
    start, = [i for i in indices.values() if scenes[i]["entry"]]
    goal, = [i for i in indices.values() if scenes[i]["exit"]]
    for i in indices.values():
        for p in scenes[i]["portals"]:
            if p["target"] is None:
                continue
            peer, = [q for q in scenes[p["target"]]["portals"] if q["id"] == p["targetPortal"]]
            if peer["target"] != i or peer["targetPortal"] != p["id"]:
                raise ValueError((path, i, p["id"], "non-reciprocal portal"))
    paths = shortest_paths(scenes, start)
    return {"chapter": path.stem, "start": start, "goal": goal, "method": "bfs",
            "path": paths[goal], "reachable": len(paths)}


def build_graph(check=False):
    library = {s["id"].lower(): s for s in
               json.loads((SCENES / "stage_manifest.json").read_bytes())["scenes"]}
    chars = {}
    for char, code in CHARS.items():
        scenes, chapters, recommended = [], [], []
        names = {p.name for pack in packs(DUMP) for p in (pack / "Round" / code).glob("*.orb")}
        for n in range(1, 8):
            name, = [name for name in names if name.startswith(str(n) + "_")]
            chapter = append_chapter(scenes, source("Round/" + code + "/" + name), library)
            chapters.append(chapter)
            recommended.extend(chapter["path"])
        chars[char] = {"code": code, "scenes": scenes, "chapters": chapters,
                       "recommended": recommended}
        print("%-10s %d nodes, %d reachable, %d on shortest paths" %
              (char, len(scenes), sum(x["reachable"] for x in chapters), len(recommended)))
    graph = {"schema": "odin-sphere-port/route-graph@1", "chars": chars}
    if check:
        if json.loads(GRAPH.read_bytes()) != graph:
            raise ValueError("route_graph.json differs from source. Rebuild with --graph")
        print("VERIFY: graph OK")
    else:
        temp = GRAPH.with_suffix(".json.tmp")
        temp.write_text(json.dumps(graph, ensure_ascii=False, allow_nan=False, separators=(",", ":")),
                        encoding="utf-8")
        temp.replace(GRAPH)
    return graph


def build():
    chars = {}
    for char, code in CHARS.items():
        scenes = []
        files = sorted(glob.glob(os.path.join(ROUNDS, code, "*.orb.json")),
                       key=lambda p: int(re.search(r"(\d+)_", os.path.basename(p)).group(1)))
        for f in files:
            chapter = os.path.basename(f).replace(".orb.json", "")
            for s in json.load(open(f))["scenes"]:
                osb = s.get("osb") or ""
                if not osb:
                    continue
                scenes.append({"id": os.path.splitext(osb)[0],
                               "osb": osb, "chapter": chapter})
        chars[char] = {"code": code, "scenes": scenes}
        print("%-10s %s: %d scenes, start=%s" % (char, code, len(scenes),
                                                  scenes[0]["id"] if scenes else "-"))
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    json.dump({"schema": "odin-sphere-port/routes@1", "chars": chars},
              open(OUT, "w"), ensure_ascii=False, separators=(",", ":"))
    return chars


def verify():
    r = json.load(open(OUT))
    lib = {s["id"].lower(): s for s in
           json.load(open(os.path.join(ROOT, "data/web/scenes/stage_manifest.json")))["scenes"]}
    for char, c in r["chars"].items():
        assert c["scenes"], char
        missing = [s["id"] for s in c["scenes"] if s["id"].lower() not in lib]
        assert not missing, (char, missing[:5])
    print("VERIFY: routes OK, %d chars, %d steps"
          % (len(r["chars"]), sum(len(c["scenes"]) for c in r["chars"].values())))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--graph", action="store_true")
    parser.add_argument("--verify", action="store_true")
    args = parser.parse_args()
    if args.graph:
        build_graph(args.verify)
    elif args.verify:
        verify()
    else:
        build()
