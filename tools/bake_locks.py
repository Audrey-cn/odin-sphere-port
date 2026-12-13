#!/usr/bin/env python3
"""Join chapter ORB keys to OSB actors, OEB drops and stock, then replay routes. See docs/99."""
import argparse
from collections import Counter, defaultdict, deque
import json
from pathlib import Path
import struct
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bake_heroes import bbox_of, collisions, motion, pose, require
from bake_loot import publish, put, texture_set
from bake_village import ROOT, fields, read
from build_routes import CHARS, source
import enemy_arrange as ea
from mbs_dump import parse_mbs
import orb_payload as op
from stage_placement_check import osb_probe, payload_nodes

SCHEMA = 'odin-sphere-port/locks@1'


def nest_effect(db, action, hit):
    """Sample the two rotating fades alongside the independent debris track."""
    require(not any(s['boxes'] for s in hit['segs']), 'nest death collisions')
    segs, boxes = [], []
    # Rows 20 and 24 are the transparent endpoints. Row 24 lives outside
    # its track's time_sum and must not extend the visible interval.
    for segment, hb in zip(action['segs'], hit['segs']):
        t = hb['start']
        if segment['times'] == [None, 20, None]:
            segs.append(segment)
            boxes.append(dict(hb, i=len(boxes)))
            continue
        for frame in range(t, t+segment['f']):
            layers = segment['layers'][:segment['counts'][0]]
            for start, index in zip((17, 21), segment['times'][1:]):
                if index is None:
                    continue
                row, nxt = db['time'][index:index+2]
                require(row['in_trans'] == 2 and row['key_id'] == nxt['key_id'], 'nest key', index)
                a, b = (db['trans'][r['trans_id']] for r in (row, nxt))
                u = (frame-sum(r['frames'] for r in db['time'][start:index]))/row['frames']
                require(0 <= u < 1, 'nest timing', frame, row)
                u = u*u*(3-2*u)
                transform = {k: [x+(y-x)*u for x, y in zip(a[k], b[k])]
                             for k in ('move', 'scale', 'rotate')}
                left, right = (int(tr['fog'][-2:], 16) for tr in (a, b))
                transform['fog'] = '#ffffff%02x' % round(left+(right-left)*u)
                layers.extend(pose(dict(db, trans=[transform]), dict(row, trans_id=0),
                                   keep_transparent=True))
            bounds = bbox_of([p for layer in layers for p in layer['dst']])
            segs.append(dict(segment, f=1, inKey=0, layers=layers, keyRect=bounds))
            boxes.append(dict(hb, i=len(boxes), start=frame, f=1))
    return dict(action, segs=segs), dict(hit, segs=boxes)


