#!/usr/bin/env python3
"""Build the scene-specific NPC dialogue index from the local RE dump.

Run after text_export.py.  No game data is embedded in the tool.  See docs/35.
"""
import argparse
from collections import Counter, defaultdict
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from enemy_arrange import parse_oeb
from odb_dump import parse_odb
from orb_payload import parse_orb, paths_of
from osb_probe import parse_table
from stage_placement_check import payload_stage

ROOT = Path(__file__).resolve().parents[1]
CPK = ROOT / "data/dump/cpk"
TEXT = ROOT / "data/web/text"
OUT = TEXT / "story_events.json"
CODES = ("GWE", "COR", "MER", "OSW", "VEL")


def source(relative):
    relative = Path(str(relative).replace("\\", "/"))
    if relative.is_absolute() or ".." in relative.parts:
        raise ValueError("invalid game resource path %r" % str(relative))
    patched = CPK / "Odin2_PATCH1_RE" / relative
    return patched if patched.is_file() else CPK / "Odin2_RE" / relative


def dialogue(odb_path, units, left, width, entries):
    """One ODB groups all speaker tracks. Frame and duration are local to this ODB."""
    db = parse_odb(odb_path.read_bytes(), str(odb_path))
    lines = []
    for track in db["objects"]:
        for record in track["records"]:
            if record["type"] != 2:
                continue
            index = record["seq"]
            if not (0 <= index < len(entries) and entries[index]["id"] == index):
                raise ValueError("%s: unknown subtitle id %d" % (odb_path, index))
            lines.append({"id": index, "frame": record["frame"],
                          "dur": record["dur"], "speaker": track["name"]})
    if not units or not lines:
        raise ValueError("%s: missing trigger or subtitle" % odb_path)
    lines.sort(key=lambda line: line["frame"])
    # An explicit switch can point to a conversation with several actors. Keep
    # one event for that switch, not one copy per actor. Otherwise use the NPC.
    switches = [u for u in units if (u["name"] or "").lower().startswith(("dramaswitch", "switch"))]
    trigger = (switches or units)[0]
    x = trigger["x"] - left
    if not 0 <= x <= width:
        raise ValueError("%s: x=%s outside scene width %s" % (odb_path, x, width))
    return {"id": odb_path.stem, "x": round(x, 2), "trigger": trigger["name"], "lines": lines}


def story_stage(stage, paths, stats):
    refs = stage["path_indices"]
    sheet = stage["drama_sheet"]
    if (refs["fms"] is None) != (sheet is None):
        raise ValueError("inconsistent sheet at %s" % stage["name"])
    if not sheet:
        return None
    stats["sheet_nodes"] += 1
    table = "msgsheet/DramaMsg_" + sheet
    if paths[refs["fms"]] != table + ".fms":
        raise ValueError("sheet path mismatch: %s" % table)
    exported = json.loads((TEXT / "re" / (table + ".json")).read_text(encoding="utf-8"))
    if exported["table"] != table:
        raise ValueError("exported table mismatch: %s" % table)

    osb = source(paths[refs["osb"]])
    data = osb.read_bytes()
    rect, _ = payload_stage(data, parse_table(data, str(osb)))
    # Match osb_stage_scene.build(), not the MAPSTAGE rectangle (can differ).
    left, _, right, _ = rect
    oeb = source(paths[refs["oeb"]])
    arrange = parse_oeb(oeb.read_bytes(), str(oeb))
    triggers = defaultdict(list)
    for unit in arrange["units"]:
        if unit["event_index"] is not None:
            triggers[unit["event_index"]].append(unit)
    events = []
    for i, path in enumerate(arrange["paths"]):
        odb = source(path)
        if odb.stem in ("G6_1_2", "G6_1_4") and sheet != "GLOBAL":
            # These rooms carry different chapter sheets. Both Pooka ODBs
            # use line 5 of the same G6_1 source (also in DramaMsg_GLOBAL).
            # Do not switch tables for any other event in the room.
            shared = "msgsheet/DramaMsg_GLOBAL"
            rows = json.loads((TEXT/"re"/(shared+".json")).read_bytes())["entries"]
            event = dialogue(odb, triggers[i], left, right-left, rows)
            if (event["trigger"] != "vendor_pooka" or len(event["lines"]) != 1 or
                    event["lines"][0] != dict(id=5, frame=0, dur=113, speaker="vendor_pooka")):
                raise ValueError("unexpected shared vendor " + odb.stem)
            event["table"] = shared
            stats["shared"] += 1
        else:
            event = dialogue(odb, triggers[i], left, right-left, exported["entries"])
        events.append(event)
    if not events:
        return None
    events.sort(key=lambda e: e["x"])
    ids = [line["id"] for event in events for line in event["lines"]]
    stats.update(nodes=1, events=len(events), lines=len(ids))
    return {"id": osb.stem, "table": table, "entries": ids, "events": events}


