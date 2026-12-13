#!/usr/bin/env python3
"""Read local SSB scene links, SystemMsg labels, Tutorial and Ragnarok ORBs."""
import argparse
from pathlib import Path
import hashlib
import json
import re
import struct
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'tools'))
import build_routes as routes
import eboot_extract
import orb_payload as orb
import text_probe
from bake_book_lessons import book_lessons
from bake_valkyrie_lesson import valkyrie_lesson
from enemy_registry import fixed_spawns, require

HEROES = ('gwen', 'cornelius', 'mercedes', 'oswald', 'velvet')
LESSONS = ((312, 340), (279, 283), (284, 293), (294, 304), (305, 311))
COURSES = ('FIRST_STAGE FIRST_STAGE_02 FIRST_STAGE_03 FIRST_STAGE_04',
           'CORNELIUS', 'MERCEDES MERCEDES2', 'OSWALD', 'VELBET')
PLAY = re.compile(rb'\x0f\x80\0\0....([\w-]+)\.ODB\0{1,4}[\w-]+\.TXT\0', re.S | re.I)
# Compare selected player to a float constant, conditionally set the theatre
# flag, then jump to that player's setup. Only the before scripts include 8090.
SELECT = re.compile(rb'\x04\x80\0\0\x78\x80\0\0\x12\x80\0\0(....)'
                    rb'\x07\x80\0\0\x26\x80\0\0\x03\x80\0\0....'
                    rb'\x47\x80\0\0(....)(?:\x90\x80\0\0....)?\x02\x80\0\0(....)', re.S)


def play_calls(raw):
    return {m.start(): m[1].decode() for m in PLAY.finditer(raw)}


def opening(raw):
    # A0_2 physically contains two A0_2_3 blocks. Only the second is on the
    # startup path. B0_2 jumps over the zero-frame B0_2_1 title dummy.
    calls, seen, result = play_calls(raw), set(), []
    pos = 0
    while pos < len(raw):
        require(pos not in seen and pos % 4 == 0, 'invalid prologue jump', pos)
        seen.add(pos)
        if pos in calls:
            result.append(calls[pos])
        op = orb.u32(raw, pos)
        if op == 0x8002:
            pos = orb.u32(raw, pos+4)
            require(pos < len(raw), 'jump past prologue', pos)
        else:
            pos += 4
    return result


def rooms(cpk, web, name, paths):
    path = routes.source('Round/'+name+'.orb', cpk)
    data, status = orb.parse_orb(str(path))
    require(status == 'ok', name, status)
    refs = [p.replace('\\', '/') for p in orb.paths_of(path.read_bytes())[0]]
    library = {x['id'].lower(): x['dir'] for x in
               json.loads((web/'scenes/stage_manifest.json').read_bytes())['scenes']}
    stages = {s['name']: s for s in data['stages']}
    index = {key: i for i, key in enumerate(paths)}
    nodes = []
    for key in paths:
        s = stages[key]
        ids = s['path_indices']
        osb = Path(refs[ids['osb']]).name
        oeb = refs[ids['oeb']]
        scene = json.loads((web/'scenes'/library[osb[:-4].lower()]/'scene.json').read_bytes())
        require(scene['id'].lower() == osb[:-4].lower(), name, osb)
        x0, y0 = scene['stage']['rect'][0], scene['stage']['floor_y'] or 0
        units = routes.stage_units(oeb, x0, y0, cpk)
        portals = []
        for p in data['portals']:
            if p['stage_name'] != key:
                continue
            record = routes.portal_record(p, scene, index, s['flags'][0])
            record['points'] = p['points']
            portals.append(record)
        nodes.append(dict(id=scene['id'], osb=osb, oeb=oeb, chapter=name, stage=key,
                          anchor=[round(v, 3) for v in s['anchor']], drama_sheet=s['drama_sheet'],
                          typeRaw=s['type_raw'], levelRaw=s['level_raw'], origin=[x0, y0],
                          entry=key == paths[0], exit=key == paths[-1], home=False,
                          units=units, portals=portals, spawns=fixed_spawns(units, scene['bounds']['x2'])))
    if name == 'Tutorial':
        require(routes.shortest_paths(nodes, 0)[len(nodes)-1] == list(range(len(nodes))), name, paths)
        for i, node in enumerate(nodes):
            for p in node['portals']:
                j = p['target']
                if j is not None:
                    require(any(q['id'] == p['targetPortal'] and q['target'] == i and
                                q['targetPortal'] == p['id'] for q in nodes[j]['portals']), key, p)
    return nodes


