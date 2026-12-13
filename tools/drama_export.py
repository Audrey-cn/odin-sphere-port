#!/usr/bin/env python3
"""Build the local theatre using SSB casts, ODB schedules, ARD sets and FMBS tracks."""
from concurrent.futures import ProcessPoolExecutor
from collections import defaultdict
from pathlib import Path
import argparse
import hashlib
import json
import re
import struct
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bake_bosses import tracks, segments, require, sha
from bake_heroes import pose
from mbs_dump import parse_mbs
from odb_dump import parse_odb
from ftex_decode import decode_texture, write_png
from audio_probe import acb_tables, cue_rows
from bgm_map import read_pairs
import eboot_extract

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / 'data/web'
CPK = ROOT / 'data/dump/cpk'
OR = CPK / 'Odin2_OR'
RE = CPK / 'Odin2_RE'
OUT = WEB / 'drama'
OPEN = {hero + '0_0_0': 'op_drama_' + hero.lower() for hero in 'ABCDE'}
# Closed inventory: every theatre scene has an SSB script, a wide ODB, an ARD,
# a decoded event track and resolved poses. The separate title reel only uses BGM.
TITLE = 'OP_0_0'
ELIGIBLE = """
A1_4_1 C3_4_1 C6_4_1 C7_4_1
A3_6_1 A4_2_1 A7_6_1 A7_6_3 B1_2_1 B5_6_1 C2_6_1 C3_2_1 C7_2_1 C7_6_1 E4_6_1 E7_6_1 E7_6_2
A0_2_2 A0_2_4 A0_6_1 A1_2_1 A1_6_1 A1_6_2 A2_2_1 A2_4_1 A2_6_1 A2_6_2
A3_2_1 A3_4_1 A3_6_2 A4_2_2 A4_3_1 A4_4_1 A4_6_1 A5_2_1 A5_2_2 A5_4_1 A5_6_1
A6_2_1 A6_2_2 A6_4_1 A6_6_1 A6_6_3 A7_2_1 A7_2_2 A7_4_1 A7_6_2
B0_2_2 B0_2_3 B0_2_4 B1_4_1 B1_6_1 B2_2_1 B2_2_2 B2_4_1 B2_6_1 B3_2_1 B3_2_2
B3_4_1 B3_6_1 B4_2_1 B4_4_1 B4_6_1 B4_6_2 B4_6_3 B5_2_1 B5_4_1 B5_6_2 B6_2_1
B6_4_1 B6_6_1 B6_6_2 B7_2_1 B7_4_1 B7_4_2 B7_6_1 B7_6_2 B7_6_3
C0_2_2 C0_6_1 C0_6_2 C1_2_1 C1_4_1 C1_6_1 C2_2_1 C2_4_1 C3_6_1 C3_6_2 C4_2_1
C4_4_1 C4_6_1 C5_2_1 C5_4_1 C5_6_1 C5_6_2 C6_2_1 C6_6_1
D0_2_2 D0_6_1 D0_6_2 D1_2_1 D1_4_1 D1_6_1 D2_2_1 D2_2_2 D2_4_1 D2_6_1 D3_2_1
D3_4_1 D3_6_1 D3_6_2 D4_2_1 D4_4_1 D4_6_1 D5_2_1 D5_4_1 D5_6_1 D5_6_2 D6_2_1
D6_4_1 D6_6_1 D7_2_1 D7_4_1 D7_6_1 D7_6_2
E0_2_2 E0_6_1 E1_2_1 E1_4_1 E1_6_1 E2_2_1 E2_4_1 E2_6_1 E3_2_1 E3_4_1 E3_6_1
E4_2_1 E4_4_1 E5_2_1 E5_2_2 E5_4_1 E5_6_1 E5_6_2 E6_2_1 E6_4_1 E6_6_1 E6_6_2
E7_2_1 E7_2_2 E7_4_1
F0_1_2 F0_1_3 F0_1_4 F1_1_1 F1_1_2 F1_1_3 F1_1_5 F1_2_1 F1_2_2 F1_2_3 F1_2_5
F2_1_1 F2_1_2 F2_1_4 F2_2_1 F2_2_2 F2_2_4 F3_1_2 F3_1_4 F3_2_1 F3_2_2 F3_2_3
F4_2_1 F4_2_2 F4_2_3 F4_2_4 F4_2_5 F5_2_1 F5_2_2 F6_1_1 F6_2_1 F6_2_4
""".split()
SCRIPTS = {**OPEN, **{e: e[:4] for e in ELIGIBLE}, 'A4_3_1':'A4_2','B0_2_3':'B0_6'}
# 0x8002 at +0x2c in A0_2 jumps to +0x6f0 (Area13_2), not the older
# Area04 setup. The same cast is independently used in theater.ssb.
SCRIPTS.update({
    'A0_2_3':'A0_2', 'B0_6_1':'B0_2',
    'G0_2_1':'B1_6', 'G0_3_1':'C6_6', 'G0_4_1':'D3_6', 'G0_5_1':'E4_6',
    **{e:e[:4] for e in ('F0_1_1 F0_1_5 F3_1_1 F3_1_3 F3_2_4 F4_1_1 F4_1_2 F4_1_3 '
                        'F4_1_4 F4_1_5 F5_1_1 F5_1_2 F6_1_2 F6_2_2_A F6_2_2_B F6_2_3').split()},
})
NO_DIALOGUE = {'A0_2_3', 'G0_2_1', 'G0_3_1', 'G0_4_1', 'G0_5_1', TITLE}
ALIASES = {
    'op_butterfly':'butterfly',  # eboot.bin string pair at 0x647898
    'cornelius_disarm':'pooka01_disarm','cornelius_h':'corneliush',
    'cornelius_h_vel':'corneliush_vel','dragon_g_event01':'dragong_event01',
    'drama_effect':'dramaeffect','dramaman_2':'dramaman2',
    'leavanthan_egg_ev':'leavanthanegg_event02','leavanthan_egg_event01':'leavanthanegg_event01',
    'ordyne_ev_b':'ordyne_event03',  # eboot.bin string pair at 6582312
    'ordyne_br':'ordynebr','ordyne_ev':'ordyne_ev','os_dis_gw_dre':'osdis_gwdre',
    'pooka_v':'pookav','valkyrie_another_ev':'valkyieanother_event01',
    'vender_a_event01':'vendera_event01','yngwie_ev':'yngwie',
    'effect_ev':'effect',
    'robin':'dramaman', 'valkyrie_ev':'valkyie_event01', 'cornelius_event01':'pooka01_event01',
    'frogger_y':'froggery', 'hindel_ev':'hindel'
}


