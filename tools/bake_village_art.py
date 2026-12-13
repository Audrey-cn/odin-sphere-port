#!/usr/bin/env python3
"""Extract the two Pooka Town servers, furniture and Refined menu artwork."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import bake_cooking as cooking
import bake_heroes as bh
import bake_hud as hud
import bake_loot as loot
import bake_powers as powers
from bake_attic_audio import parse_otm, cue_map
from bake_heroes import require
from stage_placement_check import kind9_records, osb_probe, payload_stage

SCHEMA = "odin-sphere-port/village-art@1"
RIGS = {"cook01": "Cook01", "cook02": "Cook02",
        "furniture36": "area36_obj", "furniture37": "area37_obj"}
DISPATCH = {"cook01": 0x812b3af2, "cook02": 0x812b3c0e}


def tbb(image, address, length, default):
    start = address - 0x81000000 + 0x10e0
    require(powers.half(image, address-4) == 0xe8df, hex(address))
    return [default(i) if address+2*n in (0x812b18aa, 0x812b18f6)
            else powers.immediate(image, address+2*n)
            for i, n in enumerate(image[start:start+length])]


def anchors(boxes):
    """Keep the authored tray markers, coalescing identical overlays only."""
    result = []
    for seg in boxes["segs"]:
        unique = set()
        for box in seg["boxes"]:
            if box["flags"] != 16:
                continue
            x1, y1, x2, y2 = box["aabb"]
            x, y, slot = (x1+x2)/2, -(y1+y2)/2, box["b02"]
            if (x, y, slot) in unique:
                continue
            unique.add((x, y, slot))
            start = seg["start"]
            prev = next((p for p in reversed(result) if p["end"] == start and
                         (p["x"], p["y"], p["slot"]) == (x, y, slot)), None)
            if prev:
                prev["end"] += seg["f"]
            else:
                result.append(dict(start=start, end=start+seg["f"], slot=slot, x=x, y=y))
    return result


def actor(cpk, image, out, ident, verify):
    rig = RIGS[ident]
    src, raw, sec = cooking.load(cpk, "Character", rig)
    clips, hits, by_index = {}, {}, {}
    for obj in sec["obj"]:
        if not obj["track_no"]:
            continue
        key = obj["name"]
        require(key and key not in clips, rig, key)
        powers.normalize(sec, obj)
        clip, boxes = bh.motion(raw, sec, obj)
        tracks = sec["track"][obj["track_id"]:obj["track_id"]+obj["track_no"]]
        stops = [s+t["frames"] for track in tracks for s, t in bh.schedule(sec, track)
                 if t["flags"] & 0x2000 and s+t["frames"] <= clip["frames"]]
        if stops:
            clip["endFrame"] = boxes["endFrame"] = min(stops)
        require(sum(s["f"] for s in clip["segs"]) == clip["frames"], rig, key)
        clips[key], hits[key], by_index[obj["i"]] = clip, boxes, key

    textures = []
    data = loot.source(f"Character/SD_{rig}.ftx", cpk).read_bytes()
    for i, t in enumerate(bh.ftex_decode.decode_texture(data)):
        name = f"tex{i}.png"
        loot.put(out/ident/name, hud.png(t["w"], t["h"], t["img"]), verify)
        textures.append(dict(file=name, w=t["w"], h=t["h"]))
    powers.validate_poses(ident, out/ident, textures, clips)
    peak = max(len(s["layers"]) for clip in clips.values() for s in clip["segs"])
    loot.put(out/ident/(ident+".json"), dict(src=src, fps=60, textures=textures,
                                            anims=clips, maxLayers=peak), verify)
    loot.put(out/ident/"hitbox.json", dict(schema="odin-sphere-port/hitbox@1", source=src, fps=60,
             space="transformed RE px, x forward, y down", actions=hits), verify)
    spec = dict(id=ident, dir="village/"+ident, frames={k: v["frames"] for k, v in clips.items()})
    if ident in DISPATCH:
        table = DISPATCH[ident]
        require(powers.half(image, table-4) == 0xe8df, rig, "TBH")
        seq = [by_index[powers.immediate(image, powers.jump(image, table, i))] for i in range(21)]
        require(seq[6:8] == ["IDLE_E", "TALK_E"] and seq[15:] ==
                ["MOVE_D", "MOVE_D_DISH", "WAIT_1", "WAIT_2", "DISH_1", "DISH_2"], rig)
        spec["actions"] = seq
        spec["anchors"] = {k: marks for k, v in hits.items() if (marks := anchors(v))}
        require(all(k in spec["anchors"] for k in seq[15:]), rig, "dish attachment")
        notes = parse_otm(loot.source("OTM/"+rig+".otm", cpk))
        require(all(row[1] in (0, 1) for rows in notes.values() for row in rows), rig, "OTM slots")
        spec["steps"] = {by_index[k]: [dict(frame=f, slot=i, level=level)
                                       for f, i, level, *_ in rows] for k, rows in notes.items()}
    return spec


def menu(dump):
    cpk = dump / "cpk"
    _, _, sec = cooking.load(cpk, "GUI", "Kitchin")
    tex = bh.ftex_decode.decode_texture(loot.source("GUI/SD_Kitchin.ftx", cpk).read_bytes())
    sprites, bindings, times, cached, aliases = {}, {}, {}, {}, {}
    for i in (2, 3, 4, 5, 6, 12, 13, 14, 15):
        obj = sec["obj"][i]
        key = obj["name"]
        for j, track in enumerate(sec["track"][obj["track_id"]:obj["track_id"]+obj["track_no"]]):
            name = key if j == 0 else f'{key}_{track["b14"]}'
            schedule = bh.schedule(sec, track)
            visible = [(t, row, layers) for t, row in schedule if (layers := bh.pose(sec, row))]
            if not visible:
                continue
            start, row, layers = visible[0]
            if len(schedule) > 1:
                times[name] = [dict(start=t, frames=s["frames"], key=s["key_id"],
                                    transform=s["trans_id"], interp=s["in_trans"],
                                    move=sec["trans"][s["trans_id"]]["move"][:2],
                                    fog=sec["trans"][s["trans_id"]]["fog"]) for t, s in schedule]
            for blend in sorted({q["blend"] for q in layers}):
                label = name + ("_ADD" if blend else "")
                require(label not in sprites, label)
                if key.startswith("BRA_"):
                    q, = layers
                    require(q["flags"] == 4 and q["color"] == "#000000ff" and
                            q["tint"] == "#ffffffc8", label)
                    # A constant, axis-aligned fill has no texture to sample.
                    (x1,y1), _, (x2,y2), _ = q["dst"]
                    require(q["dst"] == [[x1,y1],[x1,y2],[x2,y2],[x2,y1]], label)
                    x, y = math.floor(x1), math.floor(y1)
                    w, h = math.ceil(x2)-x, math.ceil(y2)-y
                    opaque = bytes((0,0,0,200))*(round(x2)-round(x1))
                    line = bytes(4*(round(x1)-x)) + opaque + bytes(4*(x+w-round(x2)))
                    pixels = (bytes(4*w*(round(y1)-y)) + line*(round(y2)-round(y1))
                              + bytes(4*w*(y+h-round(y2))))
                    owner = cached.setdefault(("solid", w, h, pixels), label)
                    sprites.setdefault(owner, (w,h,x,y,1,pixels))
                else:
                    rows = [(q["dst"], q["uv"], q["tex"], q.get("color", "#ffffffff"),
                             q.get("tint", "#ffffffff")) for q in layers if q["blend"] == blend]
                    res = 1 if j == 0 else 2
                    # The two menus reuse the same page tabs, and the price
                    # panel only changes vertical position. Share a raster
                    # whenever all UVs, colours and relative vertices match.
                    x = math.floor(min(u for dst,*_ in rows for u, v in dst))
                    y = math.floor(min(v for dst,*_ in rows for u, v in dst))
                    local = [([[round(u-x,3),round(v-y,3)] for u,v in dst], *rest)
                             for dst,*rest in rows]
                    signature = (res, json.dumps(local, separators=(",", ":")))
                    owner = cached.setdefault(signature, label)
                    if owner == label:
                        sprites[label] = hud.raster(tex, rows, res)
                aliases[label] = (owner, x, y)
                bindings[label] = dict(object=i, track=track["i"], label=track["b14"],
                                       key=row["key_id"], transform=row["trans_id"],
                                       blend=blend, start=start)
    require({"CAFE_BASE", "KITCHIN_BASE", "PRICE_1", "PRICE_2"} <= aliases.keys(), "menu")
    packed, atlas = hud.pack(sprites)
    frames = {name: [*packed[owner][:4], x, y, packed[owner][6]]
              for name, (owner, x, y) in aliases.items()}
    names = cue_map(dump)
    cues = {sec["obj"][i]["name"]: [dict(frame=f, sound=sid, cue=names[sid])
                                     for f, sid, *_ in events]
            for i, events in parse_otm(loot.source("OTM/Kitchin.otm", cpk)).items()}
    return dict(frames=frames, bindings=bindings, timeline=times, cues=cues), atlas


def rooms(cpk, web, image):
    bgm = json.loads((web/"audio/bgm.json").read_bytes())
    result = {}
    for n, role, ident, base, address in [(36, "cafe", "cook02", "CAFE_BASE", 0x81646d64),
                                          (37, "restaurant", "cook01", "KITCHIN_BASE", 0x81646d18)]:
        scene = f"Area{n}"
        stem = scene.lower()
        raw = loot.source(f"Stage/Home/{scene}.osb", cpk).read_bytes()
        table = osb_probe.parse_table(raw, scene)
        rect, _ = payload_stage(raw, table)
        doc = json.loads((web/f"scenes/k9_{stem}/scene.json").read_bytes())
        labels = {int(l["name"].rsplit("_", 1)[1]): l["name"] for l in doc["layers"]}
        props = []
        for index, item in enumerate(kind9_records(raw, table)):
            if item["name"] not in ("TABLE", "CHAIR"):
                continue
            key = "TABLE" if item["obj"] == 0 else "CHAIR_"+str(item["obj"])
            require(item["scale"] == (1., 1.) and not item["flag42"] and
                    labels[index].endswith(f"_{key}_{index}"), scene, key)
            x, y = item["pos"]
            props.append(dict(index=index, layer=labels[index], key=key,
                              x=x-rect[0], y=doc["stage"]["floor_y"]-y))
        require([p["key"] for p in props] == (["CHAIR_1","TABLE"] if n == 36 else ["TABLE"]),
                scene, "OSB props")
        ssb = (cpk/f"Odin2_OR/{stem}.ssb").read_bytes()
        tag = ("cook_"+role).encode()
        offset = address-0x81000000+0x10e0
        name = offset + ((len(tag)+4)//4)*4
        require(tag+b"\0" in ssb and image[offset:offset+len(tag)+1] == tag+b"\0" and
                image[name:name+7] == ident.upper().encode()+b"\0", scene, "server")
        slot = bgm["special"][role]
        result[scene] = dict(server=ident, furniture="furniture"+str(n), base=base, props=props,
                             music=dict(slot=slot, ids=bgm["pairs"][str(slot)]))
    return result


def run(data_root=ROOT/"data/dump", web_root=ROOT/"data/web", verify=False):
    dump, web = Path(data_root), Path(web_root)
    out, cpk = web/"village", dump/"cpk"
    image = (dump/"vpk/eboot.bin").read_bytes()
    require(hashlib.sha256(image).hexdigest() == cooking.IMAGE, "different PCSG00524 build")
    shops = rooms(cpk, web, image)
    source = loot.source("msgsheet/SystemMsg.fms", cpk)
    messages = {str(e["index"]): e["text"] for e in loot.text_probe.parse_fms(source.read_bytes())["entries"]
                if e["index"] in (961, 962, 963) or 977 <= e["index"] <= 1001}
    chars = [actor(cpk, image, out, key, verify) for key in RIGS]
    ui, atlas = menu(dump)
    info = dict(schema=SCHEMA, characters=chars, rooms=shops, messages=messages,
                alternate=tbb(image, 0x812b188c, 8, lambda i: i),
                lines=tbb(image, 0x812b18b8, 10, lambda i: -1), **ui)
    loot.put(out/"atlas.png", atlas, verify)
    loot.put(out/"art.json", info, verify)
    return dict(characters=len(chars), actions=sum(len(v["frames"]) for v in chars),
                frames=len(ui["frames"]), rooms=len(shops), messages=len(messages))


def verify(data_root=ROOT/"data/dump", web_root=ROOT/"data/web"):
    return run(data_root, web_root, True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", default=ROOT/"data/dump")
    parser.add_argument("--web-root", default=ROOT/"data/web")
    parser.add_argument("--verify", action="store_true")
    args = parser.parse_args()
    print("verified" if args.verify else "wrote", run(args.data_root, args.web_root, args.verify))
