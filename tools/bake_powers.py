#!/usr/bin/env python3
"""Extract Refined active skill animations, timed hitboxes and two projectile sets."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import struct
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'tools'))
import bake_heroes as bh
from bake_heroes import require
from bake_finale import IMAGE
from bake_hud import png
from probe_movement import registry

SCHEMA = 'odin-sphere-port/powers@1'
# Per-character vtable, skill ID TBH base (PC after TBH), first ID.
TABLES = {
    'gwen': (0x817c60f4, 0x8130016a, 1),
    'cornelius': (0x817c3e28, 0x812f780a, 23),
    'mercedes': (0x817c7760, 0x813108ee, 45),
    'oswald': (0x817c8144, 0x813207d6, 67),
    'velvet': (0x817e1688, 0x813506c4, 89),
}


def half(image, va):
    return struct.unpack_from('<H', image, va-0x81000000+0x10e0)[0]


def jump(image, table, index):
    return table+2*half(image, table+2*index)


def method(image, vtable, slot):
    return struct.unpack_from('<I', image, vtable+slot-0x81000000+0x10e0)[0]-1


def immediate(image, va):
    a, b = half(image, va), half(image, va+2)
    if a & 0xf800 == 0x2000:  # MOVS
        return a & 255
    if a & 0xfbf0 == 0xf240:  # MOVW
        return ((a&15)<<12) | ((a&0x400)<<1) | ((b&0x7000)>>4) | (b&255)
    if a & 0xfbff in (0xf04f, 0xf05f):  # MOV{S}.W imm8 or rotated immediate
        imm = ((a&0x400)<<1) | ((b&0x7000)>>4) | (b&255)
        if imm < 256:
            return imm
        if imm >= 1024:
            rotation, bits = imm >> 7, 128 | (imm & 127)
            return ((bits >> rotation) | (bits << (32-rotation))) & 0xffffffff
    raise ValueError(('skill immediate',hex(va),hex(a),hex(b)))


def speed(image, va):
    # VMOV.F32 Sd, #imm. Decode the VFP immediate, independent of the register.
    a, b = half(image, va), half(image, va+2)
    require(a & 0xffb0 == 0xeeb0 and b & 0xff0 == 0xa00,hex(va),'VMOV.F32')
    mantissa = (a & 15)*16 + (b & 15)
    exponent = (mantissa >> 4 & 3) + (-3 if mantissa & 64 else 1)
    return (-1 if mantissa & 128 else 1)*(1+(mantissa&15)/16)*2**exponent


def dispatch(image, hero, ident, handler):
    vt, table, base = TABLES[hero]
    case = jump(image, table, ident-base)
    require(half(image, table-4)==0xe8df, hero, 'dispatch TBH')
    if hero in ('gwen','cornelius'):
        require(half(image,case)==0xf8d1, hero, ident, 'virtual call')
        slot = half(image,case+2) & 4095
        target = method(image,vt,slot)
    else:
        # The remaining selected cases call their handlers directly (BL).
        site = case+2
        a,b = half(image,site),half(image,site+2)
        require(a&0xf800==0xf000 and b&0xd000==0xd000, hero, ident, 'direct call')
        sign = (a>>10)&1
        i1,i2 = 1^((b>>13)&1)^sign,1^((b>>11)&1)^sign
        target = site+4-(sign<<24)+(i1<<23)+(i2<<22)+((a&1023)<<12)+((b&2047)<<1)
    require(target==handler,hero,ident,'skill handler',hex(target))
    return dict(table=table, case=case, handler=target)


def custom_row(image, address):
    # Gwendlyn's +0x1c0 resolver maps generic cast indices 20049/20050.
    idx = immediate(image,address)
    require(idx in (20049,20050), 'unexpected cast',idx)
    return immediate(image,jump(image,0x812fdd5a,idx-20001))


def normalize(section,obj):
    # Several short effect tracks have an extra stop row after the authored end.
    for track in section['track'][obj['track_id']:obj['track_id']+obj['track_no']]:
        try:
            bh.schedule(section,track)
        except ValueError:
            end = track['time_id']+track['time_no']
            require(track['time_once']==-1 and section['time'][end-1]['flags']&0x800,
                    obj['name'], track['i'], 'unknown terminator')
            track['time_no'] -= 1
            # schedule replays all branches and checks the raw sum AND loop point.
            bh.schedule(section,track)


def sequence(raw, section, phases):
    clips, hits, parts = [], [], []
    start = 0
    for index, limit in phases:
        obj = section['obj'][index]
        normalize(section, obj)
        clip, hit = bh.motion(raw, section, obj, limit=limit)
        markers = []
        for entry in section['sb'][obj['sb_id']:obj['sb_id']+obj['sb_no']]:
            frame, _, _, event, _ = struct.unpack('<5I',bytes.fromhex(entry['hex']))
            if frame<clip['frames']:
                markers.append([frame,event])
        parts.append(dict(start=start, index=index, events=markers,
                          **{k:v for k,v in clip.items() if k!='segs'}))
        for frame, collision in zip(clip['segs'],hit['segs']):
            require(frame['f']==collision['f']>0 and sum(frame['counts'])==len(frame['layers']),
                    obj['name'], 'phase timings')
            require(frame['layers'] and any(b['role']=='hurt' for b in collision['boxes']),
                    obj['name'],collision['start'],'missing body')
            clips.append(frame)
            hits.append(dict(collision,i=len(hits),start=start+collision['start']))
        start += clip['frames']
    require(sum(r['f'] for r in clips)==start,'missing segment')
    windows = []
    for row in hits:
        if any(b['role']=='hit' for b in row['boxes']):
            if not windows or windows[-1][1]!=row['start']:
                windows.append([row['start'],row['start']])
            windows[-1][1] += row['f']
    meta = dict(object='+'.join(p['object'] for p in parts), frames=start, timeSum=start,
                main=parts[0]['main'], track=parts[0]['track'], loopStart=-1, parts=parts)
    return dict(meta,segs=clips),dict(meta,segs=hits),windows


def validate_poses(hero, root, sheets, anims):
    def hidden(color):
        if isinstance(color,list):
            return all(c.endswith('00') for c in color)
        return color.endswith('00')

    seen = set()
    for key,clip in anims.items():
        for i,segment in enumerate(clip['segs']):
            visible = False
            for q in segment['layers']:
                slot = q['tex']
                require(0<=slot<len(sheets),hero,key,i,slot,'texture index')
                texture = sheets[slot]
                if slot not in seen:
                    require(texture and (root/texture['file']).is_file(),hero,slot,'missing texture')
                    seen.add(slot)
                require(all(0<=u<=texture['w'] and 0<=v<=texture['h'] for u,v in q['uv']),
                        hero,key,i,'out of bounds UV')
                visible |= not hidden(q.get('tint','#ffffffff')) and not hidden(q.get('color','#ffffffff'))
            require(visible,hero,key,i,'fully hidden pose')


def hero_pack(hero, dump, web, image, settings, growth):
    name = 'RESD_'+bh.RIGS[hero][0]+'.mbs'
    raw = (dump/'cpk/Odin2_RE/Character'/name).read_bytes()
    section = bh.mbs_dump.parse_mbs(raw,name)['sect']
    root = web/'heroes'/hero
    base = json.loads((root/(hero+'.json')).read_bytes())
    require(base['src']==name and base['fps']==60, hero,'base mismatch')
    nodes = {n['id']:n for n in growth['heroes'][hero]['nodes']}
    powers, actions, anims = {}, {}, {}

    def add(ident,handler,ground,air=None,params=(),motion=None,projectile=None):
        trace = dispatch(image,hero,ident,handler)
        rank = nodes[ident]['levels'][0]
        require(rank['powRaw'] or rank['pp'],hero,ident,'passive skill')
        entry = dict(source=trace, powRaw=rank['powRaw'], pp=rank['pp'], motion=motion or {},
                     vars={settings[i][0]:settings[i][1] for i in params}, windows={})
        if projectile:
            entry['projectile'] = projectile
        for pose,phases in [('ground',ground),('air',air)]:
            if not phases:
                continue
            if pose=='air' and phases==ground:
                entry['air'] = entry['ground']
                continue
            key = 'POWER_'+str(ident)+('_AIR' if pose=='air' else '')
            entry[pose] = key
            ids = [(custom_row(image,x) if x in (0x8130054e,0x8130052e) else immediate(image,x),n)
                   for x,n in phases]
            anims[key],actions[key],entry['windows'][key] = sequence(raw,section,ids)
        powers[str(ident)] = entry

    def v(i):
        return settings[i][1]

    if hero=='gwen':
        # Cut at the second FMBS event (type 9) + the native duration.
        beak = [(0x81300be0,23+v(0x217)),(0x81300cf0,None)]
        add(1,0x81300b36,beak,beak,(0x216,0x217),
            dict(start=27,duration=v(0x217)-4,vx=v(0x216),vy=0,endDampingX=0.94))
        add(2,0x81301ddc,[(0x81301e74,15+v(0x220)),(0x81301fd4,None)],
            [(0x81301e68,15+v(0x220)),(0x81301fc8,None)],(0x21f,0x220),
            dict(start=15,duration=v(0x220),vx=0,vy=v(0x21f),dampingY=0.9))
        add(3,0x81301872,[(0x8130194c,19+60),(0x81301c84,None)],
            [(0x8130193a,19+60),(0x81301c78,None)],range(0x212,0x216),
            dict(start=19,duration=60,vx=1,vy=0,finishStart=92,finishVx=v(0x214),
                 finishDampingX=v(0x215)))
        cast = [(0x8130054e,40),(0x8130052e,None)]
        add(6,0x81300502,cast,cast,(0x248,0x249,0x24b,0x24c,0x24d,0x24e,0x24f),
            projectile=dict(dir='powers/ice',release=42,count=nodes[6]['levels'][0]['params'][0],
                            interval=v(0x24b),distance=v(0x248),angle=v(0x24c),spread=v(0x249),
                            delay=v(0x24d),turn=v(0x24e),upperTime=v(0x24f),
                            speed=speed(image,0x8138729e),life=immediate(image,0x8138742e),damping=0.9))
        markers = [s['start'] for s in actions['POWER_6']['segs']
                   if any(b['flags']==16 for b in s['boxes'])]
        require(markers[0]==powers['6']['projectile']['release'],'ice release marker')
    elif hero=='cornelius':
        spiral = [(0x812f8808,None),(0x812f887c,v(0x2cd)),(0x812f8a58,None)]
        add(23,0x812f8754,spiral,spiral,range(0x2c6,0x2ce),
            dict(start=24,duration=v(0x2cd),vx=v(0x2c6),vy=v(0x2c7),gravity=v(0x2c8)))
    elif hero=='mercedes':
        add(45,0x8130d300,[(0x8130d3e6,v(0x430)),(0x8130d532,None)],params=range(0x42d,0x431),
            motion=dict(start=0,duration=v(0x430),vx=v(0x42d),friction=v(0x42e),shotInterval=v(0x42f)))
        def direction(address):
            offset = 0x816ced54+immediate(image,address)-0x81000000+0x10e0
            return struct.unpack_from('<f',image,offset)[0]
        # Unlike an ice shot the muzzle flash and projectile start simultaneously.
        powers['45']['rapid'] = dict(dir='powers/rapid',speed=speed(image,0x81387be2),
                                     life=immediate(image,0x813569ae),
                                     dx=direction(0x8130d41c),dy=-direction(0x8130d412),
                                     flag=16,vertex=3)
        for segment in actions['POWER_45']['segs']:
            if segment['start']<v(0x430):
                require(sum(b['flags']==16 for b in segment['boxes'])==1,'rapid muzzle')
    elif hero=='oswald':
        dive = [(0x8131fdf0,v(0x526)),(0x8131fef4,None),(0x81320010,None)]
        add(67,0x8131fc2e,dive,dive,range(0x526,0x52d),
            dict(start=v(0x526),duration=53,vx=v(0x52b),vy=v(0x52c),jumpVy=v(0x529),gravity=v(0x52a)))
        add(69,0x81320034,[(0x81320096,30),(0x81320128,None)],
            [(0x8132008a,30),(0x81320122,None)],range(0x523,0x526),
            dict(start=33,vx=v(0x523),vy=v(0x524)))
    elif hero=='velvet':
        add(90,0x8134e566,[(0x8134e63c,v(0x57c)),(0x8134e878,None)],
            [(0x8134e64e,v(0x57c)),(0x8134e8bc,None)],
            (0x57b,0x57c,0x57d,0x57f,0x580,0x581,0x582,0x583,0x584),
            dict(start=20,duration=v(0x57c)-20,vx=v(0x57f),dampingX=v(0x583),dampingY=v(0x584)))
    validate_poses(hero,root,base['textures'],anims)
    return dict(schema=SCHEMA,src=name,fps=60,powers=powers,anims=anims,actions=actions)


def shots(dump,image):
    require(immediate(image,0x81300874)==immediate(image,0x81387442)==234
            and immediate(image,0x8138742e)==72 and jump(image,0x812fd3ec,234-231)==0x812fd534,
            'ice shot registration')
    require(immediate(image,0x8130d4b0)==immediate(image,0x8138850c)==325
            and jump(image,0x81313f2e,325-267)==0x81314d0c,'rapid shot registration')
    for hero,handler in [('gwen',0x812fd3b2),('mercedes',0x81313ea4)]:
        require(method(image,TABLES[hero][0],0x500)==handler,hero,'shot dispatch')
    folder = dump/'cpk/Odin2_RE/OnMemory'
    raw = (folder/'RESD_Effect.mbs').read_bytes()
    section = bh.mbs_dump.parse_mbs(raw,'RESD_Effect.mbs')['sect']
    out = {}
    textures = []
    for i,t in enumerate(bh.ftex_decode.decode_texture((folder/'SD_Effect.ftx').read_bytes())):
        filename = f'tex{i}.png'
        out['ice/'+filename] = png(t['w'],t['h'],t['img'])
        textures.append(dict(file=filename,w=t['w'],h=t['h']))

    def bundle(name, rows, files):
        anims,hits = {},{}
        for action,index,expected in rows:
            obj = section['obj'][index]
            require(obj['name']==expected, name, expected, 'effect mismatch')
            # Impacts end with one all-hidden tick after fading to zero.
            stop = section['track'][obj['track_id']+obj['main']]['time_sum']-1
            limit = stop if action.startswith('HIT') else None
            anims[action],hits[action] = bh.motion(raw,section,obj,limit=limit,foe=True)
        peak = max(len(seg['layers']) for a in anims.values() for seg in a['segs'])
        out[name+'/'+name+'.json'] = dict(src='RESD_Effect.mbs',fps=60,textures=files,
                                          anims=anims,maxLayers=peak)
        out[name+'/hitbox.json'] = dict(schema='odin-sphere-port/hitbox@1',source='RESD_Effect.mbs',
                                        fps=60,space='transformed RE px, x forward, y down',actions=hits)

    bundle('ice',[(key+('2' if i else ''),base+i,stem+'_'+str(i+1))
                  for key,stem,base in [('OUT','I_SHOT_OUT',83),('FLY','I_SHOT',85),('HIT','I_SHOT_HIT',87)]
                  for i in (0,1)],textures)
    bundle('rapid',[('OUT',immediate(image,0x81314d60),'RAPID_OUT_S'),
                    ('FLY',immediate(image,0x81314d1e),'RAPID_S'),
                    ('HIT',immediate(image,0x81314d26),'RAPID_HIT_S'),
                    ('OUT_L',immediate(image,0x8131433a),'RAPID_OUT_L'),
                    ('FLY_L',immediate(image,0x81314304),'RAPID_L'),
                    ('FLY_U',immediate(image,0x813143c4),'RAPID_U'),
                    ('HIT_L',immediate(image,0x81314308),'RAPID_HIT_L'),
                    ('HOMING',immediate(image,0x81314362),'HOMING'),
                    ('HIT_HOMING',immediate(image,0x8131436a),'HOMING_HIT')],
           [dict(t,file='../ice/'+t['file']) for t in textures])
    out['rapid/rapid.json']['arrows'] = arrow_specs(image)
    return out


def arrow_specs(image):
    # 815a08fc copies s0,s1,s2 and stack[1] to class +14,+18,+1c and +10.
    # The long registration routine starts at 813561bc. Shared VFP constants
    # spill to the stack before the Mercedes rows (see docs/121).
    def imm(va):
        return immediate(image,0x81000000+va)
    def high(va):
        a,b = half(image,0x81000000+va),half(image,0x81000002+va)
        require(a&0xfbf0==0xf2c0,hex(va),'MOVT')
        return ((a&15)<<12) | ((a&0x400)<<1) | ((b&0x7000)>>4) | (b&255)
    def number(bits):
        return struct.unpack('<f',struct.pack('<I',bits))[0]
    def v(va):
        return speed(image,0x81000000+va)
    for ident,call,register,case in ((267,0x30bcb2,0x387a48,0x314236),
                                     (272,0x30bc52,0x387b72,0x3142f4),
                                     (269,0x30cf14,0x387ace,0x314346),
                                     (305,0x30cba6,0x388174,0x3143b4)):
        require(imm(call)==imm(register)==ident and
                jump(image,0x81313f2e,ident-267)==0x81000000+case,'arrow dispatch',ident)
    require([imm(a) for a in (0x314246,0x31424a,0x31427c,0x3143c8,0x3143fa)]==
            [579,586,584,586,584],'shared arrow effects')
    normal = number(high(0x387a30)<<16 | imm(0x387a2a))
    homing = v(0x3565fe)
    rows = {267:('FLY','HIT','OUT',normal,normal,normal,imm(0x356534)),
            272:('FLY_L','HIT_L','OUT_L',v(0x387b44),v(0x35641c),number(imm(0x387b6a)),imm(0x356534)),
            305:('FLY_U','HIT','OUT',v(0x38815e),number(high(0x387e70)<<16 | imm(0x387e6c)),v(0x3879bc),imm(0x3569a8)),
            269:('HOMING','HIT_HOMING',None,homing,imm(0x356424),homing,imm(0x387aae))}
    return {str(i):dict(fly=fly,hit=hit,out=out,speed=s,accel=a,cap=c,life=life)
            for i,(fly,hit,out,s,a,c,life) in rows.items()}


def run(data_root,web_root,checking):
    dump,web = Path(data_root),Path(web_root)
    image = (dump/'vpk/eboot.bin').read_bytes()
    require(hashlib.sha256(image).hexdigest()==IMAGE,'different game build')
    settings = {idx:(k,v) for _,_,idx,k,v,_ in registry(dump)}
    growth = json.loads((web/'growth/manifest.json').read_bytes())
    stats = dict(heroes=0,powers=0,actions=0,projectileClips=0)

    def output(file,value):
        path = web/'powers'/file
        if checking:
            existing = path.read_bytes()
            require((existing if isinstance(value,bytes) else json.loads(existing))==value,
                    path,'source mismatch')
            return
        path.parent.mkdir(exist_ok=True,parents=True)
        if isinstance(value,bytes):
            with tempfile.NamedTemporaryFile(dir=path.parent,delete=False) as f:
                f.write(value)
            os.replace(f.name,path)
        else:
            bh.write_json(path,value)

    for hero in TABLES:
        package = hero_pack(hero,dump,web,image,settings,growth)
        output(hero+'.json',package)
        stats['heroes'] += 1
        stats['powers'] += len(package['powers'])
        stats['actions'] += len(package['anims'])
    for name, data in shots(dump,image).items():
        output(name,data)
        if name.endswith('.json'):
            stats['projectileClips'] += len(data.get('anims',{}))
    return stats


def verify(data_root='data/dump', web_root='data/web'):
    return run(data_root,web_root,True)


if __name__=='__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--verify',action='store_true')
    parser.add_argument('--data-root',default=ROOT/'data/dump')
    parser.add_argument('--web-root',default=ROOT/'data/web')
    args = parser.parse_args()
    print(run(args.data_root,args.web_root,args.verify))
