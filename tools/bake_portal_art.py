#!/usr/bin/env python3
"""Refined portal markers, talk labels and gate effects. See docs/102."""
import argparse
from collections import Counter
from functools import lru_cache
from hashlib import sha256
from itertools import groupby
import json
from pathlib import Path
import struct
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/"tools"))
import bake_hud as hud
from bake_heroes import require, schedule
from bake_loot import put, source
from bake_transmute import source_reader
from stage_placement_check import osb_probe, payload_nodes

SCHEMA = "odin-sphere-port/portal-art@1"
DATA, WEB = ROOT/"data/dump", ROOT/"data/web"
OBJECTS = {"0": (315, "EXIT_UP"), "1": (316, "EXIT_LEFT"), "2": (317, "EXIT_RIGHT"),
           "under": (314, "EXIT_UNDER"), "talk": (319, "TOLK_01"),
           "hear": (320, "HEAR_01"), "check": (321, "CHECK_01")}
GATES = {"217": (217, "GATE"), "218": (218, "GATE_B")}


def native(dump):
    read = source_reader(dump/"vpk/eboot.bin")
    require(read(0x8183780c, "<15I") == (15, *range(1, 15)), "portal track selection")
    require(read(0x816c7c7c, "13s")[0] == b"Os2UI_Portal\0", "portal UI")
    for pos, value in ((0x81450758, "40f23b15"), (0x81450776, "40f23d15"),
                       (0x8145078a, "5ff49e75"), (0x8145086a, "b0f82c79"),
                       (0x8145086e, "b4f93c01"), (0x81450874, "d5f8d022"),
                       (0x813f43fe, "4ff0d90b"), (0x813f440c, "5ff0da0b")):
        require(read(pos, "4s")[0].hex() == value, "portal code", hex(pos))

    def constant(pos):
        lo, hi = read(pos, "<HH")
        require(lo & 0xfbf0 == 0xf2c0, "MOVT", hex(pos))
        high = (lo & 15)<<12 | (lo & 0x400)<<1 | (hi & 0x7000)>>4 | hi & 255
        return int(struct.unpack("<f", struct.pack("<HH", 0, high))[0])
    params = dict(dx=constant(0x81450782), dy=constant(0x814507de),
                  distance=constant(0x81450a3e), fadeIn=read(0x81450aa6, "B")[0],
                  fadeOut=read(0x81450b06, "B")[0])
    require(list(params.values()) == [120, 50, 300, 10, 30], "portal placement")
    return params


def stage_flags(cpk, web):
    manifest = json.loads((web/"scenes/stage_manifest.json").read_bytes())
    scenes = {}
    for stage in manifest["scenes"]:
        if stage.get("origin") != "kind9-stage":
            continue
        name = stage["id"].lower()
        path = source("Stage/"+stage["family"]+"/"+stage["source"], cpk)
        require(name not in scenes and name == path.stem.lower(), name)
        data = path.read_bytes()
        doors = scenes[name] = {}
        for node in payload_nodes(data, osb_probe.parse_table(data, path)):
            if node["kind"] != 11:
                continue
            body = node["body"]
            label = body[8:24].split(b"\0", 1)[0].decode("ascii") or "PORTAL%02d" % len(doors)
            mode, hide, warp, msg = struct.unpack("<IBBh", node["tail"])
            require(len(body) == 46 and label not in doors and mode <= 4 and
                    hide <= 1 and warp <= 1 and msg in (-1, 6), name, label)
            # route_graph uses whichever endpoint is lower. Native UI reads
            # CheckPos explicitly, so emit the delta in y-up gameplay units.
            x, y, px, py = struct.unpack_from("<4f", body, 0x1a)
            dx, dh = (round(px-x, 3), round(y-py, 3)) if y >= py else (0, 0)
            doors[label] = dict(type=mode, hide=bool(hide), warp=bool(warp), disableMsg=msg,
                                checkDX=dx, checkDH=dh)
    doors = [d for room in scenes.values() for d in room.values()]
    require((len(scenes), len(doors), sum(d["warp"] for d in doors), sum(d["hide"] for d in doors))
            == (466,1263,17,64), "OSB gate count", len(doors))
    require([(scene,k) for scene,rows in scenes.items() for k,d in rows.items()
             if d["type"] < 3 and (d["checkDX"] or d["checkDH"])]
            == [("area16_00", "PORTAL04")], "CheckPos")
    graph = json.loads((web/"scenes/route_graph.json").read_bytes())["chars"]
    modes = Counter()
    for route in graph.values():
        for room in route["scenes"]:
            for door in room["portals"]:
                d = scenes[room["id"].lower()][door["id"]]
                require(d["type"] == door["portalType"], room["id"], door["id"])
                modes[door["flags"]] += 1
    require(modes == {0: 2099, 1: 70, 2: 18, 3: 192}, "route gates", modes)
    return scenes


