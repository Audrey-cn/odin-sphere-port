#!/usr/bin/env python3
"""SCE_RELA (PT_SCE_RELA) decoder + appliquer for the PSV eboot.

Format (verified 2026-12; 100% of typed sites validate):

    12 bytes per entry:  u32 info; u32 addend; u32 offset

    info   bits  0-7  : flags   (bit 0x10 selects value base: 0 -> 0x81000000,
                                  1 -> 0x81800000)
    info   bits  8-15 : type    (ARM EABI: 2 = ABS32, 47 = THM_MOVW_ABS_NC,
                                  48 = THM_MOVT_ABS; others appear in ph3)
    info   bits 16-31 : symbol index (observed 0 and 0x2300; addend alone is
                                  sufficient for the records in this file)

    offset            : location relative to the target segment's content
                        start.  rela1 (file 0x87A2A0) targets seg1
                        (file 0x10E0); rela2 (file 0xC6F380) targets seg2
                        (file 0x800100).

    value = value_base + addend.  ABS32 writes the word; MOVW patches the
    low 16 bits of the immediate; MOVT patches the high 16 bits.

The dump is already relocated (100% of sites already hold the final value),
so applying is a no-op.  The tool verifies that and can write a rebuilt ELF.

Usage:
    python3 tools/eboot_reloc.py --selftest
    python3 tools/eboot_reloc.py --apply --out-elf data/work/placement/eboot_relocated.elf
    python3 tools/eboot_reloc.py --summary data/work/placement/reloc_summary.json
"""
import argparse
import hashlib
import json
import struct
import sys

ELF_BASE = 0x1000
SEG = {1: dict(file=0x10E0, vaddr=0x81000000),
       2: dict(file=0x800100, vaddr=0x81800000)}
RELA = [dict(name='rela1', file=0x87A2A0, size=0x3F50DC, target=1),
        dict(name='rela2', file=0xC6F380, size=0x14238, target=2)]
VALUE_BASE = {0: 0x81000000, 0x10: 0x81800000}
TYPES = {0: 'NONE', 2: 'ABS32', 47: 'THM_MOVW_ABS_NC', 48: 'THM_MOVT_ABS'}
MANAGER_TARGETS = {
    0x81664440: 'Os2SceneMan string',
    0x81667A70: 'Os2StageMan string',
    0x817E8680: 'Os2SceneMan vtable1 base',
    0x817E8704: 'shared Os2 manager base vtable2 (SceneMan + Os2UIMan etc.)',
    0x817E8D50: 'Os2StageMan vtable base',
    0x817EA26C: 'OsmItem_Stage vtable2 base',
}


def load(path='data/dump/vpk/eboot.bin'):
    return open(path, 'rb').read()


def entries(d, r):
    n = r['size'] // 12
    out = []
    for i in range(n):
        info, addend, offset = struct.unpack_from('<III', d, r['file'] + 12 * i)
        out.append(dict(i=i, info=info, type=(info >> 8) & 0xFF,
                        sym=info >> 16, flags=info & 0xFF,
                        addend=addend, offset=offset, target=r['target']))
    return out, n


def value(rec):
    base = VALUE_BASE[rec['flags'] & 0x10]
    return (base + rec['addend']) & 0xFFFFFFFF


def site_file(rec):
    return SEG[rec['target']]['file'] + rec['offset']


def site_vaddr(rec):
    return SEG[rec['target']]['vaddr'] + rec['offset']


def imm16(d, f, movt):
    try:
        import capstone
        cs = capstone.Cs(capstone.CS_ARCH_ARM, capstone.CS_MODE_THUMB)
        ins = next(cs.disasm(d[f:f + 4], 0), None)
        if not ins or ins.mnemonic != ('movt' if movt else 'movw'):
            return None
        return int(ins.op_str.split('#')[-1], 16) & 0xFFFF
    except Exception:
        return None


def patch_imm(d, f, val, movt):
    """Return new 4 bytes for a Thumb MOVW/MOVT with the given immediate."""
    h1, h2 = struct.unpack_from('<HH', d, f)
    imm = (val >> 16) & 0xFFFF if movt else val & 0xFFFF
    h1n = (h1 & 0xFBF0) | (((imm >> 11) & 1) << 10) | ((imm >> 12) & 0xF)
    h2n = (((imm >> 8) & 7) << 12) | (h2 & 0x0F00) | (imm & 0xFF)
    return struct.pack('<HH', h1n, h2n)


def verify(d, recs, verbose=False):
    """Count records whose site already holds value()."""
    cov = {}
    for rec in recs:
        t, f = rec['type'], site_file(rec)
        cov.setdefault(t, [0, 0])
        cov[t][1] += 1
        if f + 4 > len(d):
            continue
        v = value(rec)
        if t == 2:
            if struct.unpack_from('<I', d, f)[0] == v:
                cov[t][0] += 1
        elif t in (47, 48):
            if imm16(d, f, t == 48) == ((v >> 16) & 0xFFFF if t == 48 else (v & 0xFFFF)):
                cov[t][0] += 1
    return cov


def apply_relocs(img, recs, report):
    changed = 0
    for rec in recs:
        t, f = rec['type'], site_file(rec)
        if f + 4 > len(img):
            report.setdefault('oob', 0)
            report['oob'] += 1
            continue
        v = value(rec)
        if t == 2:
            new = struct.pack('<I', v)
            if img[f:f + 4] != new:
                img[f:f + 4] = new
                changed += 1
        elif t in (47, 48):
            new = patch_imm(img, f, v, t == 48)
            # only accept patches that decode back to the expected immediate
            ok = imm16(bytes(new) + img[f + 4:f + 8], 0, t == 48)
            if ok is None:
                ok = imm16(bytes(new) + b'\0' * 4, 0, t == 48)
            if ok != ((v >> 16) & 0xFFFF if t == 48 else (v & 0xFFFF)):
                report.setdefault('patch_error', 0)
                report['patch_error'] += 1
                continue
            if img[f:f + 4] != new:
                img[f:f + 4] = new
                changed += 1
        else:
            report.setdefault('skipped_type', {}).setdefault(t, 0)
            report['skipped_type'][t] += 1
    return changed


