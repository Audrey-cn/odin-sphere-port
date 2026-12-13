#!/usr/bin/env python3
"""Bake RE actor item poses and marker data with the original hero textures (docs/128)."""
import argparse
from hashlib import sha256
from math import pi
from pathlib import Path
import struct
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'tools'))
from bake_garden import shared, motion, cooking, loot, phozons, audio, read, IMAGE
from bake_heroes import require, RIGS
from bake_item_use import extract
from bake_powers import TABLES, half, immediate, jump, method, validate_poses
from bake_transmute import source_reader

SCHEMA = 'odin-sphere-port/item-actions@1'
# Two separate jump tables at the hero's +1c0, selected by command range.
POSES = {'gwen':0x812fdd5a, 'cornelius':0x812f342e, 'mercedes':0x81308c6e,
         'oswald':0x81315f6c, 'velvet':0x81349178}
CROUCH = ('CROUCH','C_IDLE','C_IDLE_B','C_TURN','CROUCH_END')
ITEM = ('ITEM','I_IDLE','ITEM_END','ITEM2','I2_IDLE','ITEM2_END')
FOOD = ('EAT_1','EAT_2','EAT_END','DRINK_1','DRINK_2','DRINK_END',
        'HOIST','H_IDLE','HOIST_END','PLANT','THROW','DUMP','DUMP_B')


def commands(raw):
    result = {}
    for names, base, pcs in [
        (CROUCH,0x4e2f,(0x3305be,0x3306aa,0x3306d8,0x33089c,0x33094e)),
        (FOOD,0x2756,(0x334444,0x334458,0x334468,0x333dbe,0x333dd0,0x333dde,
                      0x333b0c,0x333b1e,0x333b30,0x333522,0x33371c,0x33370c,0x3332dc))]:
        for i,(name,pc) in enumerate(zip(names,pcs)):
            code=immediate(raw,0x81000000+pc)
            require(code==base+i,name,'command')
            result[name]=code
    result.update({name:0x4e53+i for i,name in enumerate(ITEM)})
    for name,pc in [('ITEM',0x81334d86),('I_IDLE',0x81334dd4),
                    ('ITEM_END',0x81334fec),('I2_IDLE',0x81333e42)]:
        require(immediate(raw,pc)==result[name],name,'item command')
    require(half(raw,0x8133052e)&0xfff==0x4fc and immediate(raw,0x81334558)==9 and
            immediate(raw,0x81334566)==0x4e,'pickup and eat state')
    return result


def pickup(raw, dump, web):
    names=audio.cue_map(dump)
    bank=read(web/'audio/runtime.json')['actions']['cues']
    ids={'coin':immediate(raw,0x81337e9c),'item':0x10000+immediate(raw,0x81337f16)}
    require(ids=={'coin':291,'item':100857} and half(raw,0x81337e92)==0x2807 and
            half(raw,0x81337f1a)==0xf2c0 and half(raw,0x81337f1c)==0x0101,'pickup branch')
    require(immediate(raw,0x81337ea0)==immediate(raw,0x81337f1e)==127,'pickup volume')
    cues={key:names[sid] for key,sid in ids.items()}
    require(cues=={'coin':'ON_MEMORY_0629','item':'ON_MEMORY_0857'} and
            all(bank.get(key) for key in cues.values()),'pickup audio')
    return cues


def grips(hit,flag,atan):
    # 812db056..b2ec reads vertices 0 and 3. The vector rotates the
    # held actor independently of the hand polygon's size. Store the
    # Three.js angle for a right-facing hero, in radians (positive Y up).
    for segment in hit['segs']:
        for box in segment['boxes']:
            if box['flags']!=flag:
                continue
            (x,y),_,_,(u,v)=box['poly']
            dx,dy=u-x,y-v
            a,b=abs(dx),abs(dy)
            require(max(a,b)>0,'empty grip',box)
            angle=atan[int(min(a,b)/max(a,b)*1024)]
            if b>a:
                angle=0x4000-angle
            if dx<0:
                angle=0x8000-angle
            if dy<0:
                angle=-angle
            start=segment['start']
            yield dict(frame=start,end=start+segment['f'],x=x,y=y,rot=round(angle*pi/32768,7))


