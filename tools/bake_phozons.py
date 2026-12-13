#!/usr/bin/env python3
"""Read the Refined phozon rules and export the light, burst and player clips."""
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
import bake_growth as growth
import bake_heroes as bh
import bake_powers as bp
from bake_finale import IMAGE
from bake_heroes import require
from bake_hud import png, gxt
from probe_movement import registry

SCHEMA = 'odin-sphere-port/phozons@1'
ACTIONS = 'odin-sphere-port/phozon-actions@1'
# Last constructor argument of the 990 enemy stat records, ordered as registered.
DROPS = 'dd782b014f4277fd87c1cf954ba753336b9122790261f65672ada04f814fa620'
TABLES = dict(gwen=0x812fde20, cornelius=0x812f34f4, mercedes=0x81308d36,
              oswald=0x81316032, velvet=0x8134923e)
NAMES = ('VACUUM','V_IDLE','VACUUM_END','RELEASE','R_IDLE','RELEASE_END')


def drop_tables(image, web, old):
    foes = json.loads((web/'growth/manifest.json').read_bytes())['foes']
    digest = hashlib.sha256(json.dumps(foes,sort_keys=True,separators=(',',':')).encode())
    require(digest.hexdigest()==growth.FOES, 'different growth tables')
    try:
        raw = bytes(r[-1] for r in growth.constructors(image,'stats')[495:])
        require(growth.constructors(image,'rates')==foes['byClass'], 'foe rate table')
    except ModuleNotFoundError as e:
        if e.name!='capstone' or old is None:
            raise
        raw = bytes(n for t in range(5,10) for k in ('normal','alternate')
                    for n in old['tables'][str(t)][k])
    require(hashlib.sha256(raw).hexdigest()==DROPS, 'level drops changed')
    tables = {str(5+i):dict(normal=list(raw[s:s+99]),alternate=list(raw[s+99:s+198]))
              for i,s in enumerate(range(0,990,198))}
    by_class = {key:dict(type=row['type'],rate=row['otherRates'][4])
                for key,row in foes['byClass'].items()}
    return tables, by_class


def literal(image, address):
    return struct.unpack('<f',struct.pack('<I',bp.immediate(image,address)))[0]


def movt(image, address):
    a,b = struct.unpack_from('<HH',image,address-0x81000000+0x10e0)
    require(a&0xfbf0==0xf2c0, 'MOVT expected',hex(address))
    return ((a&15)<<12) | ((a&0x400)<<1) | ((b&0x7000)>>4) | (b&255)


def compare(image, address):
    op = bp.half(image,address)
    require(op&0xf800==0x2800, 'CMP immediate expected',hex(address))
    return op&255


def parameters(image, dump, web, old):
    tables, by_class = drop_tables(image,web,old)
    index = bp.immediate(image,0x81335e20)
    drg = {i:(k,v) for _,_,i,k,v,_ in registry(dump)}
    key,interval = drg[index]
    require(key=='EMIT_PHOZON_INTERVAL','DRG interval')
    # Both spawners select 0x196 + (random & 3).
    require(struct.unpack_from('<HH', image,0x2d5bd6+0x10e0)==(0xf510,0x74cb)
            and struct.unpack_from('<HH',image,0x335c86+0x10e0)==(0xf511,0x71cb),
            'burst dispatch')
    return dict(schema=SCHEMA,tables=tables,byClass=by_class,
                capacity=(movt(image,0x813286c6)<<16)|bp.immediate(image,0x813286ba),
                pool=compare(image,0x811ad508),dropWait=bp.immediate(image,0x812d5bb8),
                dropX=bp.speed(image,0x812d5b90),dropY=bp.speed(image,0x812d5bae),
                emitStart=compare(image,0x81335a00),emitInterval=interval,
                emitWait=bp.immediate(image,0x81335e30),emitSpeed=bp.speed(image,0x81335c4c),
                collectDistance=literal(image,0x811accd4),maxSpeed=literal(image,0x811acd30),
                ramp=bp.immediate(image,0x811ac864),accel=bp.speed(image,0x811acad6),
                fastAccel=bp.speed(image,0x811acd2c),lifetime=bp.immediate(image,0x811ac27e))


