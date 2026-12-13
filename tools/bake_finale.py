#!/usr/bin/env python3
"""Bind Ragnarok OEB spawns to the local RE boss rigs. See docs/57."""
import argparse
import json
from pathlib import Path
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
import bake_heroes as bh
from bake_heroes import require, sha
from verify_bake import Validator

SCHEMA = 'odin-sphere-port/finale@1'
# Confirmed by --registry on the local PCSG00524 dump. Only this exact
# executable can use the cached table when Capstone is unavailable.
IMAGE = '4ee53a0b47ae63c3e92592fb8535df24ed5b271392145b63cfa52e84679d8597'
RIGS = {(38, 1): 'Darkover', (39, 0): 'Galon', (27, 0): 'Onyx',
        (36, 0): 'Cauldron', (40, 0): 'Leavanthan'}
NEW = {
    'Galon': dict(IDLE='STAND', WALK='WALK_2', ATTACK='TONGUE_F',
                  ATTACK2='TONGUE_A', HURT='KNOCKBACK', DIE='DOWN'),
    'Cauldron': dict(IDLE='BODY_MOVE+EFFECT_MOVE+LEG_MOVE+EYE_IDLE',
                     ATTACK='BODY_ALLATTACK_1+EFFECT_ALLATTACK_1+LEG_ALLATTACK_1+EYE_ALLATTACK_1+ALLATTACK_2',
                     HURT='BODY_MOVE+EFFECT_MOVE+LEG_MOVE+EYE_HIT', DIE='BODY_DOWN'),
    'Leavanthan': dict(IDLE='HEAD_N_IDLE', ATTACK='BITE_2',
                       HURT='HEAD_N_KNOCKBACK', DIE='HEAD_N_DIE'),
}


def registry(image):
    import capstone
    from capstone import arm
    import eboot_extract
    import enemy_registry
    data = image.read_bytes()
    load = eboot_extract.parse(data)[3][0]
    require(load['vaddr'] == 0x81000000, 'unexpected PCSG00524 image')
    code = data[load['file']:load['file'] + load['filesz']]
    cs = capstone.Cs(capstone.CS_ARCH_ARM, capstone.CS_MODE_THUMB)
    cs.detail = cs.skipdata = True
    table = enemy_registry.lookup_tables(code, cs, enemy_registry.registrations(code, cs, arm))
    for (cls, variant), rig in RIGS.items():
        actual = table[False, cls, variant]
        require(actual == 'character/RESD_%s.mbs' % rig, cls, variant, actual)
        print('%d:%d' % (cls, variant), actual)


def actions(rig, raw, sect, names):
    if rig != 'Cauldron':
        return bh.foe_actions(raw, sect, 'boss_' + rig.lower(), names)
    # The main chassis loops. Stop on the end of the non-looping eye or
    # column for reaction / attack. LEG, EFFECT and BODY use the same origin.
    objects = {o['name']:o for o in sect['obj'] if o['track_no']}
    anims, hits = {}, {}
    for key, spec in names.items():
        primary, *parts = [objects[name] for name in spec.split('+')]
        limit = None
        if key in ('HURT', 'ATTACK'):
            clock = parts[-1]
            t = sect['track'][clock['track_id'] + clock['main']]
            require(t['time_once'] < 0, clock['name'], 'expected one-shot effect')
            limit = t['time_sum']
        anims[key], hits[key] = bh.motion(raw, sect, primary, [(p, None) for p in parts],
                                         limit=limit, foe=True)
    return anims, hits


def textures(source, folder, publish):
    result = []
    # Verification decodes all FTX pages, even the ones inherited from foes.
    with tempfile.TemporaryDirectory(dir=folder if publish else None) as tmp:
        for i, tex in enumerate(bh.ftex_decode.decode_texture(source.read_bytes())):
            if tex['img'] is None:
                result.append(None)
                continue
            name = 'tex%d.png' % i
            png = Path(tmp) / name
            bh.ftex_decode.write_png(png, tex['w'], tex['h'], tex['img'])
            if publish:
                png.replace(folder/name)
            else:
                require(sha(png) == sha(folder/name), source.name, 'FTX mismatch', name)
            result.append(dict(file=name, w=tex['w'], h=tex['h']))
    return result


