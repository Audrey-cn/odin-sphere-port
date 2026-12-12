#!/usr/bin/env python3
"""MAPSTAGE anchor hypothesis check + placement code-chain walk.

Data side (no eboot knowledge needed):
  * ORB MAPSTAGE records (docs/19): rect, 65-byte block (+0x0b/+0x0f anchor),
    5 slots (id 7..0x0b), extra ids, tail ids
  * compare against OSB stage_rect and the hand-fit offsets (docs/22)

Code side:
  * boundary-aware Thumb walk from a function start (follows b/cbz, stops at
    bx lr / pop {pc}); records BL targets, memory field offsets and PC-relative
    literal loads
  * BL-caller scan of seg1 via a cheap halfword prefilter
  * optional recursion into BL targets (depth)

Usage:
  python3 tools/scene_placement.py --table -o data/work/placement/anchor_table.json
  python3 tools/scene_placement.py --fn 0x813E6D92 --depth 2 -o data/work/placement/callchain.json
  python3 tools/scene_placement.py --callers 0x813E6D92,0x813E5FAE
"""
import argparse
import json
import struct
import sys

import capstone
from capstone import arm

import placement_disasm as pd

ARM, THUMB = capstone.CS_ARCH_ARM, capstone.CS_MODE_THUMB
BRANCHES = {'b', 'bl', 'bx', 'blx', 'cbz', 'cbnz'}
LOADS = {'ldr', 'ldrb', 'ldrh', 'ldrsb', 'ldrsh', 'ldrd', 'str', 'strb',
         'strh', 'strd', 'vldr', 'vstr', 'vldm', 'vstm'}
AREAS = {
    'Area30': dict(orb='data/work/placement/orb_payload/Alice.json',
                   osb='data/dump/cpk/Odin2_RE/Stage/Alice/Area30.osb',
                   name='', osb_rect=(0, -258.3081, 835.3325, 244.6591),
                   fit=dict(tx=-497.375, ty=-160.0, source='docs/22 §2.1')),
    'Area01_01': dict(orb='data/work/placement/orb_payload/5_Endelphia.json',
                      osb='data/dump/cpk/Odin2_RE/Stage/Endelphia/Area01_01.osb',
                      name='MAPSTAGE02', osb_rect=(8099, -694, 17000, 224),
                      fit=None),
    'Area03_03': dict(orb='data/work/placement/orb_payload/1_Nebulapolis.json',
                      osb='data/dump/cpk/Odin2_RE/Stage/Nebulapolis/Area03_03.osb',
                      name='MAPSTAGE37', osb_rect=(-1435, -1000, 12689.7637, 224),
                      fit=None),
}


def stage_of(path, name):
    j = json.load(open(path))
    for s in j['stages']:
        if s['name'] == name:
            return s, j['source']
    raise SystemExit(f'{name!r} not in {path}')


def rect_t(s):
    r = s['rect']
    return (r['x1'], r['y1'], r['x2'], r['y2'])


def table():
    rows = []
    for area, cfg in AREAS.items():
        s, src = stage_of(cfg['orb'], cfg['name'])
        r = rect_t(s)
        osb = cfg['osb_rect']
        drect = [round(a - b, 4) for a, b in zip(r, osb)]
        row = dict(area=area, orb=src, mapstage=s['name'] or '(unnamed)',
                   subtype=s['subtype'], rect=[round(x, 4) for x in r],
                   osb_stage_rect=list(osb), rect_delta=drect,
                   anchor=[round(x, 4) for x in s['anchor']],
                   anchor_in_rect=(r[0] <= s['anchor'][0] <= r[2] and
                                   r[1] <= s['anchor'][1] <= r[3]),
                   extra_ids=s['extra_ids'],
                   slots=[(x['id'], x['ref'], x['flags']) for x in s['slots']],
                   ids=s.get('ids'),
                   drama_sheet=s.get('drama_sheet'))
        if cfg['fit']:
            implied = [-cfg['fit']['tx'], -cfg['fit']['ty']]
            row['fit'] = cfg['fit']
            row['fit_implied_anchor'] = implied
            row['anchor_minus_fit'] = [round(s['anchor'][i] - implied[i], 4)
                                       for i in (0, 1)]
            row['anchor_rule_ground_y'] = round(r[3] - s['anchor'][1], 4)
        try:
            import osb_probe
            entries = osb_probe.parse_table(open(cfg['osb'], 'rb').read(),
                                            cfg['osb'])['entries']
            mbs = [e['text'] for e in entries if e['text'].lower().endswith('.mbs')]
            row['osb_refs'] = len(entries)
            row['osb_mbs'] = len(mbs)
            row['ids_pair_count'] = len(s['ids']) // 2
            row['ids_pairs_eq_mbs'] = row['ids_pair_count'] == len(mbs)
        except Exception as e:
            row['osb_error'] = str(e)
        rows.append(row)
    return dict(schema='mapstage-anchor@1', rows=rows,
                note='fit offsets in docs/22 come from CHAIR/ground anchors, not MAPSTAGE +0x0b/+0x0f')


