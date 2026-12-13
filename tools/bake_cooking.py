#!/usr/bin/env python3
"""Read the local Refined restaurant tables and bake Maury, diners, dishes and menu."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import struct
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'tools'))
import bake_heroes as bh
import bake_hud as hud
import bake_loot as loot
import bake_powers as bp
from bake_finale import IMAGE
from bake_heroes import require
from probe_movement import number

SCHEMA = 'odin-sphere-port/cooking@1'
HEROES = tuple(bh.RIGS)
BANKS = dict(maury='Cook03', dishes='Restaurant', cafe='Cafe', takeout='OnMemory')
DINING = dict(gwen=0x812fdd5a, cornelius=0x812f342e, mercedes=0x81308c6e,
              oswald=0x81315f6c, velvet=0x81349178)


def registry(cpk):
    db = (cpk/'Odin2_RE/DbReg/DbRegDb.drg').read_bytes()
    old = (cpk/'Odin2_RE/DbReg/DbReg.drg').read_bytes()
    patch = (cpk/'Odin2_PATCH1_RE/DbReg/DbReg.drg').read_bytes()
    require(all(b.startswith(b'DRG\0') for b in (db,old,patch)), 'DRG header')
    num,count,_,first,table = struct.unpack_from('<5I',db,4)
    require(table==first+num*144 and len(db)==table+count*208, 'DRG size')
    pos, = [p for p in range(first,table,144) if db[p+80:p+85]==b'COOK\0']
    n,start = struct.unpack_from('<II',db,pos)
    rows = [db[table+i*208:table+(i+1)*208] for i in range(start,start+n)]
    sig = b''.join(r[4:8] for r in rows)
    require((n,start)==(91,0x17d7) and old.count(sig)==patch.count(sig)==1, 'COOK signature')
    require((old.index(sig),patch.index(sig))==(4+4*0x17fb,4+4*0x17cf),'COOK offset')
    off = patch.index(sig)
    result = {r[16:80].split(b'\0')[0].decode('ascii'):number(patch[off+i*4:off+i*4+4])
              for i,r in enumerate(rows)}
    require(len(result)==n, 'COOK duplicate')
    return result


def load(cpk, folder, name):
    f = loot.source(folder+'/RESD_'+name+'.mbs',cpk)
    raw = f.read_bytes()
    return f.name,raw,bh.mbs_dump.parse_mbs(raw,f.name)['sect']


def actor_pack(cpk,web,out,bank,verify):
    hero = bank in HEROES
    rig = bh.RIGS[bank][0] if hero else BANKS[bank]
    folder = 'OnMemory' if bank=='takeout' else 'Character'
    name,raw,sec = load(cpk,folder,rig)
    anims,hits,indices = {},{},{}
    for obj in sec['obj']:
        key,i = obj['name'],obj['i']
        if not obj['track_no'] or (hero and not re.search('HT_(SIT|EAT)',key)):
            continue
        if bank=='takeout' and (not 282<=i<=312 or i%2):
            continue
        require(key and key not in anims,bank,i,key)
        if bank=='maury' and key=='COME':
            # On each of these tracks the authored length ends precisely at
            # the hide flag. The last 1/2 one-tick key(s) lie beyond that cut.
            for idx,tail in ((93,1),(94,2),(95,2)):
                track = sec['track'][idx]
                end = track['time_id']+track['time_no']
                rows = sec['time'][end-tail-1:end]
                require(rows[0]['flags']&8 and all(r['frames']==1 for r in rows[1:])
                        and rows[-1]['flags']&0x800 and track['time_once']==-1,bank,key,idx)
                track['time_no'] -= tail
                bh.schedule(sec,track)
        bp.normalize(sec,obj)
        clip,boxes = bh.motion(raw,sec,obj)
        tracks = sec['track'][obj['track_id']:obj['track_id']+obj['track_no']]
        stops = [start+r['frames'] for t in tracks for start,r in bh.schedule(sec,t)
                 if r['flags']&0x2000 and start+r['frames']<=clip['frames']]
        if stops:
            clip['endFrame'] = boxes['endFrame'] = min(stops)
        require(sum(s['f'] for s in clip['segs'])==clip['frames'],bank,key,'duration')
        anims[key],hits[key],indices[i] = clip,boxes,key
    if hero:
        require({'_HT_SIT','HT_SIT','HT_SIT_'}|{f'HT_EAT_{k}{j}' for k in 'ABC' for j in (1,2,3)}
                <=anims.keys(),bank,'dining actions')
    if bank=='maury':
        for j in range(8):
            bell = hits['BELL_'+str(j)]
            require(all([b['aabb'] for b in s['boxes'] if b['role']=='hurt']
                        ==[[-32,-262,32,-128]] for s in bell['segs']),bank,j,'bell target')
    shared = 'heroes/'+bank if hero else ('loot/treasure' if bank=='takeout' else '')
    textures = []
    if shared:
        base = web/shared
        old = json.loads((base/(base.name+'.json')).read_bytes())
        require(old['src']==name,bank,old['src'])
        bp.validate_poses(bank,base,old['textures'],anims)
        textures = [dict(t,file='../../'+shared+'/'+t['file']) if t else None for t in old['textures']]
    else:
        texname = 'SD_'+rig+('01' if bank in ('dishes','cafe') else '')+'.ftx'
        for i,t in enumerate(bh.ftex_decode.decode_texture(loot.source(folder+'/'+texname,cpk).read_bytes())):
            f = f'tex{i}.png'
            require(t['img'] is not None, bank, 'texture',i)
            loot.put(out/bank/f,hud.png(t['w'],t['h'],t['img']),verify)
            textures.append(dict(file=f,w=t['w'],h=t['h']))
        visible = anims.copy()
        for key,a in anims.items():
            if key.endswith('_COME'):
                # Furniture is thrown in at frame 195 of Maury's entrance.
                # Keep the transparent placeholder keys, including their times.
                require([s['f'] for s in a['segs'][:2]]==[32,163] and
                        all(q.get('color')=='#ffffff00' for s in a['segs'][:2] for q in s['layers']),
                        key,'furniture delay')
                visible[key] = dict(a,segs=a['segs'][2:])
        bp.validate_poses(bank,out/bank,textures,visible)
    peak = max(len(s['layers']) for a in anims.values() for s in a['segs'])
    bundle = dict(src=name,fps=60,textures=textures,anims=anims,maxLayers=peak)
    boxes = dict(schema='odin-sphere-port/hitbox@1',source=name,fps=60,
                 space='transformed RE px, x forward, y down',actions=hits)
    loot.put(out/bank/(bank+'.json'),bundle,verify)
    loot.put(out/bank/'hitbox.json',boxes,verify)
    return indices


def menu(cpk):
    name,raw,sec = load(cpk,'GUI','Kitchin')
    tex = bh.ftex_decode.decode_texture(loot.source('GUI/SD_Kitchin.ftx',cpk).read_bytes())
    sprites,bindings,ids = {},{},{}
    for o in sec['obj']:
        key = o['name']
        if not o['track_no'] or key.startswith(('BRA_','PRICE_','CAFE_BASE','KITCHIN_BASE')):
            continue
        ids[o['i']] = key
        for j,t in enumerate(sec['track'][o['track_id']:o['track_id']+o['track_no']]):
            if j and key!='MORLEY_BASE':
                continue
            k = key if j==0 else f'{key}_{t["b14"]}'
            timing = bh.schedule(sec,t)
            row = next(r for _,r in timing if any(q.get('color')!='#ffffff00' for q in bh.pose(sec,r)))
            layers = bh.pose(sec,row)
            require(layers and all(q['flags']==1 for q in layers),k,'missing frame')
            # Overlay lines/highlights are additive in the source, not opaque.
            for mode in {q['blend'] for q in layers}:
                sprite = k+('_ADD' if mode else '')
                rows = [(q['dst'],q['uv'],q['tex'],q.get('color','#ffffffff'),q.get('tint','#ffffffff'))
                        for q in layers if q['blend']==mode]
                require(sprite not in sprites, sprite)
                sprites[sprite] = hud.raster(tex,rows,1 if key in ('DISH_BASE','MORLEY_BASE') or
                                             key.startswith('RECIPE_') else 2)
                bindings[sprite] = dict(object=o['i'],track=t['i'],label=t['b14'],
                                        key=row['key_id'],transform=row['trans_id'],blend=mode)
    frames,atlas = hud.pack(sprites)
    return ids,frames,bindings,atlas


def overrides(cpk,out,items,tables,links,ids,verify):
    # Six takeaway dishes have a total of 12 edible rows and one leftover
    # (roast lamb bone). Retain the item kind: the bone is not food.
    selected = set(range(21,33)) | {231}
    _,records = loot.item_metadata(cpk,items,selected|{8,414},tables,links)
    tex = loot.texture_set(loot.source('OnMemory/SD_OnMemory.ftx',cpk))
    clips = json.loads((out/'takeout/takeout.json').read_bytes())['anims']
    result = {}
    for j in sorted(selected):
        item = records[str(j)]
        pose = item['pose']
        key = ids[pose]
        path,_ = loot.icon(out,tex,clips[key],pose,None,verify)
        item.update(dir='cooking/takeout',idle=key,icon='cooking/'+path.split('/',1)[1])
        if j==231:
            require(item['kind']=='other' and 'effect' not in item,j,'leftover')
        else:
            require(item['kind']=='food' and item['effect']['xp']>0 and
                    items[j][6] in selected|{0},j,'takeaway item')
            item['effect']['next'] = items[j][6]
        result[str(j)] = item
    return result


def cooks(image,dump,web,indices,labels,verify):
    items,_,tables,links,_ = loot.registry(dump)
    archives = links[1]
    for hero,table in DINING.items():
        resolver = bp.method(image,bp.TABLES[hero][0],0x1c0)
        require(resolver<table<resolver+0x100 and bp.half(image,table-4)==0xe8df,hero,'TBH')
        for i in range(9):
            idx = bp.immediate(image,bp.jump(image,table,0x4e76+i-0x4e21))
            require(indices[hero][idx]=='HT_EAT_'+'ABC'[i//3]+str(1+i%3),hero,idx)
    def sheet(name):
        f = loot.source('msgsheet/'+name+'.fms',dump/'cpk')
        return {r['index']:r['text'] for r in loot.text_probe.parse_fms(f.read_bytes())['entries']}
    item,msg = sheet('ItemList'),sheet('SystemMsg')
    def data(addr,fmt):
        return struct.unpack_from('<'+fmt,image,0x800100+(addr-0x81800000))
    # Menu is built kitchen first, then café. Archive ordering is the reverse.
    order,recipes = [],{}
    for group,offset,info,count in [('dishes',0x81822324,0x818224f0,34),
                                    ('cafe',0x818222b8,0x818223ac,27)]:
        for i,book in enumerate(data(offset,f'{count}i')):
            check,*by_hero = data(info+12*i,'i5b')
            require(book==check and items[book][1]==10,book,'menu order')
            idx = items[book][2]
            b,unlock,dish,*tail = data(0x8181ea64+48*idx,'9i8Bi')
            materials,payment,label = tail[:6],tail[6:14],tail[14]
            require(b==book and 0<=idx<61 and all(i>=0 for i in materials),book,'recipe table')
            if book==643:
                require(label==-1 and by_hero==[9]*5 and book not in archives,book,'hidden row')
                continue
            require(item[book].endswith(msg[1553+archives[book]]),book,'archive')
            require(all(0<x<=8 for x in by_hero),book,'menu gates')
            require(label in labels,book,'label')
            args = [x for x in materials if x]
            require(args and materials[:len(args)]==args,book,'ingredient list')
            kind = items[dish][7]
            bank = 'takeout' if kind==0 else group
            base = tables['food'][items[dish][2]]
            bites,chain = [],[]
            current = dish
            while current and items[current][1]==1:
                require(current not in chain,current,'food chain')
                chain.append(current)
                bites.append(indices[bank][items[current][9]])
                current = items[current][6]
            require(current==(231 if book==671 else 0),book,'leftover')
            require(kind==0 or (len(chain)==3 and kind in (8,9,10)),book,kind)
            order.append(book)
            recipes[str(book)] = dict(id=book,name=item[dish],original=item[dish],
                item=dish,archiveId=archives[book],ingredients=args,exp=base[1],maxHp=base[3],
                heal=base[4],bonus=list(base[5:8]),unlock=unlock,menu=labels[label],
                group=group,dir='cooking/'+bank,bites=bites,chain=chain,type=kind,
                chew=[items[j][8] for j in chain],
                takeout=kind==0,leftover=current,restaurant=dict(exp=base[0],maxHp=base[2],coinBytes=payment),
                menuFlags=by_hero)
    require(set(order)==set(range(644,704)) and len(order)==60,'menu coverage')
    require(all(not r['unlock'] or str(r['unlock']) in recipes for r in recipes.values()),'upgrade link')
    require(recipes['693']['bites']==['OMELET_1','OMELET_2','OMELET_3'] and
            recipes['693']['ingredients']==[212] and recipes['693']['menu']=='K_25','omelet')
    takeout = overrides(dump/'cpk',web/'cooking',items,tables,links,indices['takeout'],verify)
    require(set(takeout)=={str(i) for r in recipes.values() if r['takeout']
                           for i in r['chain']+[r['leftover']] if i},'takeaway coverage')
    names = {str(i):item[i] for i in sorted({i for r in recipes.values() for i in r['ingredients']})}
    manifest = json.loads((web/'audio/audio_manifest.json').read_bytes())
    audio = json.loads((web/'audio/runtime.json').read_bytes())['npc']
    cues = {c['cue_id']:c for c in manifest['cues'] if c['container']=='npc_re.acb'}
    # 0x812b01ac and 0x812b0e36 both convert SystemMsg to npc_re cue.
    op, = struct.unpack_from('<I',image,0x10e0+0x2b01bc)
    require(op==0x00eff1b1 and msg[193]==msg[1002] and msg[196]==msg[1005],'dialogue origin')
    dialogue = {}
    for i in range(1002,1050):
        cue = cues[i-((op>>16)&255)]
        voice = cue['name']
        require(voice==f'Moory_{i-1001:02}' and (web/'audio'/audio[voice]).is_file(),voice,'clip')
        dialogue[str(i)] = dict(text=msg[i],original=msg[i],voice=voice,
                                cue=cue['cue_id'],ms=cue['cue_length_ms'])
    first = {k:list(range(1003+3*i if i else 1002,1006+3*i)) for i,k in enumerate(HEROES)}
    return dict(recipes=recipes,order=order,ingredientNames=names,first=first,dialogue=dialogue,
                itemOverrides=takeout,firstBite=bp.immediate(image,0x8132c5b0),
                messages={str(i):loot.text(msg[i]).replace('@#(100)', ' F ')
                          for i in (*range(180,197),*range(980,1002))})


def run(data_root=ROOT/'data/dump',web_root=ROOT/'data/web',verify=False):
    dump,web = Path(data_root),Path(web_root)
    out,cpk = web/'cooking',dump/'cpk'
    image = (dump/'vpk/eboot.bin').read_bytes()
    require(hashlib.sha256(image).hexdigest()==IMAGE,'different game build')
    params = registry(cpk)
    indices = {k:actor_pack(cpk,web,out,k,verify) for k in (*BANKS,*HEROES)}
    ids,frames,bindings,pixels = menu(cpk)
    detail = cooks(image,dump,web,indices,ids,verify)
    info = dict(schema=SCHEMA,params=params,frames=frames,bindings=bindings,
                characters=[dict(id=k,dir='cooking/'+k) for k in indices],**detail)
    loot.put(out/'atlas.png',pixels,verify)
    loot.put(out/'manifest.json',info,verify)
    return dict(recipes=len(info['order']),actors={k:len(v) for k,v in indices.items()},
                menu=len(frames),dialogue=len(info['dialogue']),params=len(params))


def verify(data_root=ROOT/'data/dump',web_root=ROOT/'data/web'):
    return run(data_root,web_root,True)


if __name__=='__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--verify',action='store_true')
    cli.add_argument('--data-root',default=ROOT/'data/dump')
    cli.add_argument('--web-root',default=ROOT/'data/web')
    args = cli.parse_args()
    print('verified' if args.verify else 'wrote',run(args.data_root,args.web_root,args.verify))