def special_actors(image, cpk, web, verify):
    """Check the effective vtables and bake the non-enemy actors which carry keys."""
    for table, slot, fn in ((0x81797548, 0x440, 0x8129f4da),
                            (0x81797548, 0x184, 0x8129f52a),
                            (0x81797548, 0x288, 0x812de730),
                            (0x81798310, 0x440, 0x8129fccc),
                            (0x81798310, 0x184, 0x8129fcbe),
                            (0x817a0888, 0x184, 0x81551248),
                            (0x817a0888, 0x43c, 0x812ae93e),
                            (0x817a0888, 0x288, 0x812aec24)):
        require(read(image, table+slot, 'I') == (fn|1,), 'key carrier', hex(table), hex(slot))
    require(read(image, 0x81656978+12*25, 'fii') == (1., 0, 1), 'nest motions')
    for va, expected in ((0x812dcef0, 'd1f88411'), (0x812dd084, 'c5f0c3fe'),
                         (0x812dd0b6, '70eec88a'), (0x813a2cc0, 'b4ee6b8a'),
                         (0x8129fcc4, '012900d1'), (0x8129f52e, '202803dd'),
                         (0x8129f532, '222801dc'), (0x81551248, '00207047'),
                         (0x812dfc54, 'd2f83c24'), (0x812d71da, 'd2f84034'),
                         (0x812aecac, '562841d3'), (0x812aecd2, '1bf0d0ff')):
        require(read(image, va, '4s')[0].hex() == expected, 'key drop', hex(va))
    delay = read(image, 0x812aecac, 'B')[0]
    names = {q['id']: q['text'] for q in fields(cpk, 'ObjName')}
    specs, characters = {}, []
    for kind, number, bank, key, actions in (
            ((12, 25), 51, 'DoveNest00', 'dovenest', {0: 'IDLE', 1: 'DIE'}),
            ((7, 4), 18, 'Penitente', 'penitente',
             {0: 'IDLE', 8: 'KNOCKBACK_DIE', 9: 'DIE', 10: 'CANDLESTICK'}),
            ((8, 1), 20, 'OnMemory', None, {})):
        stem = 'Character/' if key else 'OnMemory/'
        path = source(stem+'RESD_'+bank+'.mbs', cpk)
        data = path.read_bytes()
        db = parse_mbs(data, path.name)['sect']
        obj = db['obj'][0]
        idle = obj['name']
        row = db['time'][db['track'][obj['track_id']]['time_id']]
        # The spawn projector tests +0x184. 8:1 returns true, 7:4 and
        # 12:25 return false (class 12 only admits variants 33 and 34).
        spec = specs[kind] = dict(rig=key, dir=None, mbs=path.name, objectNameId=number,
                                  objectName=names[number], trigger='hit', idle=idle,
                                  open='DIE' if key else None, releaseFrame=0,
                                  snapToFloor=kind != (8, 1))
        if not key:
            box, = [b for b in collisions(data, db, row, 0) if b['role'] == 'hurt']
            require(idle == 'DUMMY' and not pose(db, row) and box['flags'] == 2,
                    'invisible item', obj)
            spec['hurt'] = box['aabb']
            continue
        if key == 'dovenest':
            # The last subtrack drops at its declared 48 frames. A fourth,
            # transparent key follows the drop and lies outside that track.
            track = db['track'][3]
            rows = db['time'][track['time_id']:][:track['time_no']]
            require(len(rows) == 4 and rows[2]['flags'] & 8 and not pose(db, rows[3])
                    and sum(r['frames'] for r in rows[:3]) == track['time_sum'] == 48,
                    'nest subtrack')
            track['time_no'] = 3
        require(all(db['obj'][i]['name'] == title for i, title in actions.items()), bank)
        moves = {title: motion(data, db, db['obj'][i], foe=True) for i, title in actions.items()}
        if key == 'dovenest':
            moves['DIE'] = nest_effect(db, *moves['DIE'])
        poses = moves['IDLE'][1]['segs']
        box, = [b for b in poses[0]['boxes'] if b['role'] == 'hurt']
        require(all([b['aabb'] for b in s['boxes'] if b['role'] == 'hurt'] == [box['aabb']]
                    for s in poses), 'idle hurt region', bank)
        spec['hurt'] = box['aabb']
        ftx = source(stem+'SD_'+bank+'.ftx', cpk)
        meta = publish(web/'village/keys', key, path, ftx, moves, texture_set(ftx), verify)
        spec['dir'] = meta['dir'] = 'village/keys/'+key
        if key == 'penitente':
            spec['releaseFrame'] = min(delay, moves['DIE'][0]['frames'])
        meta['releaseFrames']['DIE'] = spec['releaseFrame']
        characters.append(meta)
    return specs, characters


def special_positions(image, cpk, web, graph, out, verify):
    specs, out['characters'] = special_actors(image, cpk, web, verify)
    terrain = json.loads((web/'scenes/stage_motion.json').read_bytes())['scenes']
    for hero, sources in out['sources'].items():
        for node, rows in sources.items():
            room = graph[hero]['scenes'][node]
            for row in rows:
                if row['kind'] != 'other':
                    continue
                i = row['unitIndex']
                unit = ea.parse_oeb(source(room['oeb'], cpk).read_bytes())['units'][i]
                name = room['id'].lower()
                stage = json.loads((web/'scenes'/('k9_'+name)/'scene.json').read_bytes())['stage']
                x = round(unit['x']-stage['rect'][0], 3)
                y = round(unit['y']-stage['floor_y'], 3)
                require(unit['fixed'] and unit['count'] == 1 and unit['event_index'] is None
                        and unit['delay_frames'] == unit['wave'] == 0
                        and (x, y) == (room['units'][i]['x'], room['units'][i]['y']), hero, node)
                # Keep the authored Y even when there is no surface at X.
                # Positive-up supports describe geometry only, not a spawn override.
                area, surfaces = terrain[name], []
                for j, (line, t) in enumerate(zip(area['floors'], area['floorTypes'])):
                    a, b, c, d = line
                    if (t & 3) <= 1 and c-a >= 1 and abs(d-b) <= 1.5*(c-a) and a <= x <= c:
                        height = round(-b-(x-a)*(d-b)/(c-a), 3)
                        surfaces.append(dict(index=j, type=t, height=height))
                support = max((s['height'] for s in surfaces if s['height'] <= -y), default=None)
                spec = specs[row['classId'], row['variant']]
                require(not spec['snapToFloor'] or support is not None, 'floor', hero, node)
                row['special'] = dict(spec, x=x, y=y,
                                      serial=unit['serial'], mode=unit['mode'], supportY=support,
                                      surfaces=surfaces, raw=[unit['x'], unit['y'], row['offsetZ']])


