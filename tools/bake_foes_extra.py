#!/usr/bin/env python3
"""Bake additional regular OEB actors from the RE registry and FMBS timelines."""
import argparse
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
import bake_heroes as bh
from bake_heroes import require, sha
from bake_finale import IMAGE, textures
from verify_bake import Validator

SCHEMA = bh.FOES_SCHEMA
# Constructor bindings for this image only. Each row lists the Web ID
# suffix, RE MBS stem, FTX stem (empty = same), and OEB class:variant to
# ObjName index. Constructor [sp+0x24] also distinguishes Bee/Beehive and
# the dog/fish/bird Ghouls that share both source files.
SOURCES = [
    ('alrune', 'Alrune', '', {'42:0': 148}),
    ('kingooze', 'Kingooze', '', {'46:0': 152}),
    ('battleship', 'Battleship', '', {'47:0': 155}),
    ('gyrodwarf', 'GyroDwarf', '', {'48:0': 158}),
    ('berserker', 'Berserker', '', {'49:0': 159}),
    ('bugbear', 'Bugbear', '', {'50:0': 160}),
    ('vulcan', 'Vulcan', '', {'51:0': 161}),
    ('phenixrider', 'PhenixRider', '', {'52:0': 162}),
    ('frostben', 'FrostBen', '', {'53:0': 163}),
    ('boltergeist', 'Boltergeist', '', {'54:0': 166}),
    ('myconid_s', 'Myconid', '', {'56:0': 175}),
    ('myconid_m', 'Myconid', '', {'56:1': 176}),
    ('myconid_l', 'Myconid', '', {'56:2': 177}),
    ('manticora', 'Manticora', '', {'57:0': 178}),
    ('wraith', 'Wraith', '', {'58:0': 179}),
    ('unicornknight', 'UnicornKnight', '', {'59:0': 182}),
    ('wizerdeye', 'Wizerdeye', '', {'60:0': 184}),
    ('beholder', 'Beholder', '', {'60:1': 185}),
    ('warrior', 'Warrior', '', {'61:0': 186}),
    ('ooze', 'Ooze', '', {'62:0': 187}),
    ('elfcaster', 'ElfCaster', '', {'63:0': 190}),
    ('elfcaster2', 'ElfCaster', 'ElfCaster2', {'63:1': 191}),
    ('elfcaster3', 'ElfCaster', 'ElfCaster3', {'63:2': 192}),
    ('elfhunter', 'ElfHunter', '', {'64:0': 194}),
    ('elfknight', 'ElfKnight', '', {'65:0': 196}),
    ('paladin', 'ElfKnight', 'Paladin', {'65:1': 197}),
    ('elemental_b', 'Elemental', '', {'66:0': 202, '66:1': 203, '66:4': 206}),
    ('elemental_f', 'Elemental', '', {'66:2': 204, '66:3': 205, '66:5': 207}),
    ('gargoyle', 'Gargoyle', '', {'67:0': 208}),
    ('geist', 'Geist', '', {'68:0': 209}),
    ('geistlady', 'Geist', '', {'69:0': 210}),
    ('creeps', 'Creeps', 'Creeps00', {'70:0': 211}),
    ('ghoul_dog', 'Ghouls', 'REGhouls', {'71:0': 213}),
    ('ghoul_fish', 'Ghouls', 'REGhouls', {'72:0': 215}),
    ('ghoul_bird', 'Ghouls', 'REGhouls', {'73:0': 217}),
    ('grizzly', 'Grizzly', '', {'74:0': 219}),
    ('grizzly2', 'Grizzly', 'Grizzly2', {'74:1': 220}),
    ('griffon', 'Griffon', '', {'75:0': 221}),
    ('goblin', 'Goblin', '', {'76:0': 222}),
    ('redcaps', 'Goblin', 'RedCaps', {'76:1': 223}),
    ('salamander', 'Salamander', '', {'77:0': 224}),
    ('salamander2', 'Salamander', 'Salamander2', {'77:1': 225}),
    ('steelarmor02', 'Steelarmor', 'Steelarmor02', {'78:0': 226}),
    ('steelarmor01', 'Steelarmor', 'Steelarmor01', {'78:1': 227}),
    ('steelarmor00', 'Steelarmor', 'Steelarmor00', {'78:2': 228}),
    ('mage', 'Mage', '', {'79:0': 229}),
    ('sorsal', 'Sorsal', '', {'79:1': 230}),
    ('troll', 'Troll', '', {'80:0': 231}),
    ('trolls', 'Trolls', '', {'81:0': 232}),
    ('dwarf', 'Dwarf', '', {'82:0': 233, '82:1': 234}),
    ('beehive', 'Beehive', '', {'83:0': 236}),
    ('bee', 'Beehive', '', {'84:0': 237}),
    ('frogg', 'Frogg', '', {'85:0': 238}),
    ('toad', 'Toad', '', {'85:2': 240}),
    ('penitente', 'Penitente', '', {'86:0': 241, '86:1': 242}),
    ('haunt', 'Haunt', '', {'88:0': 244}),
    ('volcane', 'Volcane', '', {'89:0': 245}),
    ('valkyie_light', 'Valkyie', 'ValkyieCheapedition', {'90:0': 246}),
    ('valkyie', 'Valkyie', '', {'90:1': 247}),
]