def character(dump, web, rig, ident, inherited, verify, validator):
    base = dump / 'cpk/Odin2_RE/Character'
    mbs, ftx = base / ('RESD_%s.mbs' % rig), base / ('SD_%s.ftx' % rig)
    fresh = rig in NEW
    relative = ('finale/' if fresh else 'foes/') + ident
    folder = web / relative
    publish = fresh and not verify
    if publish:
        folder.mkdir(parents=True, exist_ok=True)
    names = NEW[rig] if fresh else inherited[ident]
    raw = mbs.read_bytes()
    sect = bh.mbs_dump.parse_mbs(raw, mbs.name)['sect']
    anims, hits = actions(rig, raw, sect, names)
    peak = 0
    for key, anim in anims.items():
        action = hits[key]
        duration = 0
        require(len(anim['segs']) == len(action['segs']), ident, key, 'segment count')
        for i, (pose, boxes) in enumerate(zip(anim['segs'], action['segs'])):
            require((boxes['i'], boxes['start'], boxes['f']) == (i, duration, pose['f']),
                    ident, key, i, 'clock')
            require(len(pose['times']) == len(pose['counts']) and
                    sum(pose['counts']) == len(pose['layers']) > 0, ident, key, i, 'layers')
            peak = max(peak, len(pose['layers']))
            duration += pose['f']
        require(duration == action['frames'] == anim['frames'], ident, key, 'duration')
        if key == 'IDLE' or key.startswith('ATTACK'):
            role = 'hurt' if key == 'IDLE' else 'hit'
            require(any(b['role'] == role for s in action['segs'] for b in s['boxes']),
                    ident, key, 'missing', role)
    pages = textures(ftx, folder, publish)
    bundle = dict(src=mbs.name, fps=60, textures=pages, anims=anims, maxLayers=peak)
    collision = dict(schema='odin-sphere-port/hitbox@1', source=mbs.name, fps=60,
                     space='transformed px, x forward, y down', actions=hits)
    files = [t['file'] for t in pages if t]
    for name, content in ((ident+'.json', bundle), ('hitbox.json', collision)):
        files.append(name)
        path = folder / name
        if publish:
            bh.write_json(path, content)
        else:
            require(json.loads(path.read_bytes()) == content, ident, name, 'FMBS mismatch')
    validator.validate_file(str(folder / (ident+'.json')))
    print(ident, len(anims), 'actions,', peak, 'layers,',
          sum(len(a['segs']) for a in anims.values()), 'segments', flush=True)
    return dict(id=ident, dir=relative, role='boss', mbs=mbs.name, ftx=ftx.name,
                actions=names, maxLayers=peak, idleRect=anims['IDLE']['segs'][0]['keyRect'],
                files={name:sha(folder/name) for name in files}, mbsSha256=sha(mbs), ftxSha256=sha(ftx))


def run(data_root=ROOT/'data/dump', web_root=ROOT/'data/web', verify=False):
    dump, web = Path(data_root), Path(web_root)
    require(sha(dump/'vpk/eboot.bin') == IMAGE, 'executable changed, check --registry')
    story = json.loads((web/'story-flow.json').read_bytes())
    require(story['schema'] == 'odin-sphere-port/story-flow@1', 'story schema')
    bindings = []
    for i, b in enumerate(story['finale']['battles']):
        unit, = b['units']
        require(b['oeb'] == 'EnemyArrange/Ragnarok_ARRANGE%02d.oeb' % i and
                unit['npc'] is False and unit['event'] is None and unit['count'] == 1,
                'unexpected Ragnarok actor', i)
        bindings.append((unit['classId'], unit['variant']))
    require(bindings == list(RIGS), 'unexpected battle order', bindings)
    foes = json.loads((web/'foes/manifest.json').read_bytes())
    require(foes['schema'] == bh.FOES_SCHEMA, 'foes schema')
    old = {r['id']:r for r in foes['characters']}
    inherited = {key:names for key, role, names, *_ in bh.foe_sources(dump, web) if role == 'boss'}
    by_class, characters = {}, []
    validator = Validator(str(web))
    for pair, rig in RIGS.items():
        ident = 'boss_' + rig.lower()
        by_class['%d:%d' % pair] = ident
        entry = character(dump, web, rig, ident, inherited, verify, validator)
        if rig not in NEW:
            require(old[ident] == entry, 'mismatched foe manifest', ident)
        characters.append(entry)
    errors = [(i.where,i.msg) for i in validator.items if i.level != 'note']
    require(not errors, errors[:8])
    manifest = dict(schema=SCHEMA, byClass=by_class, characters=characters)
    path = web / 'finale/manifest.json'
    if verify:
        require(json.loads(path.read_bytes()) == manifest, 'finale manifest mismatch')
    else:
        bh.write_json(path, manifest)
    print('verified' if verify else 'wrote', len(characters), 'bosses,', validator.anims,
          'actions,', validator.segs, 'segments,', validator.layers, 'layers,',
          validator.textures_with_file, 'textures')
    return manifest


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--registry', action='store_true', help='recheck executable table via Capstone')
    parser.add_argument('--verify', action='store_true')
    parser.add_argument('--data-root', type=Path, default=ROOT/'data/dump')
    parser.add_argument('--web-root', type=Path, default=ROOT/'data/web')
    args = parser.parse_args()
    if args.registry:
        registry(args.data_root/'vpk/eboot.bin')
    if args.verify or not args.registry:
        run(args.data_root, args.web_root, args.verify)
