#!/usr/bin/env python3
"""Bake the local RE vendor UI and its item bag/box panels, labels and sound cues."""
import argparse
from pathlib import Path
import struct
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import bake_heroes as heroes
import bake_hud as hud
from bake_attic_audio import cue_map, parse_otm
from bake_loot import put, source, text_probe
from bake_powers import immediate, half, speed
from probe_movement import number, require

SCHEMA = "odin-sphere-port/shop-ui@1"
ATLAS = "shops/ui/atlas.png"
BAGS = dict(gwen="MM_BAG_2G", cornelius="MM_BAG_2C", mercedes="MM_BAG_2M",
            oswald="MM_BAG_2O", velvet="MM_BAG_2V")
# Arguments at the native window calls, in FMBS index order.
WINDOWS = (
    ("A0", 0x8146a558), ("A1", 0x8146a5b2), ("A2", 0x8146a6a0),
    ("B0", 0x8146a89e), ("B1", 0x8146a922), ("B2", 0x8146aae6),
    ("B_CURSOR0", 0x8146a966), ("B_CURSOR1", 0x8146aa54),
    ("C0", 0x8146b6ce), ("C1", 0x8146ba16), ("C2", 0x8146bfe2),
    ("C_CURSOR0", 0x8146ba8a), ("C_CURSOR1", 0x8146be10),
    ("C_SLIDER", 0x8146bf0e), ("C_ARROW", 0x8146b03e),
    ("D0", 0x8146ccc6), ("D1", 0x8146cf6c), ("D2", 0x8146d0d0))
MESSAGES = (139, 140, 141, 142, 143, 383, 397, 398, 409, 419, *range(712, 720),
            *range(743, 747), *range(785, 790), 791, 802, 803, 804, *range(817, 821),
            *range(823, 827), 837, 838)


def registry(cpk):
    folder = cpk / "Odin2_RE/DbReg"
    named = (folder / "DbRegDb.drg").read_bytes()
    base = (folder / "DbReg.drg").read_bytes()
    patch = (cpk / "Odin2_PATCH1_RE/DbReg/DbReg.drg").read_bytes()
    require(all(d.startswith(b"DRG\0") for d in (named, base, patch)), "DRG header")
    n, count, _, first, table = struct.unpack_from("<5I", named, 4)
    require(first + n*144 == table and len(named) == table+count*208, "DRG layout")

    def group(label, size, start, original, updated):
        pos, = (i for i in range(first, table, 144)
                if named[i+80:i+112].split(b"\0")[0] == label.encode("ascii"))
        require(struct.unpack_from("<II", named, pos) == (size, start), label, "section")
        rows = [named[table+i*208:table+(i+1)*208] for i in range(start, start+size)]
        sig = b"".join(r[4:8] for r in rows)
        for bank, offset in ((base, original), (patch, updated)):
            require(bank.count(sig) == 1 and bank.index(sig) == 4+4*offset, label, "alignment")
        params = {row[16:80].split(b"\0")[0].decode("ascii"):number(patch[4+i*4:8+i*4])
                  for i, row in enumerate(rows, updated)}
        require(len(params) == size, label, "duplicate field")
        return params

    return dict(params=group("VENDOR", 67, 0x1794, 0x17b8, 0x178c),
                itemBag=group("ITEMBAG", 43, 0x1682, 0x16a6, 0x167a),
                itemEdit=group("ITEMEDIT", 21, 0x16ad, 0x16d1, 0x16a5))