# Movement choices are Web adaptations. The fields are IDLE, WALK, ATTACK,
# HURT and DIE. A dash means the slot is absent. Contact attacks can use
# the source's moving body. Never add melee polygons to a ranged pose.
ACTIONS = {
    'alrune': 'IDLE MOVE_2 ATTACK_A_A_2 KNOCKBACK DIE_A',
    'kingooze': 'IDLE MOVE_2 ATTACK_A2 KNOCKBACK DIE',
    'battleship': 'IDLE+BALLOON1_IDLE+BALLOON2_IDLE - - - DIE_A',
    'gyrodwarf': 'DINGHY_A_IDLE DINGHY_A_MOVE_A_2 DINGHY_A_ATTACK_A2 DINGHY_A_KNOCKBACK DINGHY_BLOWDOWN_3',
    'berserker': 'IDLE MOVE_A_2 ATTACK_A_2 KNOCKBACK DIE',
    'bugbear': 'IDLE MOVE_2 ATTACK_A2 KNOCKBACK DIE',
    'vulcan': 'IDLE MOVE_2 ATTACK_C2 KNOCKBACK DIE_1',
    'phenixrider': 'IDLE_1A MOVE_2A ATTACK_2A G_KNOCKBACK DIE',
    'frostben': 'IDLE MOVE_2 ATTACK_B_2 G_KNOCKBACK DOWN',
    'boltergeist': 'IDLE_A - ATTACK_B_2 KNOCKBACK DIE',
    'myconid_s': 'S_IDLE S_MOVE_2 S_ATTACK_A_2 S_KNOCKBACK S_DOWN',
    'myconid_m': 'M_IDLE M_MOVE_2 M_ATTACK_B_2 M_KNOCKBACK M_DOWN',
    'myconid_l': 'L_IDLE L_MOVE_2 L_ATTACK_A_1_2 L_KNOCKBACK L_DOWN',
    'manticora': 'IDLE_A MOVE_2 ATTACK_A_2 KNOCKBACK DIE_1',
    'wraith': 'STAND_A - ATTACK_A_2 KNOCKBACK DIE_END',
    'unicornknight': 'IDLE MOVE_2 ATTACK_A_1_2 KNOCKBACK DIE',
    'wizerdeye': 'IDLE_A - ATTACK_D_2 KNOCKBACK DIE',
    'beholder': 'IDLE_A - ATTACK_D_2 KNOCKBACK DIE',
    'warrior': 'IDLE_A MOVE_2 ATTACK_A_1_2 KNOCKBACK DIE_1',
    'ooze': 'IDLE MOVE_2 SPECIAL_2 KNOCKBACK DIE',
    'elfcaster': 'IDLE MOVE ATTACK_A2 KNOCKBACK DIE',
    'elfcaster2': 'IDLE MOVE ATTACK_A2 KNOCKBACK DIE',
    'elfcaster3': 'IDLE MOVE ATTACK_A2 KNOCKBACK DIE',
    'elfhunter': 'IDLE MOVE KICK_A2 KNOCKBACK DIE',
    'elfknight': 'IDLE_A MOVE_A_2 ATTACK_A2 KNOCKBACK_A DIE_A',
    'paladin': 'IDLE_A MOVE_A_2 ATTACK_A2 KNOCKBACK_A DIE_A',
    'elemental_b': 'B_IDLE B_MOVE_2 B_MOVE_2 - B_DIE',
    'elemental_f': 'F_IDLE F_MOVE_2 F_MOVE_2 - F_DIE',
    'gargoyle': 'MOVE_A_2 MOVE_2 ATTACK_A_2_1 KNOCKBACK DIE_1',
    'geist': 'IDLE WALK_2 ATTACK_A_2 KNOCKBACK DIE',
    'geistlady': 'GB_IDLE GB_WALK_2 GB_ATTACK_2 GB_KNOCKBACK GB_DIE',
    'creeps': 'A_IDLE - ATTACK_2_A A_KNOCKBACK DIE',
    'ghoul_dog': 'DOG_IDLE DOG_WALK_2 DOG_RUN_2 DOG_IMPACT DOG_DIE',
    'ghoul_fish': 'FISH_IDLE FISH_MOVE_2 FISH_ATTACK_A_2 FISH_IMPACT FISH_DIE',
    'ghoul_bird': 'BIRD_IDLE BIRD_MOVE_2 BIRD_ATTACK_A_2 BIRD_IMPACT BIRD_DIE',
    'grizzly': 'IDLE MOVE_2 ATTACK_1_2 KNOCKBACK_1 A_DOWN',
    'grizzly2': 'IDLE MOVE_2 ATTACK_1_2 KNOCKBACK_1 A_DOWN',
    'griffon': 'IDLE_A_1 MOVE_A_2 ATTACK_A2 KNOCKBACK_A DIE',
    'goblin': 'IDLE_A_1 MOVE_2 ATTACK_A_1_2 KNOCKBACK DIE',
    'redcaps': 'IDLE_A_1 MOVE_2 ATTACK_A_1_2 KNOCKBACK DIE',
    'salamander': 'IDLE_A MOVE_2 ATTACK_2 KNOCKBACK DIE',
    'salamander2': 'IDLE_A MOVE_2 ATTACK_2 KNOCKBACK DIE',
    'steelarmor02': 'IDLE MOVE_2 ATTACK_A2 KNOCKBACK DIE',
    'steelarmor01': 'IDLE MOVE_2 ATTACK_A2 KNOCKBACK DIE',
    'steelarmor00': 'IDLE MOVE_2 ATTACK_A2 KNOCKBACK DIE',
    'mage': 'IDLE F_MOVE_2 G_COUNTER KNOCKBACK DIE',
    'sorsal': 'IDLE F_MOVE_2 G_COUNTER KNOCKBACK DIE',
    'troll': 'IDLE_A MOVE ATTACK_A_2 KNOCKBACK DIE_1',
    'trolls': 'IDLE_1 MOVE_2 J_ATTACK_2 KNOCKBACK DIE',
    'dwarf': 'IDLE_A MOVE_2 ATTACK_A_2 KNOCKBACK DIE',
    'beehive': 'N1_IDLE_A - - N1_KNOCKBACK N1_DIE',
    'bee': 'B_IDLE_A - B_ATTACK_A_2 B_KNOCKBACK B_DIE',
    'frogg': 'N_IDLE MOVE_2 ATTACK_A2 KNOCKBACK DOWN',
    'toad': 'N_IDLE MOVE_2 ATTACK_A2 KNOCKBACK DOWN',
    'penitente': 'IDLE MOVE_2 - KNOCKBACK DIE',
    'haunt': 'IDLE MOVE_2 ATTACK_A_2 KNOCKBACK DIE',
    'volcane': 'IDLE JUMP_2 ROLL_2 KNOCKBACK DOWN',
    'valkyie_light': 'STAND_A MOVE_A_2 ATTACK_A_2 KNOCKBACK_A DOWN_A',
    'valkyie': 'STAND_A MOVE_A_2 ATTACK_A_2 KNOCKBACK_A DOWN_A',
}