def anchors(raw, section, times, ids, rate):
    """0x8132dd00 locates the psypher by its layer ID, not a collision box."""
    found = []
    for ident in ids:
        if ident==-1:
            break
        for time in times:
            if time is None:
                continue
            row = section['time'][time]
            key = section['key'][row['key_id']]
            start = key['layer_set']
            for layer in section['layer'][start:start+key['layer_no']]:
                if layer['u32_00']!=ident:
                    continue
                # +0 contains the authored center. The last of the six points
                # is used by neither the selection loop nor the emitter.
                off = struct.unpack_from('<I',raw,0x118)[0]+120*layer['s2_id']
                points = [struct.unpack_from('<ff',raw,off+20*j) for j in range(5)]
                points = bh.apply_trans(points,bh.transform(section,row))
                if rate is not None:
                    points[4] = [round(x+(y-x)*rate,3) for x,y in zip(points[2],points[4])]
                found.append(points)
                if len(found)==(1 if ids[1]==-1 else 2):
                    return found
    return found


def player_pack(image, source, web, hero, settings):
    table = TABLES[hero]
    resolver = bp.method(image,bp.TABLES[hero][0],0x1c0)
    require(resolver<table<resolver+0x200 and bp.half(image,table-4)==0xe8df,hero,'TBH')
    name = 'RESD_'+bh.RIGS[hero][0]+'.mbs'
    raw = (source/'Character'/name).read_bytes()
    section = bh.mbs_dump.parse_mbs(raw,name)['sect']
    root = web/'heroes'/hero
    rig = json.loads((root/(hero+'.json')).read_bytes())
    require(rig['src']==name and set(rig['anims'])==set(bh.actions(hero)),hero,'rig mismatch')
    # DATA segment VA 0x81800000 is at file +0x800100 in this build.
    size = 7 if hero=='velvet' else 2
    ids = struct.unpack_from(f'<{size}i',image,0x800100+0x36160+8*list(TABLES).index(hero))
    require(ids[-1]==-1 and -1 not in ids[:-1],hero,'unterminated layer IDs')
    rate = None
    if hero=='cornelius':
        key,rate = settings[bp.immediate(image,0x8132df52)]
        require(key=='CORNELIUS_PSYPHERPOINT_RATE',key)
    def points(seg):
        return anchors(raw,section,seg['times'],ids,rate)
    objects = {o['name']:o for o in section['obj'] if o['track_no']}
    base = {}
    for key,obj in bh.actions(hero).items():
        clip,_ = bh.motion(raw,section,objects[obj])
        require(clip==rig['anims'][key],hero,key,'rebuild the hero pack')
        base[key] = [points(s) for s in clip['segs']]
        require(all(base[key]),hero,key,'missing base psypher')
    anims,hits,indices = {},{},{}
    for j,key in enumerate(NAMES):
        # 0x2750..0x2755 in each hero's +0x1c0 action resolver.
        idx = bp.immediate(image,bp.jump(image,table,0x2750+j-10000))
        obj = section['obj'][idx]
        require(obj['name']==key,hero,key,idx,'unexpected object')
        bp.normalize(section,obj)
        clip,hit = bh.motion(raw,section,obj)
        # 0x8149a5ee sets actor +0xb8 on exiting a flagged time row.
        # A secondary track can complete the action before the main loop.
        tracks = section['track'][obj['track_id']:obj['track_id']+obj['track_no']]
        stops = [start+r['frames'] for t in tracks for start,r in bh.schedule(section,t)
                 if r['flags']&0x2000]
        if key in ('V_IDLE','R_IDLE'):
            require(not stops and clip['loopStart']==0,hero,key,'unexpected hold')
        else:
            require(stops and 0<min(stops)<=clip['frames'],hero,key,'missing transition')
            clip['endFrame'] = min(stops)
        for seg in clip['segs']:
            seg['phozonPoints'] = points(seg)
            require(seg['phozonPoints'],hero,key,'missing psypher')
        require(all(any(b['role']=='hurt' for b in r['boxes']) for r in hit['segs']),
                hero,key,'missing hurtbox')
        require(sum(s['f'] for s in clip['segs'])==clip['frames'],hero,key,'duration')
        anims[key],hits[key],indices[key] = clip,hit,idx
    bp.validate_poses(hero,root,rig['textures'],anims)
    return dict(schema=ACTIONS,src=name,fps=60,indices=indices,anims=anims,actions=hits,
                basePoints=base)


def texture(raw, index, expected):
    require(bh.ftex_decode.parse_ftex(raw)[0][index]['name']==expected,expected)
    w,h,data = gxt(raw,index)
    pixels = bh.ftex_decode.decode_dxt(data,w,h,5)
    return dict(w=w,h=h),png(w,h,pixels)


