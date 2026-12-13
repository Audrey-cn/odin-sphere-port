#!/usr/bin/env python3
"""Extract the RE item ring's pallet, bag and recipe artwork and selection data."""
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
from bake_powers import immediate as unsigned
from bake_loot import source, text_probe
from probe_movement import number, require

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = "odin-sphere-port/seed-pallet@1"
CAST = dict(gwen="G", cornelius="C", mercedes="M", oswald="O", velvet="V")


def registry(cpk, section="PALLET"):
    named = (cpk/"Odin2_RE/DbReg/DbRegDb.drg").read_bytes()
    base = (cpk/"Odin2_RE/DbReg/DbReg.drg").read_bytes()
    patch = (cpk/"Odin2_PATCH1_RE/DbReg/DbReg.drg").read_bytes()
    require(all(d.startswith(b"DRG\0") for d in (named, base, patch)), "DRG header")
    n, count, _, first, table = struct.unpack_from("<5I", named, 4)
    require(first + n*144 == table and len(named) == table + count*208, "DRG layout")
    pos, = (i for i in range(first, table, 144) if named[i+80:i+144].split(b"\0")[0]==section.encode())
    size, start = struct.unpack_from("<II", named, pos)
    require((size, start) == {"PALLET":(19,0x196d),"ITEMBAG":(43,0x1682),"MAGICMIX":(73,0x16ee)}[section],section)
    rows = [named[table+i*208:table+(i+1)*208] for i in range(start, start+size)]
    sig = b"".join(row[4:8] for row in rows)
    require(base.count(sig) == patch.count(sig) == 1, "ambiguous table",section)
    off = patch.index(sig)
    require((base.index(sig), off) == (4+(start+36)*4, 4+(start-8)*4), "alignment",section)
    params = {row[16:80].split(b"\0")[0].decode("ascii"):number(patch[off+4*i:off+4*i+4])
              for i, row in enumerate(rows)}
    require(len(params) == size, "duplicate keys",section)
    return params