def registry(image):
    """Recheck both SD constructor arguments. MBS and FTX may differ by variant."""
    import capstone
    from capstone import arm
    import eboot_extract
    import enemy_registry
    raw = image.read_bytes()
    load = eboot_extract.parse(raw)[3][0]
    require(load['vaddr'] == 0x81000000, 'expected PCSG00524 image')
    code = raw[load['file']:load['file'] + load['filesz']]
    cs = capstone.Cs(capstone.CS_ARCH_ARM, capstone.CS_MODE_THUMB)
    cs.detail = cs.skipdata = True
    mbs, ftx, names = (enemy_registry.lookup_tables(
        code, cs, enemy_registry.registrations(code, cs, arm, **options))
        for options in ({}, {'texture': True}, {'name_id': True}))
    for ident, rig, skin, bindings in SOURCES:
        for pair, name in bindings.items():
            key = (False, *map(int, pair.split(':')))
            require(mbs[key] == 'character/RESD_' + rig + '.mbs' and
                    ftx[key] == 'character/SD_' + (skin or rig) + '.ftx' and names[key] == name,
                    pair, ident, mbs[key], ftx[key], names[key])
            print(pair, mbs[key], ftx[key], 'ObjName', names[key])


def ship_idle(raw, section, objects, names):
    # Keep the root hitboxes once. Its two empty attachment tracks have
    # the same local hurt boxes as the two animated balloon objects.
    (hull, hit), *parts = [bh.motion(raw, section, objects[n], foe=True) for n in names]
    require(hull['frames'] == 640 and len(parts) == 2, 'ship clock')
    poses, boxes = [], []
    for i, (pose, collision) in enumerate(zip(hull['segs'], hit['segs'])):
        require(pose['f'] == 80 and pose['counts'][8:10] == [0, 0], 'ship anchors')
        prev = hull['segs'][i-1]
        require(bh.same_parts(prev['layers'], pose['layers']), 'ship interpolation')
        for step in (0, 1):
            # All 80-frame root spans contain two 40-frame balloon keys.
            # The midpoint of the source smoothstep is exactly 0.5.
            t = 1 if step or not i else .5
            layers = bh.sample_parts(prev['layers'], pose['layers'], t, 2)
            counts = pose['counts'][:]
            markers = []
            for k, (balloon, body) in enumerate(parts):
                slot = 8 + k
                j = len(poses) % len(balloon['segs'])
                child = balloon['segs'][j]
                require(child['f'] == 40 and balloon['frames'] == 160 and
                        balloon['loopStart'] == 0, 'balloon clock')
                local, = body['segs'][j]['boxes']
                require(local['role'] == 'hurt' and local['aabb'] == [-90,-320,90,-120],
                        'balloon body')
                def anchor(s):
                    x,y,x1,y1 = next(b['aabb'] for b in s['boxes']
                                     if b['track'] == slot and b['role'] == 'hurt')
                    require(abs(x1-x-180)<.01 and abs(y1-y-200)<.01, 'attachment box')
                    return x + 90, y + 320
                dx, dy = [a+(b-a)*t for a,b in zip(anchor(hit['segs'][i-1]), anchor(collision))]
                placed = [dict(q, dst=[[round(x+dx,3), round(y+dy,3)] for x,y in q['dst']])
                          for q in child['layers']]
                at = sum(counts[:slot])
                layers[at:at] = placed
                counts[slot] = len(placed)
                markers.append(child['times'])
            start = len(poses)*40
            boxes.append(dict(collision, i=len(poses), start=start, f=40))
            poses.append(dict(pose, f=40, layers=layers, counts=counts, balloonTimes=markers,
                              keyRect=bh.bbox_of([p for q in layers for p in q['dst']]),
                              inKey=2 if start else 0))
    return (dict(hull, object='+'.join(names), segs=poses),
            dict(hit, object='+'.join(names), segs=boxes))