def sprites(image, source, web):
    folder = source/'OnMemory'
    base,pixels = texture((folder/'SD_Other.ftx').read_bytes(),0,'SD_Light.gxt')
    atlas,shared = texture((folder/'SD_Effect.ftx').read_bytes(),1,'SD_Effect_arranged010.gxt')
    relative = 'powers/ice/tex1.png'
    require((web/relative).read_bytes()==shared,'rebuild powers first',relative)
    # 0x813ca034 issues the SD_Light quad directly, without an FMBS object.
    x = bp.speed(image,0x813ca096)
    y = literal(image,0x813ca092)
    w = struct.unpack('<f',struct.pack('<I',movt(image,0x813ca06e)<<16))[0]
    h = literal(image,0x813ca076)
    require((w,h)==(x*2,y*2) and w<=base['w'] and h<=base['h'],'light geometry')
    light = dict(tex=0,blend=2,flags=0,uv=[[0,0],[w,0],[w,h],[0,h]],
                 dst=[[-x,-y],[x,-y],[x,y],[-x,y]])
    seg = dict(f=1,inKey=0,flags=0,keyRect=[-x,-y,x,y],move=[0,0,0],scale=[1,1],layers=[light])
    anims = dict(IDLE=dict(object='SD_Light.gxt',frames=1,timeSum=1,loopStart=0,segs=[seg]))
    raw = (folder/'RESD_Effect.mbs').read_bytes()
    section = bh.mbs_dump.parse_mbs(raw,'RESD_Effect.mbs')['sect']
    for i in range(4):
        obj = section['obj'][406+i]
        key = 'PHOZON_EFFECT_'+str(1+i)
        require(obj['name']==key and obj['track_no']==1, key,'burst')
        track = section['track'][obj['track_id']]
        timeline = bh.schedule(section,track)
        # 28 visible ticks, one fully transparent key, one empty stop key.
        require(track['time_sum']==30 and timeline[-2][0]==28 and timeline[-1][0]==29
                and timeline[-1][1]['flags']&0x800
                and all(not bh.pose(section,row) for _,row in timeline[-2:]),key,'burst tail')
        clip,_ = bh.motion(raw,section,obj,limit=28)
        require(all(q['tex']==1 for r in clip['segs'] for q in r['layers']),key,'atlas')
        for _,row in timeline[-2:]:
            clip['segs'].append(dict(f=row['frames'],flags=row['flags'],inKey=0,move=[0,0,0],
                                     scale=[1,1],keyRect=[0,0,0,0],layers=[],counts=[0],times=[row['i']]))
        clip['frames'] = track['time_sum']
        require(sum(s['f'] for s in clip['segs'])==clip['frames'],key,'duration')
        anims[key] = clip
    textures = [dict(base,file='light.png'),dict(atlas,file='../'+relative)]
    bundle = dict(src='RESD_Effect.mbs',fps=60,textures=textures,anims=anims,
                  maxLayers=max(len(s['layers']) for a in anims.values() for s in a['segs']))
    return bundle,pixels


def run(data_root=ROOT/'data/dump',web_root=ROOT/'data/web',verify=False):
    dump,web = Path(data_root),Path(web_root)
    source = dump/'cpk/Odin2_RE'
    out = web/'phozons'
    image = (dump/'vpk/eboot.bin').read_bytes()
    require(hashlib.sha256(image).hexdigest()==IMAGE,'different game build')
    old = json.loads((out/'manifest.json').read_bytes()) if verify else None
    info = parameters(image,dump,web,old)
    bundle,light = sprites(image,source,web)
    files = {'phozons.json':bundle,'light.png':light}
    settings = {idx:(k,v) for _,_,idx,k,v,_ in registry(dump)}
    for hero in TABLES:
        files[hero+'.json'] = player_pack(image,source,web,hero,settings)
    files['manifest.json'] = info
    if verify:
        for file,value in files.items():
            actual = (out/file).read_bytes()
            require((actual if isinstance(value,bytes) else json.loads(actual))==value,
                    file,'phozon mismatch')
    else:
        out.mkdir(exist_ok=True,parents=True)
        for file,value in files.items():
            if isinstance(value,bytes):
                with tempfile.NamedTemporaryFile(dir=out,delete=False) as f:
                    f.write(value)
                os.replace(f.name,out/file)
            else:
                bh.write_json(out/file,value)
    return dict(foes=len(info['byClass']),baseCounts=2*99*len(info['tables']),
                motions=sum(len(files[h+'.json']['anims']) for h in TABLES),
                effects=len(bundle['anims']))


def verify(data_root=ROOT/'data/dump',web_root=ROOT/'data/web'):
    return run(data_root,web_root,True)


if __name__=='__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--verify',action='store_true')
    cli.add_argument('--data-root',default=ROOT/'data/dump')
    cli.add_argument('--web-root',default=ROOT/'data/web')
    args = cli.parse_args()
    print('verified' if args.verify else 'wrote',run(args.data_root,args.web_root,args.verify))
