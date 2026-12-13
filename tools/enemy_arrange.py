#!/usr/bin/env python3
"""
OEB (EnemyArrange) / ORB (Round) 解析与导出（Odin Sphere Leifthrasir PSV）

OEB 实测布局（1087/1087 文件）：
  0x00 "OEB\\0"   0x04 u32=4   0x08/0x0c u32=0
  0x10 u32 n              ODB 事件文本路径数
  0x14 u32 pool_end       路径池结束偏移（相对 0x10）
  0x18 u32[n] 路径偏移    相对 0x10；n=0 时无此项
  pool_end_abs = 0x10 + pool_end；路径在 0x10 + off，NUL 结尾
  0x81 字节 prelude       从 pool_end_abs 起
  records                 从 pool_end_abs + 0x81 (129) 起，两种定长记录：
    0x13/0x88 unit  152 字节
    0x12/0x31 wave   65 字节
  文件尾 u32             通常 0；个别 0x1e（未解）

unit 152 字节字段（相对 unit 起点，高置信）：
  +0x04 u32 0x13         +0x08 u32 0x88
  +0x26 u8  mode (0/1/2)
  +0x27 u32 class id   +0x2b u32 变体   +0x81 u8 NPC 表选择，见 docs/37
  +0x30 u8 数量候选    +0x39 u8 固定位置候选
  +0x31 f32 x            +0x35 f32 y          （0,0 = 无位置）
  +0x42 u16 delay_frames （10/20/30/60/120/180/240/600，帧计，中置信）
  +0x44 f32 extra_x      （effect 类常有值，中置信）
  +0x69 u16 event_index  （本文件 ODB 路径索引，ffff 表示无事件）
  +0x82 u8  serial       （文件内递增序号）
  名字槽（NUL 结尾 ASCII）：+0x14（TREASURE/OBJ）、+0x71（角色/NPC）、
  +0x84（BULLET/FIREBREATH 等指令）；其余字段未解（低置信）。

wave 65 字节：
  +0x04 u32 0x12  +0x08 u32 0x31  +0x0c u32 本波 unit 数
  +0x26 u8 wave kind（1=普通；20/21=TREASURE；4/9/…未解）
  +0x33 char 名（TREASURE 波）

ORB：0x10 n；0x14 路径池结束（相对 0x10）；0x18 u32[n] 路径偏移（相对 0x10）。
路径池后为舞台图 payload（含 MAPSTAGE/PORTAL 名与浮点），本工具只取路径表。

产物 data/work/enemy_arrange/（不入库）：
  index.json          全库统计、id→观测名、文件清单（观测名混合两张注册表，不用于绑定）
  oeb/<pkg>/<rel>.json   每个 OEB 的 units/waves/paths
  rounds/<pkg>/<name>.json 每个 ORB 的路径池顺序与 oeb 引用
  scene_spawns.json   历史路径池配对草案，关卡绑定使用 build_routes.py --graph

复现：python3 -I tools/enemy_arrange.py [dump_root] [out_root]
"""

import glob
import json
import os
import re
import struct
import sys

MAGIC_OEB = b"OEB\0"
MAGIC_ORB = b"ORB\0"
UNIT_SIZE = 152
WAVE_SIZE = 65
PRELUDE_SIZE = 129
NAME_SLOTS = (0x14, 0x71, 0x84)

# name slot -> layout family, used only as documentation in output
NAME_SLOT_FAMILY = {0x14: "object", 0x71: "character", 0x84: "command"}


def _u32(d, o):
    return struct.unpack_from("<I", d, o)[0]


def _paths(d):
    """Header + NUL-terminated path pool shared by OEB/ORB."""
    n = _u32(d, 0x10)
    pool_end = 0x10 + _u32(d, 0x14)
    offsets = [_u32(d, 0x18 + 4 * i) for i in range(n)]
    paths = []
    for off in offsets:
        st = 0x10 + off
        en = d.index(0, st)
        paths.append(d[st:en].decode("latin1"))
    if n and max(0x10 + off + 1 for off in offsets) > pool_end:
        raise ValueError("path pool overruns declared end")
    return paths, pool_end


