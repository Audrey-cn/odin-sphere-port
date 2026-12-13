#!/usr/bin/env python3
"""Bind local OEB class/variant pairs to baked rigs. See docs/37.

Using the mapping only needs the standard library. Running this module
checks that mapping against the local PCSG00524 resource tables (Capstone).
"""
from collections import Counter
from pathlib import Path
import struct
import sys

# Regular registry only. Keep variants explicit: e.g. 79:1 uses Sorsal.
# The two lists are intentionally separate from NPC and shooter resources.
ENEMIES = {
    29: ("brigand",), 41: ("axeknight",), 49: ("berserker",),
    61: ("warrior",), 64: ("elfhunter", "elfhunter"),
    65: ("elfknight",) * 6, 67: ("gargoyle",), 68: ("geist",),
    74: ("grizzly", "grizzly"), 77: ("salamander", "salamander"),
    79: ("mage",), 90: ("valkyie", "valkyie"),
}


def enemy_kind(unit):
    """Fail closed on pre-registry JSON lacking a table or variant."""
    if unit.get("npc") is not False or unit.get("event_index", -1) is not None:
        return None
    variants = ENEMIES.get(unit["class_id"], ())
    i = unit.get("variant", -1)
    return variants[i] if 0 <= i < len(variants) else None


def fixed_spawns(units, width):
    """One explicit anchor per positioned record. No invented x or y."""
    return [{"kind": u["kind"], "unitIndex": i, "wave": u["wave"],
             "x": u["x"], "y": u["y"], "space": "scene",
             "delay_frames": u["delay_frames"]}
            for i, u in enumerate(units)
            if u["kind"] and u["fixed"] and u["x"] is not None and 0 <= u["x"] <= width]


def require(condition, *where):
    if not condition:
        raise ValueError(where)


def registrations(code, cs, arm, *, texture=False, name_id=False):
    """Read the selected field from each local resource constructor.

    This single static initializer sets up contiguous arrays. In its straight
    line registration blocks, R0 points to the destination, R1 to the SD MBS,
    R2 to the SD FTX and [SP + 0x20] holds the ObjName index.
    Deliberately forget unknown registers instead of guessing a resource.
    """
    require(not (texture and name_id), "select one registry field")
    regs, stack, result = {}, {}, {}

    def value(op):
        if op.type == arm.ARM_OP_REG:
            return regs.get(op.reg)
        if op.type == arm.ARM_OP_IMM:
            return op.imm
        return None

    for ins in cs.disasm(code[0x3d953a:0x3e0bc6], 0x813d953a):
        if not ins.id:
            continue
        op = ins.operands
        m = ins.mnemonic.split(".")[0]
        if m in ("mov", "movs", "movw", "movt", "mvn", "mvns"):
            v = value(op[1])
            if m == "movt":
                low = regs.get(op[0].reg)
                v = (v << 16) | (low & 0xffff) if low is not None else None
            if m.startswith("mvn") and v is not None:
                v = ~v
            regs[op[0].reg] = v
        elif m in ("add", "adds", "addw", "sub", "subs"):
            x = value(op[1] if len(op) == 3 else op[0])
            y = value(op[-1])
            regs[op[0].reg] = (None if x is None or y is None else
                               x + y if m.startswith("add") else x - y)
        elif m in ("ldr", "ldrd", "str", "strd") and op[-1].type == arm.ARM_OP_MEM:
            on_stack = op[-1].mem.base == arm.ARM_REG_SP
            for i, reg in enumerate(op[:-1]):
                addr = op[-1].mem.disp + 4 * i
                if m.startswith("str") and on_stack:
                    stack[addr] = value(reg)
                elif m.startswith("ldr"):
                    regs[reg.reg] = stack.get(addr) if on_stack else None
        elif m in ("bl", "blx"):
            if m == "bl" and (op[0].imm & 0xffffffff) in (0x815aaecc, 0x815aaf68):
                dest = regs.get(arm.ARM_REG_R0)
                ptr = regs.get(arm.ARM_REG_R2 if texture else arm.ARM_REG_R1)
                mbs = None
                if ptr and 0x81600000 <= ptr < 0x81700000:
                    pos = ptr - 0x81000000
                    mbs = code[pos:pos + 96].split(b"\0", 1)[0].decode("ascii")
                require(dest and dest not in result, hex(ins.address), dest)
                result[dest] = stack.get(0x20) if name_id else mbs
            for r in (arm.ARM_REG_R0, arm.ARM_REG_R1, arm.ARM_REG_R2, arm.ARM_REG_R3,
                      arm.ARM_REG_IP, arm.ARM_REG_LR):
                regs[r] = None
    return result


