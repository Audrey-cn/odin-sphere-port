#!/usr/bin/env python3
"""Read the local PCSG00524 RE planting dispatcher and DRG timing. See docs/78."""
import argparse
import json
from pathlib import Path
import struct
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bake_transmute import source_reader

ROOT = Path(__file__).resolve().parents[1]


def require(ok, *context):
    if not ok:
        raise ValueError(*context)


def registry(root):
    db = (root / "Odin2_RE/DbReg/DbRegDb.drg").read_bytes()
    old = (root / "Odin2_RE/DbReg/DbReg.drg").read_bytes()
    patch = (root / "Odin2_PATCH1_RE/DbReg/DbReg.drg").read_bytes()
    require(all(f.startswith(b"DRG\0") for f in (db, old, patch)), "DRG header")
    groups, size, _, start, table = struct.unpack_from("<5I", db, 4)
    require(table == start+144*groups and len(db) == table+208*size, "DRG layout")
    out = {}
    for first, at, count in [(0x88, 0x82, 8), (0x1459, 0x1451, 3)]:
        rows = [db[table+i*208:table+(i+1)*208] for i in range(first, first+count)]
        sig = b"".join(r[4:8] for r in rows)
        require(old.count(sig) == patch.count(sig) == 1 and
                old.index(sig) == 4+4*first and patch.index(sig) == 4+4*at, "DRG match", first)
        for i, row in enumerate(rows):
            if first == 0x88 and i in (4, 7):
                continue
            name = row[16:80].split(b"\0")[0].decode("ascii")
            raw, = struct.unpack_from("<f", patch, 4+4*(at+i))
            out[name] = int(raw) if raw.is_integer() else raw
    require(out["PHOZON_NUM"] == 12 and out["NAPPLE_DROP_TIMING"] == 312, "DRG records")
    return out