def rounded(x):
    return round(x, 5)


def tint(image, rgb, subtract):
    # A canvas multiply with inverse RGB matches Three's subtractive blend.
    w, h, x, y, res, rgba = image
    if rgb == (255,255,255) and not subtract:
        return image
    out = bytearray(rgba)
    for i, value in enumerate(rgb):
        table = bytes(abs((255 if subtract else 0)-round(c*value/255)) for c in range(256))
        out[i::4] = rgba[i::4].translate(table)
    return w, h, x, y, res, out


def bank(cpk, name, entries, items, bindings):
    ui = name == "GUI/Interface"
    folder, stem = name.split("/")
    path = source(f"{folder}/RESD_{stem}.mbs", cpk)
    s = hud.parse_mbs(path.read_bytes(), stem)["sect"]
    images = hud.ftx.decode_texture(source(f"{folder}/SD_{stem}.ftx", cpk).read_bytes())

    def column(q):
        # The two overlapping light strips have 107 × 65 source pixels and
        # authored offsets in half-pixels. Share the bitmap and retain those
        # offsets in the draw command instead of baking a 4x enlargement.
        if ui:
            return False
        (x,y), p, (r,b), u = q["dst"]
        return y == -240 and b == 20 and r-x == 107 and p == [x,b] and u == [r,y]

    @lru_cache(None)
    def texture(parts, resolution):
        rows = []
        for tex, index in parts:
            q = s["quad"][index]
            dst = q["dst"]
            if column(q):
                require(len(parts)==1 and resolution==1, "gate column")
                dst = [[0,-60],[0,5],[107,5],[107,-60]]
            rows.append((dst, q["uv"], tex, q["color"], "#ffffffff"))
        return hud.raster(images, rows, resolution)

    @lru_cache(None)
    def sprite(parts, resolution, rgb, subtract):
        raw = texture(parts, resolution)
        image = tint(raw, rgb, subtract)
        key = sha256(struct.pack("<5i", *image[:5])+image[-1]).hexdigest()[:16]
        if key not in items:
            items[key] = image
        return key

    @lru_cache(None)
    def groups(index, end=None):
        key = s["key"][index]
        seq = []
        if end is not None:
            require(key["layer_no"] == s["key"][end]["layer_no"], key)
        for slot, layer in enumerate(s["layer"][key["layer_set"]:key["layer_set"]+key["layer_no"]]):
            if layer["flags"] & 2:
                continue
            require(layer["flags"] in (1, 33), "gate layer", layer)
            quad = s["quad"][layer["s2_id"]]
            change = None
            if end is not None:
                dest = s["layer"][s["key"][end]["layer_set"]+slot]
                if layer["s2_id"] != dest["s2_id"]:
                    other = s["quad"][dest["s2_id"]]
                    require(layer["tex"] == dest["tex"] and layer["blend"] == dest["blend"]
                            and quad["uv"] == other["uv"] and isinstance(quad["color"], str)
                            and quad["color"][:7] == other["color"][:7], "tween", index, slot)
                    first, last = (int(v["color"][-2:], 16) for v in (quad,other))
                    full = quad if first == 255 else other
                    require(max(first,last) == 255, "portal tint")
                    def bounds(q):
                        (x,y), p, (r,b), u = q["dst"]
                        require(p == [x,b] and u == [r,y] and x < r and y < b, "UI quad", q)
                        (a,c), _, (d,f), _ = full["dst"]
                        sx, sy = (r-x)/(d-a), (b-y)/(f-c)
                        return x-a*sx, y-c*sy, sx, sy, int(q["color"][-2:],16)/255
                    change = bounds(quad), bounds(other)
                    quad = full
            colors = quad["color"]
            if isinstance(colors, str):
                colors = [colors]
            blend = layer["blend"]
            if all(c[-2:] == "00" for c in colors):
                continue
            if blend == 1 and all(c[1:7] == "000000" for c in colors):
                continue
            # Different door directions use different offsets for IN but
            # identical battle emblems. Keep their two letter quads together.
            text = ui and quad["i"] in (4166,4167,4169,4170,4223,4224,4227,4228,
                                          4431,4432,4434,4435)
            seq.append((blend, change, text, layer["tex"], quad["i"]))
        out = []
        # Normal layers can be pre-composited. Keep additive layers separate,
        # especially the two distinct UV strips of the moving columns.
        for (blend, change, text), group in groupby(seq, key=lambda v: v[:3]):
            parts = tuple((tex, i) for _, _, _, tex, i in group)
            if blend:
                out.extend((blend, (p,), change) for p in parts)
            else:
                out.append((blend, parts, change))
        return out

    def samples(obj, track):
        timeline = []
        for start, row in schedule(s, track):
            require(start == len(timeline), "time gap", start)
            a = s["trans"][row["trans_id"]]
            nxt = s["time"][row["i"]+1] if row["in_key"] or row["in_trans"] else row
            b = s["trans"][nxt["trans_id"]]
            require(row["in_trans"] in (0,1,2) and row["in_key"] in (0,1,2)
                    and not any(a["rotate"][:2]), "portal transform", row)
            fog0, fog1 = (bytes.fromhex(v["fog"][1:]) for v in (a,b))
            fx = -1 if row["flags"] & 1 else 1
            fy = -1 if row["flags"] & 2 else 1
            for frame in range(row["frames"]):
                t = frame/row["frames"]
                u = (t*t*(3-2*t) if row["in_trans"] == 2 else t) if row["in_trans"] else 0
                def values(k):
                    return [x+(y-x)*u for x,y in zip(a[k], b[k])]
                x, y, _ = values("move")
                sx, sy = values("scale")
                rz = values("rotate")[2]
                color = tuple(round(p+(q-p)*u) for p,q in zip(fog0, fog1))
                # The directional arrow is mirrored about the portal origin,
                # including its authored offset (UP has y=+55 and flag 2).
                tr = [rounded(x*fx), rounded(y*fy), rounded(sx*fx), rounded(sy*fy)]
                steps = []
                keys = [(row["key_id"], 1)]
                end = None
                if row["in_key"] == 2:
                    require(ui and row["in_trans"] == 2, "UI key tween")
                    end = nxt["key_id"]
                elif row["in_key"] and t:
                    require(not ui, "effect tween")
                    keys = [(row["key_id"],1-t),(nxt["key_id"],t)]
                for key, weight in keys:
                    for blend, parts, change in groups(key, end):
                        require(ui or not row["in_key"] or blend == 1, "gate tween", key)
                        xy = tr
                        intensity = weight
                        if change:
                            dx,dy,kx,ky,intensity = (a+(b-a)*u for a,b in zip(*change))
                            xy = [rounded(tr[0]+dx*tr[2]), rounded(tr[1]+dy*tr[3]),
                                  rounded(tr[2]*kx), rounded(tr[3]*ky)]
                        alpha = rounded(intensity*color[3]/255)
                        if alpha == 0:
                            continue
                        res = 2 if ui and (obj >= 319 or track["b14"] >= 8) else 1
                        first_quad = s["quad"][parts[0][1]]
                        if column(first_quad):
                            require(not rz and blend == 1, "gate light")
                            xy = [rounded(xy[0]+first_quad["dst"][0][0]*xy[2]),
                                  xy[1], xy[2], rounded(xy[3]*4)]
                        # An additive crossfade is linear. Two colored end
                        # poses reproduce the RGB ramp without 60 bitmaps.
                        if blend == 1 and fog0[:3] != fog1[:3]:
                            colors = [(tuple(fog0[:3]), 1-u), (tuple(fog1[:3]), u)]
                        else:
                            colors = [(color[:3], 1)]
                        for rgb, amount in colors:
                            if not amount:
                                continue
                            sid = sprite(parts, res, rgb, blend == 2)
                            steps.append([sid, *xy, rounded(alpha*amount), blend] +
                                         ([rounded(rz)] if rz else []))
                timeline.append(steps)
        require(len(timeline) == track["time_sum"], "portal duration", track)
        return timeline

    result = {}
    for key, (number, expected) in entries.items():
        obj = s["obj"][number]
        count = (17 if number < 319 else 3) if ui else 7
        require(obj["name"] == expected and obj["track_no"] == count, name, number, expected)
        origin = obj["track_id"]
        bindings[key] = dict(src=str(path.relative_to(cpk)), object=number, name=expected, first=origin)
        rows = result[key] = []
        for j, track in enumerate(s["track"][origin:origin+count]):
            require(track["b14"] == j, track)
            frames = samples(number, track)
            if ui:
                require(len(frames) == (10 if j in (13,14) else 60), track)
                rows.append(frames)
            else:
                rows.append(dict(loop=track["time_once"], frames=frames))
    return result