def terminator(ins):
    m = ins.mnemonic
    if m == 'bx' or (m == 'pop' and 'pc' in ins.op_str):
        return 'ret'
    if m in ('b', 'b.w'):
        return 'b'
    if m in ('cbz', 'cbnz'):
        return 'cond'
    if m.startswith('b') and m not in ('bl', 'blx', 'bx'):
        return 'cond'
    if m in ('tbb', 'tbh', 'udf', 'svc', 'bkpt'):
        return 'ret'
    return None


def walk(d, start, max_ins=6000):
    cs = capstone.Cs(ARM, THUMB)
    cs.detail = True
    seen, code, calls, fields, lits = set(), [], set(), [], []
    work = [start]
    while work and len(seen) < max_ins:
        a = work.pop()
        if a in seen:
            continue
        o = pd.vaddr_to_file(a)
        if o is None:
            continue
        while True:
            if a in seen or len(seen) >= max_ins:
                break
            seen.add(a)
            ins = next(cs.disasm(d[o:o + 4], a), None)
            if not ins:
                break
            code.append(ins)
            m = ins.mnemonic
            op_imm = next((x.imm for x in ins.operands
                           if x.type == arm.ARM_OP_IMM), None)
            if op_imm is not None:
                op_imm &= 0xFFFFFFFF
            if m in ('bl', 'blx') and op_imm is not None:
                calls.add(op_imm & ~1)
            for x in ins.operands:
                if x.type != arm.ARM_OP_MEM:
                    continue
                base = cs.reg_name(x.mem.base)
                disp = x.mem.disp
                if base == 'pc':
                    lit = ((ins.address + 4) & ~3) + disp
                    lo = pd.vaddr_to_file(lit)
                    val = struct.unpack_from('<I', d, lo)[0] if lo is not None else None
                    lits.append(dict(at=hex(ins.address), pool=hex(lit),
                                     value=hex(val) if val is not None else None,
                                     name=pd.ANCHORS.get(val)))
                elif disp and m in LOADS:
                    fields.append(dict(at=hex(ins.address), base=base,
                                       disp=hex(disp), mnemonic=m))
            o += ins.size
            a += ins.size
            t = terminator(ins)
            if t == 'ret':
                break
            if t == 'b':
                if op_imm is not None:
                    work.append(op_imm & ~1)
                break
            if t == 'cond':
                if op_imm is not None:
                    work.append(op_imm & ~1)
                continue
    return dict(start=start, instructions=len(code),
                range=[hex(min(seen)), hex(max(seen) + 1)] if seen else None,
                calls=sorted(calls),
                fields=fields, literals=lits,
                rets=sum(1 for i in code if terminator(i) == 'ret'))


def bl_target(ins):
    if ins.mnemonic != 'bl':
        return None
    for x in ins.operands:
        if x.type == arm.ARM_OP_IMM:
            return x.imm & 0xFFFFFFFE
    return None


def find_callers(d, targets):
    cs = capstone.Cs(ARM, THUMB)
    cs.detail = True
    seg = d[0x10E0:0x8000E4]
    out = {t: [] for t in targets}
    for o in range(0, len(seg) - 4, 2):
        h1 = seg[o] | (seg[o + 1] << 8)
        if not (0xF000 <= h1 <= 0xF7FF):
            continue
        h2 = seg[o + 2] | (seg[o + 3] << 8)
        if (h2 & 0xD000) != 0xD000:
            continue
        ins = next(cs.disasm(seg[o:o + 4], 0x81000000 + o), None)
        t = bl_target(ins) if ins else None
        if t in out:
            out[t].append(hex(0x81000000 + o))
    return out


