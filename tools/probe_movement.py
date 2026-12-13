#!/usr/bin/env python3
"""Align the RE registry and read two heroes' immediate sliding constants."""
import argparse
import json
import math
import os
from pathlib import Path
import re
import struct
import tempfile

ROOT = Path(__file__).resolve().parents[1] / "data"
HEROES = dict(gwen="GWENDOLYN", cornelius="CORNELIUS", mercedes="MERCEDES",
              oswald="OSWALD", velvet="VELBET")
MOVEMENT = re.compile(
    r"^(?:(?:B_)?(?:MOVE_|MOVEBOOST_|AVOID_|SLIDING_|JUMP_|DASH_|GLIDE_|CHARGEATK_|HOPPING_|"
    r"UPPER_|FALL_ATK_|FALLATK|FALL_LIMIT_|GUARD_|FLIGHT|WARP|CHAINMOVE_|LANDING_|"
    r"AIR_(?:MOVE|DASH|SLOW|SHOOT|HOLD|FREE|GEN|IDLE|GRV)|CHAINAIR_RAID_JUMP_|"
    r"CHARGEATTACK_|CHARGESHOT_|CHARGE_TIME_|NORMALSHOT_CHARGE_|SHOT_|POWDER_)|"
    r"ATKINPWAITTIME$|MAGAZINE_SIZE$|HIMATIME$|STONE_SHOES_ADD_GRAVITY$)"
)


def require(condition, *msg):
    if not condition:
        raise ValueError(msg)


def number(raw):
    # Smallest decimal precision preserving the original single-precision bits.
    value, = struct.unpack("<f", raw)
    require(math.isfinite(value), value)
    if value.is_integer():
        return int(value)
    for n in range(1, 10):
        decimal = float(format(value, f".{n}g"))
        if struct.pack("<f", decimal) == raw:
            return decimal
    raise ValueError(raw)


def registry(data_root):
    cpk = Path(data_root)/"cpk"
    re_dir = cpk/"Odin2_RE/DbReg"
    named = (re_dir/"DbRegDb.drg").read_bytes()
    old = (re_dir/"DbReg.drg").read_bytes()
    patch = (cpk/"Odin2_PATCH1_RE/DbReg/DbReg.drg").read_bytes()
    require(all(b.startswith(b"DRG\0") for b in (named, old, patch)), "header")
    num, count, _, first, table = struct.unpack_from("<5I", named, 4)
    require(first + num*144 == table and len(named) == table + count*208, "layout")
    # The numeric file contains an extra 160 bytes beyond the named table.
    require(len(old) >= 4+count*4, "truncated RE values")
    selected = {"PLAYER", *HEROES.values()}
    for i in range(num):
        offset = first+i*144
        size, start = struct.unpack_from("<II", named, offset)
        section = named[offset+80:offset+112].split(b"\0")[0].decode("ascii")
        if section not in selected:
            continue
        # The two NPC-lock settings have no matching patch entries. Locate
        # both surviving PLAYER spans independently before reading any field.
        spans = [(start,start+size)]
        if section == "PLAYER":
            missing = [named[table+j*208+16:table+j*208+80].split(b"\0")[0] for j in (0x1b1,0x1b2)]
            require(missing == [b"JUMP_NPCLOCK_DIS_X", b"JUMP_NPCLOCK_DIS_Y"], missing)
            spans = [(start,0x1b1),(0x1b3,start+size)]
        for low, high in spans:
            signature = b"".join(named[table+208*j+4:table+208*j+8] for j in range(low, high))
            require(signature == old[4+4*low:4+4*high], section, "RE name/value disagreement")
            require(patch.count(signature)==1, section, "ambiguous patch alignment")
            hit = patch.index(signature)
            require(hit%4==0, section, "misaligned patch")
            base = (hit-4)//4
            for j in range(low,high):
                row = named[table+208*j:table+208*(j+1)]
                key = row[16:80].split(b"\0")[0].decode("ascii")
                note = row[80:].replace(b"\0",b"").decode("utf8")
                at = base+j-low
                raw = patch[4+4*at:8+4*at]
                require(row[4:8] == raw, section, key, "value mismatch")
                yield section, j, at, key, number(raw), note


