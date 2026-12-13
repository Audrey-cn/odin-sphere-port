#!/usr/bin/env python3
"""Verify the two Mercedes shooting rooms, reuse extra and export FMBS motion sidecars."""
import argparse
from collections import Counter
import json
from pathlib import Path
import struct
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'tools'))
import bake_foes_extra as extra
import bake_heroes as bh
from bake_heroes import require, sha
from bake_powers import IMAGE, immediate
import enemy_arrange
from probe_movement import number, registry as movement_registry

# SH registration -> extra registration for the same SD MBS+FTX pair and ObjName ID.
# Conditions are distinct even when the same resources are assigned.
BINDINGS = {
    '91:0': ('elemental_b', 250), '91:1': ('elemental_f', 251),
    '92:0': ('salamander', 252), '92:1': ('salamander2', 253),
    '93:0': ('goblin', 254), '93:1': ('redcaps', 255),
    '94:0': ('volcane', 256), '95:0': ('elemental_b', 257),
    '96:0': ('vulcan', 258), '96:1': ('vulcan', 259),
    '101:0': ('battleship', 264), '101:1': ('battleship', 265),
    '102:0': ('gyrodwarf', 266), '102:1': ('gyrodwarf', 267),
    '103:0': ('dwarf', 268), '104:0': ('warrior', 269),
    '105:0': ('valkyie_light', 270), '105:1': ('valkyie', 271),
}
SOURCES = {key:(rig, skin or rig) for key,rig,skin,_ in extra.SOURCES}
ROOMS = {132: ('6_Volkenon_ARRANGE21', 288, 40, 29, 41), 162: ('7_Valentine_ARRANGE53', -96, 27, 17, 17)}
COMMANDS = {'SCROLLSPD', 'VULCAN_APPEAR01', 'VULCAN_APPEAR02', 'VULCAN_APPEAR03', 'LAVA_SHOT'}
# Source names are retained verbatim. Source availability does not imply a particular AI order.
CLIPS = {
    'Elemental': 'B_COME B_MOVE_1A B_MOVE_1B B_MOVE_END',
    'Salamander': ('SHOOT_1 SHOOT_2A SHOOT_2B SHOOT_3 FIRE_SHOT FIRE_SHOT_BREAK '
                   'BREATH_1 BREATH_2 BREATH_3 BREATH_2_B BREATH_3_B JUMP_2 JUMP_3'),
    'Vulcan': ('DASH_ATTACK_START DASH_ATTACK_B1 DASH_ATTACK_B2 DASH_ATTACK_B3 DASH_ATTACK_B_END '
               'BACK_1A BACK_1B BACK_2 BACK_END BACK_STEP_1 BACK_STEP_2 BACK_STEP_3 '
               'CALL_1 CALL_2 CALL_3 CALL_4 ATTACK_B1 ATTACK_B2_A ATTACK_B2_A_END '
               'ATTACK_B2_B ATTACK_B2_B_END ATTACK_C1 ATTACK_C3 ATTACK_B_SHOT ATTACK_D_SHOT '
               'DIE_2 DIE_3'),
    'Battleship': ('FLAMETHROWER_IDLE FLAMETHROWER_KNOCKBACK1 FLAMETHROWER_BLOWDOWN '
                   'FLAMETHROWER_IDLE2 FLAMETHROWER_UP FLAMETHROWER_DOWN EFFECT_FIRE_A '
                   'EFFECT_THUNDER_1 EFFECT_ROCKET_2 EFFECT_CANNON_A_2'),
    'GyroDwarf': ('DINGHY_A_IDLE_START_B DINGHY_A_IDLE_START_C DINGHY_B_IDLE_START_A '
                  'DINGHY_B_IDLE_START_C DINGHY_C_IDLE_START_A DINGHY_C_IDLE_START_B '
                  'DINGHY_B_ATTACK_A1 DINGHY_B_ATTACK_B1 DINGHY_C_ATTACK_A1 DINGHY_C_ATTACK_B1 '
                  'DINGHY_A_ATTACK_A1 DINGHY_A_ATTACK_B1 DINGHY_A_ATTACK_B2 DINGHY_A_MOVE_B_2 '
                  'DINGHY_B_IDLE DINGHY_B_MOVE_A_2 DINGHY_B_ATTACK_A2 DINGHY_B_ATTACK_B2 '
                  'DINGHY_B_KNOCKBACK DINGHY_C_IDLE DINGHY_C_MOVE_A_2 DINGHY_C_ATTACK_A2 '
                  'DINGHY_C_ATTACK_B2 DINGHY_C_KNOCKBACK EFFECT_BOMB EFFECT_CANNON_B_2'),
    'Warrior': ('JUMP_2 JUMP_3 JUMP_UP JUMP_DOWN ATTACK_C_1 ATTACK_C_2 ATTACK_C_3 ATTACK_D_1 ATTACK_D_2'),
    'Valkyie': ('GLIDE_1 GLIDE_2 GLIDE_3 GLIDE_4 GLIDE_5 GLIDE_6 GLIDE_7 '
                'GLIDEATTACK_1 GLIDEATTACK_2 GLIDEATTACK_3_A GLIDEATTACK_3_B MOVE_B_2'),
}