def roots(data_root, web_root):
    global CPK, OR, RE, WEB, OUT, RIGS, ART
    CPK = Path(data_root) / 'cpk'
    OR, RE = CPK / 'Odin2_OR', CPK / 'Odin2_RE'
    WEB = Path(web_root)
    OUT = WEB / 'drama'
    RIGS = {p.stem[5:].lower(): p for p in (RE / 'DramaObj').glob('RESD_*.mbs')}
    RIGS['effect'] = RE / 'OnMemory/RESD_Effect.mbs'
    RIGS['op_press_start'] = RE / 'OnMemory/RESD_op_press_start.mbs'
    for name in ('staffroll','fin2','fin3'):
        RIGS[name] = RE / ('GUI/RESD_'+name+'.mbs')
    # Keep the named RECORD_1 actor distinct from ORSD's numbered Area30_2 scenery.
    RIGS['record_area30_2'] = RE / 'Character/RESD_Area30_2.mbs'
    ART = {p.stem.lower(): p for p in (CPK / 'Odin2_ORSD').glob('*.mbs')}


roots(ROOT/'data/dump', ROOT/'data/web')


def rig_name(alias):
    return ALIASES.get(alias, alias.removesuffix('_ev') + '_event01' if alias.endswith('_ev') else alias)


def json_file(name, value, verify):
    path = OUT / name
    if verify:
        require(json.loads(path.read_bytes()) == value, name, 'source mismatch')
    else:
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(mode='w', dir=path.parent, delete=False) as tmp:
            json.dump(value, tmp, ensure_ascii=False, separators=(',', ':'), allow_nan=False)
        Path(tmp.name).replace(path)


def cstr(data):
    return data.partition(b'\0')[0].decode('ascii')


