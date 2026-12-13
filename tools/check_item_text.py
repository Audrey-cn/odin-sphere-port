#!/usr/bin/env python3
"""Compare display strings to the supplied ItemList and SystemMsg sheets."""
import json
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'tools'))
from build_routes import source
from enemy_registry import require
from text_probe import parse_fms


def check(dump=ROOT/'data/dump', web=ROOT/'data/web'):
    def sheet(name):
        path = source('msgsheet/'+name+'.fms', Path(dump)/'cpk')
        return {r['index']:r['text'] for r in parse_fms(path.read_bytes())['entries']}

    def load(name):
        return json.loads((Path(web)/(name+'.json')).read_bytes())

    def plain(s, values=()):
        for v in values:
            s = s.replace('@Z%g@/Z', f'{v:g}', 1)
        for mark in ('@s(0.8)', '@s(1)', '@/s', '@c(10)', '@c(6)', '@/c'):
            s = s.replace(mark, '')
        s = s.replace('@#(2)', '△').replace('@#(34)', '↓').replace('@#(100)', ' F ')
        require(not re.search(r'@|##\(|%g', s), 'unexpanded markup', s)
        return s

    names, msg = sheet('ItemList'), sheet('SystemMsg')
    catalog = load('loot/catalog')
    for i, r in enumerate(catalog['items']):
        require((r['id'], r['name'], r['description']) == (i, names[i], names[i+846]),
                'raw ItemList', i)
    cooking, cafe = load('cooking/manifest'), load('village/dishes')
    groups = load('loot/manifest')['items'], load('mix/manifest')['itemOverrides'], cooking['itemOverrides']
    ids, grades = set(), set()
    for group in groups:
        for key, r in group.items():
            i = int(key)
            ids.add(i)
            require(i == r['id'] and r['name'] == names[i] == plain(names[i]), 'item', i)
            description = names[i+846]
            values = []
            if r['kind'] == 'equipment':
                raw = catalog['equipment'][r['subtype']]
                values = [raw[3]]
                expected = [plain(names[raw[j+2]], [raw[j+1]]) for j in (2,5) if raw[j+2] != 2618]
                require([b['text'] for b in r['bonuses']] == expected, 'bonus', i)
            if r['kind'] == 'potion':
                raw = catalog['potions'][r['subtype']]
                require(r['labels'] == [names[j] for j in raw[4:7] if j != 2558], 'labels', i)
                expected = [plain(description, raw[j:j+3]) for j in range(7,34,3)]
                require(r['descriptions'] == expected, 'grades', i)
                grades.add(i)
                values = raw[7:10]
            require(r['description'] == plain(description, values), 'description', i)

    seeds = load('garden/manifest')['seeds']
    for key, seed in seeds.items():
        require(seed['name'] == names[int(key)], 'seed', key)
    for key, row in cooking['recipes'].items():
        require(row['name'] == row['original'] == names[row['item']], 'dish', key)
    for key, label in cooking['ingredientNames'].items():
        require(label == names[int(key)], 'ingredient', key)
    for table in (cooking, cafe):
        for key, row in table['dialogue'].items():
            require(row['text'] == row['original'] == plain(msg[int(key)]), 'dialogue', key)
        for key, value in table['messages'].items():
            require(value == plain(msg[int(key)]), 'system message', key)
        for key in ('994','995'):
            require(table['messages'][key].count('%s') == 1, 'gift template', key)
    print('verified', len(ids), 'items,', len(grades)*9, 'potion grades,', len(seeds), 'seeds,',
          len(cooking['recipes']), 'recipes,', len(cooking['dialogue'])+len(cafe['dialogue']), 'voices')


if __name__ == '__main__':
    check()
