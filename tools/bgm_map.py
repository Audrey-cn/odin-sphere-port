#!/usr/bin/env python3
"""Join original SSB music slots to the local BGM/AMB cue table and the RE routes."""
import argparse
from collections import Counter
import json
from pathlib import Path
import re
import struct
import tempfile

ROOT = Path(__file__).resolve().parents[1]
HEROES = dict(zip("ABCDE", ("gwen", "cornelius", "mercedes", "oswald", "velvet")))
SCHEMA = 'os-bgm@1'


def check(ok, msg):
    if not ok:
        raise ValueError(msg)


def slots(data):
    # Only accept aligned 8061 commands followed by two little-endian words.
    check(not len(data) % 4, 'unaligned SSB')
    words = struct.unpack('<%dI' % (len(data) // 4), data)
    result = []
    for i, op in enumerate(words):
        if op != 0x8061:
            continue
        cue, flag = words[i+1:i+3]
        check(cue < 114 and flag in (0, 1), f'unknown music instruction {cue}, {flag}')
        result.append(cue)
    return result


def read_pairs(binary):
    # Locate the game audio metadata by its adjacent snapshot names. Do not
    # assume the offsets are portable between different builds of the title.
    marker = b'Snapshot_TYPE5_VITA\0'
    check(binary.count(marker) == 1, 'unrecognized audio table')
    off = binary.index(marker) + len(marker)
    check(off % 4 == 0, 'unaligned audio table')
    rows = [struct.unpack_from('<II', binary, off+8*i) for i in range(114)]
    check(rows[:5] == [(0,0),(0,0),(2,129),(3,0),(4,0)] and
          rows[45] == (38,0) and rows[111:] == [(410,0),(411,0),(412,0)],
          'unknown music table layout')
    return off, rows


def read_re(binary, rows, sections, areas, cues):
    # The RE selector at 0x813e7808 references three consecutive arrays:
    # region × 5, encounter override × 34 and chapter × 5 heroes. Validate
    # all common fields against the independently read SSB and cue pairs.
    order = ('Valentine', 'Elrit', 'Winterhorn', 'Nebulapolis',
             'Volkenon', 'Ringford', 'Endelphia', 'Titania')
    signature = struct.pack('<5I', 37, 12, 47, 54, 53)
    check(binary.count(signature) == 1, 'unknown RE area music table')
    off = binary.index(signature)
    grid = {}
    for i, region in enumerate(order):
        values = struct.unpack_from('<5I', binary, off+20*i)
        for role, value in zip(('rest', 'battle'), values):
            check(rows[areas[region][role]][0]==value, f'OR/RE mismatch {region} {role}')
        check(all(k in cues for k in values), f'unknown RE cue for {region}')
        grid[region] = dict(zip(('rest','battle','field','lastBattle','lastField'),
                                (cues[k]['name'] for k in values)))
    for h, chapters in enumerate(sections.values()):
        for key, rec in chapters.items():
            n = int(key.partition('_')[0])-1
            cue, = struct.unpack_from('<I', binary, off+296+(n*5+h)*4)
            check(cue==rows[rec['home']][0], f'OR/RE mismatch home {key}')
            check(rows[rec['boss']][0]==(15 if n==6 else 13), f'OR boss {key}')
    print(f'RE: area {off:#x}, special {off+160:#x}, home {off+296:#x}')
    return grid


def generate(data):
    audio = data/'web/audio'
    decoded = json.loads((audio/'decoded/audio_manifest.json').read_bytes())
    runtime = json.loads((audio/'runtime.json').read_bytes())
    graph = json.loads((data/'web/scenes/route_graph.json').read_bytes())['chars']
    cues = {v['cue_id']:v for v in decoded['cues'] if v['container']=='bgm' and v['waveforms']}
    source = data/'dump/cpk/Odin2_OR'
    commands = {p.stem:slots(p.read_bytes()) for p in sorted(source.glob('*.ssb'))}
    binary = (data/'dump/vpk/eboot.bin').read_bytes()
    off, rows = read_pairs(binary)
    print(f'SSB: {len(commands)}, 8061: {sum(map(len, commands.values()))}, cue pairs: {off:#x}')
    for cue_id, cue in cues.items():
        name = cue['name']
        file = runtime['bgm'].get(name)
        check(file and file == cue['file'] and (audio/file).is_file(), f'{cue_id}: {name}')
    pairs = {}
    for i, (music, amb) in enumerate(rows[:111]):
        if not music:
            continue
        check(music in cues and (not amb or amb in cues), f'unresolved cue pair {i}')
        pair = [cues[j]['name'] for j in (music, amb) if j]
        pairs[str(i)] = pair
    sections = {}
    areas = {}
    for letter, hero in HEROES.items():
        chapters = sections[hero] = {}
        for c in graph[hero]['chapters']:
            chapter = c['chapter']
            n, region = chapter.split('_',1)
            key = letter+n
            rec = chapters[chapter] = {}
            # Roles are original game scripts. There is no positional claim
            # that a given new-mode MAPSTAGE number equals an old S number.
            for role, suffix in [('home','1_H1'), ('rest','3_Rest[0-9]+'),
                                 ('battle','3_S[0-9]+'), ('mid','3_SB[0-9]+'), ('boss','4_B')]:
                options = [v for k,v in commands.items() if re.fullmatch(key+'_'+suffix,k) and v]
                combat = role in ('battle', 'mid')
                if combat:
                    check(all(len(v)>=2 and v[-1]==17 for v in options), f'unknown clear cue: {key}')
                choices = Counter(v[-2] if combat else v[0] for v in options)
                check(choices, f'no music for {key}: {role}')
                if len(choices)>1:
                    print(key, role, dict(choices))
                rec[role] = choices.most_common(1)[0][0]
            simple = {k:rec[k] for k in ('rest','battle','mid')}
            check(areas.setdefault(region,simple) == simple, f'inconsistent region {region}')
    check(len(areas)==8 and sum(map(len,sections.values()))==35, 'incomplete chapters')
    special = {role:commands[stem][0] for role, stem in [
        ('title','op_drama'), ('books','area30'), ('cafe','area36'), ('restaurant','area37'),
        ('town','area40')]}
    # The final encounter branches on 8083: full prophecy first, then fallback.
    finale = [commands[f'F{n}_1_B'] for n in range(1,6)]
    check(finale == [[105],[104],[106],[103],[108,107]], 'unexpected Ragnarok score')
    tutorial = {}
    for letter, hero in HEROES.items():
        times = commands[letter+'0_5']
        check(len(times)==5 and times[0]==35 and times[1:3]==times[3:5] and times[2]==17,
              'unexpected opening score')
        tutorial[hero] = dict(field=times[0], battle=times[1])
    special['clear'] = 17
    check(all(str(i) in pairs for rec in [special, *(r for h in sections.values() for r in h.values())]
              for i in rec.values()), 'unmapped slot')
    grid = read_re(binary, rows, sections, areas, cues)
    return dict(schema=SCHEMA, source='OR/SSB-8061', special=special, pairs=pairs,
                chapters=sections, areas=areas, re=grid, finale=finale, tutorial=tutorial)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--data', type=Path, default=ROOT/'data')
    parser.add_argument('--verify', action='store_true', help='compare without writing')
    args = parser.parse_args()
    out = args.data/'web/audio/bgm.json'
    result = generate(args.data)
    if args.verify:
        check(json.loads(out.read_bytes()) == result, f'stale {out}')
    else:
        with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=out.parent, delete=False) as fp:
            json.dump(result, fp, separators=(',', ':'))
        Path(fp.name).replace(out)
    print(('verified' if args.verify else 'wrote'), out, len(result['pairs']), 'pairs')


if __name__ == '__main__':
    main()