def layout(image, params, itemBag, itemEdit):
    require(image[:4] == b"SCE\0" and image[0x1000:0x1004] == b"\x7fELF", "RE image")
    def check(va, raw):
        data = bytes.fromhex(raw)
        off = va-0x81000000+0x10e0
        require(image[off:off+len(data)] == data, "shop routine", hex(va))

    # Both the B1 track selector and the third menu action call 0x813c9efc.
    check(0x8146a93a, "5ff7dffa002805d0")
    check(0x8146a99a, "022808d15ff7adfa")
    check(0x813c9f2a, "d5f83005222801d1")  # actor +0x530 == 34
    require([immediate(image, a) for a in (0x8146a942, 0x8146a94e)] == [0,1],
            "item box enabled/disabled labels")
    require(immediate(image, 0x814324ac) == 692 and immediate(image, 0x814337e0) == 4,
            "item cursor and box pages")
    # Cell scale when unfocused/focused. The 0.2 adjustment also applies to
    # empty cells. Keep the renderer free to choose its own focus transitions.
    check(0x814320d2, "43f23330c3f63370")
    check(0x81433200, "4cf6cd41d4f89c01c3f64c61")
    require(immediate(image, 0x814320e6) == 0x3f000000, "unfocused item scale")
    equipped = speed(image, 0x813fac4e)
    for addr, table, field, base in (
            (0x8146a3b2, params, "POS_X", 0x178c),
            (0x8146c612, params, "POS_X", 0x178c),
            (0x8146ba22, params, "LIST_SCALE", 0x178c),
            (0x8146b26e, params, "LIST_LINESIZE_Y", 0x178c),
            (0x81431e64, itemBag, "LIST_POS_X", 0x167a),
            (0x81431e78, itemBag, "LIST_POS_Y", 0x167a),
            (0x81432270, itemBag, "ITEM_POS_INTERVAL_X", 0x167a),
            (0x8143222c, itemBag, "ITEM_POS_INTERVAL_Y", 0x167a),
            (0x81432296, itemBag, "LIST_SEED_SIZE_Y", 0x167a),
            (0x814322c8, itemBag, "STACKITEM_POS_INTERVAL_X", 0x167a),
            (0x814322e0, itemBag, "LIST_MANDRAGORA_SIZE_Y", 0x167a),
            (0x8146d690, itemEdit, "ARROW_POS_X", 0x16a5),
            (0x8146d6a0, itemEdit, "ARROW_POS_Y", 0x16a5),
            (0x8146d81a, itemEdit, "INPUT_SCALE", 0x16a5),
            (0x8146d836, itemEdit, "OUTPUT_SCALE", 0x16a5),
            (0x8146d84a, itemEdit, "INPUT_POS_X", 0x16a5),
            (0x8146d870, itemEdit, "OUTPUT_POS_X", 0x16a5)):
        require(immediate(image, addr) == base+list(table).index(field), hex(addr), field)
    require(immediate(image, 0x8146c62e) == 20, "sell grid capacity")
    check(0x8146c7a8, "cdcccccc")  # /5
    require([half(image, va) for va in (0x81432286, 0x814322dc, 0x81432324)] ==
            [0x2f08, 0x2f06, 0x2f04], "item row limits")
    x, y = itemBag["LIST_POS_X"], itemBag["LIST_POS_Y"]
    w, h = itemBag["ITEM_POS_INTERVAL_X"], itemBag["ITEM_POS_INTERVAL_Y"]
    dx = itemBag["STACKITEM_POS_INTERVAL_X"]
    seed = y + 3*h + itemBag["LIST_SEED_SIZE_Y"]
    herb = seed + itemBag["LIST_MANDRAGORA_SIZE_Y"]
    return dict(boxClass=half(image, 0x813c9f2e) & 255,
                itemScale=.5, focusScale=.7, emptyExtraScale=.2, equipOffset=[equipped, equipped],
                sellSlots=[[params["SELL_ITEM_POS_X"] + i%5*params["SELL_ITEM_SIZE_X"],
                            params["SELL_ITEM_POS_Y"] + i//5*params["SELL_ITEM_SIZE_Y"]] for i in range(20)],
                slots=[[x+i%8*w, y+i//8*h] for i in range(32)],
                seedSlots=[[x+speed(image, 0x814322ac)+i*dx, seed] for i in range(7)],
                mandragoraSlots=[[x+speed(image, 0x814322f6)+i*dx, herb] for i in range(5)])


def build(data_root):
    dump = Path(data_root)
    cpk = dump / "cpk"
    gui = cpk / "Odin2_PATCH1_RE/GUI"
    db = heroes.mbs_dump.parse_mbs((gui / "RESD_Interface.mbs").read_bytes())["sect"]
    image = (dump / "vpk/eboot.bin").read_bytes()
    regs = registry(cpk)
    grid = layout(image, **regs)
    msg = text_probe.parse_fms(source("msgsheet/SystemMsg.fms", cpk).read_bytes())["entries"]
    messages = {str(i):msg[i]["text"] for i in MESSAGES}
    require([immediate(image, a) for a in (0x8146bd62, 0x8146bba4, 0x8146bc54,
                                           0x8146bda2, 0x8146caf0)] == [139, 140, 140, 141, 142],
            "shop prompts")
    require("購買" in messages["141"] and "出售" in messages["142"] and
            "１２８" in messages["398"], "shop labels")
    otm = cpk / "Odin2_RE/OTM/Interface.otm"
    require(struct.unpack_from("<H", otm.read_bytes(), 0x56)[0] == len(db["obj"]) == 953,
            "OTM/FMBS object count")
    notes = parse_otm(otm)
    bank = cue_map(dump)
    sids = dict(open=350, close=351, cursor=334, confirm=334, move=333, cancel=335, error=337, trade=346)
    for tag, addr in (("move", 0x813f959c), ("error", 0x813f95c2),
                      ("move", 0x8146bad8), ("confirm", 0x8146bc6c), ("cancel", 0x8146bcb6),
                      ("error", 0x8146b7e6), ("trade", 0x8146be3c), ("trade", 0x8146cc30)):
        require(immediate(image, addr) == sids[tag], "shop sound", tag)
    cues = {tag:bank[sid] for tag, sid in sids.items()}

    objects = {}

    def collect(index, name):
        obj = db["obj"][index]
        require(obj["name"] == name, "unexpected UI object", index, name)
        tracks = []
        for tr in db["track"][obj["track_id"]:obj["track_id"]+obj["track_no"]]:
            keys = []
            for frame, row in heroes.schedule(db, tr):
                trans = db["trans"][row["trans_id"]]
                keys.append(dict(frame=frame, key=row["key_id"], transform=row["trans_id"],
                                 move=trans["move"][:2], scale=[round(v, 5) for v in trans["scale"]],
                                 alpha=int(trans["fog"][-2:], 16), fog=trans["fog"],
                                 inKey=row["in_key"], inTrans=row["in_trans"], flags=row["flags"]))
            tracks.append(dict(track=tr["i"], label=tr["b14"], frames=tr["time_sum"],
                               loopStart=tr["time_once"], keys=keys))
        sounds = [dict(frame=f, soundId=sid, cue=bank[sid], track=track)
                  for f, sid, _, _, track, _, _ in notes.get(index, [])]
        objects[name] = dict(object=index, frames=max(t["frames"] for t in tracks),
                             tracks=tracks, notes=sounds)
        return tracks

    for i, (suffix, addr) in enumerate(WINDOWS, 782):
        require(immediate(image, addr) == i, "shop dispatch", suffix)
        collect(i, "SHOP_WINDOW_"+suffix)
        expected = {"A0":(1,350), "A2":(0,351), "B0":(1,350), "B2":(0,351),
                    "C0":(1,350), "C2":(0,351), "D0":(1,350), "D2":(0,351),
                    "B_CURSOR1":(0,334), "C_CURSOR1":(0,334)}.get(suffix)
        require([note[:2] for note in notes.get(i, [])] == ([expected] if expected else []),
                "shop OTM", suffix)

    tex = hud.ftx.decode_texture((gui / "SD_Interface.ftx").read_bytes())
    tex.append(dict(w=2, h=2, img=b"\xff"*16))  # untextured vertex gradient
    sprites, sources, lighter = {}, {}, []

    def layers(key):
        k = db["key"][key]
        return db["layer"][k["layer_set"]:k["layer_set"] + k["layer_no"]]

    def draw(name, key, transform=0, select=None, res=2, fog=None):
        rows, blends = [], set()
        trans = db["trans"][transform]
        for i, layer in enumerate(layers(key)):
            if select is not None and i not in select:
                continue
            require(layer["flags"] in (1, 5), "shop layer", name, layer)
            blends.add(layer["blend"])
            q = db["quad"][layer["s2_id"]]
            dst = hud.apply_trans(q["dst"], trans)
            white = layer["flags"] & 4
            rows.append((dst, [[.5,.5]]*4 if white else q["uv"], len(tex)-1 if white else layer["tex"],
                         q["color"], fog or trans["fog"]))
        require(name not in sprites and blends in ({0}, {1}), "ambiguous shop sprite", name)
        if blends == {1}:
            lighter.append(name)
        sources[name] = dict(key=key, transform=transform)
        if fog is not None:
            sources[name]["fog"] = fog
        if select is not None:
            sources[name]["layers"] = select
        sprites[name] = hud.raster(tex, rows, res)

    def poses(name, *aliases, res=2):
        keys = [k for tr in objects[name]["tracks"] for k in tr["keys"]]
        require(len(aliases) == len(keys), name, "sprite count")
        for k, alias in zip(keys, aliases):
            draw(alias, k["key"], k["transform"], res=res)

    for panel in ("A1", "C1", "D1"):
        poses("SHOP_WINDOW_"+panel, panel)
    poses("SHOP_WINDOW_B1", "B1", "B1_LOCKED")
    for prefix in ("B_CURSOR", "C_CURSOR"):
        poses("SHOP_WINDOW_"+prefix+"0", prefix+"0", prefix+"0_ALT")
        flashes = objects["SHOP_WINDOW_"+prefix+"1"]["tracks"][0]["keys"]
        require(len({k["key"] for k in flashes}) == 1 and
                [k["alpha"] for k in flashes] == [255,0,255,0,255], prefix, "flash")
        draw(prefix+"1", flashes[0]["key"], flashes[0]["transform"])
    poses("SHOP_WINDOW_C_ARROW", "C_ARROW_UP", "C_ARROW_UP_ALT", "C_ARROW_DOWN", "C_ARROW_DOWN_ALT")
    start, end = objects["SHOP_WINDOW_C_SLIDER"]["tracks"][0]["keys"]
    slider = [layers(k["key"]) for k in (start, end)]
    require(len(slider[0]) == len(slider[1]) == 5, "slider layers")
    for i, (a,b) in enumerate(zip(*slider)):
        first, last = (db["quad"][layer["s2_id"]] for layer in (a,b))
        require(first["uv"] == last["uv"] and first["color"] == last["color"] and
                [[x,y+(256 if i>=3 else 0)] for x,y in first["dst"]] == last["dst"], "slider path")
    for alias, indices in (("C_SLIDER", [0,1,2]), ("C_SLIDER_GLOW", [3]), ("C_SLIDER_KNOB", [4])):
        draw(alias, start["key"], start["transform"], indices)

    collect(immediate(image, 0x8146d688), "ARROW_A")
    poses("ARROW_A", "ARROW_A", "ARROW_A_ALT")
    for addr, name in ((0x813fab7a, "MARU"), (0x813fac46, "EQU")):
        collect(immediate(image, addr), name)
        poses(name, name)
    for i, name in enumerate(("BAG_CURSOR_A", "BAG_CURSOR_B", "BAG_CURSOR_C"), 692):
        tr, = collect(i, name)
        # A/B immediately loop. The following physical row is the interpolation
        # target, not another 120 frames in the timeline.
        if i < 694:
            source_track = db["track"][tr["track"]]
            target = db["time"][source_track["time_id"]+1]
            angle = db["trans"][target["trans_id"]]["rotate"][2]
            require(tr["frames"] == 120 and tr["loopStart"] == 0 and
                    tr["keys"][0]["inTrans"] and round(angle, 5) == -6.28319, name, "turn")
            tr["endRotation"] = angle
        poses(name, name)
    digits = {}
    box, bag = immediate(image, 0x81433802), immediate(image, 0x814333d6)
    panels = [(box, "MM_ITEMBOX_2", 4)] + [(bag+i*22, name, 2) for i, name in enumerate(BAGS.values())]
    for obj, name, pages in panels:
        tracks = collect(obj, name)
        require([t["label"] for t in tracks] == list(range(len(tracks))), name, "panel labels")
        for tr in tracks[:pages+1]:
            n = tr["label"]
            k, = tr["keys"]
            draw(name+("_"+str(n) if n else ""), k["key"], k["transform"], res=2 if n else 1)
        digits[name] = []
        for tr in tracks[pages+1:]:
            keys = tr["keys"]
            require([k["key"] for k in keys] == list(range(194,204)) and
                    len({k["transform"] for k in keys}) == 1, name, "digit strip")
            digits[name].append(keys[0]["move"])
        for i, state in ((-1,"1"), (1,"3")):
            expected = (1,350) if i == -1 else (0,351)
            require(db["obj"][obj+i]["name"] == name.replace("2", state) and
                    [n[:2] for n in notes.get(obj+i, [])] == [expected], name, state, "panel OTM")
            objects[name]["openNote" if i == -1 else "closeNote"] = dict(
                object=obj+i, frame=expected[0], soundId=expected[1], cue=bank[expected[1]])
    # Digit locations are separate from the glyphs. Apply only the authored
    # S7 colour so the same glyph can be used at any digit location.
    maximum = db["trans"][803]["fog"]
    require(maximum == "#c0c0c0ff" and all(db["trans"][i]["fog"] == maximum for i in (804,805)),
            "item capacity colour")
    for n in range(10):
        draw("DIGIT_"+str(n), 194+n)
        draw("DIGIT_MAX_"+str(n), 194+n, fog=maximum)
    frames, atlas = hud.pack(sprites)
    return dict(schema=SCHEMA, atlas=ATLAS, frames=frames, sources=sources, lighter=lighter,
                objects=objects, messages=messages, cues=cues, bags=BAGS, digits=digits,
                sliderDelta=256, **grid, **regs), atlas


def export(data_root, web_root, check=False):
    data, atlas = build(data_root)
    out = Path(web_root)
    put(out / ATLAS, atlas, check)
    put(out / "shops/ui.json", data, check)
    return dict(objects=len(data["objects"]), frames=len(data["frames"]), bytes=len(atlas),
                messages=len(data["messages"]), cues=len(set(data["cues"].values())))


def verify(data_root=ROOT/"data/dump", web_root=ROOT/"data/web"):
    return export(data_root, web_root, True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", type=Path, default=ROOT/"data/dump")
    parser.add_argument("--web-root", type=Path, default=ROOT/"data/web")
    parser.add_argument("--verify", action="store_true")
    opts = parser.parse_args()
    print(export(opts.data_root, opts.web_root, opts.verify))