def _name_at(rec, slot):
    """Return slot name if a clean NUL-terminated printable run starts there."""
    if slot >= len(rec):
        return None
    if slot and 0x20 <= rec[slot - 1] <= 0x7E:
        return None  # run is a continuation of field bytes, not a string start
    end = rec.find(b"\0", slot)
    if end < 0 or not 3 <= end - slot <= 31:
        return None
    s = rec[slot:end]
    if not re.fullmatch(rb"[A-Za-z_][A-Za-z0-9_]*", s):
        return None
    return s.decode("ascii")


def _unit_name(rec):
    for slot in NAME_SLOTS:
        nm = _name_at(rec, slot)
        if nm:
            return nm, slot
    return None, None


def parse_oeb(d, src="?"):
    if d[:4] != MAGIC_OEB:
        raise ValueError("%s: no OEB magic" % src)
    paths, pool_end = _paths(d)
    prelude = d[pool_end:pool_end + PRELUDE_SIZE]
    if len(prelude) != PRELUDE_SIZE:
        raise ValueError("%s: truncated prelude" % src)
    if _u32(prelude, 0x00) != 4 or _u32(prelude, 0x04) != 0x12:
        raise ValueError("%s: unexpected prelude" % src)
    # prelude counts: 0x2a = wave count (units in wave 0 + later wave records),
    # 0x4c = wave-0 unit count.
    wave_count = _u32(prelude, 0x2A)
    wave0_units = _u32(prelude, 0x4C)

    pos = pool_end + PRELUDE_SIZE
    records = []
    while pos + 9 <= len(d) - 4:
        kind = _u32(d, pos + 4)
        sub = _u32(d, pos + 8)
        if kind == 0x13 and sub == 0x88:
            records.append(("unit", pos, UNIT_SIZE))
            pos += UNIT_SIZE
        elif kind == 0x12 and sub == 0x31:
            records.append(("wave", pos, WAVE_SIZE))
            pos += WAVE_SIZE
        else:
            raise ValueError("%s: unknown record kind %#x/%#x at %#x"
                             % (src, kind, sub, pos))
    if pos + 4 != len(d):
        raise ValueError("%s: record walk ends at %#x, file %#x"
                         % (src, pos, len(d)))

    units = []
    waves = []
    wave_idx = 0
    for kind, rp, size in records:
        rec = d[rp:rp + size]
        if kind == "unit":
            x, y = struct.unpack_from("<ff", rec, 0x31)
            name, slot = _unit_name(rec)
            event = struct.unpack_from("<H", rec, 0x69)[0]
            if event != 0xffff and event >= len(paths):
                raise ValueError("%s: invalid ODB index %d at %#x" % (src, event, rp))
            if rec[0x81] > 1 or rec[0x39] > 1:
                raise ValueError("%s: invalid NPC/position flag at %#x" % (src, rp))
            units.append({
                "wave": wave_idx,
                "class_id": _u32(rec, 0x27),
                "variant": _u32(rec, 0x2b),
                "npc": bool(rec[0x81]),
                "count": rec[0x30],
                "fixed": bool(rec[0x39]),
                "mode": rec[0x26],
                "x": x,
                "y": y,
                "delay_frames": struct.unpack_from("<H", rec, 0x42)[0],
                "extra_x": struct.unpack_from("<f", rec, 0x44)[0],
                "event_index": None if event == 0xffff else event,
                "serial": rec[0x82],
                "name": name,
                "name_slot": NAME_SLOT_FAMILY.get(slot),
            })
        else:
            wave_idx += 1
            count = _u32(rec, 0x0C)
            waves.append({
                "wave": wave_idx,
                "count": count,
                "kind": rec[0x26],
                "name": _name_at(rec, 0x33),
            })
    if wave_idx + 1 != wave_count:
        raise ValueError("%s: wave count %d != prelude %d"
                         % (src, wave_idx + 1, wave_count))
    if units and units[0]["wave"] != 0:
        raise ValueError("%s: first record is not a wave-0 unit" % src)
    first_wave_units = sum(1 for u in units if u["wave"] == 0)
    if first_wave_units != wave0_units:
        raise ValueError("%s: wave-0 units %d != prelude %d"
                         % (src, first_wave_units, wave0_units))
    # each wave record's count must match the units that follow it
    for w in waves:
        following = [u for u in units if u["wave"] == w["wave"]]
        if len(following) != w["count"]:
            raise ValueError("%s: wave %d count %d != units %d"
                             % (src, w["wave"], w["count"], len(following)))

    return {
        "source": src,
        "paths": paths,
        "prelude": {
            "version": _u32(prelude, 0x00),
            "waves": wave_count,
            "wave0_units": wave0_units,
            "flag_0x66": struct.unpack_from("<H", prelude, 0x66)[0],
        },
        "trailer_u32": _u32(d, len(d) - 4),
        "units": units,
        "waves": waves,
    }