def native(image, gui):
    """Read just the relevant constants from the local game's UI routines."""
    require(image[:4] == b"SCE\0" and image[0x1000:0x1004] == b"\x7fELF", "eboot format")
    ph = 0x1000 + struct.unpack_from("<I", image, 0x101c)[0]
    kind, offset, base, _, length = struct.unpack_from("<5I", image, ph)
    require((kind, base) == (1, 0x81000000), "text segment")

    def at(addr, n):
        require(0 <= addr-base <= length-n, "outside text", hex(addr))
        i = 0x1000+offset+addr-base
        return image[i:i+n]

    def check(addr, expected):
        data = bytes.fromhex(expected)
        require(at(addr, len(data)) == data, "unexpected UI instruction", hex(addr))

    def imm8(addr, opcode):
        value, code = at(addr, 2)
        require(opcode == code, "byte immediate", hex(addr))
        return value

    def immediate(addr):
        a,b,c,d = at(addr, 4)
        if (a,b,d >> 4) == (0x5f,0xf4,7):  # MOVS.W, rotate by 30 or 31
            return (0x80 | c) << (2-(c >> 7))
        require(a & 0xf0 == 0x40 and b in (0xf2,0xf6), "MOVW", hex(addr))
        return ((a & 15) << 12) | ((b & 4) << 9) | ((d >> 4) << 8) | c

    capacity = imm8(0x8144b156, 0x26)
    columns = imm8(0x8144b580, 0x2c)
    limit = imm8(0x81434be4, 0x28)
    require((capacity, columns, limit) == (12, 6, 32) and limit == imm8(0x81434c68, 0x28),
            "seed capacity")
    check(0x8144b186, "c4 f8 e8 61")  # capacity -> +1e8
    check(0x8144b618, "56 55 55 55")  # signed division by six
    check(0x8144b6a8, "c4 f2 7a 30")  # 250.0 * scale
    check(0x8144b722, "43 f2 33 31 c2 6f c3 f6 33 71")  # 0.7
    for addr in (0x8144b450, 0x8144b53a):
        check(addr, "b6 ee 00 0a")  # both text scales
    require(imm8(0x8144b466, 0x21) == 160 and imm8(0x814352ce, 0x21) == 143,
            "cost or limit label")
    check(0x813ca594, "41 1e 05 29 4f f0 00 00 0f d8 df e8 01 f0")
    jumps = 0x813ca5a2
    costs = {str(i+1):imm8(jumps+2*rel, 0x20) for i,rel in enumerate(at(jumps, 6))}
    require(list(costs.values()) == [6,9,14,30,36,40], "seed cost table")
    # The item ring stores the label key at +18 and the category sort key at
    # +1c. The order of the MM category objects in the atlas is different.
    order = [(0x81438f3e,0x26,0x81438f3a), (0x81438f42,0x26,0x81438f44),
             (0x81438f4e,0x26,0x81438f50), (0x81438f5a,0x26,0x81438f5c),
             (0x81438f62,0x26,0x81438f64), (0x81438e58,0x24,0x81438e5c),
             (0x81438de2,0x20,0x81438de6)]
    keys = [key for _,key in sorted((imm8(a,b),immediate(c)) for a,b,c in order)]
    require(keys == [0x345,0x349,0x347,0x34b,0x348,0x34a,0x344], "category keys")
    objects = [immediate(0x81435846+2*rel) for rel in at(0x81435846, 8)]
    categories = [gui["obj"][objects[k-0x344]]["name"].removeprefix("CATEGORY_") for k in keys]
    require(categories == ["FOOD","MAGICMIX","MATERIAL","OTHER","ACCESSORY","MANDRAGORA","SEED"],
            "ring category mapping")
    # sl persists across the slot loop. The lower capacity remains in force
    # for following food / other slots too. Dedicated categories are appended.
    check(0x81438ed0,"4f f0 0a 0a")
    for addr in (0x81438f48,0x81438f54,0x81438f68):
        check(addr,"5f f0 08 0a")
    check(0x81438fdc,"d6 45 06 d2")
    check(0x81439022,"00 26 01 30")
    check(0x81438dec,"0a 24")
    check(0x81438e14,"10 2c eb dd")
    check(0x81438e88,"09 2c eb dd")
    # The category text table is indexed by the sorted class, not by atlas ID.
    check(0x81435604,"47 f6 c8 02 d9 f8 d8 01 c8 f2 6c 12")
    category_ids = list(struct.unpack("<7I",at(0x816c78c8,28)))
    require(category_ids == [712,713,714,716,715,717,718], "category labels")
    controls = {}
    for key, label in [(0x81434dba,0x81434dbe),(0x81434ddc,0x81434de2),
                       (0x81434e1e,0x81434e24),(0x81434f60,0x81434f64),
                       (0x81434fa8,0x81434fae),(0x81434fcc,0x81434fd2),
                       (0x81434ff0,0x81434ff6),(0x81435070,0x81435056),
                       (0x81435070,0x81435062),(0x8143509c,0x814350a2),
                       (0x81434e3e,0x81434e42),(0x81434e4e,0x81434e52),
                       (0x81435160,0x81435164),(0x814351a6,0x814351ac)]:
        controls[str(immediate(label))] = immediate(key)
    require(list(controls) == [str(i) for i in (829,830,831,827,828,*range(832,841))] and
            list(controls.values()) == [823,824,825,823,824,823,824,823,823,826,823,824,823,824],
            "mini-key order")
    # Os2UI_FoodPallet initialises +1e8 to 10, selecting row two at i >= 5.
    food=dict(capacity=imm8(0x8144bbe0,0x20),columns=imm8(0x8144bc5e,0x2e))
    require(food==dict(capacity=10,columns=5),"food pallet size")
    require([unsigned(image,pc) for pc in (0x8144bd18,0x8144be06,0x8144be36)]==[493,494,495],
            "food pallet dispatch")
    # Os2UI_ItemBag ordinary, seed and mandragora rows. Each page advances by 32.
    check(0x81432286,"08 2f e9 db")
    check(0x8143228e,"40 01 20 30")
    check(0x814322dc,"06 2f ea dd")
    check(0x81432324,"04 2f eb dd")
    # Os2UI_RLSelectAnswer reads RECIPE_ALL_OPEN, output index +375,
    # then checks the player's inventory record for index +704.
    check(0x8143eff8,"05 f2 77 14")
    check(0x8143f01a,"15 f5 30 75")
    check(0x8143f024,"5a f5 89 fc")
    require([unsigned(image,pc) for pc in (0x814333d6,0x8143f450,0x8143feb6,0x81441b32,
                                           0x814324ac,0x8143f002)]==[497,482,485,488,692,0x16e7],
            "bag and recipe selection")
    board = [immediate(a) for a in (0x8144b66e,0x8144b7c8,0x8144b8b0)]
    label = [immediate(a) for a in (0x8144b696,0x8144b7f0,0x8144b8d8)]
    require(board == [490,491,492] and label == [921,922,924], "seed panel dispatch")
    check(0x81433cf2, "16 34 04 e0 2c 34 02 e0 42 34 00 e0 58 34")
    return dict(capacity=capacity, columns=columns, limit=limit, costs=costs, categories=categories,
                categoryIds=category_ids, controls=controls,food=food,
                iconScale=.7, textScale=.5, offsetX=250), board, label


