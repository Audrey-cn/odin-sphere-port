#!/usr/bin/env python3
"""Export RE merchant placements and native stock from the local game. See docs/86."""
import argparse
from collections import Counter, defaultdict
from hashlib import sha256
import json
from pathlib import Path
import struct
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import bake_cooking as cooking
import bake_garden as garden
import bake_powers as powers
from bake_finale import IMAGE
from bake_heroes import RIGS as HEROES, motion, require
from bake_loot import parse_mbs, publish, put, texture_set
from build_routes import source
from eboot_extract import parse
from enemy_arrange import parse_oeb, _paths, PRELUDE_SIZE, UNIT_SIZE, WAVE_SIZE
import orb_payload as op

ROOT = Path(__file__).resolve().parents[1]/"data"
SCHEMA = "odin-sphere-port/shops@1"
ACTIONS = "odin-sphere-port/shop-actions@1"
RIGS = {(35, 0):"npc_vendera", (36, 0):"npc_ghost_vender", (37, 0):"npc_goblin_vender",
        (38, 0):"npc_npc01", (38, 1):"npc_npc02",
        (39, 0):"npc_pooka_vender", (39, 1):"npc_pooka_vender02"}
BOX_ACTIONS = {"idle": ("IDLE_0", 1), "open": ("OPEN", 36),
               "opened": ("IDLE_1", 1), "close": ("CLOSE", 34)}


def box_bank(cpk, out, verify):
    path = source("Character/RESD_Itembox.mbs", cpk)
    ftx = source("Character/SD_Itembox.ftx", cpk)
    body = path.read_bytes()
    sections = parse_mbs(body, path.name)["sect"]
    animation = {}
    for name, (origin, frames) in BOX_ACTIONS.items():
        obj, = [v for v in sections["obj"] if v["name"] == origin]
        # Each track label selects one regional model. Combining all eight
        # tracks as one actor would draw eight chests in the same position.
        labels = {}
        for i in range(obj["track_id"], obj["track_id"]+obj["track_no"]):
            labels[sections["track"][i]["b14"]] = i
        require(len(labels) == obj["track_no"] and sorted(labels) == list(range(8)), origin)
        for variant, index in labels.items():
            key = f"{name.upper()}_{variant}"
            clip = motion(body, sections, dict(obj, track_id=index, track_no=1, main=0))
            require(clip[0]["frames"] == frames and all(s["layers"] for s in clip[0]["segs"]), key)
            animation[key] = clip
    animation["IDLE"] = animation["IDLE_0"]
    bank = publish(out, "item_box", path, ftx, animation, texture_set(ftx), verify)
    bank["dir"] = "shops/item_box"
    del bank["releaseFrames"]
    return bank


def walk_back(cpk, web, image, hero, verify):
    # The same vtable +0x1c0 dispatch used by HT_EAT maps the vendor
    # interaction at 0x81335444 to a separate, non-looping backward step.
    request = powers.immediate(image, 0x81335444)
    table = cooking.DINING[hero]
    require(request == 0x4e5a and powers.half(image, table-4) == 0xe8df, hero, "walk dispatch")
    case = powers.jump(image, table, request-0x4e21)
    src, body, section = cooking.load(cpk, "Character", HEROES[hero][0])
    if hero == "cornelius":
        # 0x812f3886 tests actor+0x1138 bit 5. Export the regular form.
        require(case == 0x812f3886 and section["obj"][powers.immediate(image, case+20)]["name"]
                == "S_WALK_BACK", hero, "alternate walk")
        case += 14
    idx = powers.immediate(image, case)
    obj = section["obj"][idx]
    require(obj["name"] == "WALK_BACK", hero, idx)
    base = garden.shared(cpk, web, "heroes", hero, body)
    clip, hit = garden.motion(body, section, obj)
    track = section["track"][obj["track_id"]+obj["main"]]
    require(clip["frames"] == track["time_sum"] and clip["endFrame"] == track["s0c"]
            and clip["loopStart"] == -1, hero, "walk duration")
    require(max(len(s["layers"]) for s in clip["segs"]) <= base["maxLayers"], hero, "walk layers")
    anims = dict(WALK_BACK=clip)
    powers.validate_poses(hero, web/"heroes"/hero, base["textures"], anims)
    pack = dict(schema=ACTIONS, src=src, fps=60, indices=dict(WALK_BACK=idx),
                anims=anims, actions=dict(WALK_BACK=hit))
    put(web/"shops"/(hero+".json"), pack, verify)