def label_at(data, pos):
    """VEL uses the double-byte full-width Ａ, which the generic ASCII reader drops."""
    return data[pos:pos+16].split(b'\0', 1)[0].decode('cp932')


def mechanisms(cpk, path):
    """Pair KEY_ commands and switches within the same OSB action group."""
    data = source(path, cpk).read_bytes()
    pending, switches = [], {}
    nodes = list(payload_nodes(data, osb_probe.parse_table(data, path)))
    # Each OSB payload node gives the number of direct children in a preorder stream.
    groups = {}
    for i, nd in enumerate(nodes):
        if nd['kind'] == 7 and (label := label_at(nd['body'], 8)):
            remaining, end = op.u32(nd['body'], 0), i+1
            while remaining:
                remaining += op.u32(nodes[end]['body'], 0)-1
                end += 1
            groups.setdefault(label, []).append((i, end))
    for i, nd in enumerate(nodes):
        if nd['kind'] != 14:
            continue
        b = nd['body'] + nd['tail']
        command, portal = op.name_slot(b, 46), op.name_slot(b, 119)
        if command and command.startswith('KEY_'):
            item, count = struct.unpack_from('<II', b, 110)
            require(command == 'KEY_%03d' % (item-617) and op.u32(b, 42) == 7,
                    path, command, item)
            pending.append((item, count or 1, op.name_slot(b, 26), i))
        if pending and portal and portal.startswith('PORTAL'):
            require(portal not in switches, path, portal)
            switches[portal], pending = (pending, i), []
    require(not pending, path, pending)
    return switches, groups


def supplies(cpk, oeb, body, loot, shops):
    """Validate the original item fields, retain original storage flag namespaces."""
    start = op.slot_start(body)-12
    for slot in range(6):
        rank, item, count = struct.unpack_from('<IIH', body, start+12*slot)
        if 617 <= item <= 631:
            row = loot['rewardSlots'][oeb][slot]
            require((rank, slot, item, count) == (1, 0, row['id'], row['count']), oeb, slot)
            yield dict(id=item, count=count, kind='reward', slot=slot)
    data = source(oeb, cpk).read_bytes()
    offset = ea._paths(data)[1] + ea.PRELUDE_SIZE
    records = {u['unitIndex']: u for tab in ('rooms', 'sources') for u in loot[tab].get(oeb, [])}
    index = 0
    while offset+ea.WAVE_SIZE <= len(data):
        if data[offset+4] == 0x12:
            offset += ea.WAVE_SIZE
            continue
        require(data[offset+4] == 0x13, oeb, offset)
        item, _, flag = struct.unpack_from('<hHH', data, offset+0x5b)
        if 617 <= item <= 631 and not data[offset+0x81]:
            u = records[index]
            kind = u['kind']
            require(kind in ('other', 'chest') and not u.get('locked') and
                    u['itemId'] == item and u['saveFlag'] == (None if flag == 65535 else flag)
                    and (u['classId'], u['variant']) == struct.unpack_from('<II', data, offset+0x27)
                    and u['drops'][0]['id'] == item, oeb, index)
            row = dict(id=item, count=1, kind=kind, unitIndex=index, saveFlag=u['saveFlag'],
                       classId=u['classId'], variant=u['variant'])
            if kind == 'other':
                require(not data[offset+0x2f] and u['drops'] == [dict(id=item, grade=0, count=1)]
                        and not u['rolls'] and
                        u['offsetZ'] == struct.unpack_from('<i', data, offset+0x61)[0], oeb, index)
                row.update({k: u[k] for k in ('itemId', 'offsetZ', 'drops', 'rolls')})
            yield row
        offset += ea.UNIT_SIZE
        index += 1
    for merchant in shops['rooms'].get(oeb, []):
        for row in merchant['stock']:
            if 617 <= row['id'] <= 631:
                require(row['flag'] >= 0 and not row['requiresOwned'], oeb, row)
                yield dict(id=row['id'], count=1, kind='shop', merchant=merchant['index'],
                           flag=row['flag'], buy=row['buy'], buyExtra=row['buyExtra'])


