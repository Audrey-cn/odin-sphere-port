#!/usr/bin/env python3
"""Read local FUKIDASHI controls, palette sets and Os2UI_MsgDialog strips."""
import argparse
import hashlib
import json
from pathlib import Path
import struct
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import eboot_extract
from bake_boot import bake_section, parse_mbs
from bake_bosses import require
from bake_finale import IMAGE
from build_routes import source
from text_probe import parse_fms

SCHEMA = "odin-sphere-port/dialogue@1"
OUTPUT = Path("text/dialogue.json")


def message_strip(cpk, web_root, code):
    # Os2UI_MsgDialog +490 is the FMBS base. The renderer adds 3*(lines-1).
    require(code[0x444a2a:0x444a32].hex()=="40f26f30c4f89004" and
            code[0x4440d8:0x4440e0].hex()=="c2eb820009180339" and
            code[0x3ff9b6:0x3ff9be].hex()=="5ff49b70c4f89004", "message poses")
    # +25 is the instant-text flag. The long constructor 19572a sets it,
    # then +22 selects the chapter heading and +20 selects confirmation.
    # Other calls to 1957a2 use the upper left-aligned typewriter instead.
    def calls(entries):
        for pc, msg in entries:
            lo, hi = struct.unpack_from("<HH", code, pc)
            require(pc+4-0x800000+((lo&2047)<<12)+((hi&2047)<<1)==0x19572a, hex(pc))
            a,b = struct.unpack_from("<HH", code, pc-8)
            require((a,b) in ((0xf240,0x1100+(msg&255)), (0xf45f,0x7100+msg//2))
                    or b==0x2100+msg, "message ID", msg)
        return sorted(msg for _,msg in entries)

    title = calls([(0x19f802,197), (0x1a142a,284), (0x1a193a,294), (0x19f044,312)])
    center = calls([(0x19f8e0,206), (0x19f96e,208), (0x1a15a0,290), (0x1a162a,291),
                    (0x1a1b00,299), (0x1a1d18,303), (0x19f762,335), (0x19f778,336), (0x19fa7e,340)])
    require(code[0x19633e:0x196346].hex()=="0020ccf2c820c5f8" and
            code[0x19634e:0x196356].hex()=="43f23331c5f83005" and
            code[0x196384:0x19638a].hex()=="3220c5f81806", "message geometry and confirmation")
    db = (cpk/"Odin2_PATCH1_RE/DbReg/DbReg.drg").read_bytes()
    size, = struct.unpack_from("<f", db, 4+0x16d1*4)
    delay,fade,interval = struct.unpack_from("<3H", code, 0x6f2074)
    require((size,delay,fade,interval)==(18,0,6,2), "message font")
    colors = []
    for i in range(18):
        pos = 0x3f27fc + 16*(i-1) if i else 0x3f27ee
        require(code[pos+1:pos+6:2].hex()=="212223", "MOVS RGB", i)
        colors.append("#"+code[pos:pos+6:2].hex())
    require(colors[6]=="#ffff00" and colors[9]=="#88ff88", "message colors")
    rig = dict(clips={}, poses=[], transforms=[], title=title, center=center, colors=colors,
               size=size, delay=delay, fade=fade, interval=interval, speed=.7)
    folder = Path(web_root)/"menu/Interface"
    atlas = json.loads((folder/"rig.json").read_bytes())
    raw = source("GUI/RESD_Interface.mbs",cpk).read_bytes()
    require(atlas["mbs"]==hashlib.sha256(raw).hexdigest(), "refresh menu atlas")
    objects = [(310,"TUTORIAL_STAGE",2), (311,"TUTORIAL_STAGE_1",1), (312,"TUTORIAL_STAGE_2",1)]
    for lines in range(1,8):
        for step in range(3):
            objects.append((879+3*(lines-1)+step, f"MULTI_F_{lines}_{step+1}", 1))
    used = set()
    bake_section(rig, parse_mbs(raw, "RESD_Interface.mbs")["sect"], objects, 0, used)
    require(used=={0,1} and all((folder/f"{i}.png").is_file() for i in used), "message textures")
    lengths = [clip["tracks"][clip["main"]]["length"] for clip in rig["clips"].values()]
    require(lengths==[58,1,31]+[18,60,18]*7, "message durations")
    return rig


def controls(cpk):
    db = (cpk / "Odin2_RE/DbReg/DbRegDb.drg").read_bytes()
    patch = (cpk / "Odin2_PATCH1_RE/DbReg/DbReg.drg").read_bytes()
    count, _, _, groups, table = struct.unpack_from("<5I", db, 4)
    p, = [p for p in range(groups, groups + count*144, 144)
          if db[p + 80:p + 112].split(b"\0")[0] == b"FUKIDASHI"]
    size, start = struct.unpack_from("<II", db, p)
    rows = [db[table + i*208:table + (i+1)*208] for i in range(start, start + size)]
    signature = b"".join(r[4:8] for r in rows)
    require(size == 18 and patch.count(signature) == 1, "FUKIDASHI group")
    pos = patch.index(signature)
    require(pos == 4 + 0x18b2*4, "FUKIDASHI patch offset")
    return {r[16:80].split(b"\0")[0].decode():round(struct.unpack_from("<f", patch, pos + j*4)[0], 6)
            for j, r in enumerate(rows)}


def placements(cpk, web_root):
    # Reuse the scene-to-ODB references, check speaker, line number and time
    # against each original record before attaching any additional metadata.
    tables = json.loads((Path(web_root) / "text/story_events.json").read_bytes())["chapters"]
    events = {}
    for route in tables.values():
        for chapter in route.values():
            for scene in chapter.values():
                for e in scene["events"]:
                    require(e["lines"] == events.setdefault(e["id"], e["lines"]), "shared ODB", e["id"])
    result = {}
    for eid, lines in sorted(events.items()):
        require(eid.replace("_", "").isalnum(), "event ID")
        raw = source("EventTxt/" + eid + ".ODB", cpk).read_bytes()
        base = 32 if raw[:4] == b"ODB0" else 16
        require(raw[base:base+4] == b"ODBP", eid)
        size, count = struct.unpack_from("<II", raw, base+8)
        pos = base + size
        cues = []
        for _ in range(count):
            require(raw[pos:pos+4] == b"ODBT", eid)
            speaker = raw[pos+40:pos+56].split(b"\0")[0].decode("ascii")
            for index in range(struct.unpack_from("<H", raw, pos+16)[0]):
                rec = pos + 64 + index * 128
                kind, frame, dur, seq = struct.unpack_from("<HHHh", raw, rec)
                if kind != 2:
                    continue
                require(raw[rec+8:rec+10] == b"\0\0", "unexpected speaker flags", eid)
                x, y = struct.unpack_from("<ff", raw, rec+24)
                style, shape = struct.unpack_from("<ii", raw, rec+48)
                require(style in (1, 2) and shape in (0, 1, 15), eid, style, shape)
                cues.append((dict(id=seq, frame=frame, dur=dur, speaker=speaker),
                             [style, shape, round(x, 4), round(y, 4)]))
            pos += struct.unpack_from("<I", raw, pos+8)[0]
        cues.sort(key=lambda c: c[0]["frame"])
        require([line for line, _ in cues] == lines, "line alignment", eid)
        result[eid] = [cue for _, cue in cues]
    require(len(result) == 243 and sum(map(len, result.values())) == 765, "NPC dialogue set")
    return result


def extract(data_root, web_root):
    root = Path(data_root)
    cpk = root / "cpk"
    raw = (root / "vpk/eboot.bin").read_bytes()
    require(hashlib.sha256(raw).hexdigest() == IMAGE, "unrecognized dialogue program")
    load = eboot_extract.parse(raw)[3][0]
    require(load["vaddr"] == 0x81000000, "program base")
    code = memoryview(raw)[load["file"]:load["file"] + load["filesz"]]
    # 8142e700: 816c7618 + (4 * type - type) << 4.
    require(code[0x42e700:0x42e710].hex() == "47f21860c4eb8401c8f26c1000eb0110", "palette stride")
    # 81449706: 5 choices, help #599, labels #573, selected byte minus one.
    require(code[0x44970c:0x44972e].hex() ==
            "0520c7f8800140f25720c7f888010120c7f88c0140f23d20c7f8840194f86a000138", "setting order")
    require(code[0x426124:0x426132].hex() == "48f26a41c0f20101405c052801d0", "no fan if sound only")
    require(code[0x448a58:0x448a60].hex() == "40f279225ff48073", "message preview")
    require(code[0x1a40c8:0x1a40d0].hex() == "99ed068ad9ed078a" and
            code[0x42d7ba:0x42d7c2].hex() == "7aee81aa3aee21aa", "speaker offsets")
    messages = parse_fms(source("msgsheet/SystemMsg.fms", cpk).read_bytes())["entries"]
    choices = []
    # Slot zero (debug RGB) isn't exposed by the 5-choice menu.
    for slot in range(1, 6):
        p = 0x6c7618 + 48 * slot
        colors = ["#" + code[i:i+4].hex() for i in range(p, p + 40, 4)]
        require(all(c.endswith("ff" if slot < 5 else "00") for c in colors), "alpha", slot)
        def style(offset):
            ink, shadow, fill, edge, accent = colors[offset:offset+5]
            return dict(ink=ink, shadow=shadow, fill=fill, edge=edge, accent=accent)
        choices.append(dict(slot=slot, label=messages[572+slot]["text"], help=messages[598+slot]["text"],
                            primary=style(0), secondary=style(5),
                            shift=[round(v, 6) for v in struct.unpack_from("<ff", code, p + 40)]))
    require([c["label"] for c in choices] == ["A", "B", "C", "D", "只有聲音"], "message labels")
    return dict(schema=SCHEMA, controls=controls(cpk), choices=choices, preview=messages[633]["text"],
                cues=placements(cpk, web_root), strip=message_strip(cpk, web_root, code))


def verify(data_root, web_root):
    expected = extract(data_root, web_root)
    require(expected == json.loads((Path(web_root) / OUTPUT).read_bytes()), "dialogue palette mismatch")
    return len(expected["choices"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", type=Path, default=ROOT / "data/dump")
    parser.add_argument("--web-root", type=Path, default=ROOT / "data/web")
    parser.add_argument("--verify", action="store_true")
    args = parser.parse_args()
    path = args.web_root / OUTPUT
    if not args.verify:
        payload = extract(args.data_root, args.web_root)
        path.parent.mkdir(exist_ok=True, parents=True)
        path.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf8")
    print("PASS", verify(args.data_root, args.web_root), "FUKIDASHI sets", path)


if __name__ == "__main__":
    main()
