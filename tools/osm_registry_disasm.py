#!/usr/bin/env python3
"""Static evidence for the Osm item registry / factory and the item transform.

Read-only over data/dump/vpk/eboot.bin (never committed). Addresses are runtime
vaddrs of data/work/placement/eboot_rebuilt.elf (seg1 file 0x10E0 -> 0x81000000).

Established facts this tool re-derives (see docs/25):
  * OsmItem_MapStage name string 0x816C6F10, loaded by movw/movt at 0x813F3ABC
  * Osm item factory 0x813F6076: type index 1..22, TBH switch at 0x813F608A
  * factory registration: 0x813F3B3C stores the factory at global 0x81836218
    (setter 0x81393468, getter 0x81393474); callers 0x81394002 / 0x8139425E
  * OsmItem_MapStage ctor 0x813F3A90 (alloc 0x950, vptr 0x817E8FEC)
  * generic item transform: 4x4 local matrix at +0xd0..+0x10c combined with the
    parent matrix by 0x813F8DC0 / 0x813F8E86 / 0x813F92B6 / 0x813F93B2
  * no 4-byte (word/float) access at the ORB MAPSTAGE rect offsets
    (+0x1a/+0x1e/+0x22/+0x26) or anchor offsets (+0xb/+0xf) anywhere in seg1

Subcommands
  --selftest                 assert every anchor above (exit 0/1)
  --registry [-o F]          factory table + class descriptors as JSON
  --refs VALUE[,VALUE]       movw/movt + literal-u32 references
  --disasm ADDR [--len N]    Thumb disassembly snippet
  --word-accesses [--lo A] [--hi A]
                             count word/float loads at rect/anchor offsets

`--registry` also emits the transform-pipeline and rect-scan evidence when
combined with `--evidence-out PREFIX` (writes PREFIX.registry.json,
PREFIX.transform.json, PREFIX.rect_scan.json).
"""
import argparse
import json
import struct

import capstone

import placement_disasm as pd

SEG1 = (0x81000000, 0x10E0, 0x7FF004)
SEG2 = (0x81800000, 0x800100, 0x7A1A0)

FACTORY = 0x813F6076
FACTORY_TBH = 0x813F608A
FACTORY_ENTRIES = 22
FACTORY_END = 0x813F6A02
REGISTRATION = 0x813F3B3C
REGISTRATION_SITE = 0x813F3B42
REGISTER_FN = 0x81393468
GETTER_FN = 0x81393474
FACTORY_GLOBAL = 0x81836218

# runtime item names (name string -> constructor / vtable)
RUNTIME_NAMES = {
    'OsmItem_Chara': (0x816C6EEC, 0x813F38FC, 0x817E9778),
    'OsmItem_StageChara': (0x816C6EFC, 0x813F396A, 0x817E2D74),
    'OsmItem_MapStage': (0x816C6F10, 0x813F3A90, 0x817E8FE4),
}

# class metadata block 0x817E9140.. : entry = [name][pad][table1][0xfffffff0][0][table2].
# table1 is the per-class slot list whose start vaddr is fixed in rodata (docs/23 §3,
# corrected by -0x1000); table2 is always 12 pointers.
DESCRIPTORS = [
    ('OsmItem_MapPortal', 0x817E9140, 0x817E915C),
    ('OsmItem_Stage', 0x817E91F0, 0x817E9208),
    ('OsmItem_Lane', 0x817E929C, 0x817E92B4),
    ('OsmItem_Layer', 0x817E934C, 0x817E9364),
    ('OsmItem_Floor', 0x817E93F8, 0x817E9410),
    ('OsmItem_Mone', 0x817E94A8, 0x817E94C0),
    ('OsmItem_Portal', 0x817E9564, 0x817E957C),
    ('OsmItem_AI', 0x817E96C0, 0x817E96D4),
    ('OsmItem_Scroll', 0x817E9768, 0x817E9780),
]

TRANSFORM_FNS = [0x813F8DC0, 0x813F8E86, 0x813F92B6, 0x813F93B2]
MATRIX_FIELD = (0xD0, 0x10C)          # 16 f32 = 4x4 local matrix
RECT_OFFSETS = (0x1A, 0x1E, 0x22, 0x26)   # ORB MAPSTAGE body rect
ANCHOR_OFFSETS = (0xB, 0xF)               # ORB MAPSTAGE anchor
WORD_MNEMONICS = {'ldr', 'str', 'ldrd', 'strd', 'vldr', 'vstr'}


def load(path='data/dump/vpk/eboot.bin'):
    return pd.load(path)


def u32(d, v):
    return struct.unpack_from('<I', d, pd.vaddr_to_file(v))[0]