def character(task):
    folder, ident, names, mbs, ftx, verify, check_pixels = task
    validator = Validator(str(folder))
    raw = mbs.read_bytes()
    section = bh.mbs_dump.parse_mbs(raw, mbs.name)['sect']
    objects = {o['name']: o for o in section['obj'] if o['track_no']}
    anims, hits = {}, {}
    peak = 0
    used = set()
    for key, source in names.items():
        obj = objects[source.split('+')[0]]
        limit = None
        if source == 'B_DIE' and ident == 'extra_elemental_b':
            # The main track ends in a one-frame empty key at frame 93.
            main = section['track'][obj['track_id'] + obj['main']]
            limit, last = bh.schedule(section, main)[-1]
            require(last['frames'] == 1 and not bh.pose(section, last, keep_transparent=True),
                    ident, 'unexpected terminal pose')
        if ident == 'extra_battleship' and key == 'IDLE':
            clip, action = ship_idle(raw, section, objects, source.split('+'))
        else:
            clip, action = bh.motion(raw, section, obj, limit=limit, foe=True)
        anims[key], hits[key] = clip, action
        elapsed = 0
        require(len(clip['segs']) == len(action['segs']), ident, key, 'segment count')
        for i, (pose, boxes) in enumerate(zip(clip['segs'], action['segs'])):
            require((boxes['i'], boxes['start'], boxes['f']) == (i, elapsed, pose['f']),
                    ident, key, i, 'clock')
            require(len(pose['times']) == len(pose['counts']) == obj['track_no'] and
                    sum(pose['counts']) == len(pose['layers']) > 0, ident, key, i, 'layers')
            peak = max(peak, len(pose['layers']))
            elapsed += pose['f']
            used.update(q['tex'] for q in pose['layers'])
        require(elapsed == action['frames'] == clip['frames'], ident, key, 'duration')
        if key == 'IDLE':
            require(any(b['role'] == 'hurt' for s in action['segs'] for b in s['boxes']),
                    ident, key, 'missing body')
    if not verify:
        folder.mkdir(parents=True, exist_ok=True)
    if verify and not check_pixels:
        pages = json.loads((folder / (ident+'.json')).read_bytes())['textures']
        require(all(not page or page['file'] == 'tex%d.png' % i
                    for i, page in enumerate(pages)), ident, 'texture names')
    else:
        pages = textures(ftx, folder, not verify)
    require(all(0 <= i < len(pages) and pages[i] for i in used), ident, used, 'texture slots')
    bundle = dict(src=mbs.name, fps=60, textures=pages, anims=anims, maxLayers=peak)
    collision = dict(schema='odin-sphere-port/hitbox@1', source=mbs.name, fps=60,
                     space='transformed px, x forward, y down', actions=hits)
    files = [t['file'] for t in pages if t]
    for name, content in ((ident+'.json', bundle), ('hitbox.json', collision)):
        files.append(name)
        path = folder / name
        if verify:
            require(json.loads(path.read_bytes()) == content, ident, name, 'source mismatch')
        else:
            bh.write_json(path, content)
    validator.validate_file(str(folder / (ident+'.json')))
    errors = [(i.where,i.msg) for i in validator.items if i.level != 'note']
    require(not errors, errors[:8])
    print(ident, len(anims), 'actions,', peak, 'layers,',
          sum(len(a['segs']) for a in anims.values()), 'segments', flush=True)
    result = dict(id=ident, dir='extra/'+ident, role='enemy', mbs=mbs.name, ftx=ftx.name,
                actions=names, maxLayers=peak, idleRect=anims['IDLE']['segs'][0]['keyRect'],
                files={name:sha(folder/name) for name in files}, mbsSha256=sha(mbs), ftxSha256=sha(ftx))
    return result, dict(actions=validator.anims, segments=validator.segs, layers=validator.layers,
                        textures=validator.textures_with_file)