def native_slides(data_root):
    """Resolve constant returns in the same two vtable slots as the DRG getters."""
    data = (Path(data_root)/"vpk/eboot.bin").read_bytes()
    require(data[:4] == b"SCE\0" and data[0x1000:0x1004] == b"\x7fELF", "eboot format")
    ph = 0x1000 + struct.unpack_from("<I", data, 0x101c)[0]
    kind, offset, base, _, length = struct.unpack_from("<5I", data, ph)
    require((kind, base) == (1, 0x81000000), "unexpected text segment")

    def read(address, size):
        start = address - base
        require(0 <= start <= length - size, hex(address))
        i = 0x1000 + offset + start
        return data[i:i+size]

    def immediate(code, opcode):
        # MOVW or MOVT r0, #imm16 (Thumb-2).
        a, b = struct.unpack("<HH", code)
        require(a & 0xfbf0 == opcode and b & 0x8f00 == 0, code.hex())
        return ((a & 15) << 12) | ((a & 0x400) << 1) | ((b & 0x7000) >> 4) | (b & 255)

    def constant(pointer):
        require(pointer & 1, "not Thumb")
        code = read(pointer-1, 14)
        a, b, ret = struct.unpack_from("<3H", code)
        if a & 0xfff0 == 0xeeb0 and b & 0xfff0 == 0x0a00 and ret == 0x4770:
            # VMOV.F32 s0, #imm followed by BX lr. Expand the VFP immediate.
            imm = (a & 15) << 4 | (b & 15)
            exponent = (124 if imm & 64 else 128) | ((imm >> 4) & 3)
            bits = ((imm & 128) << 24) | (exponent << 23) | ((imm & 15) << 19)
        else:
            if a & 0xff00 == 0x2000:
                bits = a & 255
                code = code[2:]
            else:
                bits = immediate(code[:4], 0xf240)
                code = code[4:]
            bits |= immediate(code[:4], 0xf2c0) << 16
            require(code[4:10] == bytes.fromhex("00ee100a7047"), "expected VMOV s0,r0 and BX lr")
        return number(struct.pack("<I", bits))

    # Slide state calls virtual +0x57c at entry and +0x580 on later frames.
    require(read(0x81332d04, 6).hex() == "d1f87c158847" and
            read(0x81332d42, 8).hex() == "d1f88015201c8847", "unknown slide state")
    result = {}
    for hero, table in (("gwen", 0x817c60f4), ("velvet", 0x817e1688)):
        speed, friction = struct.unpack("<II", read(table+0x57c, 8))
        result[hero] = dict(SLIDING_SPD=constant(speed), SLIDING_FLC=constant(friction))
    return result


def jump_peak(speed, gravity):
    require(speed > 0 and gravity > 0, speed, gravity)
    frames = math.ceil(speed / gravity) - 1
    height = frames*speed - gravity*frames*(frames+1)/2
    return frames, round(height, 4)


def build(data_root, details=False):
    sections = {k:{} for k in ("PLAYER",*HEROES.values())}
    signatures = []
    for section, ref, at, key, value, note in registry(data_root):
        if not signatures or signatures[-1]["section"] != section or signatures[-1]["delta"] != at-ref:
            signatures.append(dict(section=section, first=ref, delta=at-ref, count=0))
        signatures[-1]["count"] += 1
        if not MOVEMENT.match(key):
            continue
        require(key not in sections[section], section, key)
        sections[section][key] = value
        if details:
            print(f"{section:<10s} {ref:04x} → {at:04x}  {key:<36s} {value:>9}  {note}")
    require([s["count"] for s in signatures] == [181, 11, 118, 190, 252, 280, 186], signatures)
    require(all("CHARGEATK_LV2TIME" in sections[v] for v in HEROES.values()), "missing charges")
    require(sections["PLAYER"]["JUMP_START_SPD_Y_LAND"] == 18.4 and
            sections["PLAYER"]["JUMP_RISE_GRV"] == 0.7, "unknown build")
    native = native_slides(data_root)
    if details:
        print("eboot virtual slide getters", native)
        player = sections["PLAYER"]
        for key in ("JUMP_START_SPD_Y_LAND", "JUMP_START_SPD_Y_AIR"):
            print(key, "peak (frames, units)", jump_peak(player[key], player["JUMP_RISE_GRV"]))
    return dict(schema="odin-sphere-port/movement@1", fps=60, source="Odin2_PATCH1_RE/DbReg/DbReg.drg",
                nativeSource="vpk/eboot.bin", native=native,
                spans=signatures, player=sections["PLAYER"],
                heroes={name:sections[k] for name,k in HEROES.items()})


def run(data_root=ROOT/"dump", web_root=ROOT/"web", verify=True, details=False):
    payload = build(data_root, details)
    target = Path(web_root)/"movement.json"
    if verify:
        require(json.loads(target.read_bytes()) == payload, "movement.json differs from DRG")
    else:
        target.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(mode="w", dir=target.parent, delete=False) as tmp:
            json.dump(payload,tmp,separators=(",",":"),allow_nan=False)
        os.replace(tmp.name,target)
    sizes = {k:len(rows) for k,rows in {"player":payload["player"],**payload["heroes"]}.items()}
    print("verified" if verify else "built", "movement", sum(sizes.values()), sizes,
          "+ native", sum(map(len,payload["native"].values())))
    return payload


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify", action="store_true")
    parser.add_argument("--list", action="store_true", help="show RE index, patch index, key, value and original note")
    options=parser.parse_args()
    run(verify=options.verify, details=options.list)
