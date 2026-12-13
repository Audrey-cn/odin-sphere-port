#!/usr/bin/env python3
"""Bake the five RE battle award chests using the local shared loot atlas."""
import argparse
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
DATA, WEB = ROOT/'data/dump', ROOT/'data/web'
sys.path.insert(0, str(ROOT/'tools'))
from bake_attic_audio import cue_map, parse_otm
from bake_cooking import load
from bake_garden import shared
from bake_heroes import motion
from bake_loot import put, source
from bake_powers import immediate, validate_poses
from bake_transmute import require, source_reader

NAME = 'reward-chest'


def native(image, read):
    # Class 7:0 uses its own second TBB when +0x10d0 contains the score
    # rank. The first branch is only for chests without an assigned rank.
    require(immediate(image,0x813f0678)==7 and immediate(image,0x813f067a)==0 and
            immediate(image,0x813f077a)==immediate(image,0x812ae39c)==0x10d0,
            'treasure class, variant and rank field')
    require(read(0x812ae410,'6s')[0].hex()=='00eb80004000','rank stride')
    require(immediate(image,0x812ae3a2)==10000 and
            immediate(image,0x812ae744)==10000 and
            immediate(image,0x812ae826)==10030,'idle and open action codes')
    require(read(0x812ae83a,'<H')[0]==0x281e,'release frame')
    indices = {}
    for action,offset in ((0,0),(1,1),(30,2),(19,3),(20,4),(21,3),(22,3),(23,4),(28,0)):
        at = 0x812ae420+2*read(0x812ae420+action,'<B')[0]
        a,b = read(at,'<2H')
        if a==0xf200:  # ADDW r0, r0, #imm12
            idx = (b&255) | ((b>>4)&0x700)
        else:  # ADDS.W r0, r0, #rotated immediate
            require(a==0xf510,'ranked action',hex(at))
            bits = 2048 | ((b>>4)&0x700) | (b&255)
            idx = (128|(bits&127))<<(32-(bits>>7))
        require(idx==743+offset,'ranked chest object',action,idx)
        indices[action+10000] = idx
    return indices


def run(data_root=DATA,web_root=WEB,verify=False):
    dump,web = Path(data_root),Path(web_root)
    path = dump/'vpk/eboot.bin'
    read = source_reader(path)
    indices = native(path.read_bytes(),read)
    cpk = dump/'cpk'
    out = web/'village'/NAME
    pay = json.loads((web/'village/rewards.json').read_bytes())
    require(pay['schema']=='odin-sphere-port/battle-pay@1' and pay['ranks']==list('SABCD'),
            'pay order')
    name,body,section = load(cpk,'OnMemory','OnMemory')
    base = shared(cpk,web,'loot','treasure',body)
    textures = [dict(t,file='../../loot/treasure/'+t['file']) if t else None
                for t in base['textures']]
    notes = parse_otm(source('OTM/OnMemory.otm',cpk))
    lookup = cue_map(dump)
    bank = json.loads((web/'audio/runtime.json').read_bytes())['actions']['cues']
    surfaces = [lookup[i] for i in read(0x8164e460+24*30,'<6I')]
    require(all(cue in bank for cue in surfaces) and surfaces[0]=='S_DEFAULT_S130',
            'surface cues')
    anims,hits,sounds = {},{},{}
    for rank,letter in enumerate(pay['ranks']):
        for action,key,tag in ((10000,'IDLE','A'),(10001,'HIT','B'),
                               (10030,'OPEN','C'),(10019,'D1','D1'),(10020,'D2','D2')):
            key += '_'+letter
            idx = indices[action]+rank*10
            obj = section['obj'][idx]
            require(obj['name']=='TREASURE_'+tag+'_'+letter and obj['track_no']>=2,idx,key)
            a,h = motion(body,section,obj)
            require(sum(s['f'] for s in a['segs'])==a['frames']==h['frames'] and
                    [s['f'] for s in a['segs']]==[s['f'] for s in h['segs']],key,'frames')
            require(any(b['role']=='hurt' for b in h['segs'][0]['boxes']),key,'hurtbox')
            anims[key],hits[key] = a,h
            for t,sid,level,flags,track,x,y in notes.get(idx,[]):
                cue = surfaces[0] if sid==30 else lookup[sid]
                require(0<=t<a['frames'] and cue in bank and not flags,key,t,cue)
                sounds.setdefault(key,[]).append([t,sid,cue,level,flags])
            if tag=='C':
                require(a['frames']==(45 if rank==4 else 48) and a['loopStart']==-1 and
                        [note[0] for note in sounds[key]]==([0,27] if rank==4 else [0,18,26]),
                        'open timing',key)
    validate_poses(NAME,web/'loot/treasure',base['textures'],anims)
    segments = [s for a in anims.values() for s in a['segs']]
    peak = max(len(s['layers']) for s in segments)
    bundle = dict(src=name,fps=60,textures=textures,anims=anims,maxLayers=peak,
                  releaseFrame=30,sounds=sounds,surfaceCues=surfaces)
    boxes = dict(schema='odin-sphere-port/hitbox@1',source=name,fps=60,
                 space='transformed RE px, x forward, y down',actions=hits)
    put(out/(NAME+'.json'),bundle,verify)
    put(out/'hitbox.json',boxes,verify)
    return dict(actions=len(anims),segments=len(segments),layers=sum(len(s['layers']) for s in segments),
                maxLayers=peak,sounds=sum(map(len,sounds.values())))


def verify(data_root=DATA,web_root=WEB):
    return run(data_root,web_root,True)


if __name__=='__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--verify',action='store_true')
    cli.add_argument('--data-root',default=DATA)
    cli.add_argument('--web-root',default=WEB)
    args = cli.parse_args()
    print('verified' if args.verify else 'wrote',run(args.data_root,args.web_root,args.verify))
