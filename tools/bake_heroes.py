#!/usr/bin/env python3
"""Bake synchronized RE hero timelines, full poses and hitboxes. See docs/42."""
import argparse
from collections import Counter
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ftex_decode
from hitbox_bake import read_s3
import mbs_dump
from scene_extract import apply_trans, bbox_of, layer_rows, quad_area

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / 'data/dump/cpk/Odin2_RE/Character'
OUT = ROOT / 'data/web/heroes'
SCHEMA = 'odin-sphere-port/heroes@1'
RIGS = {
    'gwen': ('Gwendlyn', 'N_ATTACK', 'J_ATTACK'),
    'cornelius': ('Pooka01', 'ATTACK_', 'JUMPATTACK_'),
    'mercedes': ('Mercedes', 'N_ATTACK', 'J_ATTACK'),
    'oswald': ('Oswald', 'N_ATTACK_', 'J_ATTACK_'),
    'velvet': ('Velbet', 'N_ATTACK', 'J_ATTACK'),
}


def actions(hero):
    _, ground, air = RIGS[hero]
    mapping = dict(IDLE='N_IDLE', WALK='WALK', RUN='MOVE_2',
                   RUN_START='MOVE_1_A' if hero == 'cornelius' else 'MOVE_1A',
                   RUN_END='MOVE_END', JUMP='N_JUMP1', RISE='JUMP_2',
                   FALL='JUMP_3', LAND='JUMP_END', GUARD='G_IDLE',
                   HURT='KNOCKBACK', KO='DIE' if hero in ('gwen', 'mercedes') else 'DOWN')
    suffix = ('', '_U', '_D') if hero == 'mercedes' else ('1', '2', '3')
    for key, name in [('ATTACK', ground), ('AIR_ATTACK', air)]:
        for step, src in zip(('', '2', '3'), suffix):
            mapping[key + step] = name + src
    return mapping


def require(test, *args):
    if not test:
        raise ValueError(args)


def schedule(section, track):
    """Follow s8 forward/backward jumps until the first repeated row or stop."""
    first = track['time_start']
    start = track['time_id']
    rows = section['time'][start:start + track['time_no']]
    seen = {}
    order = []
    index, elapsed = first, 0
    while index < len(rows) and index not in seen:
        row = rows[index]
        seen[index] = elapsed
        if row['frames']:
            order.append((elapsed, row))
        elapsed += row['frames']
        if row['flags'] & 4:
            index = first + row['loop_id']
        elif row['flags'] & 0x800:
            index = len(rows)
        else:
            index += 1
    loop = seen.get(index, -1)
    require((elapsed, loop) == (track['time_sum'], track['time_once']),
            'track duration', track['i'], elapsed, loop, track)
    return order


def stream(section, track, length):
    """Replay the authored loop section, or hold/drop the terminal pose."""
    order = schedule(section, track)
    if not order:
        return {}
    body = {frame: row for frame, row in order if frame < length}
    duration, once = track['time_sum'], track['time_once']
    if duration < length:
        if once >= 0:
            require(duration > once, 'empty loop', track)
            for base in range(duration, length, duration - once):
                for frame, row in order:
                    if frame >= once and base + frame - once < length:
                        body[base + frame - once] = row
        elif order[-1][1]['flags'] & 8:
            body[duration] = None
    return body


def transform(section, row):
    tr = section['trans'][row['trans_id']]
    # Local mirror, before s7 translation. Used by Mercedes WALK and several
    # of Gwen's head keys. The full actor facing is applied later by WebGL.
    if row['flags'] & 1:
        sx, sy = tr['scale']
        return dict(tr, scale=[-sx, sy])
    return tr