def native(root):
    return read_stock((root/"vpk/eboot.bin").read_bytes())


def read_stock(image):
    require(sha256(image).hexdigest() == IMAGE, "unsupported executable")
    segments = parse(image)[3]

    def read(addr, fmt):
        for seg in segments:
            offset = addr - seg["vaddr"]
            if 0 <= offset <= seg["filesz"]-struct.calcsize(fmt):
                return struct.unpack_from(fmt, image, seg["file"]+offset)
        raise ValueError(hex(addr))

    # 0x812bdb58 loads NpcShopIndex, 0x812a9daa/b8 read a pointer and size.
    stock, cursor, flags = [], 0x8182e478, {}
    for index in range(123):
        ptr, count = read(0x81835598+index*8, "<II")
        require(ptr == cursor and 0 < count <= 25, "stock table", index, count)
        rows = []
        for slot in range(count):
            ident, buy, extra, grade, gated, flag = read(cursor, "<IIIHHi")
            cursor += 20
            item, kind = read(0x81811bbc+52*ident, "<II")
            require(0 < ident < 846 and item == ident and 1 <= grade <= 5, index, slot)
            require(gated in (0, 1) and (not gated or (kind == 4 and flag == -1)), index, ident)
            if flag != -1:
                require(kind in (8, 10) and 110 <= flag <= 171
                        and flags.setdefault(flag, ident) == ident, flag)
            rows.append(dict(id=ident, buy=buy, buyExtra=extra, grade=grade,
                             requiresOwned=bool(gated), flag=flag))
        stock.append(rows)
    require(cursor == 0x81835598 and len(flags) == 55, "stock end", cursor)
    require(read(0x81656d98, "24s")[0] == b"OTHER/SECONDGAMEITEM.BIN", "second game path")
    return stock


def second_game(cpk):
    # 0x812be002..1a, 0x812aa40c and 0x812aa498 run before normal stock filters.
    raw = source("Other/SecondGameItem.bin", cpk).read_bytes()
    pairs = {str(k): v for k, v in struct.iter_unpack("<II", raw)}
    require(len(raw) == 8*len(pairs) == 448 and pairs["250"] == 253, "second game items")
    names = source("DbReg/DbRegDb.drg", cpk).read_bytes()
    patch = source("DbReg/DbReg.drg", cpk).read_bytes()
    table, = struct.unpack_from("<I", names, 20)
    pos = table + 208*0x19ec
    amount, = struct.unpack_from("<f", patch, 4+4*0x19e4)
    require(names[pos+16:pos+80].split(b"\0")[0] == b"SECOND_GRADE_ADD"
            and amount == struct.unpack_from("<f", names, pos+4)[0] == 2, "grade addition")
    return dict(replacements=pairs, gradeBonus=int(amount), gradeKinds=[3, 6],
                gradeExceptions=[401, 402, 403], skipOwnedKinds=[5, 9, 10, 11])


def extra_rooms(cpk):
    for chapter in ("PookaTown", "BossRush", "TGS2015Playable"):
        path = source("Round/"+chapter+".orb", cpk)
        orb, status = op.parse_orb(path)
        require(status == "ok", path, status)
        refs = [s.replace("\\", "/") for s in op.paths_of(path.read_bytes())[0]]
        for node, stage in enumerate(orb["stages"]):
            paths = stage["path_indices"]
            if paths["oeb"] is not None:
                yield None, node, dict(chapter=chapter, stage=stage["name"],
                                       id=Path(refs[paths["osb"]]).stem, oeb=refs[paths["oeb"]])