def native_finale(exe):
    """Check the actual 8083/8084 handlers and the original five-slot selector."""
    load = eboot_extract.parse(exe)[3][0]
    require(load['vaddr'] == 0x81000000, 'unsupported image')
    code = exe[load['file']:load['file']+load['filesz']]
    dispatch = 0x1391ca  # TBH [pc,r1,lsl #1], r1 = opcode - 0x8000
    require([dispatch+2*x for x in struct.unpack_from('<HH',code,dispatch+2*0x83)]
            == [0x139d62,0x139d92], 'SSB ending handlers')
    # A digest guards the control flow, including the final CBZ, the skip
    # around invalid slots and the early return for an already-set 0x2c6.
    for start, end, digest in (
        (0x139d62,0x139dc2,'bcfbdad2b7106171a519994508155e918c11c58232963669c4030faca14f79da'),
        (0xfe638,0xfe69c,'597dbd9eef0b8dc612b515e68e8e170088df36f5a16140ddd32e34b417e6afe4'),
        (0xfe69c,0xfe79c,'b1dee0587e904d83a72293d69be7be0080927260c9721526a00796737a7e0366'),
        (0x1481a4,0x1481ce,'1f730161a1e251993841ee42abd1eb89df6d50bc976c1d21393335b3572bdb6c'),
    ):
        require(hashlib.sha256(code[start:end]).hexdigest() == digest,
                'unrecognized native ending logic', hex(start))
    # Four LDR.W r3,[r1,#offset] / CMP r3,#hero pairs. Fifth is LDR.W
    # r1,[r1,#0x610] / CBZ r1. Save slots 0x180..0x184 are 32 bits each.
    order = []
    for offset in range(0x600,0x610,4):
        pat = struct.pack('<HH',0xf8d1,0x3000+offset) + rb'(.\x2b)'
        cmp, = re.findall(pat,code[0xfe638:0xfe684],re.S)
        order.append(cmp[0])
    order.append(0)
    require(sorted(order) == list(range(5)), 'invalid hero slots')
    # 0x58 is word 22. UBFX #7..#30 and LSR #31 check flags 711..735.
    # The next word's first five bits extend this to 740 inclusive.
    bits = []
    for src, word in struct.iter_unpack('<HH',code[0xfe6ac:0xfe754]):
        if src == 0xf3c2:
            bits.append(((word >> 12) & 7)*4 + ((word >> 6) & 3))
    bits.extend([28,29,30,31])
    flags = [0x58*8+i for i in bits] + [0x5c*8+i for i in range(5)]
    require(flags == list(range(0x2c7,0x2e5)), 'incomplete flag mask', flags)
    return [HEROES[i] for i in order], flags