def mark(tag, obj, clip, hit, section, flag, atan):
    rows=[struct.unpack('<iiiH6x',bytes.fromhex(x['hex']))
          for x in section['sb'][obj['sb_id']:obj['sb_id']+obj['sb_no']]]
    hand=list(grips(hit,flag,atan))
    frames=clip['frames']
    # Waits and repeated bites are timed separately from the FMBS end flag.
    # In particular, Oswald EAT_1 has a secondary flag at 24 but cue 67 at 47.
    short=tag.removeprefix('B_') in ('CROUCH','C_TURN','CROUCH_END','ITEM','ITEM_END',
           'ITEM2','ITEM2_END','EAT_END','DRINK_END','HOIST','HOIST_END','THROW','DUMP')
    end=clip.get('endFrame') if short else frames
    require(end and 0<end<=frames,tag,'exit')
    clip['endFrame']=hit['endFrame']=end
    result=dict(index=obj['i'],frames=frames,endFrame=end,flag=flag,hold=hand)
    for kind,key in [(0,'cancel'),(1,'skip')]:
        times=[r[0] for r in rows if r[3]==kind]
        if times:
            result[key]=times[0]
    if tag in ('EAT_1','EAT_2'):
        release,=[r[0] for r in rows if r[3]==9]
        require(0<=release<frames,tag,'bite')
        result['release']=release
    elif tag in ('THROW','DUMP'):
        require(hand and hand[-1]['end']<end,tag,'release')
        result['release']=hand[-1]['end']
    if tag in ('EAT_1','EAT_2','DRINK_1','DRINK_2','H_IDLE','HOIST','THROW','DUMP'):
        require(hand and [r['frame'] for r in hand]==[0]+[r['end'] for r in hand[:-1]],
                tag,'discontinuous hand')
    return result


def build(raw, codes, cues, hero, cpk, web, atan):
    name,body,sect=cooking.load(cpk,'Character',RIGS[hero][0])
    base=shared(cpk,web,'heroes',hero,body)
    vt=TABLES[hero][0]
    garden=read(web/'garden'/(hero+'.json'))
    require(base['src']==garden['src']==name and method(raw,vt,0x4fc)==0x81337dd8,
            hero,'rig and pickup slot')
    require(method(raw,vt,0x224)==(0x8131d800 if hero=='oswald' else 0x812daf4c)
            and method(raw,vt,0x228)==0x8154eb24,hero,'hand transform')
    poses=POSES[hero]
    actions=phozons.TABLES[hero]
    require(half(raw,poses-4)==half(raw,actions-4)==0xe8df,hero,'dispatch tables')
    indices,aliases={},{}
    for key,command in codes.items():
        target=jump(raw,poses,command-0x4e21) if command>=0x4e21 else jump(raw,actions,command-10000)
        if key=='C_IDLE_B' and hero!='mercedes':
            require(half(raw,target)==0xf05f and half(raw,target+2)==0x30ff,hero,'missing second idle')
            continue
        idx=immediate(raw,target)
        if key in ('PLANT','DUMP_B'):
            require(garden['indices'][key]==idx,hero,key,'shared garden pose')
            continue
        indices[key]=idx
        if hero=='oswald':
            branch=jump(raw,0x8131650c,idx)
            if key in CROUCH:
                indices['B_'+key]=immediate(raw,branch)
                aliases[key]='B_'+key
            else:
                require(branch==0x8131697c,key,'unexpected alternate pose')
    anims,hits,marks={},{},{}
    for tag,index in indices.items():
        obj=sect['obj'][index]
        require(obj['name']==tag and obj['track_no'],hero,tag,index,obj['name'])
        clip,hit=motion(body,sect,obj)
        marks[tag]=mark(tag,obj,clip,hit,sect,15 if hero=='mercedes' else 16,atan)
        anims[tag],hits[tag]=clip,hit
        for seg in hit['segs']:
            roles={b['role'] for b in seg['boxes']}
            require('hit' not in roles and 'hurt' in roles,hero,tag,seg['start'],roles)
    validate_poses(hero,web/'heroes'/hero,base['textures'],anims)
    require(marks['EAT_1']['release']==marks['EAT_2']['release'],hero,'bite difference')
    return dict(schema=SCHEMA,src=name,fps=60,marks=marks,aliases=aliases,pickup=cues,
                anims=anims,actions=hits)