def pose(section, row, anchor=None, keep_transparent=False):
    key = section['key'][row['key_id']]
    tr = transform(section, row)
    result = []
    # ORSD Mage MOVE_A ends with a deliberate one-frame transparent key.
    if not keep_transparent and tr['fog'].endswith('00'):
        return result
    for _, layer, quad in layer_rows(section, key):
        if layer['flags'] & 2:
            continue
        dst = apply_trans(quad['dst'], tr)
        if anchor:
            dst = apply_trans(dst, anchor)
        uv = [[round(v, 3) for v in p] for p in quad['uv']]
        if quad_area(dst) <= 0.5 or not quad_area(uv):
            continue
        out = dict(tex=layer['tex'], blend=layer['blend'], flags=layer['flags'],
                   uv=uv, dst=dst)
        if quad['color'] != '#ffffffff':
            out['color'] = quad['color']
        if tr['fog'] != '#ffffffff':
            out['tint'] = tr['fog']
        result.append(out)
    return result


def collisions(data, section, row, ti, anchor=None, classic=False):
    key = section['key'][row['key_id']]
    tr = transform(section, row)
    boxes = []
    for j in range(key['hit_set'], key['hit_set'] + key['hit_no']):
        h = section['hit'][j]
        poly = apply_trans(read_s3(data, h['s3_id'])[0], tr)
        if anchor:
            poly = apply_trans(poly, anchor)
        # Treat RE box types as complete values. 23 also occurs during RUN.
        role = {1: 'hit', 2: 'hurt'}.get(h['flags'], 'other')
        if classic and h['flags'] == 32:
            role = 'hurt'
        boxes.append(dict(role=role, flags=h['flags'], b02=h['b02'], b03=h['b03'],
                          hit=j, track=ti, s3=h['s3_id'], poly=poly, aabb=bbox_of(poly)))
        if h['flags'] == 3:
            boxes[-1].update(origin=tr['move'][:2], angle=tr['rotate'][2])
    return boxes


def same_parts(a, b):
    return len(a) == len(b) and all(
        l['uv'] == r['uv'] and l['tex'] == r['tex'] for l, r in zip(a, b))


def sample_parts(previous, current, progress, mode):
    """Evaluate a component at a cut introduced by another track."""
    if mode == 2:
        progress = progress * progress * (3 - 2 * progress)
    result = []
    for before, after in zip(previous, current):
        if before['dst'] == after['dst']:
            result.append(after)
            continue
        dst = [[round(x + (y - x) * progress, 3) for x, y in zip(a, b)]
               for a, b in zip(before['dst'], after['dst'])]
        result.append(dict(after, dst=dst) if quad_area(dst) > 0.5 else after)
    return result


def motion(data, section, obj, overlays=(), limit=None, classic=False, foe=False):
    first = obj['track_id']
    tracks = section['track'][first:first + obj['track_no']]
    anchors = [None] * len(tracks)
    for actor, anchor in overlays:
        base = actor['track_id']
        tracks.extend(section['track'][base:base + actor['track_no']])
        anchors.extend([anchor] * actor['track_no'])
    main = tracks[obj['main']]
    length = limit or main['time_sum']
    events = [stream(section, t, length) for t in tracks]
    cuts = sorted({0, length}.union(*events))
    rows = [None] * len(tracks)
    layers = [[] for _ in tracks]
    tween = [None] * len(tracks)
    boxes = [[] for _ in tracks]
    segs, hit_segs = [], []
    for start, end in zip(cuts, cuts[1:]):
        ink = []
        for ti, changes in enumerate(events):
            if start in changes:
                row = rows[ti] = changes[start]
                new = pose(section, row, anchors[ti], foe) if row else []
                kind = (row['in_key'] or row['in_trans']) if row else 0
                old = layers[ti]
                if (not foe and kind and old != new and same_parts(old, new)
                        and start + row['frames'] > end):
                    tween[ti] = (old, new, start, start + row['frames'], kind)
                else:
                    if new != old:
                        ink.append(kind)
                    layers[ti] = new
                boxes[ti] = collisions(data, section, row, ti, anchors[ti], classic) if row else []
            if tween[ti]:
                old, new, begin, finish, kind = tween[ti]
                # The player interpolates between the resulting subinterval
                # endpoints. A split smoothstep must not restart at each cut.
                ink.append(1)
                if end >= finish:
                    layers[ti] = new
                    tween[ti] = None
                else:
                    layers[ti] = sample_parts(old, new, (end-begin)/(finish-begin), kind)
        visible = [q for stack in layers for q in stack]
        require(visible, obj['name'], 'empty pose', start)
        boxlist = [b for group in boxes for b in group]
        previous = segs[-1]['layers'] if segs else []
        mode = min(ink) if ink and same_parts(previous, visible) else 0
        row = rows[obj['main']]
        rect = bbox_of([p for q in visible for p in q['dst']])
        segs.append(dict(f=end-start, inKey=mode, flags=row['flags'],
                         move=[0, 0, 0], scale=[1, 1], keyRect=rect, layers=visible,
                         times=[t['i'] if t else None for t in rows],
                         counts=[len(stack) for stack in layers]))
        hit_segs.append(dict(i=len(hit_segs), f=end-start, start=start,
                             key=row['key_id'], boxes=boxlist))
    meta = dict(object=obj['name'], frames=length, timeSum=main['time_sum'],
                loopStart=-1 if limit else main['time_once'], track=first, main=obj['main'])
    if overlays:
        meta.update(object='+'.join([obj['name']] + [o['name'] for o, _ in overlays]),
                    trackIds=[t['i'] for t in tracks])
    return dict(meta, segs=segs), dict(meta, segs=hit_segs)