def movw_movt_pairs(d):
    """One raw pass over seg1: adjacent movw/movt with the same Rd.

    Does not use capstone (linear capstone stops on the first invalid word);
    encoding: MOVW/MOVT T3 = 1111 0i10 x100 imm4, second half 0 imm3 Rd imm8.
    """
    seg = d[SEG1[1]:SEG1[1] + SEG1[2]]
    base, pairs, last = SEG1[0], [], {}
    for off in range(0, len(seg) - 4, 2):
        h1 = seg[off] | (seg[off + 1] << 8)
        h2 = seg[off + 2] | (seg[off + 3] << 8)
        if (h1 & 0xF800) != 0xF000 or (h1 & 0x0A00) != 0x0200:
            continue
        kind = h1 & 0x00F0
        if kind not in (0x40, 0xC0) or (h2 & 0x8000):
            continue
        i = (h1 >> 10) & 1
        imm16 = (((h1 & 0xF) << 12) | (i << 11) |
                 (((h2 >> 12) & 7) << 8) | (h2 & 0xFF))
        rd = (h2 >> 8) & 0xF
        addr = base + off
        if kind == 0x40:
            last[rd] = (addr, imm16)
        elif rd in last:
            lo_addr, lo = last.pop(rd)
            pairs.append((lo_addr, (imm16 << 16) | lo))
    return pairs


def refs_to(d, values, pairs=None):
    if pairs is None:
        pairs = movw_movt_pairs(d)
    vals = set(values)
    return {
        'movw_movt': [{'at': hex(a), 'value': hex(v)} for a, v in pairs if v in vals],
        'literal_u32': [{'at': hex(a) if a else None, 'file': hex(o),
                         'value': hex(v)} for a, v, o in pd.literal_refs(d, vals)],
    }


def parse_descriptor(d, name_vaddr, table1, cap=40):
    """name[16] + pad -> table1 slots -> 0xfffffff0,0 -> table2 (12 pointers)."""
    o = pd.vaddr_to_file(name_vaddr)
    name = d[o:o + 32].split(b'\0')[0].decode('latin1')
    n1 = 0
    while n1 < cap and u32(d, table1 + 4 * n1) != 0xFFFFFFF0:
        n1 += 1
    table2 = table1 + 4 * n1 + 8
    n2 = 0
    while n2 < 12 and u32(d, table2 + 4 * n2) != 0xFFFFFFF0:
        n2 += 1
    return {
        'name': name, 'name_vaddr': hex(name_vaddr),
        'table1': hex(table1), 'table1_slots': n1,
        'table2': hex(table2), 'table2_slots': n2,
        'table1_first': [hex(u32(d, table1 + 4 * i)) for i in range(min(n1, 4))],
        'table2_first': [hex(u32(d, table2 + 4 * i)) for i in range(min(n2, 4))],
    }


def disasm(d, addr, length=0x80):
    cs = capstone.Cs(capstone.CS_ARCH_ARM, capstone.CS_MODE_THUMB)
    o = pd.vaddr_to_file(addr)
    return [(hex(i.address), i.mnemonic, i.op_str)
            for i in cs.disasm(d[o:o + length], addr)]


def tbh_destinations(d):
    """Decode the 22-entry TBH table at FACTORY_TBH (target = pc + 2*int16)."""
    o = pd.vaddr_to_file(FACTORY_TBH)
    offs = struct.unpack_from('<%dh' % FACTORY_ENTRIES, d, o)
    return [(i + 1, FACTORY_TBH + 2 * off) for i, off in enumerate(offs)]


def case_summary(d, addr, pairs):
    """Alloc size / first ctor / runtime class-name literal in the first 0x60 bytes."""
    ins = disasm(d, addr, 0x60)
    alloc, ctor, name = None, None, None
    for _, m, op in ins:
        if alloc is None and m in ('movs', 'movs.w', 'movw') and op.startswith('r0, #'):
            try:
                alloc = int(op.split('#')[-1], 0)
            except ValueError:
                pass
        if ctor is None and m == 'bl' and op.lstrip('#') != '0x81492d84':
            ctor = op.lstrip('#')
    runtime = {v: n for n, (v, _, _) in RUNTIME_NAMES.items()}
    for a, v in pairs:
        if addr <= a < addr + 0x60 and v in runtime:
            name = runtime[v]
    return {'case': hex(addr), 'alloc_bytes': alloc, 'ctor': ctor,
            'runtime_name': name, 'insn': ins[:6]}


