#!/usr/bin/env python3
"""Recover the footstep bank for each OSB ground segment. See docs/73."""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import struct
import sys

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / 'data/dump'
WEB = ROOT / 'data/web'
SCHEMA = 'odin-sphere-port/surfaces@1'
sys.path.insert(0, str(ROOT / 'tools'))
import audio_probe
import bake_attic_audio
from bake_finale import IMAGE
from osb_probe import parse_table
from osb_stage_scene import floor_datum
from stage_placement_check import payload_nodes


def require(test, *context):
    if not test:
        raise ValueError(*context)


def sound_tables(dump):
    image = (dump / 'vpk/eboot.bin').read_bytes()
    require(hashlib.sha256(image).hexdigest() == IMAGE, 'different game build')
    code = memoryview(image)[0x10e0:]
    require(code[0x657d20:0x657d29] == b'Material\0', 'OSB material tag')
    banks = [s[:-4].decode('ascii') for s in bytes(code[0x64e854:0x64e8a8]).split(b'\0')
             if s.endswith(b'.DAT')]
    require(len(banks) == 6, 'surface bank names', banks)
    # Actor +0xeb4 selects a pair (column, override). Only material 5 has
    # an override. Its extra table returns the default column for IDs 0..30.
    pairs = [struct.unpack_from('<2i', code, 0x7bb108+8*i) for i in range(11)]
    require(all(0 <= col < 6 and override == (-1 if i != 5 else 0)
                for i, (col, override) in enumerate(pairs)), 'surface selector')
    regs = bake_attic_audio._registers(dump)
    _, tables = audio_probe.acb_tables((dump/'cpk/Odin2_BOOT/Sound/all_re.acb').read_bytes())
    sounds = {c['cue_id']: c['name'] for c in audio_probe.cue_rows('all_re', tables)
              if c['notes']}
    defaults = struct.unpack_from('<31I', code, 0x664910)
    rows = {}
    for row, sid in enumerate((*range(31), 50)):
        cues = list(struct.unpack_from('<6I', code, 0x64e460+24*row))
        require(regs[sid] == -1 and (sid == 50 or cues[0] == defaults[sid]),
                'dynamic slot', sid)
        for bank, cue in zip(banks, cues):
            require(sounds.get(cue) == f'{bank}_S{100+row}', 'surface cue', sid, bank, cue)
        rows[str(sid)] = cues
    require(pairs[5] == (0, 0), 'material 5 override')
    return [col for col, override in pairs], banks, rows


def segment_materials(path, motion):
    raw = path.read_bytes()
    nodes = payload_nodes(raw, parse_table(raw, str(path)))
    stages = [n['body'] for n in nodes if n['kind'] == 5]
    bodies = [n['body'] for n in nodes if n['kind'] == 8]
    require(len(stages) == 1 and len(bodies) == len(motion['floors']) == len(motion['floorTypes']),
            'stage or floor count', path)
    left = round(struct.unpack_from('<f', stages[0], 26)[0], 3)
    floors = [struct.unpack_from('<4f', body, 26) for body in bodies]
    datum = floor_datum(floors)
    if datum is None:
        datum = floors[0][1] if floors else 0
    for i, (body, (x, y, u, v)) in enumerate(zip(bodies, floors)):
        segment = [round(n, 3) for n in (x-left, y-datum, u-left, v-datum)]
        require(segment == motion['floors'][i] and body[42] == motion['floorTypes'][i],
                'different segment order or geometry', path, i)
        # After the points, flag word and four link/cliff coordinates.
        yield struct.unpack_from('<I', body, 62)[0]


def run(data_root=DATA, web_root=WEB, check=False):
    dump, web = Path(data_root), Path(web_root)
    columns, banks, rows = sound_tables(dump)
    stages = web / 'scenes'
    manifest = json.loads((stages/'stage_manifest.json').read_bytes())
    motion = json.loads((stages/'stage_motion.json').read_bytes())['scenes']
    scenes, unknown = {}, {}
    materials, choices = Counter(), Counter()
    for stage in manifest['scenes']:
        if stage.get('origin') != 'kind9-stage':
            continue
        key = stage['id'].lower()
        path = dump/'cpk/Odin2_RE/Stage'/stage['family']/stage['source']
        require(key == path.stem.lower() and key not in scenes, 'scene key', key)
        result = []
        for i, value in enumerate(segment_materials(path, motion[key])):
            if value >= len(columns):
                # 0x812e5630 also defaults on a missing contact (material 11).
                unknown.setdefault(key, []).append([i, value])
                result.append(0)
            else:
                result.append(columns[value])
            materials[value] += 1
        choices.update(result)
        scenes[key] = result
    require(scenes.keys() == motion.keys() and len(scenes) == manifest['counts']['kind9_scenes'],
            'incomplete stage set')
    info = dict(schema=SCHEMA, materialColumns=columns, banks=banks, cueRows=rows,
                scenes=scenes, fallback=unknown)
    path = web / 'surfaces.json'
    if check:
        require(info == json.loads(path.read_bytes()), 'surface manifest mismatch', path)
    else:
        path.write_text(json.dumps(info, separators=(',', ':'))+'\n', encoding='utf-8')
    return dict(scenes=len(scenes), segments=sum(choices.values()), cues=len(rows)*len(banks),
                mixed=sum(len(set(a)) > 1 for a in scenes.values()),
                materials=dict(sorted(materials.items())),
                banks={bank: choices[i] for i, bank in enumerate(banks)},
                fallback=sum(map(len, unknown.values())))


def verify(data_root=DATA, web_root=WEB):
    return run(data_root, web_root, check=True)


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--verify', action='store_true')
    cli.add_argument('--data-root', type=Path, default=DATA)
    cli.add_argument('--web-root', type=Path, default=WEB)
    args = cli.parse_args()
    print('verified' if args.verify else 'wrote', run(args.data_root, args.web_root, args.verify))