def write_json(path, data):
    with tempfile.NamedTemporaryFile(mode='w', dir=path.parent, delete=False) as f:
        json.dump(data, f, separators=(',', ':'), allow_nan=False)
    os.replace(f.name, path)


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def bake(hero):
    rig = RIGS[hero][0]
    mbs = SOURCE / ('RESD_' + rig + '.mbs')
    ftx = SOURCE / ('SD_' + rig + '.ftx')
    data = mbs.read_bytes()
    section = mbs_dump.parse_mbs(data, mbs.name)['sect']
    objects = {o['name']: o for o in section['obj'] if o['track_no']}
    folder = OUT / hero
    folder.mkdir(parents=True, exist_ok=True)
    anims, hits = {}, {}
    for name, obj in actions(hero).items():
        anims[name], hits[name] = motion(data, section, objects[obj])
    textures = []
    for i, tex in enumerate(ftex_decode.decode_texture(ftx.read_bytes())):
        if tex['img'] is None:
            textures.append(None)
            continue
        name = 'tex%d.png' % i
        with tempfile.NamedTemporaryFile(dir=folder, delete=False) as f:
            ftex_decode.write_png(f.name, tex['w'], tex['h'], tex['img'])
        os.replace(f.name, folder / name)
        textures.append(dict(file=name, w=tex['w'], h=tex['h']))
    peak = max(len(seg['layers']) for a in anims.values() for seg in a['segs'])
    bundle = dict(src=mbs.name, fps=60, textures=textures, anims=anims, maxLayers=peak)
    collision = dict(schema='odin-sphere-port/hitbox@1', source=mbs.name, fps=60,
                     space='transformed RE px, x forward, y down', actions=hits)
    write_json(folder / 'hitbox.json', collision)
    write_json(folder / (hero + '.json'), bundle)
    files = ['hitbox.json', hero + '.json'] + [t['file'] for t in textures if t]
    print(hero, len(anims), 'actions,', peak, 'layers,', sum(len(a['segs']) for a in anims.values()), 'segments', flush=True)
    return dict(id=hero, dir='heroes/'+hero, mbs=mbs.name, ftx=ftx.name,
                mbsSha256=sha(mbs), ftxSha256=sha(ftx), actions=actions(hero),
                files={f: sha(folder / f) for f in files})