def bottle_assets(dump,web,use,checking):
    # 812a2794 (drink) and 812a64ba (hoist) have independent actor clocks.
    # A full bottle selects POTION[2]. A completely consumed ordinary
    # potion selects 597. Milk, warmer and cooler have their own empty pose.
    table=source_reader(dump/'vpk/eboot.bin')
    require(table(0x812a28dc,'<H')==table(0x812a65ca,'<H')==(0x281b,),
            'opening threshold')
    require(table(0x812a9334,'<2H')==(0x281e,0xdb01),'potion subclass limit')
    cpk=dump/'cpk'
    src,body,section=cooking.load(cpk,'OnMemory','OnMemory')
    base=shared(cpk,web,'loot','treasure',body)
    textures=[dict(t,file='../../../loot/treasure/'+t['file']) if t else None
              for t in base['textures']]
    labels=audio.cue_map(dump)
    bank=read(web/'audio/runtime.json')['actions']['cues']
    notes=audio.parse_otm(loot.source('OTM/OnMemory.otm',cpk))
    result={}
    for sid,rule in use.items():
        mode=rule['mode']
        if mode not in ('HOIST','DRINK'):
            continue
        ident=int(sid)
        row=table(0x81811bbc+52*ident,'<13i')
        # ITEM 405..413 are placeholders. 812a9334 rejects subclasses >=30.
        if row[1]==6 and row[2]>=30:
            require(405<=ident<=413 and row[2]==ident-375,ident,'unregistered potion')
            continue
        if ident==217:
            require(row[9]==381,'fresh milk')
            start=row[9]+1
        else:
            require(row[1]==6 and 0<=row[2]<30,ident,'potion class')
            start,charges=table(0x81822ba8+144*row[2]+8,'<2i')
            require(charges==1,ident,'partial bottle requires U3')
        ids={'U1':start, 'UX':start+3 if ident in (217,401,402) else 597}
        if mode=='HOIST':
            ids['IDLE']=row[9]
        else:
            ids['U2']=start+1
        sounds={}
        for key,index in ids.items():
            obj=section['obj'][index]
            if key!='IDLE':
                require(obj['name'].endswith('_'+key) or
                        key=='UX' and obj['name']=='ITEM_MAGICMIX_XX1',ident,key,index)
            events=[]
            for f,sound,level,flag,track,x,y in notes.get(index,[]):
                require(track<obj['track_no'] and sound in labels and labels[sound] in bank and
                        flag==0 and key=='U1',ident,key,'bottle note',f,sound)
                events.append([f,sound,labels[sound],level,flag])
            sounds[key]=events
        expected={217:(4,60),401:(3,60),402:None}.get(ident,(10,110))
        require(sounds['U1']==([] if expected is None else
                [[expected[0],289,'ON_MEMORY_0625',expected[1],0]]),ident,'open')
        dirs=[]
        for grade in range(1 if ident in (217,401,402) else 9):
            anims={}
            for key,index in ids.items():
                obj=section['obj'][index]
                if index==597 or ident in (217,401,402):
                    clip,_=motion(body,section,obj)
                else:
                    clip,_=loot.bottle(body,section,obj,grade)
                anims[key]=clip
            validate_poses(sid,web/'loot/treasure',base['textures'],anims)
            stem='p%d_%d'%(ident,grade)
            folder='item-actions/bottles/'+stem
            peak=max(len(seg['layers']) for a in anims.values() for seg in a['segs'])
            bundle=dict(src=src,fps=60,textures=textures,anims=anims,maxLayers=peak)
            loot.put(web/folder/(stem+'.json'),bundle,checking)
            dirs.append(folder)
        result[sid]=dict(dirs=dirs,openFrames=27,indices=ids,sounds=sounds)
    return result


def run(data_root,web_root,checking):
    dump,web=Path(data_root),Path(web_root)
    raw=(dump/'vpk/eboot.bin').read_bytes()
    require(sha256(raw).hexdigest()==IMAGE,'unrecognized RE program')
    codes=commands(raw)
    cues=pickup(raw,dump,web)
    use=extract(dump)
    table=source_reader(dump/'vpk/eboot.bin')
    atan=table(0x816ce550,'<1025H')
    require(atan[:3]==(0,10,20) and atan[-1]==8192 and immediate(raw,0x812db0a6)==3,
            'hand rotation lookup')
    require(table(0x813344ca,'<3H')==(0xf8d5,0x3fc,0x281e) and
            table(0x813306ce,'<4H')==(0xf8d5,0x400,0xf5b0,0x7f96),'food and idle clocks')
    bottles=bottle_assets(dump,web,use,checking)
    packs={hero:build(raw,codes,cues,hero,dump/'cpk',web,atan) for hero in RIGS}
    require([round(p['rot']*180/pi) for p in packs['gwen']['marks']['DRINK_1']['hold']]
            ==[44,83,115,115],'drink angle')
    for tag,expected in [('EAT_1',[7,15,24,10,12]),('THROW',[18,25,18,19,18]),
                         ('DUMP',[4,20,25,12,8])]:
        require([p['marks'][tag]['release'] for p in packs.values()]==expected,tag,'timing')
    for hero,pack in packs.items():
        pack['use']=use
        pack['bottles']=bottles
        loot.put(web/'item-actions'/(hero+'.json'),pack,checking)
    clips=[a for p in packs.values() for a in p['anims'].values()]
    return dict(heroes=len(packs),actions=len(clips),segments=sum(len(c['segs']) for c in clips),
                frames=sum(c['frames'] for c in clips),pickup=cues,items=len(use),
                bottles=len(bottles),variants=sum(len(b['dirs']) for b in bottles.values()))


def verify(data_root=ROOT/'data/dump',web_root=ROOT/'data/web'):
    return run(data_root,web_root,True)


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--data-root',default=ROOT/'data/dump')
    p.add_argument('--web-root',default=ROOT/'data/web')
    p.add_argument('--verify',action='store_true')
    args=p.parse_args()
    print(run(args.data_root,args.web_root,args.verify))
