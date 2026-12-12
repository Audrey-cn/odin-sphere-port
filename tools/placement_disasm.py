#!/usr/bin/env python3
"""Static-analysis helpers for the rebuilt PSV eboot (placement hunt).

The SELF was converted by tools/eboot_extract.py.  File<->vaddr mapping
(see tools/eboot_reloc.py for the relocation proof):
    seg1  file 0x0010E0 -> vaddr 0x81000000  (RX)
    seg2  file 0x800100 -> vaddr 0x81800000  (RW)

Subcommands
  --selftest            assert the anchors this analysis relies on
  --vtables [-o F]      dump the relocation-derived manager vtables
  --refs VALUE          literal-pool + movw/movt references to a vaddr
  --disasm ADDR [--arm] [--len N]

Everything is read-only over data/ (never committed).
"""
import argparse
import json
import struct

import capstone

SEG1, SEG2 = (0x81000000, 0x10E0), (0x81800000, 0x800100)
ANCHORS = {0x81664440: 'Os2SceneMan', 0x81667A70: 'Os2StageMan',
           0x81667A98: 'Os2StageManTask'}
# relocation addends that land on manager vtables (presence verified by
# tools/eboot_reloc.py --selftest); the object stores base+8 as its vptr.
VTABLES = {0x817E8680: 'Os2SceneMan vtable1',
           0x817E8704: 'shared Os2 manager base vtable2',
           0x817E8D50: 'Os2StageMan vtable', 0x817EA26C: 'OsmItem_Stage vtable2'}


def load(path='data/dump/vpk/eboot.bin'):
    return open(path, 'rb').read()


def vaddr_to_file(v):
    for base, fo, size in ((0x81000000, 0x10E0, 0x7FF004),
                           (0x81800000, 0x800100, 0x7A1A0)):
        if base <= v < base + size:
            return fo + (v - base)
    return None


def file_to_vaddr(o):
    if 0x10E0 <= o < 0x8000E4:
        return 0x81000000 + (o - 0x10E0)
    if 0x800100 <= o < 0x87A2A0:
        return 0x81800000 + (o - 0x800100)
    return None


def md(data):
    return capstone.Cs(capstone.CS_ARCH_ARM, capstone.CS_MODE_THUMB)


def u32(d, o):
    return struct.unpack_from('<I', d, o)[0]


def cstr(d, v, cap=64):
    o = vaddr_to_file(v)
    if o is None:
        return None
    e = d.find(b'\0', o)
    raw = d[o:min(e, o + cap)]
    return raw.decode('latin1') if raw else ''


def movw_movt_refs(d, wanted):
    """Yield (code_addr, value) for movw/movt pairs whose target is in `wanted`."""
    cs, seg = md(d), d[0x10E0:]
    out = []
    for off in range(0, len(seg) - 16, 2):
        h1 = seg[off] | (seg[off + 1] << 8)
        if not (0xF000 <= h1 <= 0xF7FF or 0xF800 <= h1 <= 0xFFFF):
            continue
        ins = list(cs.disasm(seg[off:off + 32], 0x81000000 + off))
        if not ins or ins[0].mnemonic != 'movw':
            continue
        reg = ins[0].op_str.split(',')[0].strip()
        lo = int(ins[0].op_str.split('#')[-1], 16)
        for j in ins[1:9]:
            if j.mnemonic == 'movt' and j.op_str.split(',')[0].strip() == reg:
                val = (int(j.op_str.split('#')[-1], 16) << 16) | lo
                if val in wanted:
                    out.append((0x81000000 + off, val))
                break
    return out


def literal_refs(d, wanted):
    out = []
    for o in range(0, len(d) - 4, 4):
        v = u32(d, o)
        if v in wanted:
            out.append((file_to_vaddr(o), v, o))
    return out


def parse_vtables(d):
    """Slot dump for the manager vtables recovered from the relocation table."""
    out = []
    for base, name in VTABLES.items():
        o = vaddr_to_file(base + 8)          # object stores base+8 as vptr
        n = 0
        while 0x81000000 <= u32(d, o + 4 * n) < 0x81880000:
            n += 1
        out.append({'name': name, 'vaddr': base, 'vptr': base + 8,
                    'file': o, 'slots': n,
                    'first': [hex(u32(d, o + 4 * i)) for i in range(min(n, 8))]})
    return out


def selftest(d):
    ok = True

    def check(c, msg):
        nonlocal ok
        print(('PASS ' if c else 'FAIL ') + msg)
        ok &= bool(c)

    s = d.find(b'Os2SceneMan\0')
    check(s >= 0 and file_to_vaddr(s) == 0x81664440, 'Os2SceneMan @ 0x81664440')
    st = d.find(b'Os2StageMan\0')
    check(st >= 0 and file_to_vaddr(st) == 0x81667A70, 'Os2StageMan @ 0x81667A70')
    refs = [a for a, v in movw_movt_refs(d, {0x81664440})]
    check(0x813E3972 in refs, 'Os2SceneMan loaded by movw/movt at 0x813E3972')
    refs = [a for a, v in movw_movt_refs(d, {0x81667A70})]
    check({0x813EF332, 0x813EF3A2} <= set(refs), 'Os2StageMan loaded at 0x813EF332/0x813EF3A2')
    refs = [a for a, v in movw_movt_refs(d, {0x817EA26C})]
    check(0x813FCF62 in refs, 'OsmItem_Stage vtable2 base referenced at 0x813FCF62')
    vs = parse_vtables(d)
    check(len(vs) == 4 and all(v['slots'] > 0 for v in vs),
          'four manager vtables resolve to non-empty slot arrays')
    entry = d[0x5D20EC:0x5D20F0]
    check(entry == b'\x00\x00\xe0\xe3', 'entry stub is ARM mvn r0,#0')
    return ok


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--eboot', default='data/dump/vpk/eboot.bin')
    ap.add_argument('--selftest', action='store_true')
    ap.add_argument('--vtables', action='store_true')
    ap.add_argument('-o', '--out')
    ap.add_argument('--refs')
    ap.add_argument('--disasm')
    ap.add_argument('--arm', action='store_true')
    ap.add_argument('--len', type=lambda s: int(s, 0), default=0x80)
    args = ap.parse_args()
    d = load(args.eboot)

    if args.selftest:
        raise SystemExit(0 if selftest(d) else 1)
    if args.vtables:
        vs = parse_vtables(d)
        text = json.dumps({'schema': 'placement-vtables@1', 'classes': vs},
                          ensure_ascii=False, indent=1)
        if args.out:
            open(args.out, 'w').write(text + '\n')
            print('wrote', args.out, f'({len(vs)} classes)')
        else:
            print(text)
    if args.refs:
        vals = {int(x, 0) for x in args.refs.split(',')}
        lits = [{'at': hex(a) if a else None, 'file': hex(o), 'value': hex(v)}
                for a, v, o in literal_refs(d, vals)]
        mm = [{'at': hex(a), 'value': hex(v)} for a, v in movw_movt_refs(d, vals)]
        print(json.dumps({'literal': lits, 'movw_movt': mm}, indent=1))
    if args.disasm:
        a = int(args.disasm, 0)
        o = vaddr_to_file(a)
        cs = capstone.Cs(capstone.CS_ARCH_ARM,
                         capstone.CS_MODE_ARM if args.arm else capstone.CS_MODE_THUMB)
        for i in cs.disasm(d[o:o + args.len], a):
            print(f'{i.address:08x}: {i.mnemonic}\t{i.op_str}')


if __name__ == '__main__':
    main()