def verify(data_root='data/dump', web_root='data/web'):
    """Read-only. Check all hashes and rederive each timeline and collision set."""
    from verify_bake import Validator
    source = Path(data_root) / 'cpk/Odin2_RE/Character'
    out = Path(web_root) / 'heroes'
    manifest = json.loads((out / 'manifest.json').read_bytes())
    require(manifest['schema'] == SCHEMA, 'schema')
    require([m['id'] for m in manifest['characters']] == list(RIGS), 'hero coverage')
    validator = Validator(str(out))
    counts = Counter()
    for info in manifest['characters']:
        hero = info['id']
        rig = RIGS[hero][0]
        folder = out / hero
        mbs = source / ('RESD_' + rig + '.mbs')
        ftx = source / ('SD_' + rig + '.ftx')
        require(info['mbs'] == mbs.name and info['ftx'] == ftx.name and
                info['mbsSha256'] == sha(mbs) and info['ftxSha256'] == sha(ftx),
                hero, 'source')
        expect = actions(hero)
        require(info['actions'] == expect and info['dir'] == 'heroes/' + hero,
                hero, 'mapping')
        path = folder / (hero + '.json')
        bundle = json.loads(path.read_bytes())
        hits = json.loads((folder / 'hitbox.json').read_bytes())
        require(bundle['src'] == hits['source'] == mbs.name and
                hits['schema'] == 'odin-sphere-port/hitbox@1' and
                bundle['fps'] == hits['fps'] == 60 and
                set(bundle['anims']) == set(hits['actions']) == set(expect),
                hero, 'contracts')
        files = {path.name, 'hitbox.json'}
        for i, tex in enumerate(bundle['textures']):
            if tex:
                require(tex['file'] == 'tex%d.png' % i, hero, 'texture', i)
                files.add(tex['file'])
        require({name: sha(folder / name) for name in files} == info['files'],
                hero, 'file hash')
        validator.validate_file(str(path))
        data = mbs.read_bytes()
        section = mbs_dump.parse_mbs(data, mbs.name)['sect']
        objects = {o['name']: o for o in section['obj'] if o['track_no']}
        counts['heroes'] += 1
        peak = 0
        for name, obj_name in expect.items():
            obj = objects[obj_name]
            anim = bundle['anims'][name]
            hit = hits['actions'][name]
            require((anim, hit) == motion(data, section, obj), hero, name, 'source mismatch')
            counts['tracks'] += obj['track_no']
            require(len(anim['segs']) == len(hit['segs']), hero, name, 'segment count')
            frame = 0
            for index, (pose_seg, hit_seg) in enumerate(zip(anim['segs'], hit['segs'])):
                require((hit_seg['i'], hit_seg['start'], hit_seg['f']) ==
                        (index, frame, pose_seg['f']), hero, name, 'hit alignment', index)
                require(len(pose_seg['counts']) == len(pose_seg['times']) == obj['track_no']
                        and sum(pose_seg['counts']) == len(pose_seg['layers']) > 0,
                        hero, name, 'track coverage', index)
                peak = max(peak, len(pose_seg['layers']))
                counts['hitSegments'] += 1
                counts['hitBoxes'] += len(hit_seg['boxes'])
                frame += pose_seg['f']
            require(frame == hit['frames'] == anim['frames'], hero, name, 'duration')
            if 'ATTACK' in name:
                melee = any(b['role'] == 'hit' for s in hit['segs'] for b in s['boxes'])
                require(melee == (hero != 'mercedes'), hero, name, 'melee window')
        require(peak == bundle['maxLayers'], hero, 'capacity')
        if hero == 'gwen':
            # Regression: the first attack starts with a separate 5-layer head.
            first = bundle['anims']['ATTACK']['segs'][0]
            require(first['counts'][3] == 5 and first['times'][3] == 3323,
                    'missing Gwen attack head')
        del objects, section
    errors = [(item.where, item.msg) for item in validator.items if item.level != 'note']
    require(not errors, errors[:8])
    counts.update(actions=validator.anims, layers=validator.layers,
                  textures=validator.textures_with_file, segments=validator.segs)
    return dict(counts)


FOES_SCHEMA = 'odin-sphere-port/foes@1'


