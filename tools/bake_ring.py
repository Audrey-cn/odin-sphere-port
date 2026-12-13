#!/usr/bin/env python3
"""Bake the Refined ITEMRING interface from the local patch and align its DRG section."""
import argparse
import json
import os
from pathlib import Path
import struct
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
import bake_heroes as heroes
import bake_hud as hud
from bake_powers import immediate
from probe_movement import number, require

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = "odin-sphere-port/ring@1"
CATEGORIES = ("SEED", "MANDRAGORA", "FOOD", "MATERIAL", "MAGICMIX", "ACCESSORY", "OTHER")
NAMES = ("RINGICON_CURSOR", "CATEGORY_CURSOR", *("CATEGORY_"+c for c in CATEGORIES),
         *("R_ITEM_NAME_"+str(i) for i in range(1, 9)), "R_ITEM_NAME_BASE", "ITEM_HELP_2")


def parameters(cpk):
    db = (cpk/"Odin2_RE/DbReg/DbRegDb.drg").read_bytes()
    values = (cpk/"Odin2_RE/DbReg/DbReg.drg").read_bytes()
    patch = (cpk/"Odin2_PATCH1_RE/DbReg/DbReg.drg").read_bytes()
    require(all(b[:4] == b"DRG\0" for b in (db, values, patch)), "registry header")
    num, count, _, first, table = struct.unpack_from("<5I", db, 4)
    require(table == first + num*144 and len(db) == table + count*208, "registry size")
    pos, = (p for p in range(first, table, 144) if db[p+80:p+89] == b"ITEMRING\0")
    size, start = struct.unpack_from("<II", db, pos)
    entries = [db[table+j*208:table+(j+1)*208] for j in range(start, start+size)]
    signature = b"".join(row[4:8] for row in entries)
    # The old unlabelled file inserts 36 extra floats before NAMEPLATE_POS_X.
    # Its two surviving spans must each agree with the patched contiguous table.
    split = next(j*4 for j, row in enumerate(entries) if row[16:].startswith(b"NAMEPLATE_POS_X\0"))
    parts = signature[:split], signature[split:]
    require(size == 60 and all(values.count(p) == 1 for p in parts), "ITEMRING base")
    indices = [(values.index(p)-4)//4 for p in parts]
    require(indices == [start, start+split//4+36], "ITEMRING base layout")
    require(patch.count(signature) == 1 and patch.index(signature) % 4 == 0, "ITEMRING alignment")
    offset = patch.index(signature)
    params = {row[16:80].split(b"\0")[0].decode("ascii"): number(patch[offset+i*4:offset+i*4+4])
              for i, row in enumerate(entries)}
    require(len(params) == size, "duplicate ITEMRING fields")
    return dict(baseIndices=indices, patchIndex=offset//4 - 1, params=params)


def build(data_root):
    cpk = Path(data_root)/"cpk"
    drg = parameters(cpk)
    gui = cpk/"Odin2_PATCH1_RE/GUI"
    src = gui/"RESD_Interface.mbs"
    sect = heroes.mbs_dump.parse_mbs(src.read_bytes(), src.name)["sect"]
    tex = hud.ftx.decode_texture((gui/"SD_Interface.ftx").read_bytes())
    # s4 bit 2 makes ITEM_HELP a vertex-colour quad. Replace the sample
    # with unity, retaining its actual corners and the s7 transform.
    tex.append(dict(w=2, h=2, img=b"\xff"*16))
    objects = {o["name"]:o for o in sect["obj"] if o["track_no"]}
    sprites, bindings = {}, {}
    for name in NAMES:
        obj = objects[name]
        require(obj["track_no"] == 1, name, "track count")
        track = sect["track"][obj["track_id"]]
        timing = heroes.schedule(sect, track)
        # All eight nameplate sizes settle on the same geometry at t=6 and t=8.
        row = timing[-1][1]
        layers = heroes.pose(sect, row)
        require(layers and all(q["blend"] == int(name == "CATEGORY_CURSOR") for q in layers),
                name, "blend")
        rows = []
        for q in layers:
            require(q["flags"] == (5 if name == "ITEM_HELP_2" else 1), name, "layer flags")
            page = len(tex)-1 if q["flags"] & 4 else q["tex"]
            rows.append((q["dst"], q["uv"], page, q.get("color", "#ffffffff"), q.get("tint", "#ffffffff")))
        sprites[name] = hud.raster(tex, rows, 1 if name == "ITEM_HELP_2" else 2)
        bindings[name] = dict(object=obj["i"], track=track["i"], key=row["key_id"],
                              transform=row["trans_id"], blend=layers[0]["blend"])
    exe = (Path(data_root)/"vpk/eboot.bin").read_bytes()
    selectors = [immediate(exe,pc) for pc in (0x81439aa4,0x81439af8,0x81439b42)]
    require(selectors == [499,500,501] and exe[0x10e0+0x439a2c:0x10e0+0x439a3c] ==
            bytes.fromhex("05 3d d8 f8 c8 11 00 2d 03 db 03 2d 00 dd 03 25"),"category width")
    def width(layer):
        x=[v[0] for v in layer["dst"]]
        return max(x)-min(x)
    panels = {}
    for h,(hero,letter) in enumerate(zip(("gwen","cornelius","mercedes","oswald","velvet"),"GCMOV")):
        entry,base,exit_obj = [sect["obj"][i+h*22] for i in selectors]
        require(base["name"]=="MM_CATEGORY_2"+letter and base["track_no"]==4, hero, "category panel")
        panels[hero]=[]
        for i in range(base["track_no"]):
            opening,idling,closing = [heroes.schedule(sect,sect["track"][o["track_id"]+i])
                                      for o in (entry,base,exit_obj)]
            require(len(idling)==1 and opening[-1][0]==closing[-1][0]==5, hero, "panel timing")
            layers = heroes.pose(sect,idling[0][1])
            first = heroes.pose(sect,opening[0][1])
            require(len(layers)==len(first)==2 and all(q["flags"]==1 and not q["blend"] for q in layers),
                    hero,i,"panel layers")
            key = base["name"]+"_"+str(i)
            panels[hero].append(key)
            # The black background and accent expand independently.
            for j,(q,start) in enumerate(zip(layers,first)):
                name=key+"_"+str(j)
                sprites[name]=hud.raster(tex,[(q["dst"],q["uv"],q["tex"],
                                                q.get("color","#ffffffff"),q.get("tint","#ffffffff"))],1)
                bindings[name]=dict(object=base["i"],track=base["track_id"]+i,
                                    key=idling[0][1]["key_id"],layer=j,blend=q["blend"],
                                    start=round(width(start)/width(q),6))
    help_intro=heroes.schedule(sect,sect["track"][objects["ITEM_HELP_1"]["track_id"]])
    require(help_intro[-1][0]==8 and sect["trans"][help_intro[0][1]["trans_id"]]["fog"].endswith("00"),
            "help timing")
    intro = heroes.schedule(sect, sect["track"][objects["R_ITEM_NAME_1"]["track_id"]])
    begin = sect["trans"][intro[0][1]["trans_id"]]
    require(begin["fog"][-2:] == "00" and begin["scale"][0] == begin["scale"][1], "name intro")
    frames, atlas = hud.pack(sprites)
    motion = dict(frames=intro[1][0], scale=round(begin["scale"][0], 5))
    manifest = dict(schema=SCHEMA, source=src.name, frames=frames, bindings=bindings, **drg,
                    categories=list(CATEGORIES), nameIntro=motion, panels=panels,
                    panelFrames=opening[-1][0], helpFrames=help_intro[-1][0])
    return manifest, atlas


def verify(data_root="data/dump", web_root="data/web"):
    folder = Path(web_root)/"ring"
    manifest, atlas = build(data_root)
    require(json.loads((folder/"manifest.json").read_bytes()) == manifest, "ring manifest mismatch")
    require((folder/"atlas.png").read_bytes() == atlas, "ring atlas mismatch")
    return dict(frames=len(manifest["frames"]), params=len(manifest["params"]), bytes=len(atlas))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", type=Path, default=ROOT/"data/dump")
    parser.add_argument("--web-root", type=Path, default=ROOT/"data/web")
    parser.add_argument("--verify", action="store_true")
    args = parser.parse_args()
    if args.verify:
        print(verify(args.data_root, args.web_root))
        return
    manifest, atlas = build(args.data_root)
    folder = args.web_root/"ring"
    folder.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=folder, delete=False) as temp:
        temp.write(atlas)
    os.replace(temp.name, folder/"atlas.png")
    heroes.write_json(folder/"manifest.json", manifest)
    print(folder, len(manifest["frames"]), "frames,", len(atlas), "bytes")


if __name__ == "__main__":
    main()
