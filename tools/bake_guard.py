"""Extend the RE technique pack with the state 17/18 FMBS timelines."""
from hashlib import sha256
from pathlib import Path

from bake_heroes import motion, require, schedule
from bake_powers import IMAGE, TABLES, half, immediate, jump, method, validate_poses
from probe_movement import registry


# Player +1c0 handles native commands 0x2710 through 0x2762. Offsets are
# relative to the TBH branch target, not guessed from the FMBS names.
# Pair order: ground, air. The last two offsets select turn and landing.
CASES = {
    'gwen':      (0x812fde20, (36,40), (52,44), (16,4), (16,4),  0, 32),
    'cornelius': (0x812f34f4, (36,40), (52,44), (16,4), (16,4),  0, 32),
    'mercedes':  (0x81308d36, (16,8),  (16,8),  (16,8), (16,8), 16, None),
    'oswald':    (0x81316032, (48,52), (56,48), (16,4), (16,4), 16, 44),
    'velvet':    (0x8134923e, (56,60), (52,44), (16,4), (20,8),  0, 52),
}


def sources(raw, hero):
    table, *offsets, turn, land = CASES[hero]
    vt = TABLES[hero][0]
    for state, slot, target in [(17,0x294,0x812de846), (18,0x298,0x813316da)]:
        branch = jump(raw,0x812d8ec0,state)
        require(half(raw,branch+4)&4095 == slot and method(raw,vt,slot)==target,
                hero, 'guard state', state)
    # Mercedes's +fc thunk also calls the shared 81337394.
    require(method(raw,vt,0xfc)==(0x8130b308 if hero=='mercedes' else 0x81337394) and
            half(raw,table-4)==0xe8df, hero, 'guard dispatcher')
    commands = [immediate(raw,x) for x in
                (0x8133754e,0x813376d6,0x812de966,0x81337830,0x81337672)]
    require(commands==[0x272f,0x2730,0x2731,0x2732,0x2739], 'guard clip calls')
    start, idle, hit, end, reverse = [jump(raw,table,c-0x2710) for c in commands]
    result = {}
    for branch, pair, key in zip((start,idle,hit,end),offsets,
                                 ('GUARD_START','GUARD','GUARD_HIT','GUARD_END')):
        result[key] = immediate(raw,branch+pair[0])
        result['AIR_'+key] = immediate(raw,branch+pair[1])
    result['GUARD_TURN'] = immediate(raw,reverse+turn)
    if land is not None:
        result['GUARD_LAND'] = immediate(raw,start+land)
    if hero=='velvet':
        result['GUARD_LAND_END'] = immediate(raw,end+34)
    return result


def extend(hero, data_root, data, section, base_path, base, package):
    raw = (Path(data_root)/'vpk/eboot.bin').read_bytes()
    require(sha256(raw).hexdigest()==IMAGE,'unknown RE guard program')
    settings = {i:(k,v) for group,_,i,k,v,_ in registry(data_root) if group=='PLAYER'}
    require([settings[immediate(raw,a)] for a in
             (0x813374c4,0x813374b6,0x81329a80,0x81329aa8)] ==
            [('GUARD_RISE_GRV',.7),('GUARD_FALL_GRV',.7),
             ('GUARD_NEUTRAL_ONLY',0),('AIRGUARD_NEUTRAL_ONLY',1)], 'guard parameters')
    names = dict(GUARD_START='GUARD', GUARD='G_IDLE', GUARD_TURN='G_TURN',
                 GUARD_HIT='G_KNOCKBACK', GUARD_END='GUARD_END',
                 AIR_GUARD_START='J_GUARD', AIR_GUARD='JG_IDLE',
                 AIR_GUARD_HIT='JG_KNOCKBACK', AIR_GUARD_END='J_GUARD_END' +
                 ('_J' if hero in ('cornelius','velvet') else ''),
                 GUARD_LAND='JUMP_END_G', GUARD_LAND_END='J_GUARD_END_N')
    ids = sources(raw,hero)
    if hero=='oswald':
        for key,idx in list(ids.items()):
            tag = 'B_'+key
            ids[tag] = immediate(raw,jump(raw,0x8131650c,idx))
            names[tag] = 'B_'+names[key]
            package['berserk']['aliases'][key] = tag
    added = {}
    for key,index in ids.items():
        obj = section['obj'][index]
        require(obj['name']==names[key], hero,key,index,obj['name'])
        # Both standing idle clips were already part of the original bake.
        if key in ('GUARD','B_GUARD'):
            old = base if key=='GUARD' else package
            require(old['anims'][key]['object']==obj['name'], hero,key,'idle')
            continue
        tracks = section['track'][obj['track_id']:obj['track_id']+obj['track_no']]
        markers = [[p+r['frames'] for p,r in schedule(section,t) if r['flags']&0x2000]
                   for t in tracks]
        # 812cf126 checks the object end flag. Several motion tails loop
        # or hold beyond this point. Some put the flag on a separate track.
        ends = markers[obj['main']] or sorted({t for row in markers for t in row})
        if key.endswith('AIR_GUARD'):
            require(not ends, hero,key,'idle with terminal event')
            stop = None
        else:
            require(len(ends)==1 and 0 < ends[0] <= tracks[obj['main']]['time_sum'],
                    hero,key,'end flag',ends)
            stop = ends[0]
        clip, hit = motion(data,section,obj,limit=stop)
        require(clip['frames']==sum(s['f'] for s in hit['segs']) and
                len(clip['segs'])==len(hit['segs']),hero,key,'timing')
        for seg, boxes in zip(clip['segs'],hit['segs']):
            roles = {b['role'] for b in boxes['boxes']}
            require(seg['f']==boxes['f']>0 and 'hurt' in roles and 'hit' not in roles,
                    hero,key,boxes['start'],'guard pose')
        added[key] = package['anims'][key] = clip
        package['actions'][key] = hit
    validate_poses(hero,base_path,base['textures'],added)