def foe_sources(dump, web):
    """Keep legacy pack IDs and sources. Only change the timeline decoder."""
    from bake_characters import RIGS as ordinary
    from bake_bosses import ACTIONS, SPECS
    base = dump / 'cpk/Odin2_ORSD'
    specs = [(r['id'], r['rig'], r['anims']) for r in ordinary if r['role'] == 'enemy']
    specs.extend([
        ('brigand', 'Brigand', dict(IDLE='IDLE_A', WALK='MOVE', ATTACK='PUNCH', HURT='KNOCKBACK')),
        ('elfknight', 'ElfKnight', dict(IDLE='IDLE_A', WALK='MOVE_A', ATTACK='ATTACK_A', HURT='KNOCKBACK_A')),
        ('salamander', 'Salamander', dict(IDLE='IDLE_D', WALK='MOVE', ATTACK='SHOOT_A', HURT='KNOCKBACK')),
    ])
    for ident, rig, names in specs:
        missing = {'grizzly', 'mage', 'redcaps', 'valkyie'}
        names = {k: v for k, v in names.items() if k != 'DIE' or ident not in missing}
        yield ident, 'enemy', names, base / (rig + '.mbs'), base / (rig + '.ftx'), web / ident
    base = dump / 'cpk/Odin2_RE/Character'
    sources = {p.name.casefold(): p for p in base.iterdir()}
    for rig, names in SPECS.items():
        ident = 'boss_' + rig.lower()
        names = {k: v for k, v in zip(ACTIONS, names) if v}
        yield (ident, 'boss', names, sources['resd_%s.mbs' % rig.lower()],
               sources['sd_%s.ftx' % rig.lower()], web / 'bosses' / ident)


def foe_actions(data, section, ident, mapping):
    objects = {o['name']: o for o in section['obj'] if o['track_no']}
    anims, hits = {}, {}
    for name, spec in mapping.items():
        primary, *extra = [objects[k] for k in spec.split('+')]
        overlays = []
        for i, part in enumerate(extra):
            anchor = None
            if part['name'].startswith('HEAD_'):
                require(ident == 'boss_darkover' and name == 'IDLE', 'head locator', ident)
                loc = section['track'][primary['track_id'] + 4 + i]
                (_, point), = schedule(section, loc)
                require(not section['key'][point['key_id']]['layer_no'], 'head locator', i)
                anchor = transform(section, point)
            overlays.append((part, anchor))
        limit = None
        if ident == 'boss_ordyne' and name == 'HURT':
            # The designated main track is a looping glow. Follow the body's
            # authored 42 frames for recovery, as in docs/39, minus the seed.
            first = primary['track_id']
            tracks = section['track'][first:first + primary['track_no']]
            limit = max(t['time_sum'] for t in tracks if t['time_once'] == -1)
        anims[name], hits[name] = motion(data, section, primary, overlays, limit,
                                         classic=not ident.startswith('boss_'), foe=True)
    return anims, hits


