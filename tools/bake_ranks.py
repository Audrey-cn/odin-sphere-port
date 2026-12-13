#!/usr/bin/env python3
"""Extract Refined's chain, result, rank and score artwork from the local interface."""
import argparse
import json
from pathlib import Path
import struct
import sys

ROOT = Path(__file__).resolve().parents[1]
DATA, WEB = ROOT / "data/dump", ROOT / "data/web"
sys.path.insert(0, str(ROOT / "tools"))
import bake_cooking as cooking
import bake_hud as hud
from bake_attic_audio import parse_otm, cue_map
from bake_heroes import pose, require
from bake_loot import put, source
from bake_powers import speed, immediate
from bake_transmute import source_reader

SCHEMA = "odin-sphere-port/ranks@1"
RANKS = "SABCD"


def parameters(dump):
    db = dump / "cpk/Odin2_RE/DbReg"
    names, old = (db/"DbRegDb.drg").read_bytes(), (db/"DbReg.drg").read_bytes()
    patch = (dump/"cpk/Odin2_PATCH1_RE/DbReg/DbReg.drg").read_bytes()
    require(all(d.startswith(b"DRG\0") for d in (names, old, patch)), "DRG")
    count, n, _, start, table = struct.unpack_from("<5I", names, 4)
    require(table == start+count*144 and len(names) == table+n*208, "registry layout")
    result = {}
    for off in range(start, table, 144):
        group = names[off+80:off+144].split(b"\0")[0]
        if group not in (b"COCKPIT", b"STAGECLEAR", b"PLAYER", b"STAGEMAP"):
            continue
        length, idx = struct.unpack_from("<2I", names, off)
        rows = [names[table+208*i:table+208*(i+1)] for i in range(idx, idx+length)]
        values = b"".join(r[4:8] for r in rows)
        require(old.count(values) == 1, group)
        if group != b"PLAYER":
            require(patch.count(values) == 1, group)
        for j, r in enumerate(rows):
            name = r[16:80].split(b"\0")[0].decode("ascii")
            if group == b"COCKPIT" and not name.startswith("COMBO_"):
                continue
            if group == b"STAGEMAP":
                if name not in ("POS_X", "POS_Y", "RANK_GAUGE_ALPHA"):
                    continue
                name = "MAP_"+name
            if group == b"PLAYER":
                index = {"CHAIN_BREAK_TIME": 0x162, "CHAIN_INTERVAL_TIME": 0x191}.get(name)
                if index is None:
                    continue
                # The patch changed PLAYER's layout outside these two spans.
                span = values[4*(j-5):4*(j+6)]
                require(patch.count(span) == 1 and patch.index(span) == 4+4*(index-5), name)
            require(name not in result, name)
            result[name] = cooking.number(r[4:8])
    require(len(result) == 60 and result["CHAIN_BREAK_TIME"] == 160 and
            result["CHAIN_INTERVAL_TIME"] == 0, "chain constants")
    return result


def motion(dump, read):
    raw = (dump/"vpk/eboot.bin").read_bytes()

    def constant(hi, lo=None):
        a, b = read(hi, "<2H")
        require(a & 0xfbf0 == 0xf2c0, hex(hi))
        top = (a & 15)<<12 | (a & 0x400)<<1 | (b & 0x7000)>>4 | b & 0xff
        word = top<<16 | (immediate(raw, lo) if lo else 0)
        return struct.unpack("<f",struct.pack("<I", word))[0]

    values = dict(x=-constant(0x8141b310), y=constant(0x8141b33a),
                  step=constant(0x8141b51e, 0x8141b51a),
                  digitX=speed(raw, 0x8141b436), digitY=speed(raw, 0x8141b444),
                  spacing=speed(raw, 0x8141b492), angle=constant(0x8141b458, 0x8141b452),
                  rate=constant(0x81461c0a, 0x81461c06), maxStep=speed(raw, 0x81461c1e))
    require(round(1/values["step"]) == 15 and values["spacing"] == -30 and
            values["maxStep"] == 10 and abs(values["angle"]+.2618)<.0001, "HUD motion")
    return values