def data_words(d, targets):
    out = {t: [] for t in targets}
    for o in range(0x10E0, 0x87A2A0, 4):
        v = struct.unpack_from('<I', d, o)[0]
        if v in out:
            out[v].append(hex(pd.file_to_vaddr(o)))
    return out


def enclosing(d, a, back=0x500):
    """Nearest preceding push {..., lr}: a cheap function-start heuristic."""
    cs = capstone.Cs(ARM, THUMB)
    for k in range(0, back, 2):
        b = a - k
        o = pd.vaddr_to_file(b)
        ins = next(cs.disasm(d[o:o + 4], b), None)
        if ins and ins.mnemonic.startswith('push') and 'lr' in ins.op_str:
            return b
    return None


def callchain(d, roots, depth):
    funcs = {}
    frontier = list(roots)
    for lvl in range(depth + 1):
        nxt = []
        for f in frontier:
            if f in funcs:
                continue
            funcs[f] = walk(d, f)
            funcs[f]['depth'] = lvl
            nxt += [c for c in funcs[f]['calls'] if c not in funcs]
        frontier = nxt
    edges = [dict(src=hex(f), dst=hex(c)) for f in funcs for c in funcs[f]['calls']
             if c in funcs and funcs[c]['depth'] == funcs[f]['depth'] + 1]
    return dict(schema='placement-callchain@1', roots=[hex(r) for r in roots],
                functions={hex(f): v for f, v in funcs.items()}, edges=edges)


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--eboot', default='data/dump/vpk/eboot.bin')
    ap.add_argument('--table', action='store_true')
    ap.add_argument('--selftest', action='store_true')
    ap.add_argument('--fn')
    ap.add_argument('--depth', type=int, default=0)
    ap.add_argument('--callers')
    ap.add_argument('-o', '--out')
    args = ap.parse_args()
    if args.selftest:
        t = table()
        rows = {r['area']: r for r in t['rows']}
        d = pd.load(args.eboot)
        ok = True

        def ck(c, msg):
            nonlocal ok
            print(('PASS ' if c else 'FAIL ') + msg)
            ok &= bool(c)

        ck(abs(rows['Area30']['anchor_rule_ground_y'] - 202.4407) < 0.01,
           'Area30 anchor rule puts ground at y=202.44, not 0')
        ck(rows['Area30']['rect_delta'][3] == -84.6591,
           'Area30 ORB y2 is 84.659 below OSB stage_rect')
        ck(not rows['Area01_01']['anchor_in_rect'] and
           not rows['Area03_03']['anchor_in_rect'],
           'Area01/03 anchors lie outside their stage rect')
        ck(all(not any(x[1] or x[2] for x in r['slots']) for r in t['rows']),
           'all five slots are zero in the three areas')
        w = walk(d, 0x813E6D92)
        ck(w['instructions'] >= 400 and len(w['calls']) == 26,
           '0x813E6D92 is 413 ins with 26 direct calls')
        ck(not any(x['disp'] in ('0xb', '0xf') for x in w['fields']),
           '0x813E6D92 never reads +0xb/+0xf')
        ck(enclosing(d, 0x813E708E) == 0x813E6D92 and
           enclosing(d, 0x813E519A) == 0x813E511C and
           enclosing(d, 0x813E6310) == 0x813E62A4,
           'parent callee addresses are mid-body of the named functions')
        sys.exit(0 if ok else 1)
    if args.table:
        t = table()
        text = json.dumps(t, ensure_ascii=False, indent=1)
        if args.out:
            open(args.out, 'w').write(text + '\n')
            print('wrote', args.out, f'({len(t["rows"])} rows)')
        else:
            print(text)
        return
    d = pd.load(args.eboot)
    if args.fn:
        roots = [int(x, 0) & ~1 for x in args.fn.split(',')]
        cc = callchain(d, roots, args.depth)
        text = json.dumps(cc, ensure_ascii=False, indent=1)
        if args.out:
            open(args.out, 'w').write(text + '\n')
            print('wrote', args.out, f'({len(cc["functions"])} functions)')
        else:
            print(text)
        return
    if args.callers:
        ts = {int(x, 0) & ~1 for x in args.callers.split(',')}
        bl = find_callers(d, ts)
        wd = data_words(d, ts)
        print(json.dumps({'bl_callers': bl, 'data_words': wd}, indent=1))


if __name__ == '__main__':
    main()