def foes(data_root, web_root, *, build):
    from verify_bake import Validator
    web = Path(web_root)
    out = web / 'foes'
    validator = Validator(str(out))
    entries = []
    counts = Counter()
    for ident, role, names, mbs, ftx, old in foe_sources(Path(data_root), web):
        folder = out / ident
        name = ident + '.json'
        old_bundle = json.loads((old / name).read_bytes())
        require(old_bundle['src'] == mbs.name and set(old_bundle['anims']) == set(names),
                ident, 'unexpected legacy source or mapping')
        data = mbs.read_bytes()
        section = mbs_dump.parse_mbs(data, mbs.name)['sect']
        anims, hits = foe_actions(data, section, ident, names)
        peak = max(len(seg['layers']) for a in anims.values() for seg in a['segs'])
        textures = old_bundle['textures']
        texture_files = [t['file'] for t in textures if t]
        require(all(not t or t['file'] == 'tex%d.png' % i for i, t in enumerate(textures)),
                ident, 'atlas names')
        bundle = dict(src=mbs.name, fps=60, textures=textures, anims=anims, maxLayers=peak)
        collision = dict(schema='odin-sphere-port/hitbox@1', source=mbs.name, fps=60,
                         space='transformed px, x forward, y down', actions=hits)
        if build:
            folder.mkdir(parents=True, exist_ok=True)
            for file in texture_files:
                source, dest = old / file, folder / file
                if not dest.exists():
                    os.link(source, dest)
                elif not dest.samefile(source):
                    with tempfile.TemporaryDirectory(dir=folder) as tmp:
                        os.link(source, Path(tmp) / file)
                        os.replace(Path(tmp) / file, dest)
            write_json(folder / name, bundle)
            write_json(folder / 'hitbox.json', collision)
            print(ident, len(anims), 'actions,', peak, 'layers', flush=True)
        else:
            require(json.loads((folder / name).read_bytes()) == bundle, ident, 'pose mismatch')
            require(json.loads((folder / 'hitbox.json').read_bytes()) == collision,
                    ident, 'hitbox mismatch')
        validator.validate_file(str(folder / name))
        for action, anim in anims.items():
            hit = hits[action]
            counts['tracks'] += len(anim['segs'][0]['times'])
            require(len(anim['segs']) == len(hit['segs']), ident, action, 'segments')
            elapsed = 0
            for i, (segment, h) in enumerate(zip(anim['segs'], hit['segs'])):
                require((h['i'], h['start'], h['f']) == (i, elapsed, segment['f']),
                        ident, action, 'hit alignment', i)
                elapsed += h['f']
                counts['hitSegments'] += 1
                counts['hitBoxes'] += len(h['boxes'])
            require(elapsed == hit['frames'] == anim['frames'], ident, action, 'duration')
        files = {f: sha(folder / f) for f in texture_files + [name, 'hitbox.json']}
        require(all(files[f] == sha(old / f) for f in texture_files), ident, 'legacy texture')
        entries.append(dict(id=ident, dir='foes/'+ident, role=role, mbs=mbs.name, ftx=ftx.name,
                            actions=names, maxLayers=peak, idleRect=anims['IDLE']['segs'][0]['keyRect'],
                            files=files, mbsSha256=sha(mbs), ftxSha256=sha(ftx)))
        counts['bosses' if role == 'boss' else 'enemies'] += 1
        del section, old_bundle
    errors = [(item.where, item.msg) for item in validator.items if item.level != 'note']
    require(not errors, errors[:8])
    counts.update(actions=validator.anims, layers=validator.layers, segments=validator.segs,
                  textures=validator.textures_with_file)
    by_class = json.loads((web / 'bosses/manifest.json').read_bytes())['byClass']
    require(set(by_class.values()) == {c['id'] for c in entries if c['role'] == 'boss'},
            'boss coverage')
    manifest = dict(schema=FOES_SCHEMA, characters=entries, byClass=by_class)
    if build:
        write_json(out / 'manifest.json', manifest)
    else:
        require(json.loads((out / 'manifest.json').read_bytes()) == manifest, 'foe manifest')
    return dict(counts)


def verify_foes(data_root='data/dump', web_root='data/web'):
    return foes(data_root, web_root, build=False)


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    group = ap.add_mutually_exclusive_group()
    group.add_argument('--only', choices=RIGS)
    group.add_argument('--foes', action='store_true', help='ordinary enemies and bosses')
    ap.add_argument('--verify', action='store_true', help='verify the complete pack without writing')
    args = ap.parse_args()
    if args.foes:
        print(foes(ROOT / 'data/dump', ROOT / 'data/web', build=not args.verify))
    elif args.verify:
        print('verified', verify(ROOT / 'data/dump', ROOT / 'data/web'))
    elif args.only:
        bake(args.only)
    else:
        results = [bake(hero) for hero in RIGS]
        write_json(OUT / 'manifest.json', dict(schema=SCHEMA, characters=results))


if __name__ == '__main__':
    main()