def parse_orb(d, src="?"):
    if d[:4] != MAGIC_ORB:
        raise ValueError("%s: no ORB magic" % src)
    paths, pool_end = _paths(d)
    refs = [p.replace("\\", "/") for p in paths]
    return {
        "source": src,
        "paths": refs,
        "pool_end": pool_end,
        "payload_bytes": len(d) - pool_end,
        "scenes": _scene_chain(refs),
    }


def _scene_chain(refs):
    """Split an ORB path list into ordered scenes.

    A scene starts at an .osd (source path) or an .osb (stage); each .oeb
    belongs to the most recent .osb.  The first .oed is the round-level
    arrange definition (not shipped in this dump).
    """
    scenes = []
    cur = None
    for r in refs:
        low = r.lower()
        base = r.split("/")[-1]
        if low.endswith(".oed") and not scenes and cur is None:
            continue  # stored separately in paths[]
        if low.endswith(".osd"):
            cur = {"osd": base, "osb": None, "oeb": [], "resources": []}
            scenes.append(cur)
        elif low.endswith(".osb"):
            if cur is None:
                cur = {"osd": None, "osb": None, "oeb": [], "resources": []}
                scenes.append(cur)
            if cur["osb"] is None:
                cur["osb"] = base
            else:  # second stage variant in the same scene block
                cur = {"osd": None, "osb": base, "oeb": [], "resources": []}
                scenes.append(cur)
        elif low.endswith(".oeb"):
            if cur is None:
                cur = {"osd": None, "osb": None, "oeb": [], "resources": []}
                scenes.append(cur)
            cur["oeb"].append(r)
        elif low.endswith((".mbs", ".ftx")):
            if cur is not None:
                cur["resources"].append(base)
    return scenes


def _rel_under(path, key):
    """Path suffix after key (e.g. EnemyArrange/MER/x.oeb -> MER/x.oeb)."""
    p = path.replace("\\", "/")
    i = p.find(key)
    return p[i + len(key):] if i >= 0 else None


def _scan(root, ext):
    return sorted(glob.glob(os.path.join(root, "**", "*." + ext), recursive=True))


