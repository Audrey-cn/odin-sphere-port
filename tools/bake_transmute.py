#!/usr/bin/env python3
"""Read the nine drop lookups for Refined potion 384. See docs/74."""
import argparse
import hashlib
import json
from pathlib import Path
import struct
import sys

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / 'data/dump'
WEB = ROOT / 'data/web'
SCHEMA = 'odin-sphere-port/transmute@1'
sys.path.insert(0, str(ROOT / 'tools'))
import eboot_extract
from bake_finale import IMAGE


def require(test, *context):
    if not test:
        raise ValueError(*context)


def source_reader(path):
    raw = path.read_bytes()
    require(hashlib.sha256(raw).hexdigest() == IMAGE, 'different game build')
    segments = eboot_extract.parse(raw)[3]

    def read(va, fmt):
        for section in segments:
            offset = va - section['vaddr']
            if 0 <= offset <= section['filesz'] - struct.calcsize(fmt):
                return struct.unpack_from(fmt, raw, section['file'] + offset)
        raise ValueError('unmapped address', hex(va))

    return read


def extract(read, catalog):
    require(catalog['schema'] == 'odin-sphere-port/loot-catalog@1', 'catalog schema')
    # The use dispatcher 0x812a50d8 branches through a Thumb TBH table.
    jump = read(0x812a50dc + 2*(384-375), '<H')[0]
    require(0x812a50dc + 2*jump == 0x812a55e0, 'potion 384 branch')
    potion = list(read(0x81822ba8 + 144*9, '<7i27f2i'))
    require(catalog['potions'][9] == potion and potion[0] == 9
            and potion[7:34:3] == list(range(1, 10)), 'transmutation rank')
    require(catalog['items'][384]['fields'][1:3] == [6, 9], 'potion subtype')

    # 0x812a9c2c looks up the first equal ID and clamps the column to 0..8.
    # Missing IDs yield -1, so they must not acquire a default table.
    inputs = read(0x8181188c, '<204i')
    require(0 not in inputs and len(set(inputs)) == len(inputs), 'invalid or duplicate input')
    by_item = {str(item): list(read(0x8181c794 + 36*i, '<9i'))
               for i, item in enumerate(inputs)}
    refs = {t for row in by_item.values() for t in row}
    require(refs == set(range(127, 175)), 'unexpected table slots', sorted(refs))
    tables, outputs = {}, set()
    for t in sorted(refs):
        pointer, size = read(0x8182d210 + 8*t, '<II')
        require(size == (16 if t < 151 else 1), 'unexpected table size', t, size)
        rows = []
        for i in range(size):
            group, item, grade, count, chance = read(pointer + 20*i, '<iIiif')
            # A high-bit ID denotes another table. A zero ID or quantity
            # consumes probability without spawning anything. None occur here.
            require(group == 0 and 0 < item < 846 and 0 < count <= 4
                    and 0 <= grade <= 8 and 0 < chance <= 100, 'invalid outcome', t, i)
            rows.append(dict(id=item, count=count, chance=chance, grade=grade))
            outputs.add(item)
        require(sum(r['chance'] for r in rows) == 100, 'probability sum', t)
        require([dict(group=0, **r) for r in rows] == catalog['tables'][t],
                'drop table differs from loot catalog', t)
        tables[str(t)] = rows

    for item in set(inputs) | outputs:
        require(0 < item < 846, 'invalid ID', item)
        fields = list(read(0x81811bbc + 52*item, '<13i'))
        entry = catalog['items'][item]
        require(fields[0] == item == entry['id'] and fields[1] >= 0
                and fields == entry['fields'] and entry['name'], 'item mismatch', item)
    for t, rows in tables.items():
        for r in rows:
            require(not r['grade'] or catalog['items'][r['id']]['fields'][1] in (3, 6),
                    'non-graded outcome', t, r)
    info = dict(schema=SCHEMA, byItem=by_item, tables=tables)
    stats = dict(inputs=len(inputs), ranks=len(potion[7:34:3]), slots=sum(map(len, by_item.values())),
                 tables=len(tables), outcomes=sum(map(len, tables.values())), outputs=len(outputs))
    return info, stats


def run(data_root=DATA, web_root=WEB, check=False):
    web = Path(web_root)
    read = source_reader(Path(data_root)/'vpk/eboot.bin')
    info, stats = extract(read, json.loads((web/'loot/catalog.json').read_bytes()))
    target = web/'transmute.json'
    if check:
        require(json.loads(target.read_bytes()) == info, 'transmute manifest mismatch', target)
    else:
        target.write_text(json.dumps(info, separators=(',', ':'))+'\n', encoding='utf-8')
    return stats


def verify(data_root=DATA, web_root=WEB):
    return run(data_root, web_root, check=True)


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--data-root', type=Path, default=DATA)
    cli.add_argument('--web-root', type=Path, default=WEB)
    cli.add_argument('--verify', action='store_true')
    args = cli.parse_args()
    print('verified' if args.verify else 'wrote', run(args.data_root, args.web_root, args.verify))