def registry(image):
    """Independent rerun of the constructor and variant tables via optional Capstone."""
    import capstone
    from capstone import arm
    import eboot_extract
    import enemy_registry as er
    raw = image.read_bytes()
    start = eboot_extract.parse(raw)[3][0]
    require(start['vaddr'] == 0x81000000, 'expected PCSG00524')
    code = raw[start['file']:start['file']+start['filesz']]
    cs = capstone.Cs(capstone.CS_ARCH_ARM, capstone.CS_MODE_THUMB)
    cs.detail = cs.skipdata = True
    mb, ft, ids = (er.lookup_tables(code, cs, er.registrations(code, cs, arm, **options))
                   for options in ({}, {'texture':True}, {'name_id':True}))
    found = {f'{i}:{v}' for npc,i,v in mb if not npc and (91 <= i <= 96 or 101 <= i <= 105)}
    require(found == BINDINGS.keys(), 'registration keys', found ^ BINDINGS.keys())
    for pair,(suffix,num) in BINDINGS.items():
        k = (False, *map(int, pair.split(':')))
        rig, skin = SOURCES[suffix]
        require((mb[k],ft[k],ids[k]) == (f'character/RESD_{rig}.mbs',f'character/SD_{skin}.ftx',num),
                pair, mb[k],ft[k],ids[k])
        print(pair,mb[k],ft[k],'ObjName',num)


def parameters(dump):
    """Locate each whole DRG section in PATCH1, without assuming equal indices."""
    folder = dump/'cpk/Odin2_RE/DbReg'
    db = (folder/'DbRegDb.drg').read_bytes()
    old = (folder/'DbReg.drg').read_bytes()
    patch = (dump/'cpk/Odin2_PATCH1_RE/DbReg/DbReg.drg').read_bytes()
    require(all(b[:4] == b'DRG\0' for b in (db,old,patch)), 'DRG magic')
    num,count,_,first,table = struct.unpack_from('<5I',db,4)
    require(first+144*num == table and table+208*count == len(db),'DRG layout')
    groups = {'SHSTAGE':0x60b, 'SHBATTLESHIP':0xf6d, 'MERCEDES':0x33d, 'PLAN':0x19b6,
              'GYRODWARF':0xf7f,'VALKYRIE':0x13f0,'ELEMENTAL':0xcb9,'VOLCANE':0x1245}
    result = {}
    for pos in range(first,table,144):
        name = db[pos+80:pos+112].split(b'\0')[0].decode()
        if name not in groups:
            continue
        n,start = struct.unpack_from('<II',db,pos)
        rows = [db[table+i*208:table+(i+1)*208] for i in range(start,start+n)]
        span = b''.join(row[4:8] for row in rows)
        # In the original numeric file PLAN has a different predecessor and
        # diverges after row 27. The sole requested PLAN field is row zero.
        original = span[:28*4] if name=='PLAN' else span
        require(old.count(original)==1 and old.index(original)%4==0 and patch.count(span)==1
                and patch.index(span)==4+4*groups[name],name,'DRG match')
        result[name] = {}
        for row in rows:
            key = row[16:80].split(b'\0')[0].decode()
            if name in ('SHSTAGE','SHBATTLESHIP') or key.startswith(
                    ('SHOT_SHOOTINGSTAGE_', 'SHOOTING_', 'FLIGHTSTAGE_', 'SH_')):
                result[name][key] = number(row[4:8])
    result['PLAYER'] = {key:v for group,_,_,key,v,_ in movement_registry(dump)
                        if group=='PLAYER' and key=='PHOZON_HP_RECOVER_SHOOTING'}
    require({k:len(v) for k,v in result.items()} ==
            dict(MERCEDES=7,SHSTAGE=26,SHBATTLESHIP=18,PLAYER=1,PLAN=1,GYRODWARF=10,
                 VALKYRIE=9,ELEMENTAL=6,VOLCANE=2), 'shooting parameter counts')
    return result