def registry(d):
    pairs = movw_movt_pairs(d)
    types = []
    for t, dest in tbh_destinations(d):
        row = case_summary(d, dest, pairs)
        row['type'] = t
        if dest == FACTORY_END:
            row.update(alloc_bytes=None, ctor=None, runtime_name=None,
                       note='no item (switch default)')
        types.append(row)
    out = {
        'schema': 'osm-registry@1',
        'elf_vaddr_note': 'vaddr == Vita3K guest address (docs/24 §5.1)',
        'factory': hex(FACTORY), 'tbh_table': hex(FACTORY_TBH),
        'types': types,
        'registration': {
            'site': hex(REGISTRATION),
            'mov_imm_site': hex(REGISTRATION_SITE),
            'store_fn': hex(REGISTER_FN), 'store_fn_insn': disasm(d, REGISTER_FN, 0x10),
            'getter': hex(GETTER_FN), 'global': hex(FACTORY_GLOBAL),
            'getter_callers': ['0x81394008', '0x81394286'],
        },
        'runtime_names': {
            n: {'name_vaddr': hex(v), 'ctor': hex(c), 'vtable_base': hex(vt),
                'ctor_insn': disasm(d, c, 0x40),
                'refs': refs_to(d, {v}, pairs)}
            for n, (v, c, vt) in RUNTIME_NAMES.items()
        },
        'descriptors': [parse_descriptor(d, v, t1) for _, v, t1 in DESCRIPTORS],
    }
    return out


def transform_evidence(d):
    ins = []
    for f in TRANSFORM_FNS:
        ins.append({'fn': hex(f), 'insn': disasm(d, f, 0x60)})
    return {
        'schema': 'osm-transform@1',
        'matrix_field': {'offset_start': hex(MATRIX_FIELD[0]),
                         'offset_end': hex(MATRIX_FIELD[1]),
                         'floats': 16, 'shape': '4x4'},
        'functions': ins,
        'composition': ('world = local(+0xd0..+0x10c) * parent(+0xd0..+0x10c): '
                        'vldr d16..d23 from this, d24..d27 + reload from parent, '
                        'vmul/vmla/vadd, vstr back to +0xd0'),
        'position_scale_slots': ['+0x44 (x)', '+0x48 (y)', '+0x4c', '+0x50'],
        'note': 'position/scale are virtual getters on the item; the matrix '
                'pipeline has no stage-rect or ORB term',
    }


def word_accesses(d, lo=SEG1[0], hi=SEG1[0] + SEG1[2]):
    cs = capstone.Cs(capstone.CS_ARCH_ARM, capstone.CS_MODE_THUMB)
    cs.detail = True
    cs.skipdata = True
    seg = d[pd.vaddr_to_file(lo):pd.vaddr_to_file(hi)]
    hits, n = [], 0
    for ins in cs.disasm(seg, lo):
        n += 1
        if ins.mnemonic.startswith('.') or 'invalid' in ins.mnemonic:
            continue
        if ins.mnemonic not in WORD_MNEMONICS:
            continue
        for x in ins.operands:
            if (x.type == capstone.arm.ARM_OP_MEM and
                    x.mem.disp in RECT_OFFSETS + ANCHOR_OFFSETS):
                hits.append((hex(ins.address), ins.mnemonic, ins.op_str))
    return {'schema': 'osm-rect-scan@1', 'range': [hex(lo), hex(hi)],
            'instructions': n,
            'word_offsets_checked': [hex(x) for x in RECT_OFFSETS + ANCHOR_OFFSETS],
            'word_accesses': len(hits), 'hits': hits,
            'note': 'byte/halfword accesses at these unaligned offsets are common; '
                    '4-byte word or vldr/vstr accesses are what would read the rect as f32'}