def finale(cpk, web, script, exe):
    prophecy, needed = native_finale(exe)
    groups = {key:[] for key in needed}
    battles = rooms(cpk, web, 'Ragnarok', ['MAPSTAGE%02d' % n for n in range(5)])
    for n, b in enumerate(battles, 1):
        require(b['units'][0]['classId'] == (38, 39, 27, 36, 40)[n-1], b['oeb'])
        for side, key in enumerate(('before', 'after'), 1):
            raw = script('F%d_%d' % (n, side))
            require(('F%d_%d.SSB' % ((n, 2) if side == 1 else (n+1, 1))).encode() in raw, n, side)
            flags = []
            for m in SELECT.finditer(raw):
                hero = struct.unpack('<f', m[1])[0]
                flag = int.from_bytes(m[2], 'little')
                pos = int.from_bytes(m[3], 'little')
                if 651 <= flag <= 700:
                    flags.append((hero, flag, pos))
            offset = (n-1)*10 + (side-1)*5
            calls = play_calls(raw)
            # The archive flag (651..700) identifies the hero choice. A
            # second SET in the corresponding script block identifies the
            # narrative outcome. Distinct ODBs may count as one outcome.
            state = [orb.u32(raw,i+4) for i in range(0,len(raw)-4,4)
                     if orb.u32(raw,i)==0x8047 and orb.u32(raw,i+4) in groups]
            require(len(flags) == len(calls) == len(state) == 5, n, side, flags, state)
            b[key] = {}
            for i, (hero, flag, pos) in enumerate(flags):
                require(hero == i and flag == 651+offset+i and 0 < pos < len(raw), n, key, flags)
                # In F2_1 the 3rd and 5th entries jump back to the same
                # prelude. Both select F2_1_1, also used by the first hero.
                actual = next(e for start, e in calls.items() if start >= pos)
                require(actual == list(calls.values())[i], n, key, i, actual)
                b[key][HEROES[i]] = actual
                if actual not in groups[state[i]]:
                    groups[state[i]].append(actual)
    first = list(play_calls(script('F0_1')).values())
    require(first == ['F0_1_%d' % i for i in range(6)], first)
    bad, alice = play_calls(script('F6_1')).values()
    require(list(play_calls(script('F6_1_B')).values()) == [alice], alice)
    end, roll_a, roll_b, extra, bow = play_calls(script('F6_2')).values()
    for edit, roll in [('A',roll_a), ('B',roll_b)]:
        raw = script('F6_2_'+edit)
        require(orb.u32(raw, 1304) == 0x8002 and
                next(e for pos, e in play_calls(raw).items() if pos >= orb.u32(raw,1308)) == roll, edit)
    tail = script('F6_1')
    require(orb.u32(tail,0x3c)==0x8083 and
            struct.unpack_from('<2I',tail,0x680)==(0x8047,0x2e8) and
            struct.unpack_from('<3I',tail,0x694)==(0x806f,5,0x8046) and
            tail[0x6a0:].startswith(b'F6_2.SSB\0'), 'sixth book unlock')
    raw = script('F6_2')
    require(orb.u32(raw,0x48)==0x8084 and
            struct.unpack_from('<6I',raw,0x520)==(0x8047,0x2e4,0x8090,0,0x8002,0x38) and
            struct.unpack_from('<2I',raw,0x1268)==(0x806f,6), 'seventh book switch')
    groups[0x2e4].append(end)
    require(all(groups.values()) and sum(map(len,groups.values())) == 37, 'missing outcome',groups)
    return dict(prologue=first[1:], battles=battles,
                prophecy=prophecy, uniqueHeroes=True, completeFlags={str(k):v for k,v in groups.items()},
                failed=[bad], ending=[alice], credits=[end,roll_a],
                complete=[end,roll_b,extra], curtain=[bow])


def first_stage(exe):
    """TutorialTask_FirstStage. All offsets below are relative to the RX base."""
    # 0x8119572a/7a2 store r2 and r3 in +18 and +1c. 0x81196238
    # checks +1c before it lets the new notification take the screen.
    for lo,hi,sha in [
        (0x19ef64,0x19fd50,'74a219cde9ed2e52f90c6b6caab94e9de3452b75e9155a94e661c0246370044d'),
        (0x19572a,0x19580a,'54238dbb5bd52d51530290a871b8a5f0a48a52e8b9e4bbc05d60e7eb3813228e'),
        (0x196238,0x1963d2,'c4a8776d6b68d117a269c1430ca0aaa9854fefc9a5c815aac2f135cf9602d768')]:
        require(hashlib.sha256(exe[0x10e0+lo:0x10e0+hi]).hexdigest()==sha,hex(lo),'tutorial functions')
    rows=[]
    for msg,offset,hint,wait in [(313,0x19fcd4,314,10),(316,0x19fc54,317,0),
                                 (318,0x19fb2e,321,120),(312,0x19f040,324,0)]:
        hold,delay=struct.unpack_from('<HH',exe,0x10e0+offset)
        require(hold>>8==0x22 and delay>>8==0x23,hex(offset),'title timers')
        rows.append(dict(message=msg,delay=delay&255,hold=hold&255,hint=hint,wait=wait))
    return rows