def script(stem, eid, occurrence=0):
    """Resolve the nearest scene setup preceding the 0x800F playback command."""
    data = (OR / (stem + '.ssb')).read_bytes()
    start = 0
    if stem == 'A0_2' and eid == 'A0_2_3':
        jump, start = struct.unpack_from('<II',data,0x2c)
        require(jump == 0x8002 and start == 0x6f0, stem, eid, 'entry jump')
    matches = list(re.compile(rb'\x0f\x80\0\0....' + eid.encode() + rb'\.ODB\0{1,4}([\w-]+)\.TXT\0',
                              re.S | re.I).finditer(data, start))
    require(0 <= occurrence < len(matches), stem, eid, occurrence)
    pair = matches[occurrence]
    sheet = pair[1].decode()
    area = list(re.finditer(rb'([\w-]+)\.ARD\0', data[:pair.start()], re.I))[-1]
    cast = {}
    for m in re.finditer(rb'\x0b\x80\0\0([\w-]+)\0', data[area.start():pair.start()]):
        pos = area.start() + ((m.end()+3)//4)*4 + 8
        actor = cstr(data[pos:pos+32]).lower()
        cast[actor] = m[1].decode().lower()
    result = area[1].decode().lower(), sheet, cast
    if start:
        require(result == script('theater',eid),eid,'theatre mismatch')
    return result


# Closed list of adaptations for action names absent from these RE rigs.
# Each tuple includes the ODB frame. New unresolved names must fail the bake.
# The actor's position and timeline are retained even on invisible markers.
POSE_OVERRIDES = {
    ('A4_2_1','oswald',0,'STAND_A2'): 'STAND_A_2',  # MOVE at f2
    ('A7_6_3','dummy_g',0,'_G_ACT_A'): '',  # both hidden at f2
    ('A7_6_3','dummy_o',0,'_G_ACT_A'): '',
    ('B1_2_1','spot',2,'WALK'): '',  # locator, followed by DUMMY
    ('C2_6_1','onmemory_C',114,'FROG_JUMP_4'): 'FROG_JUMP_4A',  # four frames
    # MOVE2 is absent in all ValentineKing rigs. The camera is panning in
    # from offstage; use his next stationary pose until the first talk cue.
    ('C6_4_1','valentineKing',5949,'MOVE2'): 'IDLE_D',
    ('C7_2_1','robin',3781,'E_STAND_A2_1'): '',
    ('C7_6_1','elfknight_B',9040,'STAND_A'): 'IDLE_A',  # MOVE_A at f9041
    ('E7_6_1','pooka03',20,'POINT'): '',  # same coordinates as dummy until IDLE_A
    ('B0_6_1','spot',5882,'WALK'): '',  # DUMMY light position
    # Placeholder poses overwritten by INIT/HIDE at frames 1–2, under the opening fade.
    **{('F0_1_5',name,0,'IDLE_A'):'' for name in
       ('gwendlyn_A','gwendlyn_B','blom','grizelda','geist_a','geist_c','effect','dummy')},
    ('F3_2_4','bugbear',0,'P_STAND2'): '',  # absent on the rig, INIT IDLE at 2872
    ('F4_1_5','drama_dummy',0,'APPEAL_A_TALK_2'): '',  # ABSORB_ON locator, no rig
    ('F5_1_1','robin_A',3573,'POINT'): '',  # second bird track supplies BIRD_1
    ('F6_2_3','dummy_A',0,'MOVE_A'): '',  # speech anchor, next INIT DUMMY
}


def intertitles(eid, frames):
    """Map the separate TXT paragraphs to G_Word's one reveal track per line."""
    raw = (OR/(eid+'.txt')).read_bytes()
    lines = raw[64:].rstrip(b'\0').decode('cp932').split('\0')
    require(len(lines) == struct.unpack_from('<I',raw,16)[0], eid)
    mbs = RIGS['g_word']
    section = parse_mbs(mbs.read_bytes(),mbs.name)['sect']
    obj, = [o for o in section['obj'] if o['name']==eid]
    base, *masks = tracks(section,obj)
    require(obj['main']==0 and base['time_sum']==frames-1, eid, frames)
    starts, n = [], 0
    for line in lines:
        starts.append(list(program(section,masks[n]))[1][0])
        n += 1 + line.count('\n')
    require(n==len(masks) and starts==sorted(set(starts)),eid,n)
    starts.append(base['time_sum'])
    return [[starts[i],starts[i+1]-starts[i],'word',i,re.sub(r'^@s\(3\)','',line).replace('\r','')]
            for i,line in enumerate(lines)]


def timeline(eid, stem, bank, wanted):
    area, sheet, cast = script(stem, eid)
    txt = (OR / (sheet+'.txt')).read_bytes()
    lines = txt[64:].rstrip(b'\0').decode('cp932').split('\0')
    require(len(lines) == struct.unpack_from('<I',txt,16)[0], sheet)
    path = RE / 'EventTxt' / (eid + '_16x9.ODB')
    raw = path.read_bytes()
    db = parse_odb(raw, str(path))
    pos = 0x50
    frames, = struct.unpack_from('<H',raw,0x32)
    actors, camera, cues, effects, overrides = [], [], [], [], []
    for obj in db['objects']:
        owner = obj['name']
        require(raw[pos:pos+4] == b'ODBT', eid, owner)
        pos += 64
        actions, colors = [], []
        if eid == TITLE and owner == 'op_press_start':
            # op_drama.ssb creates this screen overlay already active. The
            # only PRESS clip repeats until the ODB fades the overlay out.
            require({row['type'] for row in obj['records']}=={0,11},eid,owner)
            actions.append([0,0,3,0,0,16,'PRESS',''])
        if owner == 'camera':
            camera.append([0,0,'INIT',*obj['pos'],0,0,0,0])
        for r in obj['records']:
            rec = raw[pos:pos+128]
            pos += 128
            typ, t, dt = r['type'], r['frame'], r['dur']
            x, y = r['x'], r['y']
            args = list(struct.unpack_from('<4i',rec,48))
            if typ == 2:
                seq = r['seq']
                require(0 <= seq < len(lines), eid, sheet, seq)
                text = re.sub(r'@[a-zA-Z](?:\([^)]*\))?', '', lines[seq]).replace('\r','')
                cues.append([t, dt, owner, seq, text])
            elif owner == 'camera':
                if typ == 3 or r['name'] in ('MOVE','MOVE2','SCALE','SCALE2'):
                    camera.append([t,dt,'INIT' if typ == 3 else r['name'],x,y,*args])
            elif owner == 'dramaman':
                if typ == 12:
                    effects.append([t,dt,r['name'],*args])
            elif typ in (1,3,4,5,6,7,8,9,10,11):
                a,b = cstr(rec[64:88]),cstr(rec[88:112])
                if typ == 11:
                    # Independent colour/opacity keys. F6_2_3's BLACK plate
                    # would otherwise hide 13,508 frames of the cast.
                    require(all(0 <= x <= 255 for x in args), eid, owner, t, args)
                    colors.append([t,dt,*args])
                if typ == 9:
                    a = b = ''  # Hide does not consume either animation field.
                key = (eid,owner,t,a)
                if key in POSE_OVERRIDES:
                    a = POSE_OVERRIDES[key]
                    overrides.append([owner,t,key[-1],a])
                action = [t,dt,typ,x,y,rec[10],a,b]
                if typ == 6:
                    # MOVE2 actor keys, shared layout with the camera command.
                    require(rec[13] == 0xd6 and min(args[:2]) >= 0, eid, owner, t, args)
                    action.extend(args[:2])
                actions.append(action)
        if not actions:
            continue
        alias = cast[owner.lower()]
        rig = rig_name(alias)
        if alias == 'drama_dummy' and eid in {'F0_1_1', 'F4_1_1','F4_1_2','F4_1_3','F4_1_4','F4_1_5'}:
            require(all(not row[6] and not row[7] for row in actions), eid, owner)
            # This is the origin of ABSORB_ON, with no drawable pose.
            rig = 'dramaman'
        if eid == 'F6_1_2' and alias == 'area30_2':
            rig = 'record_area30_2'
        if eid == 'C7_2_1' and owner in ('paladin_B','paladin_E'):
            # Only the sibling guard rig contains the whole IDLE_D/E + ACT_A set.
            overrides.append([owner,0,rig,'elfknight_event01'])
            rig = 'elfknight_event01'
        if eid in ('C3_2_1', 'C3_4_1','F3_1_1','F5_1_1','F5_1_2') and rig == 'effect':
            # ORSD Effect has both F_EFFECT_B and F_BLIZZARD plus the smoke.
            overrides.append([owner,0,rig,'orsd_effect'])
            rig = 'orsd_effect'
        require(rig in RIGS or rig == 'orsd_effect', eid, owner, alias, rig)
        for row in actions:
            wanted[rig].update(name for name in row[6:8] if name)
        actors.append(dict(owner=owner, rig=rig, alias=alias, pos=obj['pos'], actions=actions))
        if colors:
            actors[-1]['colors'] = colors
    if eid==TITLE:
        audio = None
        require(area=='area77' and frames==6390 and
                [(e[2],e[3]) for e in effects if e[2].startswith('BGM')]==
                [('BGM',45),('BGM_CONTINUE',45)],eid,'title music')
    else:
        audio = eid if eid in ('F6_2_2_A','F6_2_2_B') else eid + '_0'
        require(audio in bank and (WEB/'audio'/bank[audio]).is_file(), audio)
    require(camera and actors and frames and bool(cues) == (eid not in NO_DIALOGUE), eid)
    expected = {k[1:] for k in POSE_OVERRIDES if k[0] == eid}
    require(expected <= {tuple(x[:3]) for x in overrides},eid,'stale pose overrides')
    result = dict(schema='odin-sphere-port/drama-scene@1',id=eid,script=stem,area=area,sheet=sheet,audio=audio,frames=frames,
                  camera=camera,effects=effects,actors=actors,cues=sorted(cues),overrides=overrides)
    if eid.startswith('G0_'):
        result['intertitles'] = intertitles(eid,frames)
    # Shared F-line ODBs can assign different actors to the same playcha slot.
    # Only these three branches change a visible rig. Keep one timeline/voice.
    alternates = {'F1_2_1': ('oswald',), 'F2_2_1': ('mercedes','velvet')}
    for n, hero in enumerate(alternates.get(eid,()),1):
        other_area, other_sheet, other = script(stem,eid,n)
        require((area,sheet)==(other_area,other_sheet) and
                {k for k in set(cast)|set(other) if cast.get(k)!=other.get(k)}=={'playcha'},eid,hero)
        rig = rig_name(other['playcha'])
        require(rig in RIGS and rig.startswith(hero if hero != 'velvet' else 'velbet'),eid,hero,rig)
        player, = [a for a in actors if a['owner']=='playcha']
        names = {name for row in player['actions'] for name in row[6:8] if name}
        require(names=={'CORPSE'},eid,hero,names)
        wanted[rig].update(names)
        result.setdefault('castVariants',{})[hero] = {'playcha':rig}
    return result


def stage(area, wanted):
    raw = (OR / (area+'.ard')).read_bytes()
    require(raw[:4]==b'OARE' and raw[32:36]==b'OSTG', area)
    width, = struct.unpack_from('<f',raw,52)
    pos = 32 + struct.unpack_from('<I',raw,40)[0]
    groups, plane = [], None
    for _ in range(struct.unpack_from('<I',raw,44)[0]):
        require(raw[pos:pos+4] == b'OLAN',area,pos)
        length, = struct.unpack_from('<I',raw,pos+8)
        px,py,count,floors,flags = struct.unpack_from('<ffHHH',raw,pos+16)
        require(length == 32+48*count+20*floors, area,pos,count,floors,length)
        if flags & 1:
            require(plane is None and count==0 and floors>0 and px==py==1,area,pos,'actor plane')
            plane = len(groups)
        parts = []
        for i in range(count):
            start = pos+32+i*48
            x,y,sx,sy,rz,mbp,ftp,idx = struct.unpack_from('<fffffHHH',raw,start)
            rig = cstr(raw[128+mbp*32:160+mbp*32]).split('.')[0].lower()
            tex = cstr(raw[128+ftp*32:160+ftp*32]).split('.')[0].lower()
            require(rig == tex and rig in ART, area, rig,tex)
            clip = str(idx)
            wanted[rig].add(clip)
            parts.append([rig,clip,x,y,sx,sy,rz,raw[start+28:start+32].hex()])
        if parts:
            groups.append(dict(px=px,py=py,flags=flags,parts=parts))
        pos += length
    require(plane is not None,area,'missing actor plane')
    return dict(schema='odin-sphere-port/drama-stage@1',area=area,width=width,groups=groups,actorPlane=plane)


def program(section, track):
    """Follow FMBS jumps. Prefix and post-loop keys aren't part of the playback."""
    rows = segments(section, track)
    first = track['time_start']
    k, elapsed = first, 0
    seen = {}
    while 0 <= k < len(rows) and k not in seen:
        seen[k] = elapsed
        row = rows[k]
        if row['frames']:
            yield elapsed, row
        elapsed += row['frames']
        if row['flags'] & 8 and not (row['flags'] & 4):
            k = -1
            break
        k = first + row['loop_id'] if row['flags'] & 4 else k+1
    require((elapsed,seen.get(k,-1)) == (track['time_sum'],track['time_once']), 'timing',track)


def bake(job):
    rig, names, verify = job
    if rig == 'orsd_effect':
        mbs = ART['effect']
        ftx = mbs.with_suffix('.ftx')
    elif rig in ART and rig not in RIGS:
        mbs = ART[rig]
        ftx = mbs.with_suffix('.ftx')
    else:
        mbs = RIGS[rig]
        ftx = mbs.with_name(mbs.stem[2:]+'.ftx')
    section = parse_mbs(mbs.read_bytes(),mbs.name)['sect']
    objects = {o['name']:o for o in section['obj'] if o['track_no']}
    if rig == "ring":
        # Explicit zero-track object, used to hide the prop before it appears.
        objects.update({o['name']:o for o in section['obj'] if o['name']=='DUMMY' and not o['track_no']})
    pool, poses, clips = {}, [], {}
    for name in names:
        obj = section['obj'][int(name)] if rig in ART and rig not in RIGS else objects[name]
        tt = tracks(section, obj)
        clip = dict(length=tt[obj['main']]['time_sum'] if tt else 0,tracks=[])
        for tr in tt:
            keys = []
            for start,row in program(section,tr):
                # A single pose/transform can be drawn in both directions.
                # Mirror in local coordinates before translating the track.
                code = (row['key_id'],row['trans_id'],row['flags'] & 1)
                if code not in pool:
                    pool[code] = len(poses)
                    poses.append(pose(section,row))
                keys.append([start,pool[code],row['in_key'] or row['in_trans']])
            if any(poses[k[1]] for k in keys):
                track = dict(length=tr['time_sum'],loop=tr['time_once'],keys=keys)
                if tr['time_once'] < 0 and row['flags'] & 8:
                    track['hideEnd'] = True
                clip['tracks'].append(track)
        clips[name] = clip
    used = {layer['tex'] for pose in poses for layer in pose}
    textures = {}
    path = OUT/rig
    if not verify:
        path.mkdir(parents=True, exist_ok=True)
    for i,t in enumerate(decode_texture(ftx.read_bytes())):
        if i not in used:
            continue
        require(t['img'], ftx, i)
        target = path/('%d.png'%i)
        with tempfile.NamedTemporaryFile(dir=None if verify else path,delete=False) as tmp:
            file = Path(tmp.name)
        try:
            write_png(file, t['w'], t['h'], t['img'])
            if verify:
                require(sha(file) == sha(target), target, 'PNG differs from decoded FTEX')
            else:
                file.replace(target)
        finally:
            file.unlink(missing_ok=True)
        textures[str(i)] = dict(file=target.name,w=t['w'],h=t['h'])
    require(set(map(int,textures))==used,rig,used)
    bundle = dict(schema='odin-sphere-port/drama-rig@1',source=mbs.name,clips=clips,poses=poses,textures=textures)
    json_file(rig+'/rig.json', bundle, verify)
    return len(names), len(poses), len(textures)


def chapters():
    """Only chain complete groups of same-chapter playback instructions."""
    table = {}
    for code in 'ABCDE':
        for number in range(1,8):
            chapter = code + str(number)
            table[chapter] = {}
            for kind,suffix in (('start','_2'),('boss','_4'),('end','_6')):
                stem = chapter + suffix
                raw = (OR/(stem+'.ssb')).read_bytes()
                order = [m[1].decode().upper() for m in re.finditer(
                    rb'\x0f\x80\0\0....([\w-]+)\.ODB\0', raw, re.S|re.I)]
                ids = [key for key in order if key.startswith(stem+'_')]
                require(ids,stem,'empty scene group')
                require(all(SCRIPTS.get(key)==stem for key in ids),stem,'incomplete group',ids)
                table[chapter][kind] = ids
    return table


def staff_lines(path, widths):
    """RE_StaffRoll TXT contains a timeline indexed by lines, including blank ones."""
    lines = []
    for raw in path.read_text(encoding='utf-8-sig').splitlines():
        line, glyphs = {}, []
        x, center, font, scale, pos = 0, None, 0, 1, 0
        while pos<len(raw):
            ch = raw[pos]
            if ch=='@':
                token = re.match(r'@([FISA])([0-9]+)|@([Cf])',raw[pos:])
                require(token is not None,path,pos)
                cmd = token[1] or token[3]
                num = int(token[2] or '0')
                if cmd=='F':
                    require(num<len(widths),path,num)
                    font = num
                elif cmd=='S':
                    scale = num/100
                elif cmd=='C':
                    center = x
                elif cmd=='A':
                    line['animation'] = num
                elif cmd=='I':
                    line['image'] = num
                elif cmd=='f':
                    line['finish'] = True
                pos += len(token[0])
                continue
            pos += 1
            # The parser indexes ASCII 0x20..0x7f and ignores non-ASCII
            # bytes. Preserve the author's full-width space as two spaces.
            index = ord(ch)-32 if ch!='\u3000' else 0
            require(0<=index<96,path,ch)
            if index:
                glyphs.append([font,index,x,scale])
            x += widths[font][index]*scale*(2 if ch=='\u3000' else 1)
        if glyphs:
            for g in glyphs:
                g[2] = round(g[2] - (x/2 if center is None else center),3)
            line['glyphs'] = glyphs
        lines.append(line)
    require([q['animation'] for q in lines if 'animation' in q]==list(range(6)) and
            {q['image'] for q in lines if 'image' in q}==set(range(12)),path)
    return lines


def staff_rolls(wanted,bank):
    # F6_2: the short route starts slot 111 before F6_2_2_A, keeping its
    # position at 807d. The complete route reaches 807d after F6_2_3.
    raw = (OR/'F6_2.ssb').read_bytes()
    require(struct.unpack_from('<3I',raw,0x704)==(0x8061,111,1) and
            struct.unpack_from('<2I',raw,0x780)==(0x8002,0x84) and
            struct.unpack_from('<2I',raw,0xd70)==(0x8002,0xa4) and
            struct.unpack_from('<I',raw,0x8c)[0]==struct.unpack_from('<I',raw,0xb8)[0]==0x807d and
            struct.unpack_from('<3I',raw,0x758)==(0x8017,60,0x8016),'F6_2 credit branch')
    exe=(CPK.parent/'vpk/eboot.bin').read_bytes()
    require(read_pairs(exe)[1][111][0]==410 and
            b'StaffRoll/RE_StaffRoll_True.txt' in exe and b'StaffRoll/RE_StaffRoll_Complete.txt' in exe,
            'unknown credit score')
    # These constants are from this build's cue substitution, credits player,
    # final-card timer and line positioning. Refuse to reuse them after any
    # change to those handlers.
    entry=eboot_extract.parse(exe)[3][0]
    require(entry['vaddr']==0x81000000,'unsupported title build')
    for start,end,digest in (
        (0x1838e8,0x18390a,'da01bac18920d759e70a066e6675bb080bf69593a6cec64cbf56ccf0a735bcab'),
        (0x45d8e6,0x45d952,'80ee08c02edb2669e514690b14564c51a721db9c021353897da713bae9dcde77'),
        (0x45e376,0x45e3e0,'f79af1aae24135333004c9142c3f4877f28cba05853b4c865d9e0c55b8d08c40'),
        (0x45e56e,0x45e622,'7b6ac1d29d5ed04cfc2015a07a3723c8df10ad1548bba171694202bee5ef6715'),
        (0x45d6dc,0x45d70c,'a86dc170b837da861a30d3195284868ecaa5cc7d38c8948f10a6bccba4fc310d'),
        (0x45e80e,0x45e894,'977fbd9a3f245e6477ae4623c6c825a9483d413c75c20e29e9511bfc61b1a4a0'),
    ):
        require(hashlib.sha256(exe[entry['file']+start:entry['file']+end]).hexdigest()==digest,
                'unknown staff roll',hex(start))
    _, tabs = acb_tables((CPK/'Odin2_BOOT/Sound/event.acb').read_bytes())
    audio = {c['cue_id']:c for c in cue_rows('event',tabs)}
    path = RIGS['staffroll']
    sec = parse_mbs(path.read_bytes(),path.name)['sect']
    widths=[]
    for i in range(6):
        obj = sec['obj'][i]
        require(obj['name']=='FONT_%02d'%i,path,i)
        tr, = tracks(sec,obj)
        chars = []
        for start,row in program(sec,tr):
            require(start==len(chars),obj,start)
            rect = sec['key'][row['key_id']]['rect']
            trn = sec['trans'][row['trans_id']]
            chars.append(rect[2]*trn['scale'][0]+trn['move'][0])
        require(len(chars)==96,path,i)
        widths.append(chars)
    # Object 30 (ANIME_06) is never addressed in either text.
    wanted['staffroll'].update(o['name'] for o in sec['obj'][:30] if o['track_no'])
    require(len(wanted['staffroll'])==26,path)
    part=(RE/'EventTxt/F6_2_2_A_16x9.ODB').read_bytes()
    lead=struct.unpack_from('<H',part,0x32)[0]+60
    # RE's SSB music player substitutes cue 414 for 410 at 0x811838f0.
    # A continuing stream supplies its position. Complete starts the new
    # credits player at zero with its initialized cue 413 (0x8145d8ee).
    for edition,number,fin,offset,hold in [('True',414,'fin2',lead,1800),('Complete',413,'fin3',0,2400)]:
        source='RE_StaffRoll_'+edition+'.txt'
        lines=staff_lines(RE/'StaffRoll'/source,widths)
        last, = [i for i,q in enumerate(lines) if q.get('finish')]
        wanted[fin].add(fin.upper())
        cue=audio[number]
        name=cue['name']
        require(name==('OS_M111_RE' if number==414 else 'OS_M112_RE') and
                (WEB/'audio'/bank[name]).is_file(),number,name)
        duration=int(cue['length_ms']*.06)-offset
        finish=round(duration*last/len(lines))
        require(0<finish<duration<=finish+hold,edition,duration,finish)
        yield dict(schema='odin-sphere-port/staff-roll@1',id='StaffRoll'+edition,source=source,
                   audio=name,audioOffset=offset,frames=finish+hold,scrollFrames=duration,
                   lines=lines,finish=finish,fin=fin)


def run(verify=False, workers=4, data_root=ROOT/'data/dump', web_root=ROOT/'data/web', title_only=False, staff_only=False):
    roots(data_root,web_root)
    wanted = defaultdict(set)
    entries = []
    rolls=[]
    if not title_only:
        bank = json.loads((WEB/'audio/runtime.json').read_bytes())['event']
        rolls=list(staff_rolls(wanted,bank))
    if not title_only and not staff_only:
        entries = [timeline(eid,SCRIPTS[eid],bank,wanted) for eid in sorted(SCRIPTS)]
        require(len(entries)==len(SCRIPTS), 'scene inventory')
    shots = [] if staff_only else [*entries,timeline(TITLE,'op_drama',{},wanted)]
    areas = sorted({row['area'] for row in shots})
    stages = [stage(name,wanted) for name in areas]
    print(len(shots),'ODB',len(rolls),'staff rolls',len(areas),'sets',len(wanted),'rigs',flush=True)
    jobs = [(name, sorted(names), verify) for name,names in wanted.items()]
    with ProcessPoolExecutor(max_workers=workers,initializer=roots,initargs=(data_root,web_root)) as pool:
        totals = list(pool.map(bake, jobs))
    for row in stages:
        json_file(row['area']+'.json',row,verify)
    for row in [*shots,*rolls]:
        json_file(row['id']+'.json',row,verify)
    if title_only or staff_only:
        print('verified' if verify else 'published', 'clips / poses / textures', *map(sum,zip(*totals)))
        return
    manifest = dict(schema='odin-sphere-port/drama@1',chapters=chapters(),
                    scenes=[{k:row[k] for k in ('id','frames','area','audio','script')} for row in entries])
    overlay = OUT/'subtitles.json'
    if overlay.is_file():
        translations = json.loads(overlay.read_bytes())
        require(translations.get('schema') == 'odin-sphere-port/drama-subtitles@1',overlay)
        require(set(translations['scenes']) <= set(SCRIPTS), overlay, 'unknown subtitle scene')
        for row in entries:
            local = translations['scenes'].get(row['id'])
            if local is not None:
                require(set(local)=={str(c[3])for c in row.get('intertitles',row['cues'])} and
                        all(isinstance(s,str) and s.strip() for s in local.values()),row['id'],'subtitle coverage')
        manifest['subtitles']='subtitles'
        manifest['subtitleHash']=sha(overlay)
    json_file('manifest.json',manifest,verify)
    print('verified' if verify else 'published',sum(len(e['actors']) for e in entries),'actors',
          sum(len(e['cues']) for e in entries),'cues, clips / poses / textures',*map(sum,zip(*totals)))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--verify', action='store_true')
    parser.add_argument('--workers', type=int, default=4)
    scope = parser.add_mutually_exclusive_group()
    scope.add_argument('--title-only', action='store_true')
    scope.add_argument('--staff-only', action='store_true')
    args = parser.parse_args()
    run(args.verify,args.workers,title_only=args.title_only,staff_only=args.staff_only)