def run(data_root=ROOT/'data/dump', web_root=ROOT/'data/web', verify=False, jobs=4, full=False):
    dump, web = Path(data_root), Path(web_root)
    require(sha(dump/'vpk/eboot.bin') == IMAGE, 'executable changed, check --registry')
    source = dump / 'cpk/Odin2_RE/Character'
    files = {p.name.casefold():p for p in source.iterdir()}
    graph = json.loads((web/'scenes/route_graph.json').read_bytes())
    records = Counter('%d:%d' % (u['classId'], u['variant'])
                      for h in graph['chars'].values() for s in h['scenes'] for u in s['units']
                      if u['npc'] is False and u['event'] is None)
    sheet = json.loads((web/'text/re/msgsheet/ObjName.json').read_bytes())
    labels = {e['id']:e['text'] for e in sheet['entries']}
    by_class, label_ids, characters, tasks = {}, {}, [], []
    require(len(SOURCES) == len({s[0] for s in SOURCES}) == len(ACTIONS), 'duplicate IDs')
    for suffix, rig, skin, bindings in SOURCES:
        ident = 'extra_' + suffix
        for pair, name_id in bindings.items():
            require(records[pair] and pair not in by_class, ident, pair, 'unexpected OEB key')
            require(labels.get(name_id), ident, pair, 'missing name')
            by_class[pair] = ident
            label_ids[pair] = name_id
        mbs = files[('RESD_' + rig + '.mbs').casefold()]
        ftx = files[('SD_' + (skin or rig) + '.ftx').casefold()]
        slots = ACTIONS[suffix].split()
        require(len(slots) == 5, ident, 'slots')
        names = {k:v for k,v in zip(('IDLE','WALK','ATTACK','HURT','DIE'), slots) if v != '-'}
        tasks.append((web/'extra'/ident, ident, names, mbs, ftx, verify, full))
    totals = Counter()
    if jobs > 1:
        with ProcessPoolExecutor(max_workers=jobs) as pool:
            results = list(pool.map(character, tasks))
    else:
        results = list(map(character, tasks))
    for (_, _, _, bindings), (entry, counts) in zip(SOURCES, results):
        entry['name'] = labels[next(iter(bindings.values()))]
        characters.append(entry)
        totals.update(counts)
    manifest = dict(schema=SCHEMA, byClass=by_class, characters=characters,
                    nameIdByClass=label_ids, nameByClass={key:labels[i] for key,i in label_ids.items()})
    path = web / 'extra/manifest.json'
    if verify:
        require(json.loads(path.read_bytes()) == manifest, 'manifest mismatch')
    else:
        bh.write_json(path, manifest)
    counts = dict(characters=len(characters), keys=len(by_class),
                  records=sum(records[k] for k in by_class), **totals)
    print('verified' if verify else 'wrote', counts)
    return counts


def verify(data_root='data/dump', web_root='data/web'):
    return run(data_root, web_root, verify=True, jobs=1)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--registry', action='store_true', help='verify SD FMBS and FTX via Capstone')
    parser.add_argument('--verify', action='store_true')
    parser.add_argument('--full', action='store_true', help='also re-decode all texture pages during verification')
    parser.add_argument('--jobs', type=int, default=4)
    parser.add_argument('--data-root', type=Path, default=ROOT/'data/dump')
    parser.add_argument('--web-root', type=Path, default=ROOT/'data/web')
    args = parser.parse_args()
    if args.registry:
        registry(args.data_root/'vpk/eboot.bin')
    if args.verify or not args.registry:
        run(args.data_root, args.web_root, args.verify, args.jobs, args.full)