def extract(data_root=ROOT / "data/dump"):
    """Return plain JSON-compatible tables. This probe does not write assets."""
    root = Path(data_root)
    read = source_reader(root / "vpk/eboot.bin")

    def imm(va, op=0x20):
        # Thumb MOVS / CMP immediate. Validate the destination register too.
        val, opcode = read(va, "<BB")
        require(opcode == op, "unexpected instruction", hex(va), opcode)
        return val

    def wide(va):
        first, last = read(va, "<HH")
        require(first & 0xfbf0 == 0xf240, "MOVW", hex(va))
        return (first & 15) << 12 | (first & 0x400) << 1 | (last >> 12 & 7) << 8 | (last & 255)

    def high_float(va, low=0):
        # MOVT after initializing the register to zero or a MOVW immediate.
        a, b = read(va, "<HH")
        require(a & 0xfbf0 == 0xf2c0, "MOVT", hex(va))
        hi = (a & 15) << 12 | (a & 0x400) << 1 | (b >> 12 & 7) << 8 | (b & 255)
        return struct.unpack("<f", struct.pack("<I", hi << 16 | low))[0]

    def scalar(va):
        # Positive VMOV.F32 to s0/s1, 2 <= n < 32 (the four low exponents).
        a, b = read(va, "<HH")
        require(a & 0xffbc == 0xeeb0 and b & 0xfff0 == 0xa00, "VMOV", hex(va))
        return (1+(b & 15)/16) * (2 << (a & 3))

    params = registry(root / "cpk")
    require(read(0x816c7b78, "17s")[0] == b"Os2UI_SeedPallet\0", "seed palette")
    require(read(0x812a2a60, "4s")[0] == bytes.fromhex("b0f5967f"), "egg timeout")
    params.update(batchLimit=imm(0x8144b156, 0x26), fieldLimit=imm(0x81434be4, 0x28),
                  spacing=high_float(0x812a4440), edgeRange=high_float(0x812a4614),
                  roseWait=imm(0x812a3af8, 0x28), roseHeight=high_float(0x812a3c12),
                  eggWait=300, appleWait=imm(0x812a3e78, 0x28))
    require(params["roseWait"] == imm(0x812a3b4a, 0x28) == imm(0x812a3b9c, 0x28)
            and params["fieldLimit"] == imm(0x81434c68, 0x28), "plant limits")
    require(wide(0x812a3ab6) == 0x1451 and wide(0x812a3bec) == 0x1453, "rose DRG slots")
    require(read(0x81656b44, "23s")[0] == b"Os2Sheep\0\0\0\0Os2Chicken\0", "farm actors")
    params.update(sheepSpeed=high_float(0x812a7098), sheepJumpX=scalar(0x812a72b4),
                  chickenSpeed=scalar(0x812a76a6), chickSpeed=scalar(0x812a76b6),
                  chickenJumpX=scalar(0x812a79d0), feeds=imm(0x812a766a, 0x28),
                  chickPick=imm(0x812a7cfe, 0x22), chickenPick=imm(0x812a7cf6, 0x22),
                  chickBeak=imm(0x812a7d36, 0x22), chickenBeak=imm(0x812a7d2c, 0x22),
                  chickStart=imm(0x812a7812, 0x21), chickenStart=imm(0x812a7808, 0x21),
                  layFrame=imm(0x812a7e46, 0x28), layX=scalar(0x812a7e56), layY=scalar(0x812a7e70),
                  animalWait=imm(0x812a7100, 0x28), walkMin=imm(0x812a7196, 0x29),
                  walkRoll=[wide(a) for a in (0x812a71b4, 0x812a71aa, 0x812a71a0)],
                  edgeRoll=[wide(a) for a in (0x812a722a, 0x812a7220)],
                  turnDrag=high_float(0x812a7366, wide(0x812a7362)),
                  seedPriority=wide(0x812a43c2))
    require(params["animalWait"] == imm(0x812a7740, 0x28) and
            params["walkMin"] == imm(0x812a787a, 0x29) and
            params["turnDrag"] == high_float(0x812a7a68, wide(0x812a7a64)) and
            params["walkRoll"] == [wide(a) for a in (0x812a78aa, 0x812a78a0, 0x812a7896)] and
            params["edgeRoll"] == [wide(a) for a in (0x812a7946, 0x812a793c)] and
            read(0x812a719a, "<HH") == read(0x812a7890, "<HH") == (0xf011, 63),
            "animal movement constants")
    require(read(0x812a7c18, "<HH") == (0xf05f, 0x4084) and
            read(0x812a7c90, "<HH") == (0xf5b0, 0x7f96) and
            imm(0x812a7e4e, 0x21) == 212, "feeding and laying")
    params.update(walkPeriod=64, feedDistance=32, chaseLimit=300)
    # Pin the virtual paths used by the JS simulation to this build, including
    # seeds, fruit contact, lamb death, chick hunger, maturation and egg laying.
    methods = {
        0x8179bb00: {0x50: 0x812a6966, 0x2e8: 0x812a4348,
                     0x4e8: 0x812a6984, 0x4ec: 0x812e2c38},
        0x8179c21c: {0x43c: 0x812a6bea},
        0x8179cfe4: {0x260: 0x812a70d4, 0x264: 0x812a7120, 0x268: 0x812a728c,
                     0x288: 0x812a6dfa, 0x2a0: 0x812a7330},
        0x8179d6c8: {0x1cc: 0x812a7488, 0x1fc: 0x812a76a2, 0x288: 0x812a7b00,
                     0x2e4: 0x812a7b18, 0x2e8: 0x812a7db8, 0x2ec: 0x812a7e0c,
                     0x44c: 0x812dff7e, 0x534: 0x8154edd0},
    }
    for vtable, slots in methods.items():
        for offset, target in slots.items():
            require(read(vtable+offset, "<I")[0] == target+1, "method", hex(vtable), hex(offset))
    require(wide(0x812a6bf4) == wide(0x812a35e4) == wide(0x812a4260) == 0x10c8,
            "fruit hit flag")
    require(read(0x81839040+0x50, "<I")[0] == 1 << 20 and
            read(0x812a76ce, "8s")[0] == bytes.fromhex("006d1043c4f8140c") and
            read(0x812dffea, "16s")[0] == bytes.fromhex("35b12ab93168301cd1f8342501219047") and
            read(0x812ca904, "<H")[0] == 0x60ae, "chick minimum HP")
    require([imm(a, 0x21) for a in (0x812a70f6, 0x812a713c, 0x812a735c, 0x812a72aa,
                                   0x812a7dea, 0x812a7cf0, 0x812a7e3e, 0x812a79c6,
                                   0x812a7ace)] == [150, 151, 152, 153, 82, 85, 86, 88, 91],
            "animal animation arguments")
    young = [imm(0x812a74a0+2*k) if k != 18 else i+83
             for i, k in enumerate(read(0x812a74a0, "<9B"))]
    require(young == [73, 75, 79, 86, 87, 80, 81, 74, 78], "chick pose substitutions")

    # TBB at 0x812a46a0 selects the first state for an ITEM. TBH at 0x812a4714
    # dispatches each stage. Read materialized FMBS object arguments, including
    # the shared grape/muggle sprout and the missing second grape idle.
    entries = [imm(0x812a46a4+2*k+4, 0x22) for k in read(0x812a46a4, "<7B")]
    require(entries == [0, 4, 10, 16, 24, 29, 23] and imm(0x812a46fc, 0x22) == 33,
            "seed state dispatch")
    table = [0x812a4718+2*k for k in read(0x812a4718, "<34H")]
    require(sorted(table) == table and table[23] == 0x812a4c24, "garden branches")
    pairs = {}
    for state in [*range(22), *range(24, 32)]:
        a, b = table[state:state+2]
        ops = read(a, "<%dH" % ((b-a)//2))
        idle = [op & 255 for op in ops if op >> 8 == 0x22]
        grow = [op & 255 for op in ops if op >> 8 == 0x23]
        # The two mulberry child arguments are also staged in r2/r3 and
        # spilled on the stack before loading the actual pose arguments.
        extra = int(state == 3)
        require(len(grow) == 1+extra and len(idle) == int(state != 11)+extra, "plant poses", state)
        pairs[state] = [idle[-1] if idle else None, grow[-1]]
    pairs[22] = [imm(0x812a3e1c, 0x21), imm(0x812a3f90, 0x21)]
    pairs[32] = [None, None]
    rose = [imm(x, 0x21) for x in (0x812a3aec, 0x812a3b16, 0x812a3b3e, 0x812a3b68,
                                   0x812a3b90, 0x812a3bb8, 0x812a3bde, 0x812a3c6e)]
    # Only the ordinary attached-fruit path consumes the item dispatch at
    # 0x812a3622. Apple uses a different actor, sheep and chicken carry meat
    # in +0x10bc and planted roses emit phozons directly.
    items = [imm(0x812a3626+2*k, 0x27) for k in read(0x812a3626, "<7B")]
    require(imm(0x812a4290, 0x21) == items[3], "apple item")
    items[4] = imm(0x812a703e, 0x21)
    items[6] = None
    mature = [imm(0x812a4800), imm(0x812a4942), imm(0x812a4a7e),
              imm(0x812a3fd0, 0x21), None, imm(0x812a4dc2), rose[6]]
    finish = [imm(0x812a4818, 0x26), imm(0x812a494e, 0x26), imm(0x812a4a8a, 0x26),
              imm(0x812a4140, 0x21), None, imm(0x812a4dce, 0x26), rose[7]]
    counts = [2, 1, 1, 2, 2, 1, params["PHOZON_NUM"]]
    rules = {}
    for subtype, limit in enumerate([4, 6, 6, 7, 5, 4, 0]):
        ident = subtype+1
        require(read(0x81811bbc+52*ident, "<3i") == (ident, 0, subtype), "seed ID", ident)
        row = read(0x81823c88+36*subtype, "<9i")
        require(sum(row[:7]) == row[7] == row[8] and not any(row[limit:7]), "growth", ident)
        motions = [pairs[k] for k in range(entries[subtype], entries[subtype]+limit)]
        if ident == 4:
            motions.append([mature[subtype], None])
        elif ident == 7:
            motions = [rose[n:n+2] for n in range(0, 6, 2)]
        rules[str(ident)] = dict(need=row[7], item=items[subtype], count=counts[subtype],
                                 stages=list(row[:limit])+[0]*(len(motions)-limit), motions=motions,
                                 mature=mature[subtype], finish=finish[subtype])
    rules["5"]["classId"] = imm(0x812a3a16, 0x21)
    rules["212"] = dict(need=0, item=imm(0x812a7430, 0x22), count=1, stages=[0],
                        motions=[[imm(0x812a2a54, 0x21), imm(0x812a2a8a, 0x21)]],
                        classId=imm(0x812a2aaa, 0x21), mature=None, finish=None)
    return dict(rules=rules, params=params)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", type=Path, default=ROOT / "data/dump")
    print(json.dumps(extract(parser.parse_args().data_root), ensure_ascii=False, indent=2))