def paths(dump, image, params):
    # These s8 tracks have no visible sprite. The body and path are separate in both handlers.
    p = dump/'cpk/Odin2_RE/Character/RESD_Mercedes.mbs'
    raw = p.read_bytes()
    section = bh.mbs_dump.parse_mbs(raw,p.name)['sect']
    result = {}
    for label,body,body_name,body_call,path_call,speed_call,slot,frames in (
        ('IN','FLY_DASH','F_DASH_2',0x81311bfc,0x81311c02,0x81311cf0,0x3ec,58),
        ('OUT','FLY_MOVE','F_MOVE_2',0x81311f02,0x81311f66,0x81312056,0x3ed,57)):
        name = 'STG_'+label
        actor,obj = [section['obj'][immediate(image,pc)] for pc in (body_call,path_call)]
        require(actor['name']==body_name and obj['name']==name and obj['track_no']==1 and
                immediate(image,speed_call)==slot, name, 'handler binding')
        track = section['track'][obj['track_id']]
        keys = []
        for start,row in bh.schedule(section,track):
            x,y = bh.transform(section,row)['move'][:2]
            box, = bh.collisions(raw,section,row,0)
            require(box['flags']==5 and [x,y]==box['poly'][0] and not bh.pose(section,row,keep_transparent=True),
                    name, 'not a pure path', start)
            keys.append(dict(start=start,f=row['frames'],x=x,y=y,inKey=row['in_trans']))
        require(sum(k['f'] for k in keys)==frames, name, 'clock')
        result[name] = dict(body=body,frames=frames,speed=params['SHOOTING_'+label+'_ANIM_SPD'],keys=keys)
    return result


def rooms(dump, web):
    scenes = json.loads((web/'scenes/route_graph.json').read_bytes())['chars']['mercedes']['scenes']
    out = {}
    for node,(name,dy,total,actors,expanded) in ROOMS.items():
        scene = scenes[node]
        path = 'EnemyArrange/MER/'+name+'.oeb'
        require(scene['oeb']==path, node,scene['oeb'])
        source = dump/'cpk/Odin2_RE'/path
        data = source.read_bytes()
        parsed = enemy_arrange.parse_oeb(data,path)['units']
        require(len(parsed)==len(scene['units'])==total,node,'OEB count')
        units = []
        for index,(u,v) in enumerate(zip(parsed,scene['units'])):
            require(u['class_id']==v['classId'] and
                    all(u[key]==v[key] for key in ('variant','npc','count','name','wave','mode','fixed','delay_frames'))
                    and abs(u['x']-v['x'])<.001 and abs(u['y']-dy-v['y'])<.001,node,index,'graph mismatch')
            pair = '%d:%d' % (u['class_id'],u['variant'])
            kind = 'other'
            if pair in BINDINGS and not u['npc']:
                kind = 'actor'
                if pair=='95:0':
                    require(u['name'] in COMMANDS and u['name_slot']=='command',node,index,'event')
                    kind = 'command'
            units.append(dict(pair=pair,kind=kind,name=u['name'],count=u['count'],serial=u['serial']))
        live = [u for u in units if u['kind']=='actor']
        require(len(live)==actors and sum(u['count'] for u in live)==expanded,node,'actor counts')
        out[str(node)] = dict(oeb=path,sha256=sha(source),actors=actors,expanded=expanded,units=units)
    return out