def run(data_root=ROOT/'data/dump', web_root=ROOT/'data/web', verify=False):
    cpk, web = Path(data_root)/'cpk', Path(web_root)
    def script(stem):
        return (cpk/'Odin2_OR'/(stem+'.ssb')).read_bytes()
    messages = text_probe.parse_fms(routes.source('msgsheet/SystemMsg.fms', cpk).read_bytes())['entries']
    def source_text(i):
        require(messages[i]['index'] == i and messages[i]['text'], i)
        return messages[i]['text']
    exe = (Path(data_root)/'vpk/eboot.bin').read_bytes()
    for text in ('TutorialTask_FirstStage', 'Chap0 Drama (Start)',
                 'Chap0 Drama (End)', 'ROUND/RAGNAROK.ORB', 'ROUND/TUTORIAL.ORB'):
        require(text.encode()+b'\0' in exe, text)
    manifest = json.loads((web/'drama/manifest.json').read_bytes())
    available = {v['id']: v['script'] for v in manifest['scenes']}
    books, tutorials, lessons, sequence = {}, {}, {}, []
    for i, (hero, letter) in enumerate(zip(HEROES,'ABCDE')):
        raw = script(letter+'0_2')
        zld = letter+'0_3S'
        require((zld+'.ZLD').encode() in raw and (letter+'0_6.SSB').encode() in raw, hero)
        zone = (cpk/'Odin2_OR'/(zld+'.zld')).read_bytes()
        require(all((letter+t+'.SSB').encode() in zone for t in ('0_5','0_6')), hero, zld)
        require((letter+'1_2.SSB').encode() in script(letter+'0_6'), hero)
        prologue = opening(raw)
        after = list(play_calls(script(letter+'0_6')).values())
        sequence.extend(prologue+after)
        chapters = []
        for number in range(1,8):
            chapter = letter+str(number)
            groups = {}
            for group, ending in [('start','_2'), ('boss','_4'), ('end','_6')]:
                stem = chapter+ending
                ids = list(play_calls(script(stem)).values())
                require([v for v in ids if v.startswith(stem+'_')] == manifest['chapters'][chapter][group],
                        stem, 'chapter manifest mismatch')
                require(all(available[x] == stem for x in ids), stem, ids)
                groups[group] = ids
                sequence.extend(ids)
            chapters.append(groups)
        target = chr(ord(letter)+1) + ('0_2' if letter != 'E' else '0_1')
        tail = script(letter+'7_6')
        require((target+'.SSB').encode() in tail and b'AREA30.SSB' in tail, letter, target)
        books[hero] = dict(titleId=841+i, next=HEROES[i+1] if i<4 else 'finale',
                           prologue=prologue, afterTutorial=after, chapters=chapters)
        course = COURSES[i].split()
        require(all(n.encode()+b'\0' in exe for n in course), course)
        tutorials[hero] = rooms(cpk, web, 'Tutorial', course)
        lessons[hero] = list(range(LESSONS[i][0], LESSONS[i][1]+1))
    ending = finale(cpk, web, script, exe)
    # theater.ssb groups four pairs of clips under a single title; their
    # second clip has no separate entry in SystemMsg. G_Word intertitles
    # belong to the campaign scripts only.
    theatre = list(play_calls(script('theater')).values())
    main = [k for k in sequence if not k.startswith('G')]
    require(theatre[:len(main)] == main and len(main) == 152, 'theatre order')
    shared = {'A1_6_2', 'B0_6_1', 'B4_6_2', 'B7_4_2'}
    title = 1132
    labels = {}
    for k in main:
        if k not in shared:
            title += 1
        labels[k] = title
    require(title == 1280, title)
    for i, k in enumerate(ending['prologue']):
        labels[k] = 1281+i
    for n,battle in enumerate(ending['battles']):
        for j,key in enumerate(('before','after')):
            for i,(hero,k) in enumerate(battle[key].items()):
                title = 1286 + n*10 + j*5 + i
                labels.setdefault(k,title)
                require(source_text(title) == source_text(labels[k]), k, title)
    final = ['F6_1_1','F6_1_2','F6_2_1','F6_2_2_A','F6_2_3','F6_2_4']
    labels.update({k:1336+i for i,k in enumerate(final)})
    labels['F6_2_2_B'] = labels['F6_2_2_A']
    require(set(available) == set(sequence) | set(labels) | {l+'0_0_0' for l in 'ABCDE'}, 'drama inventory')
    ids = {102,104,123,144,145,161,408,409,1778,197,199,205,206,208,209,211,*range(279,341),*range(841,881),
           *range(1133,1552),*range(1764,1769),*range(1772,1777)}
    result = dict(schema='odin-sphere-port/story-flow@1', books=books, tutorials=tutorials,
                  lessonIds=lessons, firstStage=first_stage(exe), bookLessons=book_lessons(exe),
                  valkyrieLesson=valkyrie_lesson(exe), finale=ending, titleIds=labels,
                  text={str(i):source_text(i) for i in sorted(ids)})
    target = web/'story-flow.json'
    if verify:
        require(json.loads(target.read_bytes()) == result, target, 'does not match local sources')
    else:
        with tempfile.NamedTemporaryFile(mode='w', dir=web, delete=False, encoding='utf-8') as f:
            json.dump(result, f, ensure_ascii=False, separators=(',',':'), allow_nan=False)
        Path(f.name).replace(target)
    print('verified' if verify else 'wrote', len(sequence), 'book scenes,', sum(map(len,tutorials.values())),
          'tutorial stages, 50 finale branches,',len(labels),'named scenes')
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--verify', action='store_true')
    run(verify=parser.parse_args().verify)