def main(argv):
    if len(argv) > 3 or any(arg.startswith("-") for arg in argv[1:]):
        print("usage: python3 -I tools/enemy_arrange.py [dump_root] [out_root]")
        return 0 if argv[1:] in (["-h"], ["--help"]) else 2
    dump = argv[1] if len(argv) > 1 else "data/dump/cpk"
    out = argv[2] if len(argv) > 2 else "data/work/enemy_arrange"
    oeb_files = _scan(dump, "oeb")
    orb_files = _scan(dump, "orb")
    if not oeb_files or not orb_files:
        print("Missing OEB or ORB inputs in %s. No output written." % dump, file=sys.stderr)
        return 2

    oeb_map = {}   # rel path under EnemyArrange -> parsed
    failures = []
    for p in oeb_files:
        src = p.split("/cpk/")[-1]
        try:
            rec = parse_oeb(open(p, "rb").read(), src)
            rel = _rel_under(src, "EnemyArrange/")
            if rel is None:
                raise ValueError("not under EnemyArrange/")
            rec["package"] = src.split("/")[0]
            rec["rel"] = rel
            oeb_map.setdefault(rel, []).append(rec)
        except Exception as e:
            failures.append({"source": src, "error": str(e)})

    # choose one candidate per rel path: PATCH1_RE overrides RE
    oeb_use = {}
    for rel, recs in oeb_map.items():
        recs.sort(key=lambda r: 0 if "PATCH" in r["package"] else 1)
        oeb_use[rel] = recs[0]

    rounds = []
    round_failures = []
    ref_missing = []
    for p in orb_files:
        src = p.split("/cpk/")[-1]
        try:
            rec = parse_orb(open(p, "rb").read(), src)
        except Exception as e:
            round_failures.append({"source": src, "error": str(e)})
            continue
        rec["rel"] = _rel_under(src, "Round/") or src.split("/", 1)[-1]
        for sc in rec["scenes"]:
            for r in sc["oeb"]:
                rel = _rel_under(r, "EnemyArrange/")
                if rel is None or rel not in oeb_use:
                    ref_missing.append({"orb": rec["rel"], "oeb": r})
        rounds.append(rec)

    # ---- outputs -----------------------------------------------------
    os.makedirs(out, exist_ok=True)
    id_names = {}
    total_units = 0
    total_waves = 0
    for rel, rec in oeb_use.items():
        rel_dir = os.path.join(out, "oeb", rel)
        os.makedirs(os.path.dirname(rel_dir), exist_ok=True)
        with open(rel_dir + ".json", "w") as f:
            json.dump(rec, f, indent=1)
        total_units += len(rec["units"])
        total_waves += len(rec["waves"])
        for u in rec["units"]:
            if u["name"]:
                id_names.setdefault(u["class_id"], {}).setdefault(u["name"], 0)
                id_names[u["class_id"]][u["name"]] += 1

    for rec in rounds:
        rel = os.path.join(out, "rounds", rec["rel"])
        os.makedirs(os.path.dirname(rel), exist_ok=True)
        with open(rel + ".json", "w") as f:
            json.dump(rec, f, indent=1)

    # stage-space spawn draft, one entry per ORB scene
    scenes_out = []
    seen = set()
    for rec in rounds:
        for sc in rec["scenes"]:
            if not sc["osb"] or not sc["oeb"]:
                continue
            for oeb_ref in sc["oeb"]:
                rel = _rel_under(oeb_ref, "EnemyArrange/")
                oeb = oeb_use.get(rel)
                if not oeb:
                    continue
                key = (rec["rel"], sc["osb"], rel)
                if key in seen:
                    continue
                seen.add(key)
                spawns = []
                for u in oeb["units"]:
                    spawns.append({
                        "x": round(u["x"], 4),
                        "y": round(u["y"], 4),
                        "has_position": not (u["x"] == 0 and u["y"] == 0),
                        "class_id": u["class_id"],
                        "variant": u["variant"],
                        "npc": u["npc"],
                        "count": u["count"],
                        "fixed": u["fixed"],
                        "event_index": u["event_index"],
                        "mode": u["mode"],
                        "name": u["name"],
                        "delay_frames": u["delay_frames"],
                        "wave": u["wave"],
                        "space": "stage",
                        "confidence": {
                            "x": "high" if (u["x"] or u["y"]) else "none",
                            "y": "high" if (u["x"] or u["y"]) else "none",
                            "class_id": "high",
                            "mode": "low", "name": "high" if u["name"] else "none",
                            "delay_frames": "medium",
                        },
                    })
                encounters = []
                for w in oeb["waves"]:
                    encounters.append({
                        "wave": w["wave"],
                        "kind": w["kind"],
                        "name": w["name"],
                        "spawns": [i for i, u in enumerate(oeb["units"])
                                   if u["wave"] == w["wave"]],
                    })
                encounters.insert(0, {
                    "wave": 0, "kind": None, "name": None,
                    "spawns": [i for i, u in enumerate(oeb["units"])
                               if u["wave"] == 0],
                })
                scenes_out.append({
                    "round": rec["rel"],
                    "scene": sc["osb"][:-4] if sc["osb"] else None,
                    "osb": sc["osb"],
                    "oeb": oeb_ref,
                    "space": "stage",
                    "spawns": spawns,
                    "encounters": encounters,
                })
    with open(os.path.join(out, "scene_spawns.json"), "w") as f:
        json.dump(scenes_out, f, indent=1)

    # ---- coordinate cross-check against parsed OSB stage rects ----------
    rects = {}
    payload_dir = os.path.join(os.path.dirname(out), "osb_payload")
    for p in glob.glob(os.path.join(payload_dir, "*.json")):
        try:
            rect = json.load(open(p)).get("stage_rect")
        except ValueError:
            continue
        if rect:
            rects[os.path.basename(p)[:-5]] = rect
    stats = {}
    if rects:
        round_rect = {}
        for s in scenes_out:
            r = rects.get(s["scene"])
            if r:
                u = round_rect.setdefault(s["round"], dict(r))
                u["x1"] = min(u["x1"], r["x1"])
                u["x2"] = max(u["x2"], r["x2"])
                u["y1"] = min(u["y1"], r["y1"])
                u["y2"] = max(u["y2"], r["y2"])
        for label, pick in (("paired_stage_rect", "scene"), ("round_union_rect", "round")):
            inside = checked = 0
            for s in scenes_out:
                r = rects.get(s["scene"]) if pick == "scene" else round_rect.get(s["round"])
                if not r:
                    continue
                for u in s["spawns"]:
                    if not u["has_position"]:
                        continue
                    checked += 1
                    inside += (r["x1"] <= u["x"] <= r["x2"]
                               and r["y1"] <= u["y"] <= r["y2"])
            stats[label] = {
                "spawns_with_position": checked,
                "inside": inside,
                "pct": round(100 * inside / checked, 2) if checked else None,
            }

    index = {
        "dump": dump,
        "oeb_files": len(oeb_files),
        "oeb_unique_rel": len(oeb_use),
        "oeb_files_parsed": len(oeb_files) - len(failures),
        "oeb_failures": failures,
        "orb_files": len(orb_files),
        "orb_files_parsed": len(rounds),
        "orb_failures": round_failures,
        "units": total_units,
        "waves": total_waves,
        "orb_oeb_refs_missing": ref_missing,
        "class_ids": {
            str(k): {
                "units": sum(v.values()),
                "names": dict(sorted(v.items(), key=lambda kv: -kv[1])),
            } for k, v in sorted(id_names.items())
        },
        "oeb": [{"rel": r, "package": o["package"],
                 "units": len(o["units"]), "waves": len(o["waves"]),
                 "trailer": o["trailer_u32"]} for r, o in sorted(oeb_use.items())],
        "rounds": [{"rel": r["rel"], "scenes": len(r["scenes"]),
                    "oeb": sum(len(s["oeb"]) for s in r["scenes"])}
                   for r in rounds],
        "scene_spawns": len(scenes_out),
        "osb_validation": stats,
    }
    with open(os.path.join(out, "index.json"), "w") as f:
        json.dump(index, f, indent=1)

    print("oeb: %d files, %d unique rel, %d failed"
          % (len(oeb_files), len(oeb_use), len(failures)))
    print("orb: %d files, %d failed, %d oeb refs missing"
          % (len(orb_files), len(round_failures), len(ref_missing)))
    print("units: %d, waves: %d, scene_spawns: %d"
          % (total_units, total_waves, len(scenes_out)))
    print("class ids: %s" % ", ".join(
        "%d=%s" % (k, v["names"] and list(v["names"])[0] or "?")
        for k, v in sorted(((int(k), v) for k, v in index["class_ids"].items()))
        if v["names"]))
    for k, v in stats.items():
        print("osb check %s: %d/%d = %s%%" % (k, v["inside"],
                                              v["spawns_with_position"], v["pct"]))
    print("out: %s" % out)
    return 0 if not failures and not round_failures and not ref_missing else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