def check_selections(image,rig,objects):
    # Native object IDs from the two SH states and the Vulcan call/charge branches.
    refs = {
        'Valkyie': [(0x81286e66,'GLIDE_1'),(0x81286f8e,'GLIDE_2'),(0x8128700a,'GLIDE_6')],
        'Vulcan': [(0x81290fd6,'CALL_1'),(0x81291012,'CALL_2'),(0x81291076,'CALL_3'),
                   (0x812910ae,'CALL_4'),(0x8129148a,'DASH_ATTACK_START'),
                   (0x812914ba,'DASH_ATTACK_B1'),(0x812915de,'DASH_ATTACK_B2'),
                   (0x81291676,'DASH_ATTACK_B3'),(0x8129175e,'DASH_ATTACK_B_END')],
        'GyroDwarf': [(0x812366ec,'DINGHY_B_IDLE_START_A'),(0x812366fe,'DINGHY_C_IDLE_START_A'),
                      (0x81236720,'DINGHY_A_IDLE_START_B'),(0x81236732,'DINGHY_C_IDLE_START_B'),
                      (0x81236754,'DINGHY_A_IDLE_START_C'),(0x81236766,'DINGHY_B_IDLE_START_C')],
    }
    if rig=='GyroDwarf':
        for i,stage in enumerate(('A1','A2','B1','B2')):
            for offset,stance in ((0,'A'),(0x1a,'B'),(0x0c,'C')):
                refs[rig].append((0x81236606+i*0x20+offset,'DINGHY_'+stance+'_ATTACK_'+stage))
    for pc,name in refs.get(rig,[]):
        require(immediate(image,pc)==objects[name]['i'],hex(pc),name,'object number')


def supplement(mbs, rig, names, textures, image):
    data = mbs.read_bytes()
    section = bh.mbs_dump.parse_mbs(data,mbs.name)['sect']
    objects = {o['name']:o for o in section['obj'] if o['track_no']}
    check_selections(image,rig,objects)
    anims,actions = {},{}
    peak = 0
    for key in names.split():
        obj = objects[key]
        clip,hit = bh.motion(data,section,obj,foe=True)
        require(len(clip['segs'])==len(hit['segs']),mbs,key,'segments')
        elapsed = 0
        for i,(seg,window) in enumerate(zip(clip['segs'],hit['segs'])):
            require((window['i'],window['start'],window['f'])==(i,elapsed,seg['f']),mbs,key,'clock')
            require(len(seg['counts'])==len(seg['times'])==obj['track_no'] and
                    sum(seg['counts'])==len(seg['layers'])>0, mbs,key,'tracks')
            require(all(0<=b['track']<obj['track_no'] and b['poly'] for b in window['boxes']),mbs,key,'box')
            require(all(0<=q['tex']<len(textures) and textures[q['tex']] for q in seg['layers']),mbs,key,'texture')
            peak = max(peak,len(seg['layers']))
            elapsed += seg['f']
        require(elapsed==clip['frames']==hit['frames'],mbs,key,'duration')
        anims[key],actions[key] = clip,hit
    return dict(schema='odin-sphere-port/extra-motion@1',src=mbs.name,fps=60,
                anims=anims,actions=actions,maxLayers=peak)


