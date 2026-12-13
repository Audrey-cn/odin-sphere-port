#!/usr/bin/env python3
"""Bake tutorial movements from RE FMBS without altering the base character packs."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import struct
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bake_heroes import RIGS, actions as base_actions, mbs_dump, motion, require, schedule, write_json

SCHEMA = 'odin-sphere-port/techniques@1'


def actions(hero):
    actions = dict(DOUBLE_JUMP='JUMP2_1', DODGE='N_AVOID', AIR_DODGE='J_AVOID',
                   SLIDE='CC_ATTACK_A', CHARGE_START='CC_ATTACK_START')
    if hero != 'mercedes':
        _, ground, air = RIGS[hero]
        actions.update(ATTACK4=ground + ('4_A' if hero == 'velvet' else '4'),
                       AIR_ATTACK4=air + '4')
    if hero != 'velvet':
        actions['DOUBLE_JUMP_2'] = 'JUMP2_2'
    if hero in ('cornelius', 'oswald'):
        actions['DOUBLE_JUMP_3'] = 'JUMP2_3'
    if hero in ('gwen', 'oswald'):
        actions.update(UP_ATTACK='UU_ATTACK', AIR_UP_ATTACK='UJ_ATTACK',
                       DOWN_ATTACK='SKILL_H', DOWN_ATTACK_END='SKILL_H_END',
                       DASH_ATTACK='DASHATK_BEGIN', DASH_ATTACK_END='DASHATK_END')
    if hero == 'gwen':
        actions.update(GLIDE_START='GLIDE_1', GLIDE='GLIDE_2', GLIDE_END='GLIDE_END_J',
                       GLIDE_ATTACK_START='G_ATTACK_1', GLIDE_ATTACK='G_ATTACK_2',
                       GLIDE_ATTACK_RECOVER='G_ATTACK_3', GLIDE_ATTACK_END='G_ATTACK_5',
                       AIR_DASH_ATTACK='J_DASHATK_BEGIN', AIR_DASH_ATTACK_END='J_DASHATK_END')
        for suffix in ('', '2', '3'):
            actions['CHARGE' + suffix] = tuple('CC_ATTACK_B' + suffix + '_' + part
                                                for part in ('1', '2', '3', 'END'))
    elif hero == 'cornelius':
        actions.update(UP_ATTACK='UN_ATTACK_A', AIR_UP_ATTACK='UJ_ATTACK_A',
                       DASH_ATTACK='DASHATK_A', DASH_ATTACK2='DASHATK_B', DASH_ATTACK3='DASHATK_C',
                       DOWN_ATTACK='J_UNDER_ATTACK_1', DOWN_ATTACK_END='J_UNDER_ATTACK_END',
                       DOWN_THRUST='J_UNDER_ATTACK_B', GLIDE='SKILL_G',
                       SPIN='JUMPATTACK_S', SPIN_END='JUMPATTACK_S_END')
        for level in ('1', '2', '3'):
            actions['CHARGE' + ('' if level == '1' else level)] = tuple(
                'CC_ATTACK_B_' + level + part for part in ('', '_1', '_END'))
    elif hero == 'mercedes':
        actions.update(LOW_SHOT='U_ATTACK', LOW_SHOT_L='U_ATTACK_L',
                       FLIGHT='FLIGHT', FLY_IDLE='F_IDLE', FLY_MOVE='F_MOVE_2',
                       FLY_UP='F_UP_2', FLY_DOWN='F_DOWN_2', FLY_DASH_START='F_DASH_1',
                       FLY_DASH='F_DASH_2', FLY_DASH_END='F_DASH_END', FLY_DODGE='F_AVOID',
                       FLY_ATTACK='F_ATTACK', FLY_ATTACK_UP='F_ATTACK_U', FLY_ATTACK_DOWN='F_ATTACK_D')
    elif hero == 'oswald':
        actions.update(CHARGE='CC_ATTACK_B', CHARGE2='C_ABSORB',
                       GRAB_START='C_ABSORB_A1', GRAB_HOLD='C_ABSORB_A2',
                       GRAB_DRAIN='C_ABSORB_A3', GRAB_END='C_ABSORB_A4')
        for prefix in ('','B_'):
            for i,suffix in enumerate(('_START','','_END'),1):
                actions[prefix+'WARP'+suffix] = prefix+'JUMP3_'+str(i)
    elif hero == 'velvet':
        actions.update(UP_ATTACK='UN_ATTACK', AIR_UP_ATTACK='UJ_ATTACK',
                       ATTACK4_B='N_ATTACK4_B', DASH_ATTACK='DN_ATTACK', AIR_DASH_ATTACK='DJ_ATTACK',
                       CHARGE='CC_ATTACK_B', CHARGE2='C_ATTACK_C', CHARGE2_END='C_ATTACK_C_END_N',
                       DOWN_ATTACK_START='U_ATTACK1', DOWN_ATTACK='U_ATTACK2', DOWN_ATTACK_END='U_ATTACK3',
                       CHAIN_JUMP='JUMP3_1', CHAIN_JUMP_2='JUMP3_2')
    return actions


def warp_data(data_root, web_root, section, package):
    """Bind the actual state 107 dispatcher to FMBS, including early exits."""
    from bake_finale import IMAGE
    from bake_powers import immediate, jump, method
    from probe_movement import registry
    raw = (Path(data_root)/'vpk/eboot.bin').read_bytes()
    require(sha256(raw).hexdigest()==IMAGE,'unexpected RE executable')
    vtable = 0x817c8144
    require(method(raw,vtable,0x300)==0x8131ca42 and
            method(raw,vtable,0x798)==0x8131ca4e and
            method(raw,vtable,0x1cc)==0x8131697e,'Oswald warp methods')
    settings = {index:(key,value) for group,_,index,key,value,_ in registry(data_root)
                if group=='OSWALD'}

    def setting(pc,name):
        key,value = settings[immediate(raw,pc)]
        require(key==name,'warp parameter',hex(pc),key)
        return value

    def high_float(pc):
        # MOVT Rd,#hi following MOVS Rd,#0.
        a,b = struct.unpack_from('<HH',raw,pc-0x81000000+0x10e0)
        require(a&0xfbf0==0xf2c0,'MOVT',hex(pc))
        hi = (a&15)<<12 | (a&0x400)<<1 | (b>>12&7)<<8 | (b&255)
        return struct.unpack('<f',struct.pack('<I',hi<<16))[0]

    index = [immediate(raw,pc) for pc in (0x8131cb20,0x8131cc32,0x8131d374)]
    require(index==[27,28,29] and immediate(raw,0x8131cd48)==index[1],'Oswald JUMP3')
    alternate = [immediate(raw,jump(raw,0x8131650c,i)) for i in index]
    require(alternate==[241,242,243],'Oswald alternate JUMP3')

    def stages(prefix, ids):
        result = {}
        for i,suffix in zip(ids,('_START','','_END')):
            name = prefix+'WARP'+suffix
            clip,hit = package['anims'][name],package['actions'][name]
            obj = section['obj'][i]
            require(obj['name']==clip['object']==hit['object'],name,i)
            tracks = section['track'][obj['track_id']:obj['track_id']+obj['track_no']]
            stops = [t+r['frames'] for tr in tracks for t,r in schedule(section,tr)
                     if r['flags']&0x2000]
            if not suffix:
                require(not stops and clip['loopStart']==12 and clip['frames']==66,name)
                continue
            stop, = stops
            require(0<stop<=clip['frames'],name,'action end')
            clip['endFrame'] = hit['endFrame'] = result[suffix[1:].lower()] = stop
            if suffix=='_START':
                # 8131cb68 calls 812db568 for vertex 0 of flag 16.
                mark, = [(s,b) for s in hit['segs'] for b in s['boxes'] if b['flags']==16]
                seg,box = mark
                require(seg['start']==stop-1 and seg['f']==1,name,'warp anchor timing')
                result['enter'] = box['poly'][0]
        return result

    result = stages('',index)
    result['berserk'] = stages('B_',alternate)
    result['exit'] = [high_float(0x8131d316),high_float(0x8131d336)]
    # The held-jump input (0x3c) compares parent 0x35's consecutive
    # frame count with the threshold stored at +0xb0 by the constructor.
    require(immediate(raw,0x813c4094)==0x35 and immediate(raw,0x813c40c0)==0x3c
            and method(raw,0x817e433c,0xc)==0x813c0320,'held jump command')
    result['hold'] = immediate(raw,0x813c40b8)
    result.update(x=setting(0x8131cc62,'WARP_MOVE_X'),y=setting(0x8131cc6e,'WARP_MOVE_Y'),
                  time=setting(0x8131ccb0,'WARP_TIME'))
    upgrade = dict(id=immediate(raw,0x8131cb9e),deg=setting(0x8131ced2,'WARP2_DEG'),
                   max=setting(0x8131cd7a,'WARP2_MAXSPEED'),min=setting(0x8131cd86,'WARP2_MINSPEED'),
                   accel=setting(0x8131cd92,'WARP2_ACCEL'),decel=setting(0x8131cd9e,'WARP2_DECEL'),
                   time=setting(0x8131d2b8,'WARP2_TIME'))
    growth = json.loads((Path(web_root)/'growth/manifest.json').read_bytes())
    ability, = [a for a in growth['heroes']['oswald']['nodes'] if a['id']==upgrade['id']]
    require(ability['kind']=='ability' and ability['english']=='SHADOW TRIP','warp upgrade')
    result['upgrade'] = upgrade
    return result


def clip_pair(data, section, objects, source):
    if isinstance(source, str):
        return motion(data, section, objects[source])
    # Play one authored pass of each release phase. Preserve the exact cut
    # points and raw loop positions for later control by the state machine.
    clips, hits, parts = [], [], []
    start = 0
    for name in source:
        clip, hit = motion(data, section, objects[name])
        parts.append(dict(start=start, **{k: v for k, v in clip.items() if k != 'segs'}))
        clips.extend(clip['segs'])
        for seg in hit['segs']:
            hits.append(dict(seg, start=start + seg['start'], i=len(hits)))
        start += clip['frames']
    meta = dict(object='+'.join(source), frames=start, timeSum=start, loopStart=-1,
                track=parts[0]['track'], main=parts[0]['main'], parts=parts)
    return dict(meta, segs=clips), dict(meta, segs=hits)


def berserk_data(data_root, web_root, section, data, base, package, used):
    """Follow the RE alternate object dispatch and tagged animation exits."""
    import bake_phozons as ph
    from probe_attack_rates import oswald_rates
    from bake_finale import IMAGE
    from bake_powers import half, immediate, jump, method, normalize, speed
    from probe_movement import registry
    raw = (Path(data_root)/'vpk/eboot.bin').read_bytes()
    require(sha256(raw).hexdigest()==IMAGE and
            method(raw,0x817c8144,0x5b4)==0x8159b980 and
            method(raw,0x817c8144,0x508)==0x8159ba0c, 'Oswald power methods')
    settings = {index:(key,value) for group,_,index,key,value,_ in registry(data_root)
                if group=='OSWALD'}

    def setting(pc, name):
        k,v = settings[immediate(raw,pc)]
        require(k==name,hex(pc),name,k)
        return v

    # 0x81315a88 MOVT r3,#0x42c8, stored on the actor at +0x1f90.
    require(half(raw,0x81315a88)==0xf2c4 and half(raw,0x81315a8a)==0x23c8,'rage max')
    maximum = struct.unpack('<f',struct.pack('<I',0x42c80000))[0]
    gauge = dict(max=maximum, charge=setting(0x8131d518,'BERSERK_CHARGE_TIME'),
                 hit=setting(0x81317620,'BERSERKPOWER_ADD_PER_ATTACKHIT'),
                 tutorial=speed(raw,0x8131763a),
                 guard=setting(0x81317802,'BERSERKPOWER_ADD_PER_GUARD'),
                 hurt=setting(0x81317852,'BERSERKPOWER_ADD_PER_DAMAGED'),
                 eclipse=setting(0x8131797c,'BERSERKPOWER_ADD_PER_ECLIPSE'),
                 drain=setting(0x81317de2,'BERSERKPOWER_REDUCE'))
    growth = json.loads((Path(web_root)/'growth/manifest.json').read_bytes())
    nodes = {a['id']:a for a in growth['heroes']['oswald']['nodes']}
    extend = nodes[immediate(raw,0x81317df6)]
    flash = nodes[immediate(raw,0x8131d424)]
    require(extend['english']=='RAGE EXTEND' and flash['english']=='BANISHMENT','rage skills')
    gauge.update(extend=extend['id'],flash=flash['id'],
                 bonus=[lvl['params'][0] for lvl in extend['levels']])
    for tag,pc,english in [('recover',0x81322c1c,'DARKNESS CHARGE'),
                           ('resist',0x812cc0bc,'DARKNESS RESIST'),
                           ('armor',0x812cd5d8,'DARKNESS ARMOR')]:
        skill = nodes[immediate(raw,pc)]
        require(skill['english']==english and len(skill['levels'])==1,tag,english)
        gauge[tag] = skill['id']
        if tag!='resist':
            gauge[tag+'Percent'] = skill['levels'][0]['params'][0]
    gauge['grab'] = dict(speed=setting(0x81319478,'CHARGEATK_START_MOVE_X'),
                         decel=setting(0x8131948c,'CHARGEATK_GENSOKU_X'),
                         dash=setting(0x813194b6,'CHARGEATK_DASHTIME'),
                         hitDecel=setting(0x81319514,'CHARGEATK_HIT_GENSOKU_X'),
                         missDecel=setting(0x813197be,'CHARGEATK_FAILURE_GENSOKU_X'),
                         releaseX=setting(0x813196c2,'CHARGEATK_HOLD_RELEASE_X'),
                         releaseY=setting(0x813196ce,'CHARGEATK_HOLD_RELEASE_Y'),
                         time=setting(0x81319592,'CHARGEATK_ABSORB_TIME'),
                         until=setting(0x813195ae,'CHARGEATK_ABSORB_SHOTCREATE_TIME'),
                         interval=setting(0x8131959e,'CHARGEATK_ABSORB_SHOTCREATE_INTERVAL'),
                         rapid=setting(0x813195ce,'CHARGEATK_ABSORB_SHOTCREATE_INTERVAL_RENDA'),
                         percent=setting(0x8131962c,'CHARGEATK_HIT_ADD_BERSERK_RATE'))
    gauge['dash'] = dict(speed=setting(0x81319934,'B_CHARGEATK_START_SPEED'),
                         friction=setting(0x81319940,'B_CHARGEATK_START_GENSOKU_V'),
                         stay=setting(0x81319958,'B_CHARGEATK_STAY_SPEED'),
                         time=setting(0x8131994c,'B_CHARGEATK_DASHTIME'),
                         endFriction=setting(0x81319968,'B_CHARGEATK_END_GENSOKU_V'),
                         turn=setting(0x81319eaa,'B_CHARGEATK_HOMINGANG'))
    gauge['physics'] = {name:setting(0x81310000+pc,'B_'+name) for pc,name in (
        (0x7a36,'MOVE_ACC'),(0x7a58,'MOVE_SPD_MAX'),(0x7a7a,'JUMP_START_SPD_X'),
        (0x7aac,'JUMP_START_SPD_Y_LAND'),(0x7ab6,'JUMP_START_SPD_Y_AIR'),
        (0x7aea,'JUMP_RISE_GRV'),(0x7b0c,'JUMP_FALL_GRV'),
        (0x7b2e,'SLIDING_SPD'),(0x7b50,'SLIDING_FLC'))}

    obj = section['obj']
    index = {v['name']:i for i,v in enumerate(obj) if v['track_no']}
    clips = {key:immediate(raw,pc) for key,pc in (
        ('BERSERK_CHARGE',0x8131d544),('BERSERK_START',0x8131d610),('BERSERK_END',0x8131d730),
        ('B_CHARGE2',0x81319be2),('B_CHARGE2_END_A',0x8131ad2a),('B_CHARGE2_END_B',0x8131ad18))}
    require(list(clips.values())==[210,211,212,299,300,301],'rage transitions')
    clips.update(GRAB_RECOVER_C=immediate(raw,0x81319760),
                 GRAB_RECOVER=immediate(raw,0x81319750),
                 GRAB_MISS=immediate(raw,0x813197ba),
                 GRAB_MISS_END_C=immediate(raw,0x8131982e),
                 GRAB_MISS_END=immediate(raw,0x8131981e))
    require(list(clips.values())[-5:]==[131,132,133,134,135],'grab exits')
    for tag,pc in (('CHARGE2',0x81319470),('GRAB_START',0x81319500),
                   ('GRAB_DRAIN',0x81319576),('GRAB_END',0x813196fc)):
        source = obj[immediate(raw,pc)]
        require(source['name']==package['anims'][tag]['object'],tag,'grab state')
        tracks = section['track'][source['track_id']:source['track_id']+source['track_no']]
        stops = [pos+r['frames'] for tr in tracks for pos,r in schedule(section,tr) if r['flags']&0x2000]
        if tag in ('GRAB_START','GRAB_END'):
            stop, = stops
            package['anims'][tag]['endFrame'] = package['actions'][tag]['endFrame'] = stop
        else:
            require(not stops,tag,'unexpected stop')
    # The game converts combat objects 0..209 through this TBH. The story
    # WALK/WALK_END objects lie outside the table and are not B_WALK.
    names = {k:v['object'] for k,v in base['anims'].items()}
    names.update(TURN='TURN',RUN_BRAKE='MOVE_END_C')
    names.update(actions('oswald'))
    names.update({k:k for k in ph.NAMES})
    aliases = {}
    for key,name in names.items():
        i = index[name]
        if i>209:
            continue
        target = jump(raw,0x8131650c,i)
        if target==0x8131697c:
            continue
        alt = immediate(raw,target)
        require(obj[alt]['name'].startswith('B_'),key,alt)
        aliases[key] = tag = 'B_'+key
        if tag in package['anims']:
            require(package['anims'][tag]['object']==obj[alt]['name'],key,alt)
        else:
            clips[tag] = alt
    require(len(aliases)==44,'unexpected alternate object count',len(aliases))
    gauge['aliases'] = aliases
    # Locate phozon points with the same layer IDs as the base player.
    ids = struct.unpack_from('<2i',raw,0x800100+0x36160+8*list(ph.TABLES).index('oswald'))
    attack = {211,259,263,277,278,279,280,284,289,291,295,299,310,311,312,313,317,357}
    for tag,i in clips.items():
        source = obj[i]
        normalize(section,source)
        clip,hit = motion(data,section,source)
        tracks = section['track'][source['track_id']:source['track_id']+source['track_no']]
        stops = [pos+r['frames'] for tr in tracks for pos,r in schedule(section,tr) if r['flags']&0x2000]
        if stops:
            require(0<min(stops)<=clip['frames'],tag,'action end')
            clip['endFrame'] = hit['endFrame'] = min(stops)
        if i in (211,212):
            gauge['start' if i==211 else 'end'] = clip['endFrame']
        require(len(clip['segs'])==len(hit['segs']),tag,'segment count')
        frame,active = 0,False
        for j,(seg,collision) in enumerate(zip(clip['segs'],hit['segs'])):
            require(seg['f']==collision['f']>0 and collision['start']==frame and
                    collision['i']==j and seg['layers'] and sum(seg['counts'])==len(seg['layers']),
                    tag,frame,'pose timing')
            roles = {b['role'] for b in collision['boxes']}
            require(('hurt' in roles)==(i not in (289,357,358)),tag,frame,'unexpected body')
            active |= 'hit' in roles
            used.update(q['tex'] for q in seg['layers'])
            if tag[2:] in ph.NAMES or tag[2:] in base['anims']:
                points = ph.anchors(data,section,seg['times'],ids,None)
                require(points,tag,frame,'no psypher')
                seg['phozonPoints'] = points
            frame += seg['f']
        require(frame==clip['frames']==hit['frames'] and active==(i in attack),tag,'duration or hit')
        package['anims'][tag],package['actions'][tag] = clip,hit
    gauge['rates'] = oswald_rates(raw,settings)
    return gauge


def build(hero, data_root, web_root):
    name = 'RESD_' + RIGS[hero][0] + '.mbs'
    data = (Path(data_root) / 'cpk/Odin2_RE/Character' / name).read_bytes()
    section = mbs_dump.parse_mbs(data, name)['sect']
    objects = {o['name']: o for o in section['obj'] if o['track_no']}
    base_path = Path(web_root) / 'heroes' / hero
    base = json.loads((base_path / (hero + '.json')).read_bytes())
    require(base['src'] == name and base['fps'] == 60, hero, 'base rig')
    if hero != 'mercedes':
        # The first three slots in Mercedes's pack are aim directions.
        for key, source in base_actions(hero).items():
            if key.startswith(('ATTACK', 'AIR_ATTACK')):
                require(base['anims'][key]['object'] == source, hero, key, 'combo family')
    if hero == 'velvet':
        # These tracks stop at 0x28. Their following 0x820 sentinel
        # is excluded by the authored duration (80, 43 and 24 frames).
        for obj, index in [('JUMP3_1', 0), ('C_ATTACK_C', 3), ('U_ATTACK3', 3)]:
            track = section['track'][objects[obj]['track_id'] + index]
            end = track['time_id'] + track['time_no']
            rows = section['time'][track['time_id']:end]
            require(track['time_start'] == 0 and track['time_once'] == -1 and
                    rows[-2]['flags'] == 0x28 and rows[-1]['flags'] == 0x820 and
                    sum(row['frames'] for row in rows[:-1]) == track['time_sum'],
                    hero, obj, 'unexpected chain terminator')
            track['time_no'] -= 1
    anims, hits = {}, {}
    used = set()
    for key, source in actions(hero).items():
        clip, hit = clip_pair(data, section, objects, source)
        require(len(clip['segs']) == len(hit['segs']), hero, key, 'segment count')
        frame, active = 0, False
        for i, (seg, collision) in enumerate(zip(clip['segs'], hit['segs'])):
            require(collision['i'] == i and seg['f'] == collision['f'] > 0 and
                    collision['start'] == frame, hero, key, frame, 'collision timing')
            require(seg['layers'] and sum(seg['counts']) == len(seg['layers']),
                    hero, key, frame, 'incomplete pose')
            roles = {b['role'] for b in collision['boxes']}
            require('hurt' in roles, hero, key, frame, 'missing body')
            active |= 'hit' in roles
            used.update(q['tex'] for q in seg['layers'])
            frame += seg['f']
        require(frame == clip['frames'] == hit['frames'], hero, key, 'duration')
        attack = key in {'ATTACK4', 'ATTACK4_B', 'AIR_ATTACK4', 'SLIDE', 'CHARGE',
                         'CHARGE2', 'CHARGE2_END', 'CHARGE3', 'UP_ATTACK',
                         'AIR_UP_ATTACK', 'DASH_ATTACK', 'DASH_ATTACK2', 'DASH_ATTACK3',
                         'AIR_DASH_ATTACK', 'DOWN_ATTACK', 'DOWN_ATTACK_END', 'DOWN_THRUST',
                         'SPIN', 'GLIDE_ATTACK', 'GLIDE_ATTACK_RECOVER', 'GLIDE_ATTACK_END',
                         'CHAIN_JUMP'}
        require(active == (attack or (hero == 'cornelius' and key in ('CHARGE_START', 'GLIDE'))),
                hero, key, 'unexpected hit window')
        anims[key], hits[key] = clip, hit
    result = dict(schema=SCHEMA, src=name, fps=60, anims=anims, actions=hits)
    if hero=='oswald':
        result['warp'] = warp_data(data_root, web_root, section, result)
        result['berserk'] = berserk_data(data_root,web_root,section,data,base,result,used)
    from bake_guard import extend
    extend(hero,data_root,data,section,base_path,base,result)
    for slot in used:
        require(0 <= slot < len(base['textures']) and base['textures'][slot] and
                (base_path / base['textures'][slot]['file']).is_file(), hero, slot, 'missing texture')
    return result


def verify(data_root='data/dump', web_root='data/web'):
    counts = dict(heroes=0, actions=0, segments=0, frames=0)
    for hero in RIGS:
        path = Path(web_root) / 'techniques' / (hero + '.json')
        package = json.loads(path.read_bytes())
        require(package == build(hero, data_root, web_root), hero, 'technique source mismatch')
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
        folder = Path(args.web_root) / 'techniques'
        folder.mkdir(exist_ok=True)
        for hero in RIGS:
            package = build(hero, args.data_root, args.web_root)
            write_json(folder / (hero + '.json'), package)
            print(hero, {key: clip['frames'] for key, clip in package['anims'].items()})