def item_panels(gui,tex,cpk):
    """Idle layers for both inventory styles. Keep the original seed atlas independent."""
    sprites,bindings,names={},{},{}
    def render(index,key,name):
        obj=gui["obj"][index]
        require(obj["name"]==name,"pallet art",index,name)
        track=gui["track"][obj["track_id"]]
        _,row=heroes.schedule(gui,track)[-1]
        qs=heroes.pose(gui,row)
        require(all(q["flags"] in (1,5) and q["blend"]==int(index in (474,692)) for q in qs),
                "pallet layer",name)
        rows=[(q["dst"],q["uv"],len(tex)-1 if q["flags"]&4 else q["tex"],
               q.get("color","#ffffffff"),q.get("tint","#ffffffff")) for q in qs]
        sprites[key]=hud.raster(tex,rows,1)
        bindings[key]=dict(object=index,name=name,track=track["i"],key=row["key_id"],blend=qs[0]["blend"])
    for i,(hero,letter) in enumerate(CAST.items()):
        names[hero]={}
        for num,kind,stem in [(494,"food","FOODS_"),(497,"bag","BAG_"),(482,"mix",""),
                              (485,"answers","LIST_"),(488,"recipes","RECIPE_")]:
            key=kind+letter
            names[hero][kind]=key
            render(num+22*i,key,"MM_"+stem+"2"+letter)
    render(692,"bagCursor","BAG_CURSOR_A")
    render(474,"recipeCursor","MM_CURSOR")
    frames,atlas=hud.pack(sprites)
    return dict(frames=frames,heroes=names,bindings=bindings,
                bag=registry(cpk,"ITEMBAG"),mix=registry(cpk,"MAGICMIX")),atlas


