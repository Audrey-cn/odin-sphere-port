#!/usr/bin/env python3
"""Add ground turns and stops without changing the 18-action base packs."""
import argparse
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bake_heroes import RIGS, mbs_dump, motion, require, write_json

SCHEMA = 'odin-sphere-port/footwork@1'


def build(hero, data_root, web_root):
    name = 'RESD_' + RIGS[hero][0] + '.mbs'
    data = (Path(data_root) / 'cpk/Odin2_RE/Character' / name).read_bytes()
    section = mbs_dump.parse_mbs(data, name)['sect']
    objects = {o['name']: o for o in section['obj'] if o['track_no']}
    base = json.loads((Path(web_root) / 'heroes' / hero / (hero+'.json')).read_bytes())
    require(base['src'] == name and base['fps'] == 60, hero, 'base rig')
    anims, hits = {}, {}
    for action, source in [('TURN', 'TURN'), ('WALK_END', 'WALK_END'),
                           ('RUN_BRAKE', 'MOVE_END_C')]:
        clip, hit = motion(data, section, objects[source])
        require(len(clip['segs']) == len(hit['segs']), hero, action, 'segment count')
        frame = 0
        for seg, collision in zip(clip['segs'], hit['segs']):
            require(seg['f'] == collision['f'] and collision['start'] == frame,
                    hero, action, frame, 'collision timing')
            require(any(b['role'] == 'hurt' for b in collision['boxes']) and
                    not any(b['role'] == 'hit' for b in collision['boxes']),
                    hero, action, frame, 'unexpected collision')
            for layer in seg['layers']:
                slot = layer['tex']
                require(0 <= slot < len(base['textures']) and base['textures'][slot],
                        hero, action, frame, 'missing texture')
            frame += seg['f']
        require(frame == clip['frames'] == hit['frames'], hero, action, 'duration')
        anims[action], hits[action] = clip, hit
    return dict(schema=SCHEMA, src=name, fps=60, anims=anims, actions=hits)


def verify(data_root='data/dump', web_root='data/web'):
    counts = dict(heroes=0, actions=0, segments=0, frames=0)
    for hero in RIGS:
        path = Path(web_root) / 'footwork' / (hero + '.json')
        package = json.loads(path.read_bytes())
        require(package == build(hero, data_root, web_root), hero, 'footwork source mismatch')
        counts['heroes'] += 1
        for clip in package['anims'].values():
            counts['actions'] += 1
            counts['segments'] += len(clip['segs'])
            counts['frames'] += clip['frames']
    return counts


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--verify', action='store_true')
    parser.add_argument('--data-root', default='data/dump')
    parser.add_argument('--web-root', default='data/web')
    args = parser.parse_args()
    if args.verify:
        print(verify(args.data_root, args.web_root))
    else:
        folder = Path(args.web_root) / 'footwork'
        folder.mkdir(exist_ok=True)
        for hero in RIGS:
            package = build(hero, args.data_root, args.web_root)
            write_json(folder / (hero+'.json'), package)
            print(hero, {key: clip['frames'] for key, clip in package['anims'].items()})
