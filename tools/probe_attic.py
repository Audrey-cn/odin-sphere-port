#!/usr/bin/env python3
"""Read original Alice parameters, resolve FMBS action switches and inspect the UI flow."""
from pathlib import Path
import json
import struct
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from mbs_dump import parse_mbs
from placement_disasm import md, u32, vaddr_to_file

ROOT = Path(__file__).resolve().parents[1] / 'data'


def check(ok, reason):
    if not ok:
        raise ValueError(reason)


def parameters(cpk):
    db = (cpk / 'Odin2_RE/DbReg/DbRegDb.drg').read_bytes()
    patch = (cpk / 'Odin2_PATCH1_RE/DbReg/DbReg.drg').read_bytes()
    _, count, _, first, table = struct.unpack_from('<5I', db, 4)
    check(len(db) == table + count * 208, 'unexpected DbReg record size')
    pos = db.index(b'Chr/Alice.txt\0')
    section = first + ((pos - first) // 144) * 144
    size, start = struct.unpack_from('<II', db, section)
    rows = [db[table+i*208:table+(i+1)*208] for i in range(start, start+size)]
    signature = b''.join(r[4:8] for r in rows)
    check(patch.count(signature) == 1, 'ambiguous Alice parameter block')
    base = (patch.index(signature)-4)//4
    check(base == 0x62e and size == 29, 'unknown executable/DbReg combination')
    for i, row in enumerate(rows):
        name = row[16:].split(b'\0', 1)[0].decode()
        val, = struct.unpack_from('<f', patch, 4+4*(base+i))
        print(f'{base+i:04x} {name:<28s} {val:g}')


def actions(exe, cpk):
    sec = parse_mbs((cpk/'Odin2_RE/Character/RESD_Alice.mbs').read_bytes(), 'Alice')['sect']
    check(u32(exe, vaddr_to_file(0x817c34e8+0x1c0)) == 0x812eecb7, 'unknown Alice vtable')
    cs = md(exe)
    for at, start, count in ((0x812eed52, 10000, 7), (0x812eecfc, 30001, 16)):
        table = vaddr_to_file(at)
        for i, off in enumerate(struct.unpack_from(f'<{count}H', exe, table)):
            addr = at+off*2
            p = table+off*2
            # These cases either return an immediate or dispatch on held object kind.
            offsets = [0x1a, 0x12, 0x16] if exe[p:p+2] == b'\xc0\x68' else [0]
            ret = []
            for delta in offsets:
                ins = next(cs.disasm(exe[p+delta:p+delta+4], addr+delta))
                check(ins.mnemonic.startswith('movs') and ins.op_str.startswith('r0, #'), ins)
                value = int(ins.op_str.split('#')[1], 0)
                ret.append(sec['obj'][value]['name'] if value >= 0 else '-')
            print(f'{addr:08x} {start+i}', *ret)


def inspect(data=ROOT):
    cpk = data/'dump/cpk'
    exe = (data/'dump/vpk/eboot.bin').read_bytes()
    parameters(cpk)
    actions(exe, cpk)
    for a, b in [(0x812edc0c, 0x812edc78), (0x812f01a2, 0x812f02ce),
                 (0x812f09a6, 0x812f0ae0), (0x812f0bac, 0x812f0bd8),
                 (0x812f0dba, 0x812f0dd8), (0x812f22cc, 0x812f22f0)]:
        for ins in md(exe).disasm(exe[vaddr_to_file(a):vaddr_to_file(b)], a):
            if ins.mnemonic.startswith(('movw','movt','movs','cmp','vmov.f32')):
                print(f'{ins.address:08x} {ins.mnemonic} {ins.op_str}')
    messages = json.loads((data/'web/text/re/msgsheet/SystemMsg.json').read_bytes())
    for row in messages['entries']:
        if 863 <= row['id'] <= 880:
            print(row['id'], row['text'])
    names = [p.stem for p in (cpk/'Odin2_RE/EventTxt').glob('*.ODB')
             if b'alice' in p.read_bytes().lower()]
    print('EventTxt Alice', sorted(names))


if __name__ == '__main__':
    inspect()