def locations(scenes, cpk, web, stock):
    rooms, indices, boxes, stages = defaultdict(list), [], {}, {}
    manifest = json.loads((web/"scenes/stage_manifest.json").read_bytes())
    library = {s["id"].lower(): s["dir"] for s in manifest["scenes"]}
    for hero, node, room in scenes:
        rel = room["oeb"]
        raw = source(rel, cpk).read_bytes()
        parsed = parse_oeb(raw, rel)
        start = _paths(raw)[1] + PRELUDE_SIZE
        for j, u in enumerate(parsed["units"]):
            if not u["npc"]:
                continue
            pos = start + j*UNIT_SIZE + u["wave"]*WAVE_SIZE
            index, = struct.unpack_from("<H", raw, pos+0x6f)
            actor = u["class_id"], u["variant"]
            require((index != 0xffff) == (actor in RIGS), rel, actor, index)
            if index == 0xffff and actor[0] != 34:
                continue
            require(u["count"] == 1 and u["fixed"], rel, j)
            if room["id"] not in stages:
                scene = web/"scenes"/library[room["id"].lower()]/"scene.json"
                stages[room["id"]] = json.loads(scene.read_bytes())["stage"]
            stage = stages[room["id"]]
            x = round(u["x"] - stage["rect"][0], 3)
            y = round(u["y"] - (stage["floor_y"] or 0), 3)
            position = dict(unit=j, hero=hero, node=node, chapter=room["chapter"],
                            classId=actor[0], variant=actor[1],
                            x=x, y=y, rawX=u["x"], rawY=u["y"])
            if hero is not None:
                q = room["units"][j]
                require(q["npc"] and q["fixed"] and q["count"] == 1 and
                        (q["classId"], q["variant"]) == actor and q["name"] == u["name"] and
                        q["event"] == u["event_index"] and (x, y) == (q["x"], q["y"]), rel, j)
            else:
                position.update(scene=room["id"], stage=room["stage"])
            if actor[0] == 34:
                require(rel not in boxes and 0 <= actor[1] < 8 and u["event_index"] is None, rel, j)
                keys = {name: f"{name.upper()}_{actor[1]}" for name in BOX_ACTIONS}
                boxes[rel] = dict(**position, dir="shops/item_box", **keys)
                continue
            require((index < 112) == (hero is not None) and index < len(stock), rel, j, index)
            event = Path(parsed["paths"][u["event_index"]]).stem
            row = dict(index=index, **position, rig=RIGS[actor], trigger=u["name"], event=event)
            if hero is not None:
                row["stock"] = stock[index]
            elif index == 112:
                row["progressIndices"] = list(range(112, 119))
            rooms[rel].append(row)
            indices.append(index)
    return rooms, boxes, indices


def run(data_root=ROOT/"dump", web_root=ROOT/"web", verify=True):
    root, web = Path(data_root), Path(web_root)
    graph = json.loads((web/"scenes/route_graph.json").read_bytes())["chars"]
    image = (root/"vpk/eboot.bin").read_bytes()
    stock = read_stock(image)
    cpk = root/"cpk"
    scenes = [(h, i, s) for h, route in graph.items() for i, s in enumerate(route["scenes"])]
    require(len({s["oeb"] for h, i, s in scenes}) == len(scenes) == 909, "main rooms")
    rooms, boxes, indices = locations(scenes, cpk, web, stock)
    require(sorted(indices) == list(range(112)) and len(rooms) == 106, "shop locations")
    rows = sum(stock[:112], [])
    stats = dict(rooms=len(rooms), shops=len(indices), rows=len(rows),
                 items=len({v["id"] for v in rows}), gated=sum(v["requiresOwned"] for v in rows),
                 limited=sum(v["flag"] >= 0 for v in rows))
    require(stats == dict(rooms=106, shops=112, rows=1338, items=128, gated=132, limited=109), stats)
    require(len(boxes) == 104 and boxes.keys() <= rooms.keys(), "item boxes", len(boxes))
    others, other_boxes, other_indices = locations(extra_rooms(cpk), cpk, web, stock)
    require(Counter(other_indices) == {112: 1, 119: 1, 120: 4, 121: 1, 122: 1}
            and len(other_boxes) == 4, "extra shops", other_indices)
    extra = dict(rooms=others, boxes=other_boxes, stock={str(i):stock[i] for i in range(112,123)},
                 secondGame=second_game(cpk))
    bank = box_bank(cpk, web/"shops", verify)
    for hero in HEROES:
        walk_back(cpk, web, image, hero, verify)
    stats["boxes"] = len(boxes)
    result = dict(schema=SCHEMA, rooms=rooms, boxes=boxes, boxBank=bank, extra=extra, stats=stats)
    put(web/"shops/stock.json", result, verify)
    print("verified" if verify else "baked", SCHEMA, stats)
    return stats


def verify(data_root=ROOT/"dump", web_root=ROOT/"web"):
    return run(data_root, web_root, True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify", action="store_true")
    run(verify=parser.parse_args().verify)