def build(data_root):
    dump = Path(data_root)
    cpk = dump/"cpk"
    folder = cpk/"Odin2_PATCH1_RE/GUI"
    gui = heroes.mbs_dump.parse_mbs((folder/"RESD_Interface.mbs").read_bytes())["sect"]
    layout, board, label = native((dump/"vpk/eboot.bin").read_bytes(), gui)
    p = registry(cpk)
    slots = [[p["SEED_OFFSET_X"] + i%layout["columns"] * p["SEED_ICON_INTERVAL_X"],
              p["SEED_OFFSET_Y"] + i//layout["columns"] * p["SEED_ICON_INTERVAL_Y"]]
             for i in range(layout["capacity"])]
    sheet = text_probe.parse_fms(source("msgsheet/SystemMsg.fms", cpk).read_bytes())["entries"]
    messages = {str(i):sheet[i]["text"] for i in (143,160,205,209,259,649,711,*range(712,719),
                                                  745,746,769,770,772,773,791,795,796,797,802,
                                                  *range(823,841),*range(1050,1061))}
    require(messages["718"] == "種子" and messages["833"] == "一併種植", "seed labels")
    tex = hud.ftx.decode_texture((folder/"SD_Interface.ftx").read_bytes())
    tex.append(dict(w=2, h=2, img=b"\xff"*16))  # pure colour geometry
    sprites, bindings, panels = {}, {}, {}

    def collect(index, name, normal):
        obj = gui["obj"][index]
        require(obj["name"] == name and obj["track_no"] == 1, "panel object", name)
        tr = gui["track"][obj["track_id"]]
        keys = []
        for frame, row in heroes.schedule(gui, tr):
            key = row["key_id"]
            transform = gui["trans"][row["trans_id"]]
            sprite = None
            # Use untransformed geometry. Key alpha and scale are in bindings.
            # MULTI_B_1_1 starts with an explicitly hidden, zero-area key.
            qs = heroes.pose(gui, dict(row,trans_id=0))
            if qs:
                sprite = normal + ("_compact" if key in (280,282,284,286,288) else "")
                if sprite not in sprites:
                    require(all(q["flags"] in (1,5) and not q["blend"] for q in qs),
                            "unsupported seed layer", name)
                    parts = [(q["dst"],q["uv"],len(tex)-1 if q["flags"]&4 else q["tex"],
                              q.get("color","#ffffffff"),"#ffffffff") for q in qs]
                    sprites[sprite] = hud.raster(tex, parts)
            else:
                require(key == 1, "unexpected hidden panel", key)
            keys.append(dict(frame=frame,sprite=sprite,key=key,transform=row["trans_id"],
                             alpha=int(transform["fog"][-2:],16),scale=[round(v,4) for v in transform["scale"]]))
        bindings[name] = dict(object=index,track=tr["i"],frames=tr["time_sum"],keys=keys)

    for i, (hero, code) in enumerate(CAST.items()):
        panels[hero] = "MM_SEEDS_2"+code
        for step, obj in enumerate(board, 1):
            collect(obj+22*i, "MM_SEEDS_"+str(step)+code, panels[hero])
    for obj in label:
        collect(obj, "MULTI_B_1_"+str(obj-920), "MULTI_B_1_2")
    frames, atlas = hud.pack(sprites)
    views,extra=item_panels(gui,tex,cpk)
    food=layout["food"]
    food["slots"]=[[p["SEED_OFFSET_X"]+j%food["columns"]*p["FOODPALLET_ICON_INTERVAL_X"],
                    p["SEED_OFFSET_Y"]+j//food["columns"]*p["FOODPALLET_ICON_INTERVAL_Y"]]
                   for j in range(food["capacity"])]
    return dict(schema=SCHEMA,source="RESD_Interface.mbs",frames=frames,bindings=bindings,
                heroes=panels,params=p,slots=slots,messages=messages,views=views,**layout), atlas,extra


def verify(data_root="data/dump", web_root="data/web"):
    out = Path(web_root)/"seed-pallet"
    manifest, atlas, extra = build(data_root)
    require(json.loads((out/"manifest.json").read_bytes()) == manifest, "seed-pallet manifest mismatch")
    require((out/"atlas.png").read_bytes() == atlas, "seed-pallet atlas mismatch")
    require((out/"panels.png").read_bytes()==extra,"inventory panel mismatch")
    return dict(frames=len(manifest["frames"]),slots=len(manifest["slots"]),bytes=len(atlas),
                panels=len(manifest["views"]["frames"]),panelBytes=len(extra))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", type=Path, default=ROOT/"data/dump")
    parser.add_argument("--web-root", type=Path, default=ROOT/"data/web")
    parser.add_argument("--verify", action="store_true")
    args = parser.parse_args()
    if args.verify:
        print(verify(args.data_root,args.web_root))
        return
    manifest, atlas, extra = build(args.data_root)
    out = args.web_root/"seed-pallet"
    out.mkdir(parents=True, exist_ok=True)
    for name,payload in (("atlas.png",atlas),("panels.png",extra)):
        with tempfile.NamedTemporaryFile(dir=out, delete=False) as tmp:
            tmp.write(payload)
        os.replace(tmp.name, out/name)
    heroes.write_json(out/"manifest.json", manifest)
    print(out, len(manifest["frames"]), "sprites,", len(atlas), "bytes")


if __name__ == "__main__":
    main()
