#!/usr/bin/env python3
"""Export the local RE planting, tree, animal and wild rose resources. See docs/77."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import struct
import sys
import unicodedata

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'tools'))
import bake_attic_audio as audio
import bake_cooking as cooking
import bake_heroes as heroes
import bake_loot as loot
import bake_phozons as phozons
import bake_powers as powers
import enemy_arrange
import probe_garden
from bake_finale import IMAGE
from bake_heroes import require

SCHEMA = 'odin-sphere-port/garden@1'
ACTIONS = 'odin-sphere-port/garden-actions@1'
# Ordered FMBS object numbers: rest, transition, rest, ... , last rest, finish.
TREES = {
    1: range(183,193),
    2: range(156,170),
    3: [156,157,158,*range(171,182)],
    4: [109,111,112,114,115,117,118,120,121,123,124,126,127,128,129,130],
    5: range(140,150),
    6: range(209,217),
    7: range(200,208),
}
SPOIL = {1:256,2:238,3:249,4:227}


def read(path):
    return json.loads(path.read_bytes())


def shared(cpk,web,bank,actor,body):
    # No extra texture files. Check both the local source fingerprint and
    # every reused web sheet before binding these animation-only packs.
    entry, = (r for r in read(web/bank/'manifest.json')['characters'] if r['id']==actor)
    root = web/bank/actor
    bundle = read(root/(actor+'.json'))
    folder = 'OnMemory' if bank=='loot' else 'Character'
    require(entry['dir']==f'{bank}/{actor}' and entry['mbs']==bundle['src']
            and sha256(body).hexdigest()==entry['mbsSha256']
            and heroes.sha(loot.source(folder+'/'+entry['ftx'],cpk))==entry['ftxSha256'],
            actor,'shared source')
    for path in [actor+'.json']+[t['file'] for t in bundle['textures'] if t]:
        require(heroes.sha(root/path)==entry['files'][path],actor,path,'shared file')
    return bundle


def motion(body, section, obj):
    powers.normalize(section,obj)
    clip, hit = heroes.motion(body,section,obj)
    tracks = section['track'][obj['track_id']:obj['track_id']+obj['track_no']]
    stops = [t+r['frames'] for track in tracks for t,r in heroes.schedule(section,track)
             if r['flags']&0x2000 and t+r['frames']<=clip['frames']]
    if stops:
        clip['endFrame'] = hit['endFrame'] = min(stops)
    require(sum(r['f'] for r in clip['segs'])==clip['frames']==hit['frames']
            and [r['f'] for r in clip['segs']]==[r['f'] for r in hit['segs']],obj['name'],'duration')
    return clip,hit


def points(hit, flag):
    for seg in hit['segs']:
        for b in seg['boxes']:
            if b['flags']==flag:
                # 0x813cbba4 uses the incoming vertex number times eight.
                # PLANT and B_LAMB pass 0, distinct from the box midpoint.
                x,y = b['poly'][0]
                yield dict(frame=seg['start'],end=seg['start']+seg['f'],x=x,y=y)


def hero_pack(image, cpk, web, out, hero, verify):
    name,body,section = cooking.load(cpk,'Character',heroes.RIGS[hero][0])
    root = web/'heroes'/hero
    existing = shared(cpk,web,'heroes',hero,body)
    require(existing['src']==name,hero,'rig')
    anims,hits,indices = {},{},{}
    for key,action in (('PLANT',0x275f),('DUMP_B',0x2762)):
        idx = powers.immediate(image,powers.jump(image,phozons.TABLES[hero],action-10000))
        obj = section['obj'][idx]
        src = 'DUMP_ITEMRING' if (hero,key)==('cornelius','DUMP_B') else key
        require(obj['name']==src,hero,key,idx)
        a,h = motion(body,section,obj)
        require(all(s['move']==[0,0,0] and s['scale']==[1,1] for s in a['segs']),
                hero,key,'hand transform')
        anims[key],hits[key],indices[key] = a,h,idx
    powers.validate_poses(hero,root,existing['textures'],anims)
    flag = 15 if hero=='mercedes' else 16
    hand = list(points(hits['DUMP_B'],flag))
    require(len({(p['x'],p['y']) for p in hand})==1 and
            len(hand)==len(hits['DUMP_B']['segs']),hero,'drop anchor')
    # 8133337a checks the held item's state, not an FMBS frame. Once
    # it is no longer in startup states 0/1, drop in the next state update.
    d = anims['DUMP_B']
    dump = dict(flag=flag,x=hand[0]['x'],y=hand[0]['y'],frames=d['frames'],
                endFrame=d.get('endFrame',d['frames']),release=1,waitStates=[0,1])
    a = anims['PLANT']
    hold = list(points(hits['PLANT'],flag))
    release = hold[-1]['end']
    require([r['frame'] for r in hold]==[0]+[r['end'] for r in hold[:-1]]
            and release<a.get('endFrame',a['frames']),hero,'PLANT hand')
    pack = dict(schema=ACTIONS,src=name,fps=60,indices=indices,anims=anims,actions=hits)
    loot.put(out/(hero+'.json'),pack,verify)
    return dict(flag=flag,release=release,x=hold[-1]['x'],y=hold[-1]['y'],
                frames=a['frames'],endFrame=a.get('endFrame',a['frames']),hold=hold,dump=dump)


def plant_pack(dump, web, out, verify):
    cpk = dump/'cpk'
    name,body,section = cooking.load(cpk,'OnMemory','OnMemory')
    base = web/'loot/treasure'
    existing = shared(cpk,web,'loot','treasure',body)
    require(existing['src']==name,'OnMemory')
    anims,hits,index,sounds = {},{},{},{}
    names = audio.cue_map(dump)
    bank = read(web/'audio/runtime.json')['actions']['cues']
    otm = loot.source('OTM/OnMemory.otm',cpk)
    require(struct.unpack_from('<H',otm.read_bytes(),0x56)[0]==len(section['obj']),'OTM size')
    records = audio.parse_otm(otm)
    for i in [*range(70,92),*range(109,217),*(k+j for k in SPOIL.values() for j in (0,1))]:
        obj = section['obj'][i]
        if not obj['track_no']:
            continue
        key = obj['name']
        require(key and key not in anims,key,i)
        a,h = motion(body,section,obj)
        anims[key],hits[key],index[i] = a,h,key
        for frame,sid,level,flag,track,x,y in records.get(i,[]):
            if frame>=a['frames']:
                continue
            cue = names[540100+sid if sid in (0,1,15) else sid]
            require(cue in bank,key,cue)
            sounds.setdefault(key,[]).append([frame,sid,cue,level,flag])
    visible = anims.copy()
    for i in (130,138):
        # The apple tree explicitly fades to zero for the final three frames.
        a = anims[index[i]]
        tail = a['segs'][-1]
        require(tail['f']==3 and len(tail['layers'])==10 and
                all(q['color']=='#a9b1c500' for q in tail['layers']),i,'fade')
        visible[index[i]] = dict(a,segs=a['segs'][:-1])
    powers.validate_poses('garden',base,existing['textures'],visible)
    require(len(index)==122 and sum(map(len,sounds.values()))==69,'garden inventory')
    textures = [dict(t,file='../../loot/treasure/'+t['file']) if t else None for t in existing['textures']]
    peak = max(len(s['layers']) for a in anims.values() for s in a['segs'])
    bundle = dict(src=name,fps=60,textures=textures,anims=anims,maxLayers=peak)
    boxes = dict(schema='odin-sphere-port/hitbox@1',source=name,fps=60,
                 space='transformed RE px, x forward, y down',actions=hits)
    loot.put(out/'plants/plants.json',bundle,verify)
    loot.put(out/'plants/hitbox.json',boxes,verify)
    return index,hits,sounds


def seed_data(image, web, index, hits):
    catalog = web/'loot/catalog.json'
    require(heroes.sha(catalog)==read(web/'loot/manifest.json')['catalogSha256'],'catalog')
    items = read(catalog)['items']
    seeds = {}
    for k,ids in TREES.items():
        item = items[k]
        text = unicodedata.normalize('NFKC',item['description'])
        # 813ca66c bounds-checks item-1. The default returns 0.
        table = 0x813ca67a
        pc = table+2*image[table-0x81000000+0x10e0+k-1] if k<=6 else 0x813ca670
        need = powers.immediate(image,pc)
        output = (8,9,11,13,37,215,None)[k-1]
        count = (2,1,1,2,2,1,0)[k-1]
        require(item['fields'][:3]==[k,0,k-1] and
                (f'吸收{need}個魔素' if need else '無須魔素') in text and
                (f'結出{count}' if count else '產生12個魔素') in text,k,text)
        extra = {}
        if k in SPOIL:
            require(items[15+k]['fields'][9]==SPOIL[k]+1,k,'spoiled item')
            extra.update(spoil=index[SPOIL[k]],rotten=index[SPOIL[k]+1],rottenItem=15+k)
        if k==1:
            extra.update(left=[index[i] for i in (193,194,195)],
                         right=[index[i] for i in (196,197,198)])
        if k==4:
            extra.update(fruit=[index[i] for i in (131,134,136)],red=index[138])
        if k==5:
            require(items[output]['name']=='羊肉' and items[output]['fields'][6]==38,k,'lamb')
            spawns = []
            for i in (147,149):
                p, = points(hits[index[i]],16)
                require(p['end']==p['frame']+1,i,'lamb')
                spawns.append(dict(action=index[i],**p))
            extra.update(spawns=spawns,lamb=[index[i] for i in range(150,155)])
        seeds[k] = dict(name=item['name'],need=need,item=output,
                        count=count,animal='lamb' if k==5 else None,emit=12 if k==7 else 0,
                        idles=[index[i] for i in ids[::2]], moves=[index[i] for i in ids[1:-1:2]],
                        end=index[ids[-1]],extra=extra)
    return seeds


def wild_roses(image, cpk):
    addr = powers.jump(image,0x813cdfc4,22-2)
    require(powers.immediate(image,addr)==powers.immediate(image,0x813db4b8)==0xd8
            and powers.immediate(image,0x813db4a4)==0xc110
            and image.startswith(b'WildRoseMile\0',0x10e0+0x65c110),'wild rose class')
    require(powers.method(image,0x817a0f7c,0x260)==0x812af464 and
            [powers.immediate(image,a) for a in (0x812af61c,0x812af752)]==[206,207],
            'wild flower states')
    patch = (cpk/'Odin2_PATCH1_RE/DbReg/DbReg.drg').read_bytes()
    interval,radius = [struct.unpack_from('<f',patch,4+4*powers.immediate(image,a))[0]
                       for a in (0x812af622,0x812af642)]
    require((interval,radius)==(15,600),'wild flower parameters')
    wild = {}
    paths = sorted({p.relative_to(pack).as_posix() for pack in loot.packs(cpk)
                    for p in (pack/'EnemyArrange').rglob('*.oeb')})
    for rel in paths:
        units = enemy_arrange.parse_oeb(loot.source(rel,cpk).read_bytes(),rel)['units']
        for i,u in enumerate(units):
            if u['class_id']==22:
                require(u['variant']==u['wave']==u['delay_frames']==0 and
                        u['count']==1 and u['fixed'],rel,i)
                wild.setdefault(rel,[]).append(dict(unitIndex=i,x=u['x'],y=u['y'],mode=u['mode']))
    require(sum(map(len,wild.values()))==72,'flower count')
    # The wild flower initializes its own counter through the +554 method.
    # It consumes Class 22's stat record, not the seed's DRG PHOZON_NUM.
    stat,kind,rate = [powers.immediate(image,a) for a in (0x813db4ae,0x813d5dfa,0x813d5dd2)]
    require((stat,kind,rate)==(24,9,240) and
            powers.method(image,0x817a0f7c,0x554)==0x8154ee80,'wild flower phozons')
    return wild,dict(classId=22,interval=interval,radius=radius,offsetY=-200,idle=206,end=207,
                     type=kind,rate=rate)


def check_rules(image, data, seeds, index, rose):
    params,rules = data['params'],data['rules']
    require((params['PHOZON_EMIT_DIS_TO_SEED'],params['PHOZON_EMIT_INTERVAL'])==
            (rose['radius'],rose['interval']),'wild rose registry')
    require(set(rules)=={str(k) for k in seeds}|{'212'},'dispatcher items')
    for ident,row in rules.items():
        k = int(ident)
        require(len(row['stages'])==len(row['motions']) and
                sum(row['stages'])==row['need'],k,'stages')
        for obj in [n for pair in row['motions'] for n in pair]+[row['mature'],row['finish']]:
            require(obj is None or obj in index,k,'missing object',obj)
        if k==212:
            require(row['item']==35 and row['classId']==20,'chick')
            continue
        seed = seeds[k]
        require((seed['need'],seed['item'],seed['count'] or seed['emit'])==
                (row['need'],row['item'],row['count']),k,'result')
        if k in SPOIL:
            pc = (0x812a37dc,0x812a37e2,0x812a37e8,0x812a41a6)[k-1]
            row['spoiled'] = powers.immediate(image,pc)
            require(row['spoiled']==seed['extra']['rottenItem'],k,'spoiled result')
        pairs = [i for pair in row['motions'] for i in pair if i is not None]
        if k in (1,2,3,6,7):
            pairs += [row['mature'],row['finish']]
        elif k==4:
            pairs.append(130)
            require(row['finish']==138 and row['mature']==129,'apple lifecycle')
        require(pairs==[i for i in TREES[k] if k!=3 or i!=158],k,'FMBS binding')
    times = [powers.immediate(image,a) for a in (0x8119096a,0x81190948,0x81190970)]
    require(times==[3600,1800,1200],'fruit age')
    return times


def run(data_root=ROOT/'data/dump', web_root=ROOT/'data/web', verify=False):
    dump,web = Path(data_root),Path(web_root)
    out,cpk = web/'garden',dump/'cpk'
    image = (dump/'vpk/eboot.bin').read_bytes()
    require(sha256(image).hexdigest()==IMAGE,'unexpected RE executable')
    index,hits,sounds = plant_pack(dump,web,out,verify)
    seeds = seed_data(image,web,index,hits)
    wild,rose = wild_roses(image,cpk)
    data = probe_garden.extract(dump)
    timers = check_rules(image,data,seeds,index,rose)
    players = {h:hero_pack(image,cpk,web,out,h,verify) for h in heroes.RIGS}
    require([p['release'] for p in players.values()]==[34,9,7,27,16],'seed timing')
    manifest = dict(schema=SCHEMA,dir='garden/plants',objects=index,heroes=players,seeds=seeds,
                    sounds=sounds,wild=wild,wildRose=rose,spoilFrames=timers,**data)
    loot.put(out/'manifest.json',manifest,verify)
    return dict(players=len(players),seeds=len(seeds),actions=len(index),
                sounds=sum(map(len,sounds.values())),rooms=len(wild),wild=sum(map(len,wild.values())))


def verify(data_root=ROOT/'data/dump',web_root=ROOT/'data/web'):
    return run(data_root,web_root,True)


if __name__=='__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--data-root',type=Path,default=ROOT/'data/dump')
    p.add_argument('--web-root',type=Path,default=ROOT/'data/web')
    p.add_argument('--verify',action='store_true')
    args = p.parse_args()
    print(run(args.data_root,args.web_root,args.verify))