def run(data_root=DATA, web_root=WEB, verify=False):
    dump, web = Path(data_root), Path(web_root)
    cpk, out = dump/"cpk", web/"village"
    read = source_reader(dump/"vpk/eboot.bin")
    require(read(0x8132e11e, "<2H") == (0xf45f, 0x70b1) and
            read(0x8132e0ca, "<2H") == (0xf240, 0x1091), "player chain settings")
    moves = motion(dump, read)
    params = parameters(dump)
    values = source("Other/ScoreParam.bin",cpk).read_bytes()
    scores, count, size, flags = struct.unpack_from("<4I",values,struct.unpack_from("<I",values,8)[0]+16)
    require((count,size,flags) == (8,16,0), "threshold rows")
    limits = list(struct.iter_unpack("<4I",values[scores:scores+count*size]))
    require(limits == [(1000,750,500,250)]*8 and immediate((dump/"vpk/eboot.bin").read_bytes(),
            0x81460962) == 221, "threshold counter")
    _, _, sec = cooking.load(cpk, "GUI", "Interface")
    tex = hud.ftx.decode_texture(source("GUI/SD_Interface.ftx", cpk).read_bytes())
    # Flags & 4 uses a flat vertex colour even though FMBS contains UVs.
    tex = [*tex, dict(w=2, h=2, img=bytes([255])*16)]
    sprites, owners, aliases, bindings, timeline = {}, {}, {}, {}, {}

    def track(i, n):
        obj = sec["obj"][i]
        require(n < obj["track_no"], i, n)
        tr = sec["track"][obj["track_id"]+n]
        rows = []
        for t in sec["time"][tr["time_id"]+tr["time_start"]:tr["time_id"]+tr["time_no"]]:
            rows.append(t)
            if t["flags"] & 4:
                require(t["loop_id"] == 0 and tr["time_once"] == 0, tr["i"])
                break
            if t["flags"] & 0x800:
                break
        return obj["name"], tr, rows

    def sprite(i, n, row=-1, *, suffix=None, blend=0, res=2):
        name, tr, times = track(i, n)
        key = name + (f":{tr['b14']}" if suffix is None else suffix)
        t = times[row]
        layers = [q for q in pose(sec, t) if q["blend"] == blend]
        require(layers and key not in bindings, key)
        if t["flags"] & 2:
            # Both scroll arrows use key 95. Only the upper arrow is mirrored.
            require((i,n,t["key_id"]) == (454,2,95), key)
            y0 = sec["trans"][t["trans_id"]]["move"][1]
            for q in layers:
                q["dst"] = [[x,2*y0-y] for x,y in q["dst"]]
        bindings[key] = dict(object=i, track=tr["i"], label=tr["b14"], time=t["i"],
                             key=t["key_id"], transform=t["trans_id"], blend=blend)
        if suffix and suffix.endswith(":flash"):
            # FMBS tween starts with a wide, transparent glyph. Keep its
            # geometry for interpolation, storing opacity outside the atlas.
            glyph, = layers
            require(glyph.pop("color") == "#ffffff00" and t["in_key"], key)
            bindings[key]["alpha"] = 0
        rows = [(q["dst"], [[.5,.5]]*4 if q["flags"] & 4 else q["uv"],
                 len(tex)-1 if q["flags"] & 4 else q["tex"], q.get("color","#ffffffff"),
                 q.get("tint","#ffffffff")) for q in layers]
        owner = owners.setdefault((res, json.dumps(rows, separators=(",",":"))), key)
        if key == owner:
            sprites[key] = hud.raster(tex, rows, res)
        aliases[key] = owner

    require(track(226, 0)[0] == "N_GAUGE_CHAIN" and track(227, 0)[0] == "N_GAUGE_CHAIN_1",
            "chain objects")
    digits = []
    for i in (1, 2, 3):
        _, tr, rows = track(226, i)
        t, = rows
        require(t["key_id"] == 907 and tr["b14"] == i, "digit placement")
        digits.append(sec["trans"][t["trans_id"]]["move"][:2])
    sprite(226, 0, suffix="")
    sprite(226, 0, 0, suffix=":flash")
    sprite(226, 0, 2, suffix=":shift")
    for j in range(10):
        sprite(227, j)
        sprite(227, j, 0, suffix=f":{j}:flash")
    for i in range(449, 455):
        for j in range(sec["obj"][i]["track_no"]):
            # Keep the settled position. The exit starts from its visible pose.
            sprite(i, j, 0 if i == 450 else -1, res=1 if j == 0 or i <= 450 else 2)
    sprite(449, 1, 6, suffix=":title", res=1)
    sprite(449, 1, 6, suffix=":glint", blend=1, res=1)
    for i in (220,221):
        name, tr, rows = track(i,0)
        require(name in ("COUNTER_B","COUNTER_S") and len(rows)==10 and tr["time_sum"]==10,name)
        for number in range(10):
            sprite(i,0,number,suffix=f":{number}")
    for n, grade in enumerate(RANKS):
        letter, gauge = 456+n, 600+n
        require(track(letter, 0)[0] == "LV_"+grade and
                track(gauge, 0)[0] == "RANKGAUGE_"+grade, grade)
        sprite(letter, 0, suffix="")
        sprite(letter, 1, 0, suffix=":shadow", blend=2)
        sprite(gauge, 0, 0, suffix="")
        for j in range(1, 19):
            sprite(gauge, 0, j, suffix=f":{j}", blend=1)
    for i in sorted({b["object"] for b in bindings.values()}):
        obj = sec["obj"][i]
        tracks = []
        for j in range(obj["track_no"]):
            _, tr, rows = track(i, j)
            elapsed, keys = 0, []
            for t in rows:
                transform = sec["trans"][t["trans_id"]]
                keys.append(dict(start=elapsed, frames=t["frames"], key=t["key_id"],
                                 transform=t["trans_id"], interp=t["in_trans"],
                                 move=transform["move"][:2], scale=transform["scale"],
                                 fog=transform["fog"]))
                elapsed += t["frames"]
            require(elapsed == tr["time_sum"] or (elapsed == tr["time_sum"]+1 and
                    rows[-1]["flags"] & 0x800), "track duration", tr["i"])
            tracks.append(dict(label=tr["b14"], frames=tr["time_sum"], keys=keys))
        timeline[obj["name"]] = tracks
    names = cue_map(dump)
    cues = {sec["obj"][i]["name"]: [dict(frame=f, sound=s, cue=names[s], level=volume)
                                    for f, s, volume, *_ in rows]
            for i, rows in parse_otm(source("OTM/Interface.otm", cpk)).items()
            if sec["obj"][i]["name"] in timeline}
    require(len(cues) == 6, "result sound events")
    packed, atlas = hud.pack(sprites)
    frames = {name: packed[owner] for name, owner in aliases.items()}
    meta = dict(schema=SCHEMA, frames=frames, bindings=bindings, digits=digits, thresholds=limits[0],
                params=params, motion=moves, timeline=timeline, cues=cues)
    put(out/"ranks.png", atlas, verify)
    put(out/"ranks.json", meta, verify)
    return dict(objects=len(timeline), frames=len(frames), rasters=len(packed), cues=len(cues))


def verify(data_root=DATA, web_root=WEB):
    return run(data_root, web_root, True)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--data-root", type=Path, default=DATA)
    cli.add_argument("--web-root", type=Path, default=WEB)
    cli.add_argument("--verify", action="store_true")
    args = cli.parse_args()
    print("verified" if args.verify else "wrote", run(args.data_root, args.web_root, args.verify))