def chapter_data(cpk, code, entry, rooms, loot, shops, doors, supplies_at, appear, unused):
    name = entry['chapter']
    path = source('Round/'+code+'/'+name+'.orb', cpk)
    db, ok = op.parse_orb(path)
    data = path.read_bytes()
    refs, base = op.paths_of(data)
    nodes, error = op.nodes_of(data[base:])
    require(ok == 'ok' and not error, path)
    header, = [n['body']+n['trailer'] for n in nodes if n['kind'] == 20]
    declared = struct.unpack_from('<%dI' % op.u16(header, 0x1e), header, 0x20)
    stages = {s['stage']: j for j, s in enumerate(rooms) if s['chapter'] == name}
    require(len(stages) == len(db['stages']), name)
    for i, stage in enumerate(db['stages']):
        j = stages[stage['name']]
        room = rooms[j]
        osb, oeb = (refs[stage['path_indices'][ext]].replace('\\', '/') for ext in ('osb', 'oeb'))
        require(oeb == room['oeb'] and Path(osb).stem == room['id'], name, j)
        offset = base+stage['raw_offset']+op.STEP_HEAD
        body = data[offset:offset+op.u32(data, offset-4)]
        items = list(supplies(cpk, oeb, body, loot, shops))
        if items:
            require(all(r['id'] in declared for r in items), name, j, items, declared)
            supplies_at[j] = items
        switches, groups = mechanisms(cpk, osb)
        labels = {}
        for p in db['portals']:
            if p['stage_index'] != i:
                continue
            door = p['name']
            q, = [x for x in room['portals'] if x['id'] == door]
            require(q['target'] == stages.get(p['target_stage']), name, j, door)
            pos = base+p['raw_offset']+op.STEP_HEAD
            if data[pos+0x59]:
                appear.setdefault(j, []).append(door)
            label = label_at(data, pos+0x5b)
            if label:
                require(label not in labels and door in switches, name, j, label)
                labels[label] = door
        state = offset+op.slot_start(body)+124
        require(op.u16(data, state) == len(stage['variants']), name, j, 'states')
        for index, v in enumerate(stage['variants']):
            pos = state+2+index*24
            flag, item, count = struct.unpack_from('<HIH', data, pos+16)
            require(v['fields'] == [flag, item, 0, count], name, j, 'state fields')
            if not item:
                continue
            label = label_at(data, pos)
            door = labels.pop(label)
            actors, action = switches.pop(door)
            (first, end), = groups[label]
            q, = [x for x in room['portals'] if x['id'] == door]
            require(first < actors[0][3] <= actors[-1][3] < action < end and
                    all(a[:2] == (item, count) for a in actors) and item in declared and
                    q['target'] is not None and flag != 65535, name, j, door, actors)
            doors.setdefault(j, {})[door] = dict(id=item, count=count, flag=flag, label=label,
                                                 target=q['target'], actors=[a[2] for a in actors])
        require(not labels, name, j, labels)
        for door, (actors, _) in switches.items():
            require(not any(p['id'] == door for p in room['portals']) and stage['flags'][5],
                    name, j, door, actors)
            unused.append(dict(hero=code, node=j, portal=door, id=actors[0][0]))
    return declared


def cut_test(rooms, start, source_node, door, target, appear):
    """A legacy visit to the far side proves this directed gate was crossed on a normal walk."""
    seen, queue = set(), [start]
    while queue:
        node = queue.pop()
        if node in seen:
            continue
        seen.add(node)
        for p in rooms[node]['portals']:
            if (node, p['id']) == (source_node, door) or p['id'] in appear.get(node, []):
                continue
            if p['target'] is not None:
                queue.append(p['target'])
    require(source_node in seen and target not in seen, 'not a cut', start, source_node, door)