def build():
    stats = Counter()
    chapters = {}
    ids = set()
    for code in CODES:
        chapters[code] = {}
        for orb_path in sorted((CPK / "Odin2_RE/Round" / code).glob("*.orb")):
            path = source(Path("Round") / code / orb_path.name)
            result, status = parse_orb(str(path))
            if status != "ok":
                raise ValueError("%s: %s" % (path, status))
            paths = [s.replace("\\", "/") for s in paths_of(path.read_bytes())[0]]
            chapter = chapters[code][path.stem] = {}
            stats["chapters"] += 1
            for stage in result["stages"]:
                stats["stages"] += 1
                story = story_stage(stage, paths, stats)
                if story:
                    name = stage["name"]
                    if name in chapter:
                        raise ValueError("%s: duplicate stage %s" % (path, name))
                    chapter[name] = story
                    ids.update((e.get("table",story["table"]), line["id"])
                               for e in story["events"] for line in e["lines"])
    stats["unique_lines"] = len(ids)
    return {"schema": "odin-sphere-port/story-events@1", "chapters": chapters}, stats


def verify(index, stats):
    """Regression counts and boundaries for the PCSG00524 dump."""
    expected = dict(chapters=35, stages=909, sheet_nodes=119, nodes=118,
                    events=249, lines=777, unique_lines=764, shared=5)
    if stats != expected:
        raise ValueError("unexpected coverage: %s" % stats)
    chapter = index["chapters"]["GWE"]["1_Valentine"]
    first = chapter["MAPSTAGE07"]
    if (first["table"] != "msgsheet/DramaMsg_GWE_REST1"
            or set(first["entries"]) != set(range(12))
            or chapter["MAPSTAGE05"]["entries"] != [12, 13, 14]
            or "MAPSTAGE22" in chapter
            or set(chapter["MAPSTAGE19"]["entries"]) != set(range(34))):
        raise ValueError("wrong GWE1 event partition")
    if json.loads(OUT.read_text(encoding="utf-8")) != index:
        raise ValueError("stale story_events.json, rebuild first")
    # Cross-check references across both original and patched files, including
    # non-route content. Every OEB event must be reachable from at least one unit.
    refs = Counter()
    for path in sorted(CPK.rglob("*.oeb")):
        arrange = parse_oeb(path.read_bytes(), str(path))
        linked = [u["event_index"] for u in arrange["units"] if u["event_index"] is not None]
        if set(linked) != set(range(len(arrange["paths"]))):
            raise ValueError("unreachable ODB path in %s" % path)
        refs.update(oeb_files=1, units=len(arrange["units"]), triggers=len(linked),
                    odb_paths=len(arrange["paths"]))
    for path in sorted(CPK.rglob("*.orb")):
        graph, status = parse_orb(str(path))
        if status != "ok":
            raise ValueError("%s: %s" % (path, status))
        paths = [s.replace("\\", "/") for s in paths_of(path.read_bytes())[0]]
        for stage in graph["stages"]:
            refs.update(ext for ext, i in stage["path_indices"].items() if i is not None)
            for i, ref in enumerate(stage["ids"]):
                ext = "mbs" if i % 2 == 0 else "ftx"
                if not paths[ref].lower().endswith("." + ext):
                    raise ValueError("unexpected resource pair in %s" % path)
                refs[ext + "_refs"] += 1
    print("all source references:", dict(refs))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify", action="store_true", help="check existing output without writing")
    args = parser.parse_args()
    index, stats = build()
    if args.verify:
        verify(index, stats)
    else:
        if not stats["events"]:
            raise ValueError("empty index, check data/dump/cpk")
        OUT.write_text(json.dumps(index, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print("story_events:", dict(stats))
    print("verified" if args.verify else "wrote", OUT.relative_to(ROOT))


if __name__ == "__main__":
    main()
