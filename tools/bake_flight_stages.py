#!/usr/bin/env python3
"""Extract both local RE shooter stages. See docs/83-飞行关编排.md."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import struct
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import enemy_arrange
import orb_payload as orb
import osb_stage_scene as scene
from bake_finale import IMAGE
from bake_heroes import require, write_json
from bake_powers import half, immediate, speed
from osb_probe import parse_table
from probe_movement import number, registry
from stage_placement_check import payload_nodes
from stage_placement_check import payload_stage

SCHEMA = 'odin-sphere-port/flight-stages@1'
# Shooter ObjName index and confirmed ordinary rig sharing the MBS + FTX.
# Only used for this exact executable. The AI and motion IDs need not match.
RIGS = {
    (91, 0): (250, '66:0'), (92, 0): (252, '77:0'), (92, 1): (253, '77:1'),
    (95, 0): (257, None), (96, 1): (259, '51:0'), (101, 0): (264, '47:0'),
    (102, 0): (266, '48:0'), (102, 1): (267, '48:0'), (104, 0): (269, '61:0'),
    (105, 0): (270, '90:0'), (105, 1): (271, '90:1'),
}


def check_registry(raw):
    import capstone
    import enemy_registry as er
    cs = capstone.Cs(capstone.CS_ARCH_ARM, capstone.CS_MODE_THUMB)
    cs.detail = cs.skipdata = True
    code = raw[0x10e0:0x8000e4]
    names, models, textures = [
        er.lookup_tables(code, cs, er.registrations(code, cs, capstone.arm, **opt))
        for opt in ({'name_id': True}, {}, {'texture': True})]
    for (cls, var), (name_id, alias) in RIGS.items():
        key = (False, cls, var)
        require(names[key] == name_id, key, 'name')
        if alias:
            target = (False, *map(int, alias.split(':')))
            require(all(t[key] and t[key] == t[target] for t in (models, textures)), key, alias)
        print(cls, var, names[key], models[key], textures[key])


def settings(root, raw):
    values = {name: val for group, _, index, name, val, _ in registry(root)
              if group in ('PLAYER', 'MERCEDES') and index in (
                  0x190, 0x344, 0x38f, 0x390, 0x3ea, 0x3eb, 0x3ec, 0x3ed)}
    require(len(values) == 8, values)
    cpk = root/'cpk'
    db = (cpk/'Odin2_RE/DbReg/DbRegDb.drg').read_bytes()
    table = orb.u32(db, 20)
    value = (cpk/'Odin2_PATCH1_RE/DbReg/DbReg.drg').read_bytes()
    for pc, expected in ((0x813b4122, 'SHOOTING_AUTO_MOVE_X'),
                         (0x813f5ad2, 'BATTLESTAGE_ENEMY_START_WAIT')):
        at = immediate(raw, pc)
        row = at + 8
        pos = table + 208*row
        sig = b''.join(db[p+4:p+8] for p in range(pos-2080, pos+2081, 208))
        require(value.count(sig) == 1 and value.index(sig) == 4+4*(at-10), expected, 'DRG span')
        require(db[pos+16:pos+80].split(b'\0')[0].decode() == expected, 'DRG name')
        values[expected] = number(value[4+4*at:8+4*at])
    return values


def control(raw):
    def bound(va):
        ins = half(raw, va)
        require(ins & 0xf800 == 0x2800, hex(va), 'CMP immediate')
        return ins & 255

    def constant(va, lo=0):
        a, b = half(raw, va), half(raw, va+2)
        require(a & 0xfbf0 == 0xf2c0, hex(va), 'MOVT')
        hi = (a&15)<<12 | (a&0x400)<<1 | (b&0x7000)>>4 | (b&255)
        return number(struct.pack('<HH', lo, hi))

    camera = dict(halfWidth=constant(0x813b4254), atWait=bound(0x813b4242),
                  loopAfter=bound(0x813b41d8))
    clear = dict(after=bound(0x813b8aec), left=constant(0x815a6856),
                 right=constant(0x815a6894), max=speed(raw, 0x815a6874),
                 accel=constant(0x815a6878, immediate(raw, 0x815a6870)),
                 decel=-constant(0x815a698a, immediate(raw, 0x815a6986)),
                 chest=[-constant(0x813f06c6), constant(0x813f06d8)])
    require(clear['left'] == constant(0x815a67ac) and clear['right'] == constant(0x815a67a2),
            'ST_CLEAR window')
    return dict(camera=camera, clear=clear)


def units(data, left, floor, names, extra):
    # OEB really is a tree with 8 bytes of data *after* each declared body.
    # The old parser starts 12 bytes before that body and misses the last word.
    _, start = orb.paths_of(data)
    records, err = orb.nodes_of(data[start:])
    require(not err and [n['kind'] for n in records[:3]] == [4, 17, 18], err)
    wave = records[2]['body'] + records[2]['trailer']
    original = enemy_arrange.parse_oeb(data)
    source = original['units']
    require(len(source) == len(records)-3 == orb.u32(wave, 0) and wave[26] == 1, 'wave')
    out = []
    for j, (node, old) in enumerate(zip(records[3:], source)):
        rec = node['body'] + node['trailer']
        require(node['kind'] == 19 and len(rec) == 144, 'OEB node', j)
        cls, var, act, count, x, y = struct.unpack_from('<IIBBff', rec, 27)
        fixed, wait, boss, final, stage_char, loop, use, pause, interval, at, level = struct.unpack_from(
            '<7BHHfi', rec, 45)
        serial, = struct.unpack_from('<H', rec, 118)
        cmd = rec[120:136].split(b'\0')[0].decode('ascii') or None
        p0, p1 = struct.unpack_from('<ii', rec, 136)
        require((cls, var, count, x, y, fixed, interval, at, serial, cmd) ==
                tuple(old[k] for k in ('class_id', 'variant', 'count', 'x', 'y', 'fixed',
                                       'delay_frames', 'extra_x', 'serial', 'name')), 'OEB fields', j)
        require(fixed and not old['npc'] and not old['wave'] and
                ((cls, var) in RIGS or cls in (7, 12)), 'unexpected spawn', j)
        name_id, alias = RIGS.get((cls, var), (None, None))
        out.append(dict(sourceIndex=j, serial=serial, classId=cls, variant=var, mode=rec[26],
                        count=count, appearAct=act, fixed=bool(fixed), waitPlayer=bool(wait),
                        middleBoss=bool(boss), roundClearBoss=bool(final), stageChara=bool(stage_char),
                        loopParam=bool(loop), useInterval=bool(use), wait=pause, delay=interval,
                        x=x-left, y=floor-y, rawX=x, rawY=y, at=at-left, levelOffset=level,
                        objName=names[name_id] if name_id else None, nameId=name_id,
                        rig=extra[alias] if alias else None, name=cmd, param0=p0, param1=p1,
                        raw=rec.hex()))
    return out, wave.hex()


def stage_tree(data, links, left, floor):
    table = parse_table(data, 'flight stage')
    ns = list(payload_nodes(data, table))
    # 'from' and 'to' are the original kind9 ordinal, including skipped quads.
    groups, events, lanes, portals = [], [], [], {}
    counts = {8: 0, 9: 0}
    def walk(i, path):
        node = ns[i]
        kind = node['kind']
        b = node['body'] + node['tail']
        name = b[8:24].split(b'\0')[0].decode('ascii')
        if kind == 6:
            sx, sy, period = struct.unpack_from('<3f', b, 26)
            lanes.append(dict(x=sx, y=sy, period=period, main=bool(b[38]),
                              loop=bool(b[40]), flags=list(b[38:])))
        group = None
        if kind == 7 and name:
            path = path + [name]
            group = {'name':name, 'lane':len(lanes)-1, 'from':counts[9], 'floorFrom':counts[8],
                     'state':orb.u16(b, 26), 'path':path, 'raw':b.hex()}
            groups.append(group)
        if kind in counts:
            counts[kind] += 1
        if kind == 10:
            pts = [[orb.f32(b, j)-left, floor-orb.f32(b, j+4)] for j in range(26, 106, 20)]
            events.append(dict(name=name, path=path, points=pts, raw=b.hex()))
        if kind == 11:
            x0, y0, x1, y1 = struct.unpack_from('<4f', b, 26)
            x, y = max(((x0, y0), (x1, y1)), key=lambda xy: xy[1])
            link = links[name]
            require(link['points'][0] == [x, y], name, 'ORB/OSB coordinates')
            portals[name] = dict(id=name, x=x-left, y=floor-y, rawX=x, rawY=y,
                                 target=link['target'], targetPortal=link['target_portal'],
                                 path=path, raw=b.hex())
        j = i+1
        for _ in range(orb.u32(b, 0)):
            j = walk(j, path)
        if group is not None:
            group.update(to=counts[9], floorTo=counts[8])
        return j
    require(walk(0, []) == len(ns), 'incomplete stage')
    require(set(portals) == set(links) and 'ST_CLEAR0' in portals['PORTAL_CLEAR']['path'],
            'clear door')
    entrance, = [p for k,p in portals.items() if k != 'PORTAL_CLEAR']
    return dict(groups=groups, lanes=lanes, events=events, start=entrance,
                exit=portals['PORTAL_CLEAR'], portals=list(portals.values()))


def build(data_root='data/dump', web_root='data/web', native=False):
    root, web = Path(data_root), Path(web_root)
    raw = (root/'vpk/eboot.bin').read_bytes()
    require(sha256(raw).hexdigest() == IMAGE, 'unsupported RE executable')
    if native:
        check_registry(raw)
    def read(path):
        return json.loads((web/path).read_bytes())
    source = root/'cpk/Odin2_RE'
    routes = read('scenes/route_graph.json')['chars']['mercedes']['scenes']
    names = {x['id']:x['text'] for x in read('text/re/msgsheet/ObjName.json')['entries']}
    rigs = read('extra/manifest.json')['byClass']
    stages = {}
    for path in sorted((source/'Round').rglob('*.orb')):
        if path.parent.name == "Test":
            continue
        tree, status = orb.parse_orb(path)
        require(status == 'ok', path, status)
        for spec in tree['stages']:
            if spec['flags'][7:] != [1, 0, 0, 0]:
                continue
            require(path.parent.name == 'MER', path)
            chapter, stage = path.stem, spec['name']
            def index(s):
                n, = (i for i, r in enumerate(routes) if (r['chapter'], r['stage']) == (chapter, s))
                return n
            n = index(stage)
            paths, _ = orb.paths_of(path.read_bytes())
            osb, oeb = (paths[spec['path_indices'][k]].replace('\\', '/') for k in ('osb','oeb'))
            require(routes[n]['id'] == Path(osb).stem and routes[n]['oeb'] == oeb, n)
            data = (source/osb).read_bytes()
            table = parse_table(data, osb)
            rect, stage_node = payload_stage(data, table)
            left, top, right, bottom = rect
            floor = scene.floor_datum(scene.floors_of(data, table))
            require(tuple(spec['rect'].values()) == rect and left == 0 and floor is not None, n)
            links = {p['name']:dict(p, target=index(p['target_stage']))
                     for p in tree['portals'] if p['stage_name'] == stage}
            geo = stage_tree(data, links, left, floor)
            rows, wave = units((source/oeb).read_bytes(), left, floor, names, rigs)
            boss, = [u['sourceIndex'] for u in rows if u['middleBoss']]
            timeline = sorted(rows, key=lambda u:u['at'])
            scroll = [dict(at=u['at'], speed=u['param0'], frames=u['param1'])
                      for u in timeline if u['name'] == 'SCROLLSPD']
            payload = stage_node['body'] + stage_node['tail']
            stages[str(n)] = dict(id=routes[n]['id'], chapter=chapter, stage=stage,
                osb=osb, oeb=oeb, flags=spec['flags'], rect=list(rect), floorY=floor,
                bounds=dict(x1=0, x2=right-left, h1=floor-bottom, h2=floor-top),
                zoom=orb.f32(payload,43), maxZoom=orb.f32(payload,76),
                units=rows, scroll=scroll, boss=boss, waveRaw=wave, stageRaw=payload.hex(),
                order=[u['sourceIndex'] for u in timeline], lastAt=timeline[-1]['at'], **geo)
    require(set(stages) == {'132','162'}, 'unexpected shooter stage set')
    for n, records, copies, changes, cls in [('132',40,54,4,96), ('162',27,27,2,101)]:
        s = stages[n]
        require(len(s['units']) == records and sum(u['count'] for u in s['units']) == copies
                and len(s['scroll']) == changes and s['units'][s['boss']]['classId'] == cls, n)
    return dict(schema=SCHEMA, params=settings(root,raw), stages=stages, **control(raw))


def summary(doc):
    return dict(stages=len(doc['stages']), records=sum(len(r['units']) for r in doc['stages'].values()),
                scroll=sum(len(r['scroll']) for r in doc['stages'].values()))


def verify(data_root='data/dump', web_root='data/web'):
    doc = json.loads((Path(web_root)/'flight-stages.json').read_bytes())
    require(doc == build(data_root, web_root), 'flight-stages.json source mismatch')
    return summary(doc)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--data-root', default='data/dump')
    parser.add_argument('--web-root', default='data/web')
    parser.add_argument('--registry', action='store_true', help='also read native bindings with Capstone')
    parser.add_argument('--verify', action='store_true')
    args = parser.parse_args()
    if args.verify:
        if args.registry:
            check_registry((Path(args.data_root)/'vpk/eboot.bin').read_bytes())
        print(verify(args.data_root, args.web_root))
    else:
        result = build(args.data_root, args.web_root, args.registry)
        write_json(Path(args.web_root)/'flight-stages.json', result)
        print(summary(result))