def search(rooms, entry, doors, sources, appear, allowed, all_locks=0):
    """Each source is spent at most once. Each opened lock remains open on backtracking."""
    queue = deque([(entry['start'], frozenset(), frozenset(), [])])
    seen = set()
    while queue:
        node, got, opened, path = queue.popleft()
        got = got.union((r['kind'], r['flag'] if r['kind'] == 'shop' else node, r['id'])
                        for r in sources.get(node, []) if r['kind'] in allowed)
        state = node, got, opened
        if state in seen:
            continue
        seen.add(state)
        path = path+[node]
        if node == entry['goal']:
            if len(opened) >= all_locks:
                return path
            continue
        owned = Counter(item for _, _, item in got)
        for j, portal in opened:
            lock = doors[j][portal]
            owned[lock['id']] -= lock['count']
        for p in rooms[node]['portals']:
            key = p['id']
            if p['target'] is None or key in appear.get(node, []):
                continue
            lock = doors.get(node, {}).get(key)
            extra = opened
            if lock and (node, key) not in opened:
                if owned[lock['id']] < lock['count']:
                    continue
                extra = opened | {(node, key)}
            queue.append((p['target'], got, extra, path))


def audit_all(rooms, entry, doors, sources, appear):
    """Optional branches may need a paid item or a native drop without a Web actor."""
    locs = {i for i, room in enumerate(rooms) if room['chapter'] == entry['chapter']}
    need, earned, vendors = Counter(), Counter(), {}
    total = 0
    for node in locs:
        for lock in doors.get(node, {}).values():
            need[lock['id']] += lock['count']
            total += 1
        for r in sources.get(node, []):
            require(r['count'] == 1, 'unexpected source stack', node)
            if r['kind'] == 'shop':
                sale = r['id'], r['buy'], r['buyExtra']
                require(vendors.setdefault(r['flag'], sale) == sale, 'conflicting flag', node)
            else:
                earned[r['id']] += r['count']
    require(need == earned + Counter(x[0] for x in vendors.values()), entry['chapter'], need, earned)
    if total:
        require(search(rooms, entry, doors, sources, appear,
                       ('reward', 'chest', 'other', 'shop'), total), 'all gates', entry['chapter'])
    return sum(x[1] for x in vendors.values())


def replay(rooms, path, doors, sources, appear, allowed):
    owned = defaultdict(deque)
    visited, opened, steps, take = set(), set(), [], []
    for node, target in zip(path, path[1:]):
        if node not in visited:
            visited.add(node)
            for item in sources.get(node, []):
                if item['kind'] in allowed:
                    require(item['count'] == 1, node)
                    owned[item['id']].append(dict(node=node, **item))
        q, = [p for p in rooms[node]['portals'] if p['target'] == target]
        key = q['id']
        require(key not in appear.get(node, []), 'appear-only', node, target)
        lock = doors.get(node, {}).get(key)
        if not lock or lock['flag'] in opened:
            continue
        opened.add(lock['flag'])
        item, count = lock['id'], lock['count']
        need = max(0, count-len(owned[item]))
        steps.append(dict(node=node, portal=key, id=item, count=count, target=target, need=need))
        for _ in range(count-need):
            take.append(owned[item].popleft())
    return steps, sorted(take, key=lambda s: path.index(s['node']))