def lookup_tables(code, cs, resources):
    """Resolve Thumb TBH dispatch for ordinary and NPC class + variant."""
    def case(table, index):
        return table + 2 * struct.unpack_from("<H", code, table + 2 * index)[0]

    by_key = {}
    for npc, start, length, addresses, counts in [
        (False, 2, 104, 0x3cdfc4, 0x3ce650), (True, 0, 42, 0x3ce91c, 0x3cebc6)
    ]:
        for i in range(length):
            offset = case(addresses, i)
            low, high, multiply = cs.disasm(code[offset:offset + 12], 0x81000000 + offset)
            require([low.mnemonic, high.mnemonic, multiply.mnemonic] == ["movw", "movt", "mla"],
                    "unexpected registry layout", npc, i)
            base = low.operands[1].imm + (high.operands[1].imm << 16)
            at = case(counts, i)
            count, = cs.disasm(code[at:at + 2], 0x81000000 + at)
            require(count.mnemonic == "movs", "variant count", npc, i)
            for v in range(count.operands[1].imm):
                by_key[(npc, start + i, v)] = resources[base + v * 0x68]
    require(len(by_key) == len(resources) == 337, "registry size")
    return by_key


def main():
    try:
        import capstone
        from capstone import arm
    except ImportError:
        sys.exit("Local registry audit uses optional Python capstone (tested with 5.0.7).")
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import enemy_arrange
    import eboot_extract

    dump = Path(__file__).resolve().parents[1] / "data/dump"
    data = (dump / "vpk/eboot.bin").read_bytes()
    _, _, _, loads, _, _ = eboot_extract.parse(data)
    require(loads[0]["vaddr"] == 0x81000000, "expected PCSG00524 image")
    code = data[loads[0]["file"]:loads[0]["file"] + loads[0]["filesz"]]
    cs = capstone.Cs(capstone.CS_ARCH_ARM, capstone.CS_MODE_THUMB)
    cs.detail = True
    cs.skipdata = True
    table = lookup_tables(code, cs, registrations(code, cs, arm))
    for cls, kinds in ENEMIES.items():
        for variant, kind in enumerate(kinds):
            path = table[False, cls, variant]
            require(path.lower() == "character/resd_%s.mbs" % kind, cls, variant, path)
    stats = Counter()
    for path in sorted((dump / "cpk").glob("*/EnemyArrange/**/*.oeb")):
        stats["files"] += 1
        for u in enemy_arrange.parse_oeb(path.read_bytes(), str(path))["units"]:
            key = (u["npc"], u["class_id"], u["variant"])
            require(table.get(key), path, key)
            if u["event_index"] is not None:
                require(u["npc"], path, "event reference", key)
                stats["events"] += 1
            if (not u["npc"], u["class_id"], u["variant"]) not in table:
                stats["requires_selected_table"] += 1
            stats["npc" if u["npc"] else "regular"] += 1
            if enemy_kind(u):
                stats["baked_enemy"] += 1
    require(stats["files"] > 0, "missing OEB")
    print("Verified registry entries:", len(table), "baked enemy classes:", len(ENEMIES))
    print(dict(stats))


if __name__ == "__main__":
    main()