def pack(items):
    width, x, y, line = 2048, 2, 2, 0
    sprites = {}
    for name in sorted(items, key=lambda n: -items[n][1]):
        w,h,dx,dy,res,_ = items[name]
        if x+w+2 > width:
            x,y,line = 2,y+line+4,0
        sprites[name] = [x,y,w,h,dx,dy,res]
        x += w+4
        line = max(line,h)
    height = y+line+2
    pixels = bytearray(width*height*4)
    for name,(x,y,w,h,*_) in sprites.items():
        rgba = items[name][-1]
        for j in range(h):
            offset = ((y+j)*width+x)*4
            pixels[offset:offset+w*4] = rgba[j*w*4:(j+1)*w*4]
    require(width <= 4096 and height <= 4096, "oversize atlas", width, height)
    return sprites, hud.png(width,height,pixels)


def run(data_root=DATA, web_root=WEB, verify=False):
    dump, web = Path(data_root), Path(web_root)
    cpk = dump/"cpk"
    out = web/"village/portal-art"
    params = native(dump)
    scenes = stage_flags(cpk, web)
    items, bindings = {}, {}
    clips = bank(cpk, "GUI/Interface", OBJECTS, items, bindings)
    gates = bank(cpk, "OnMemory/Effect", GATES, items, bindings)
    sprites, png = pack(items)
    manifest = dict(schema=SCHEMA, fps=60, params=params, scenes=scenes, bindings=bindings,
                    sprites=sprites, clips=clips, gates=gates)
    put(out/"atlas.png", png, verify)
    put(out/"manifest.json", manifest, verify)
    return dict(scenes=len(scenes), sprites=len(sprites), atlas=struct.unpack_from(">II",png,16),
                bytes=len(png), labels=len(clips), gates=len(gates))


def verify(data_root=DATA, web_root=WEB):
    return run(data_root, web_root, True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify", action="store_true")
    parser.add_argument("--data-root", type=Path, default=DATA)
    parser.add_argument("--web-root", type=Path, default=WEB)
    opts = parser.parse_args()
    print("verified" if opts.verify else "built", run(opts.data_root, opts.web_root, opts.verify))