def run(data_root=ROOT/'dump', web_root=ROOT/'web', verify=False):
    dump, web = Path(data_root), Path(web_root)
    image = (dump/'vpk/eboot.bin').read_bytes()
    require(read(image, 0x816586a0, '9s')[0] == b'KeyLabel\0' and
            read(image, 0x817e9100, 'I') == (0x813f41f3,), 'portal check')
    # Item check, consumption loop, permanent-bit write and key-menu constructor.
    for va, expected in ((0x8132d73c, '7df772fa'), (0x81333c52, '81f83d01'),
                         (0x81333cd2, '78f76af8'), (0x813f4332, 'a5f515fc')):
        require(read(image, va, '4s')[0] == bytes.fromhex(expected), 'key instruction', hex(va))
    require(read(image, 0x816c791c, '14s')[0] == b'Os2UI_KeyMenu\0' and
            read(image, 0x816c790c, '14s')[0] == b'Os2UI_KeyRing\0', 'keys UI')
    wanted = set(range(724, 743)) | {747, 748, 749, 750}
    messages = {r['id']: r['text'] for r in fields(dump/'cpk', 'SystemMsg') if r['id'] in wanted}
    require(messages.keys() == wanted and all('@#(33)' in messages[k] for k in (740, 742)),
            'key prompts')
    graph = json.loads((web/'scenes/route_graph.json').read_bytes())['chars']
    first = json.loads((web/'village/route.json').read_bytes())['world']['first']
    loot = json.loads((web/'loot/manifest.json').read_bytes())
    shops = json.loads((web/'shops/stock.json').read_bytes())
    pay = json.loads((web/'village/rewards.json').read_bytes())
    require(set(range(617, 633)) <= set(pay['directItems']), 'key rewards must be direct')
    out = dict(schema=SCHEMA, doors={}, sources={}, appearOnly={}, routes={}, unused=[],
               messages=messages)
    counts = Counter()
    flags = set()
    for hero, code in CHARS.items():
        rooms = graph[hero]['scenes']
        doors, sources, appear, routes = (out[k].setdefault(hero, {}) for k in
                                           ('doors', 'sources', 'appearOnly', 'routes'))
        for n, entry in enumerate(graph[hero]['chapters'], 1):
            ids = chapter_data(dump/'cpk', code, entry, rooms, loot, shops, doors,
                               sources, appear, out['unused'])
            old, _ = replay(rooms, entry['path'], doors, sources, appear, ('reward', 'chest'))
            missing = [q for q in old if q['need']]
            allowed = ('reward',)
            path = entry['path']
            if missing:
                path = search(rooms, entry, doors, sources, appear, allowed)
                if not path:
                    allowed = ('reward', 'chest')
                    path = search(rooms, entry, doors, sources, appear, allowed)
            require(path and path[0] == entry['start'] and path[-1] == entry['goal'], code, n)
            steps, take = replay(rooms, path, doors, sources, appear, allowed)
            require(not any(q['need'] for q in steps), 'unfunded lock', code, n, steps)
            if str(n) in first[hero]:
                require(path[1] == first[hero][str(n)] and
                        replay(rooms, path[1:], doors, sources, appear, allowed) == (steps, take),
                        'first entrance', code, n)
            cost = audit_all(rooms, entry, doors, sources, appear)
            routes[n] = dict(path=path, take=take, missing=missing, keys=ids, allCost=cost)
            counts.update(chapters=1, oldLocks=len(old), missing=len(missing), newLocks=len(steps),
                          detours=int(bool(missing)), extra=len(path)-len(entry['path']),
                          chests=sum(r['kind'] == 'chest' for r in take), allCost=cost)
        for j, rows in doors.items():
            entry, = [c for c in graph[hero]['chapters'] if c['chapter'] == rooms[j]['chapter']]
            for portal, q in rows.items():
                for arrivals in ({}, appear):  # Previous builds allowed both directions.
                    cut_test(rooms, entry['start'], j, portal, q['target'], arrivals)
                require(q['flag'] not in flags and any(s['id'] == q['id'] and
                        rooms[k]['chapter'] == rooms[j]['chapter'] for k, v in sources.items()
                        for s in v), hero, j, q)
                flags.add(q['flag'])
                counts.update(doors=1, fullWidth=int(q['label'] == 'Ａ'))
        counts.update(s['kind'] for v in sources.values() for s in v)
        counts.update(appearOnly=sum(map(len, appear.values())))
    require(counts == dict(chapters=35, oldLocks=25, missing=22, newLocks=27, detours=17,
                           extra=145, chests=5, doors=46, fullWidth=2, reward=35, other=4,
                           appearOnly=21, chest=8, shop=5, allCost=140)
            and len(out['unused']) == 1, counts)
    special_positions(image, dump/'cpk', web, graph, out, verify)
    put(web/'village/locks.json', out, verify)
    return dict(counts)


def verify(data_root=ROOT/'dump', web_root=ROOT/'web'):
    return run(data_root, web_root, True)


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--data-root', default=ROOT/'dump')
    cli.add_argument('--web-root', default=ROOT/'web')
    cli.add_argument('--verify', action='store_true')
    args = cli.parse_args()
    print('verified' if args.verify else 'wrote', run(args.data_root, args.web_root, args.verify))