def run(data_root=ROOT/'data/dump',web_root=ROOT/'data/web',verify=False):
    dump,web = Path(data_root),Path(web_root)
    image = dump/'vpk/eboot.bin'
    require(sha(image)==IMAGE,'unexpected binary, recheck --registry')
    params = parameters(dump)
    executable = image.read_bytes()
    markers = paths(dump,executable,params['MERCEDES'])
    levels = rooms(dump,web)
    labels = {e['id']:e['text'] for e in json.loads((web/'text/re/msgsheet/ObjName.json').read_bytes())['entries']}
    source = {c['id']:c for c in json.loads((web/'extra/manifest.json').read_bytes())['characters']}
    files = {p.name.casefold():p for p in (dump/'cpk/Odin2_RE/Character').iterdir()}
    by_class = {k:'extra_'+s for k,(s,_) in BINDINGS.items() if k!='95:0'}
    ids = {k:v[1] for k,v in BINDINGS.items()}
    require(all(labels[i].startswith('SH') for i in ids.values()),'SH names')
    characters,supplements,cache = [],{},{}
    folder = web/'shooters'
    if not verify:
        folder.mkdir(parents=True,exist_ok=True)

    def publish(name, value):
        path = folder/name
        if verify:
            require(json.loads(path.read_bytes()) == value,path,'source mismatch')
        else:
            bh.write_json(path,value)

    counts = Counter()
    for ident in dict.fromkeys(by_class.values()):
        entry = source[ident]
        suffix = ident[6:]
        rig,skin = SOURCES[suffix]
        mbs = files[('resd_'+rig+'.mbs').casefold()]
        ftx = files[('sd_'+skin+'.ftx').casefold()]
        require(entry['mbs']==mbs.name and entry['ftx']==ftx.name and entry['dir']=='extra/'+ident,
                ident,'shared bind')
        slots = {k:v for k,v in zip(('IDLE','WALK','ATTACK','HURT','DIE'),extra.ACTIONS[suffix].split()) if v!='-'}
        rebuilt,stats = extra.character((web/entry['dir'],ident,slots,mbs,ftx,True,False))
        require(all(entry[k]==v for k,v in rebuilt.items()),ident,'shared asset drift')
        characters.append(entry)
        counts['baseActions'] += stats['actions']
        if rig not in CLIPS or suffix=='elemental_f':
            continue
        base = json.loads((web/entry['dir']/(ident+'.json')).read_bytes())
        if rig not in cache:
            motions = supplement(mbs,rig,CLIPS[rig],base['textures'],executable)
            name = ident+'.json'
            publish(name,motions)
            cache[rig] = ('shooters/'+name,base['textures'])
            counts['extraActions'] += len(motions['anims'])
            for action in motions['actions'].values():
                counts['segments'] += len(action['segs'])
                for row in action['segs']:
                    counts['boxes'] += len(row['boxes'])
        supplements[ident],pages = cache[rig]
        require(base['textures']==pages,ident,'shared UV slots')
    manifest = dict(schema=extra.SCHEMA,characters=characters,byClass=by_class,nameIdByClass=ids,
                    nameByClass={k:labels[v] for k,v in ids.items()},rooms=levels,params=params,paths=markers,
                    supplements=supplements,slotsByClass={'101:1':dict(IDLE='FLAMETHROWER_IDLE2',
                        HURT='FLAMETHROWER_KNOCKBACK1',DIE='FLAMETHROWER_BLOWDOWN')})
    publish('manifest.json',manifest)
    result = dict(keys=len(by_class),characters=len(characters),records=sum(r['actors'] for r in levels.values()),
                  expanded=sum(r['expanded'] for r in levels.values()),**counts)
    print('verified' if verify else 'wrote',result)
    return result


def verify(data_root='data/dump',web_root='data/web'):
    return run(data_root,web_root,True)


if __name__=='__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--registry',action='store_true',help='audit executable via optional Capstone')
    parser.add_argument('--verify',action='store_true')
    parser.add_argument('--data-root',type=Path,default=ROOT/'data/dump')
    parser.add_argument('--web-root',type=Path,default=ROOT/'data/web')
    args = parser.parse_args()
    if args.registry:
        registry(args.data_root/'vpk/eboot.bin')
    if args.verify or not args.registry:
        run(args.data_root,args.web_root,args.verify)