def rebuild_elf(img):
    """Wrap the (patched) image in an ELF using eboot_extract's layout."""
    import eboot_extract
    base, _, segs, loads, entry, _ = eboot_extract.parse(img)
    return eboot_extract.build_elf(img, loads, entry)


def manager_refs(recs):
    hits = []
    for rec in recs:
        v = value(rec)
        if v in MANAGER_TARGETS:
            hits.append(dict(reloc=rec['target'], index=rec['i'],
                             info=hex(rec['info']), type=rec['type'],
                             type_name=TYPES.get(rec['type'], '?'),
                             addend=hex(rec['addend']),
                             offset=hex(rec['offset']),
                             site_file=hex(site_file(rec)) if rec['target'] else '',
                             site_vaddr=hex(site_vaddr(rec)),
                             target=MANAGER_TARGETS[v]))
    return hits


def code_pairs(d):
    """MOVW/MOVT pairs loading a manager string address (code-side refs)."""
    import capstone
    cs = capstone.Cs(capstone.CS_ARCH_ARM, capstone.CS_MODE_THUMB)
    names = {0x81664440: 'Os2SceneMan', 0x81667A70: 'Os2StageMan'}
    out = []
    seg = d[0x10E0:0x8000E4]
    for o in range(0, len(seg) - 16, 2):
        h = seg[o] | (seg[o + 1] << 8)
        if not (0xF000 <= h <= 0xFFFF):
            continue
        ins = list(cs.disasm(seg[o:o + 24], 0x81000000 + o))
        if not ins or ins[0].mnemonic != 'movw':
            continue
        try:
            reg = ins[0].op_str.split(',')[0].strip()
            lo = int(ins[0].op_str.split('#')[-1], 16)
        except Exception:
            continue
        for j in ins[1:8]:
            if j.mnemonic == 'movt' and j.op_str.split(',')[0].strip() == reg:
                try:
                    hi = int(j.op_str.split('#')[-1], 16)
                except Exception:
                    break
                full = (hi << 16) | lo
                if full in names:
                    out.append(dict(at=hex(0x81000000 + o), name=names[full],
                                    movt_at=hex(j.address)))
                break
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--eboot', default='data/dump/vpk/eboot.bin')
    ap.add_argument('--selftest', action='store_true')
    ap.add_argument('--apply', action='store_true')
    ap.add_argument('--out-elf')
    ap.add_argument('--summary')
    args = ap.parse_args()
    d = load(args.eboot)
    allrecs = []
    stats = []
    for r in RELA:
        recs, n = entries(d, r)
        allrecs += recs
        cov = verify(d, recs)
        stats.append(dict(segment=r['name'], target=('seg1' if r['target'] == 1 else 'seg2'),
                          file=hex(r['file']), size=hex(r['size']), entries=n,
                          trailer=hex(r['size'] - 12 * n),
                          coverage={TYPES.get(t, str(t)): dict(hit=c[0], total=c[1],
                                    pct=round(100 * c[0] / c[1], 2)) for t, c in sorted(cov.items())}))
    report = {}
    if args.apply:
        img = bytearray(d)
        changed = apply_relocs(img, allrecs, report)
        report['changed'] = changed
        print(f'apply: {changed} bytes changed; {report}')
        if args.out_elf:
            elf = rebuild_elf(img)
            open(args.out_elf, 'wb').write(elf)
            print(f'wrote {args.out_elf} ({len(elf)} B)')
    refs = manager_refs(allrecs)
    pairs = code_pairs(d)
    summary = dict(schema='sce-rela@1', ok=True,
                   format=dict(entry_bytes=12, order=['info', 'addend', 'offset'],
                               info=dict(type_bits='8-15', sym_bits='16-31',
                                         flag_bits='0-7', flag_0x10='value base 0x81800000 else 0x81000000'),
                               value='value_base + addend',
                               site='segment content start + offset',
                               targets={'rela1': 'seg1 file 0x10E0', 'rela2': 'seg2 file 0x800100'}),
                   segments=stats,
                   apply=dict(changed=report.pop('changed', 0), skipped=report),
                   manager_refs=refs, code_pairs=pairs,
                   placement=dict(status='unresolved',
                                   note='manager code recovered; stage->scene formula still not located'))
    text = json.dumps(summary, ensure_ascii=False, indent=1)
    if args.summary:
        open(args.summary, 'w').write(text + '\n')
        print('wrote', args.summary)
    if args.selftest:
        ok = True

        def ck(c, msg):
            nonlocal ok
            print(('PASS ' if c else 'FAIL ') + msg)
            ok &= bool(c)

        for s in stats:
            for cls, c in s['coverage'].items():
                ck(c['pct'] == 100.0, f"{s['segment']} {cls} coverage 100%")
        ck(len([r for r in refs if r['target'] == 'Os2SceneMan string']) == 2,
           '2 relocs point at Os2SceneMan string')
        ck(len([r for r in refs if r['target'] == 'Os2StageMan string']) == 4,
           '4 relocs point at Os2StageMan string')
        ck(len(pairs) == 3, '3 code MOVW/MOVT pairs load manager names')
        sys.exit(0 if ok else 1)
    else:
        print(text)


if __name__ == '__main__':
    main()
