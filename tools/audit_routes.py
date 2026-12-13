#!/usr/bin/env python3
"""Read-only checks against source ORB records, the legacy list and baked scenes.

Run from anywhere with python3 -I tools/audit_routes.py. See docs/37.
"""
from collections import Counter, defaultdict
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_routes as route  # noqa: E402
import orb_payload as orb   # noqa: E402


def require(condition, *context):
    if not condition:
        raise ValueError(context)


def check_chapter(c, chapter, old, library):
    name, code = chapter["chapter"], c["code"]
    path = route.source("Round/%s/%s.orb" % (code, name))
    data = path.read_bytes()
    paths, end = orb.paths_of(data)
    refs = [v.replace("\\", "/") for v in paths]
    nodes, error = orb.nodes_of(data[end:])
    require(not error, path, error)
    # Read raw path offsets directly, independently of parse_mapstage.
    stages = []
    for nd in nodes:
        if nd["kind"] == 21:
            b = nd["body"]
            base = 0x2c + 2 * b[0x2b]
            oi = orb.u16(b, base + 25)
            stages.append({
                "name": orb.name_slot(b, 8),
                "osb": refs[orb.u16(b, base + 23)].split("/")[-1],
                "oeb": refs[oi] if oi != 65535 else None,
                "entry": bool(b[base + 1]),
                "exit": (orb.u32(b, base + 29), orb.u32(b, base + 33)) == (4, 2),
                "ports": [],
            })
        elif nd["kind"] == 22:
            p, err = orb.parse_portal(nd)
            require(not err, err)
            stages[-1]["ports"].append(p)

    graph = c["scenes"]
    current = [(i, s) for i, s in enumerate(graph) if s["chapter"] == name]
    require(len(stages) == len(current), path, "stages")
    names = {s["name"]: i for s, (i, _) in zip(stages, current)}
    legacy = [s["osb"] for s in old if s["chapter"] == name]
    require(legacy == [Path(v).name for v in refs if v.lower().endswith(".osb")], path, "pool")
    keys = defaultdict(list)
    edges = set()
    count = Counter(chapters=1, nodes=len(stages), legacy=len(legacy))
    for src, (step, s) in zip(stages, current):
        keys[src["osb"]].append(step)
        require(s["stage"] == src["name"] and s["osb"] == src["osb"] and
                s["oeb"] == src["oeb"], path, step, "binding")
        for field, key in [("entry", "start"), ("exit", "goal")]:
            require(src[field] == s[field] == (chapter[key] == step), path, step, field)
        if s["entry"]:
            require(sum(p["flags"] == 1 for p in s["portals"]) == 1, path, "entry portal")
        scene = route.stage_data(library[s["id"].lower()]["dir"])
        width = scene["bounds"]["x2"]
        x0, _, x2, _ = scene["stage"]["rect"]
        floor = scene["stage"]["floor_y"] or 0
        old_spawns = scene["spawns"]
        count["legacy_spawn_refs_on_nodes"] += len(old_spawns)
        bad = [sp for sp in old_spawns if sp.get("source") != s["oeb"]]
        count["foreign_spawn_refs"] += len(bad)
        count["nodes_with_foreign_spawns"] += bool(bad)
        count["units"] += len(s["units"])
        mapped = {i: u for i, u in enumerate(s["units"]) if u["kind"]}
        count["mapped_units"] += len(mapped)
        count["mapped_rooms"] += bool(mapped)
        count["recommended_mapped_rooms"] += bool(mapped) and step in chapter["path"]
        expected = []
        for i, u in mapped.items():
            require(not u["npc"] and u["event"] is None, path, step, i, "non-enemy")
            require((u["x"] is None) == (u["y"] is None), path, step, i, "partial xy")
            count["mapped_missing_xy"] += u["x"] is None
            count["mapped_fixed"] += u["fixed"]
            count["mapped_count_estimate"] += u["count"]
            if u["fixed"] and u["x"] is not None and 0 <= u["x"] <= width:
                expected.append(i)
        require([v["unitIndex"] for v in s["spawns"]] == expected, path, step, "spawns")
        for sp in s["spawns"]:
            u = mapped[sp["unitIndex"]]
            require(all(sp[k] == u[k] for k in ("kind", "x", "y", "wave", "delay_frames")),
                    path, step, sp, "spawn data")
        count["fixed_spawns"] += len(expected)
        count["home"] += s["home"]
        require(len(src["ports"]) == len(s["portals"]), path, step, "portal count")
        active = []
        for p, r in zip(src["ports"], s["portals"]):
            require(r["id"] == p["name"] and r["targetPortal"] == p["target_portal"]
                    and r["target"] == names.get(p["target_stage"]), path, step, p)
            require(0 <= r["x"] <= width, path, r)
            count["portals"] += 1
            raw_x = r.get("rawX", r["x"])
            count["beyond_bounds_gt_1px"] += raw_x < -1 or raw_x > width + 1
            sx, sy = p["points"][0]
            lines = [v for v in scene["portals"] if v["id"] == r["id"]]
            require(len(lines) == 1 and [raw_x, r["y"]] == lines[0]["foot_scene"], path, r)
            differences = [(sx - x0 - x, sy - floor - y) for x, y in lines[0]["line_scene"]]
            def matches(k):
                return any(abs(dx - k * (x2 - x0)) <= .5 and abs(dy) <= .5
                           for dx, dy in differences)
            if matches(0):
                count["endpoint_exact"] += 1
            elif any(matches(k) for k in (-2, -1, 1, 2)):
                count["endpoint_tiled"] += 1
            else:
                count["endpoint_mismatch"] += 1
            j = r["target"]
            if j is not None:
                require(any(q["id"] == r["targetPortal"] and q["target"] == step and
                            q["targetPortal"] == r["id"] for q in graph[j]["portals"]),
                        path, step, r["id"], "reverse")
                edges.add((step, j))
                active.append(max(40, min(width - 40, r["x"])))
                count["directed"] += 1
        count["nodes_shared_x"] += len(active) != len(set(active))
    # Even allowing any MAPSTAGE carrying a repeated OSB, does a direct edge exist?
    for a, b in zip(legacy, legacy[1:]):
        count["legacy_transitions"] += 1
        count["legacy_possible_edges"] += any((x, y) in edges for x in keys[a] for y in keys[b])
    distances = {chapter["start"]: 0}
    for depth in range(len(stages)):
        next_steps = {j for i, j in edges if i in distances and j not in distances}
        if not next_steps:
            break
        distances.update({i: depth + 1 for i in next_steps})
    chain = chapter["path"]
    require(len(distances) == chapter["reachable"], path, "reachable")
    require(chain[0] == chapter["start"] and chain[-1] == chapter["goal"]
            and len(chain) == distances[chain[-1]] + 1
            and all(pair in edges for pair in zip(chain, chain[1:])), path, "chain")
    count["reachable"] += len(distances)
    count["recommended"] += len(chain)
    return count


def main():
    graph = json.loads(route.GRAPH.read_bytes())["chars"]
    legacy = json.loads(Path(route.OUT).read_bytes())["chars"]
    library = {s["id"].lower(): s for s in
               json.loads((route.SCENES / "stage_manifest.json").read_bytes())["scenes"]}
    require(set(graph) == set(legacy) == set(route.CHARS), "characters")
    total = Counter()
    for char, c in graph.items():
        require(c["code"] == route.CHARS[char] and
                [int(ch["chapter"].split("_")[0]) for ch in c["chapters"]] == list(range(1, 8)),
                char, "chapters")
        require(c["recommended"] == [i for ch in c["chapters"] for i in ch["path"]], char)
        for ch in c["chapters"]:
            total.update(check_chapter(c, ch, legacy[char]["scenes"], library))
    print(json.dumps(total, indent=2, sort_keys=True))
    require(not total["endpoint_mismatch"], "ORB/OSB portal coordinates differ")


if __name__ == "__main__":
    main()