def selftest(d):
    ok = True

    def ck(c, msg):
        nonlocal ok
        print(('PASS ' if c else 'FAIL ') + msg)
        ok &= bool(c)

    pairs = movw_movt_pairs(d)
    ck(len(pairs) > 80000, 'movw/movt pair scan covers >80k pairs')
    s = d.find(b'OsmItem_MapStage\0')
    ck(pd.file_to_vaddr(s) == 0x816C6F10, 'OsmItem_MapStage @0x816C6F10')
    ck(0x813F3ABC in [a for a, v in pairs if v == 0x816C6F10],
       '0x813F3ABC loads OsmItem_MapStage')
    ck(0x813F3B42 in [a for a, v in pairs if v == 0x813F6077],
       'registration 0x813F3B3C loads factory 0x813F6077 at 0x813F3B42')
    reg = disasm(d, REGISTER_FN, 0x0C)
    ck(any(x[2] == 'r1, #0x6218' for x in reg) and
       any(x[2] == 'r1, #0x8183' for x in reg) and
       any(m == 'str' for _, m, _ in reg),
       '0x81393468 loads/stores global 0x81836218')
    dests = dict(tbh_destinations(d))
    ck(dests[5] == 0x813F6578 and dests[6] == 0x813F65AA and
       dests[7] == 0x813F65DC and dests[8] == 0x813F660C,
       'factory types 5..8 -> Stage/Lane/Layer/Floor cases')
    ck(dests[9] == 0x813F6786 and dests[11] == 0x813F67B8, 'types 9/11 -> Mone/Portal')
    ck(dests[15] == 0x813F67FA and dests[21] == 0x813F619C,
       'types 15/21 -> StageChara/MapStage')
    ck(case_summary(d, dests[21], pairs)['alloc_bytes'] == 0x950 and
       case_summary(d, dests[21], pairs)['ctor'] == '0x813f3a90',
       'type 21 allocates 0x950 and calls 0x813F3A90')
    ctor_ins = disasm(d, 0x813F3A98, 0x14)
    ck(any(x[2] == 'r0, #0x8fe4' for x in ctor_ins) and
       any(x[2] == 'r0, #0x817e' for x in ctor_ins),
       'MapStage ctor loads vtable base 0x817E8FE4 at 0x813F3A98')
    name_ins = disasm(d, 0x813F3ABC, 0x0A)
    ck(any(x[2] == 'r0, #0x6f10' for x in name_ins) and
       any(x[2] == 'r0, #0x816c' for x in name_ins),
       'MapStage ctor loads name 0x816C6F10 at 0x813F3ABC')
    for name, v, t1 in DESCRIPTORS:
        p = parse_descriptor(d, v, t1)
        ck(p['name'] == name and p['table1_slots'] and p['table2_slots'] == 12,
           f'descriptor {name} parses ({p["table1_slots"]}/{p["table2_slots"]} slots)')
    for f in (0x813F92B6, 0x813F93B2):
        ck(any(m == 'vldr' for _, m, _ in disasm(d, f, 0x40)),
           f'0x{f:08x} composes the item matrix (vldr +0xd0..+0x10c)')
    for f in (0x813F8DC0, 0x813F8E86):
        ops = [op for _, m, op in disasm(d, f, 0x40)]
        ck(any(o.startswith('r1, [') and any(f'#0x{s}]' in o for s in ('44', '48', '4c', '50'))
               for _, m, o in disasm(d, f, 0x40) if m in ('ldr', 'ldr.w')),
           f'0x{f:08x} dispatches position/scale getters (+0x44..+0x50)')
    scan = word_accesses(d)
    ck(scan['word_accesses'] == 0,
       'no word/float access at rect(+1a/1e/22/26) or anchor(+b/f) offsets in seg1')
    return ok


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--eboot', default='data/dump/vpk/eboot.bin')
    ap.add_argument('--selftest', action='store_true')
    ap.add_argument('--registry', action='store_true')
    ap.add_argument('--evidence-out',
                    help='directory for osm_registry.json / osm_transform.json / '
                         'osm_rect_scan.json')
    ap.add_argument('--refs')
    ap.add_argument('--disasm')
    ap.add_argument('--len', type=lambda s: int(s, 0), default=0x80)
    ap.add_argument('--word-accesses', action='store_true')
    ap.add_argument('--lo', type=lambda s: int(s, 0), default=SEG1[0])
    ap.add_argument('--hi', type=lambda s: int(s, 0), default=SEG1[0] + SEG1[2])
    args = ap.parse_args()
    d = load(args.eboot)

    if args.selftest:
        raise SystemExit(0 if selftest(d) else 1)
    if args.refs:
        vals = {int(x, 0) for x in args.refs.split(',')}
        print(json.dumps(refs_to(d, vals), indent=1))
        return
    if args.disasm:
        for a, m, op in disasm(d, int(args.disasm, 0), args.len):
            print(f'{a}: {m}\t{op}')
        return
    if args.word_accesses:
        print(json.dumps(word_accesses(d, args.lo, args.hi), indent=1))
        return
    if args.registry:
        rg = registry(d)
        tf = transform_evidence(d)
        scan = word_accesses(d)
        if args.evidence_out:
            import os
            os.makedirs(args.evidence_out, exist_ok=True)
            for suffix, obj in (('registry', rg), ('transform', tf),
                                ('rect_scan', scan)):
                path = os.path.join(args.evidence_out, f'osm_{suffix}.json')
                open(path, 'w').write(json.dumps(obj, ensure_ascii=False, indent=1) + '\n')
                print('wrote', path)
        else:
            print(json.dumps(rg, ensure_ascii=False, indent=1))
        return
    ap.print_help()


if __name__ == '__main__':
    main()
