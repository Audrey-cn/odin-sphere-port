#!/usr/bin/env python3
"""Bake local pause art, portal wipes and original stage-name cards (docs/112)."""
import argparse
import json
import re
import struct
import sys
import tempfile
import unicodedata
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parent))
from bake_boot import ROOT, bake_section, parse_mbs, require, sha, publish, decode_texture, write_png
from bake_story_flow import HEROES, opening, play_calls
from bake_transmute import source_reader
from ftex_decode import parse_ftex

SCHEMA = 'odin-sphere-port/drama-ui@1'
BANKS = ('pause','cards','wipe')
WIPES = [(934,'FADE_OUT_A',2),(935,'FADE_IN_A',2),(936,'FADE_OUT_B',4),(937,'FADE_IN_B',4)]
PAUSE = [(855+i, f'MULTI_HELP_{i+1}', 1) for i in range(3)] + [
    (885+i, f'MULTI_F_3_{i+1}', 1) for i in range(3)] + [
    (925+i, f'MULTI_B_2_{i+1}', 2 if i==2 else 1) for i in range(4)]
TITLES = ['L_'+name for name in ('VALKYRIE','POOKA','FAERIE','BLACK','FATE','ENDING','REEL',
          '0_0','A_A','A_B',*[f'A_{i}' for i in range(8)],*[f'B_{i}' for i in range(1,7)])]


def boss_card(read, hero, class_id):
    """Follow RE's TBH and its four player-dependent alternatives."""
    require(24<=class_id<=58,'unknown boss class',class_id)
    base=0x81463aee
    branch=base+2*read(base+2*(class_id-24),'<H')[0]
    # The comparisons at 0x81463cbe/3d60/3e00/3ea2 read player id from UI+15a8.
    alternatives={32:(1,0x81463cc4,0x81463d12),33:(0,0x81463d64,0x81463db2),
                  31:(4,0x81463e06,0x81463e54),30:(4,0x81463ea8,0x81463ef6)}
    pc=branch
    if class_id in alternatives:
        tested,yes,no=alternatives[class_id]
        require(yes-branch in (4,6),class_id,hex(branch))
        pc=yes if hero==tested else no
    def imm(where,opcode):
        a,b=read(where,'<2H')
        require(a&0xfbf0==opcode,'MOVW/MOVT',hex(where))
        return ((a&15)<<12)|((a&0x400)<<1)|((b&0x7000)>>4)|(b&255)
    return imm(pc,0xf240) | imm(pc+4,0xf2c0)<<16


def stage_index(cpk,web):
    """RE has one location per act. An SSB can load several sets in that act."""
    read=source_reader(cpk.parent/'vpk/eboot.bin')
    graph=json.loads((web/'scenes/route_graph.json').read_bytes())['chars']
    story=json.loads((web/'story-flow.json').read_bytes())['books']
    books={}
    pages=set()
    counts=dict(drama=0,home=0,battle=0)
    omitted=[]
    for k,(actor,letter) in enumerate(zip(HEROES,'ABCDE')):
        book=story[actor]
        route=graph[actor]
        chapters=books[actor]={}
        for chapter in range(8):
            acts=chapters[str(chapter)]={}
            parts=('2','5','6') if chapter==0 else ('1_H1','2','3','4','4_B','6')
            for act,part in enumerate(parts,1):
                stem=f'{letter}{chapter}_{part}'
                raw=(cpk/'Odin2_OR'/(stem+'.ssb')).read_bytes()
                require(struct.unpack_from('<II',raw,raw.index(struct.pack('<I',0x8070))+4)==
                        (chapter,act),stem,'chapter and act')
                named=[]
                for command in re.finditer(rb'\x65\x80\x00\x00',raw):
                    end=raw.index(0,command.end())
                    page=raw[command.end():end].decode().lower()
                    key=struct.unpack_from('<II',raw,(end//4+1)*4)
                    if page=='book':
                        require(key==(255,255),stem,key)
                        continue
                    require(key==(chapter,act),stem,page,key)
                    named.append(dict(page=page,offset=command.start()))
                require(named,stem,'missing SSB location')
                ids=[]
                if part in ('1_H1','3','5'):
                    kind='home' if part=='1_H1' else 'battle'
                    table=0x818368c8 if kind=='home' else 0x81836968
                    addr=read(table+4*(8*k+chapter),'<I')[0]
                elif part=='4_B':
                    kind='battle'
                    node=route['scenes'][route['chapters'][chapter-1]['goal']]
                    require(node['exit'] and node['chapter'].startswith(str(chapter)+'_'),stem,node['id'])
                    addr=boss_card(read,k,node['units'][0]['classId'])
                else:
                    kind='drama'
                    # 0x813ed566: 23 slots per hero, padded strings of eight
                    # bytes at 0x816644ac, parallel 32-bit act numbers.
                    slot=23*k+(act//2 if not chapter else 2+3*(chapter-1)+act//2-1)
                    addr=0x816644ac+8*slot
                    require(read(0x8183737c+4*slot,'<I')[0]==act,stem,'RE act')
                    ids=opening(raw) if not chapter and act==1 else list(play_calls(raw).values())
                    if chapter:
                        group={2:'start',4:'boss',6:'end'}[act]
                        queue=book['chapters'][chapter-1][group]
                    else:
                        queue=book['prologue' if act==1 else 'afterTutorial']
                    require(ids and ids==queue,stem,'SSB / story-flow mismatch')
                page=read(addr,'<8s')[0].split(b'\0',1)[0].decode().lower()
                row=acts[str(act)]=dict(script=stem,kind=kind,address=addr,default=None,byId={})
                if not page:
                    require(ids and ids[0].startswith('G0_'),stem,'unexpected blank')
                    omitted.append(stem)
                    continue
                require(page==named[0]['page'],stem,page,named[0])
                pages.add(page)
                counts[kind]+=1
                row['default']=named[0]
                if ids:
                    row['byId'][ids[0]]=named[0]
    require(counts==dict(drama=113,home=35,battle=75) and omitted==['C6_6','D3_6'],
            'RE stage coverage',counts,omitted)
    return dict(schema='odin-sphere-port/drama-cards@1',books=books),pages


def save_texture(tex,target,verify):
    with tempfile.TemporaryDirectory(dir=None if verify else target.parent) as tmp:
        png=Path(tmp)/target.name
        write_png(png,tex['w'],tex['h'],tex['img'])
        if verify:
            require(sha(png)==sha(target),target,'stale texture')
        else:
            png.replace(target)


def check_wipes(cpk,payload):
    # ScreenEffect_PortalWipe selects out modes 1,3,5 and in modes 4,2,6.
    # The odd modes close. Modes 2 and 3 reflect the entire effect in X.
    read=source_reader(cpk.parent/'vpk/eboot.bin')
    require(read(0x81655be4,'24s')[0]==b'ScreenEffect_PortalWipe\0','wipe player')
    for addr,data in ((0x811b168a,'030e09061316'),(0x813e8d08,'012100e00321'),
                      (0x813ec478,'042100e00221'),(0x813e8caa,'0a22'),(0x813ec448,'0a22')):
        require(read(addr,f'{len(data)//2}s')[0].hex()==data,'wipe dispatch',hex(addr))
    for _,label,count in WIPES:
        c=payload['clips'][label]
        tracks=c['tracks']
        require(c['main']==int('OUT' in label) and tracks[c['main']]['length']==21,label)
        for i,t in enumerate(tracks):
            a,b=t['keys']
            require(a[0]==0 and a[1]==b[0] and b[1]==1 and t['loop']==-1 and
                    bool(a[8]&0x2000)==(i==c['main']) and a[6:8]==[1,1],label,i)
            if i>=2:
                # B uses a mirrored copy of each A-style strip on the
                # opposite side. The second copy has no completion signal.
                for k,base in zip(t['keys'],tracks[i-2]['keys']):
                    require(k[:8]==base[:8] and k[8]==(base[8]&~0x2000)|3,label,i)
        require(len(tracks)==count,label)
    for pose in payload['poses']:
        for dst,uv,tex,blend,color,flags in pose:
            require(color=='#000000ff' and not flags&2 and
                    ((flags&4 and blend==6) or (tex==1 and blend==0 and
                     uv==[[463,239],[501,239],[501,167],[463,167]] and
                     dst[0][0]>dst[2][0] and dst[0][1]>dst[2][1])),'wipe mask',dst)


def bake(name,cpk,web,verify):
    shared=name in ('pause','wipe')
    source='Interface' if shared else 'StageName'
    d=cpk/('Odin2_PATCH1_RE' if shared else 'Odin2_RE')/'GUI'
    mbs=d/f'RESD_{source}.mbs'
    ftx=d/f'SD_{source}.ftx'
    sec=parse_mbs(mbs.read_bytes(),source)['sect']
    folder=web/'drama-ui'/name
    if not verify:
        folder.mkdir(parents=True,exist_ok=True)
    used=set()
    payload=dict(schema=SCHEMA,bank=source,mbs=sha(mbs),ftx=sha(ftx),clips={},poses=[],transforms=[],textures={})
    if name=='wipe':
        objects=WIPES
        payload['bank']='wipe'
    elif name=='pause':
        raw=(cpk/'Odin2_OR/sysmsg.txt').read_bytes()
        text=raw[64:].rstrip(b'\0').decode('cp932').split('\0')
        require(len(text)==struct.unpack_from('<I',raw,16)[0],'sysmsg length')
        options=[dict(id=i,label=unicodedata.normalize('NFKC',text[i].removeprefix('@s(1)')).strip(),
                      helpId=i+3,help=text[i+3]) for i in (1141,1139,1140)]
        require([o['label'] for o in options]==['CANCEL','SKIP','SKIP ALL'],'drama menu order')
        patched=(cpk/'Odin2_PATCH1_OR/sysmsg.txt').read_bytes()
        patch_text=patched[64:].rstrip(b'\0').decode('cp932').split('\0')
        require(patch_text[1315:1321]==text[1139:1145],'changed drama menu language')
        payload['options']=options
        objects=PAUSE
    else:
        objects=[(0,'drama_a',25),(1,'drama_b',1),(4,'home',8),(5,'home_1',7),(6,'battle',18)]
        names=TITLES+[text+'_1' for text in TITLES]
        objects.extend((i,text,sec['obj'][i]['track_no']) for i,text in enumerate(names,7))
    bake_section(payload,sec,objects,0,used)
    if name=='wipe':
        check_wipes(cpk,payload)
    require(used==({0,1} if shared else {0,1,2}),'texture slots',name,used)
    for i,tex in enumerate(decode_texture(ftx.read_bytes())):
        if i not in used:
            continue
        file=f'{i}.png'
        target=(web/'menu/Interface' if shared else folder)/file
        save_texture(tex,target,shared or verify)
        payload['textures'][str(i)]=dict(file=('../../menu/Interface/' if shared else '')+file,w=tex['w'],h=tex['h'])
    if name=='cards':
        index,locations=stage_index(cpk,web)
        # Keep the previous prologue lookup available to cached clients.
        links=payload['links']={}
        for actor,chapters in index['books'].items():
            links[actor]={}
            for act in (1,2):
                item=chapters['0'][str(act)]
                links[actor][item['kind']]=dict(script=item['script'],**item['default'],chapter=0,act=act)
        pages=payload['pages']={}
        base=ftx.read_bytes()
        common=parse_ftex(base)[1][1]['gxt_off']
        for page in sorted(locations):
            source=d/f'SD_StageName{page}.ftx'
            data=bytearray(source.read_bytes())
            require(len(parse_ftex(data)[1])==3 and parse_ftex(data)[1][1]['gxt_off']==common
                    and data[common:]==base[common:],page,'shared page mismatch')
            # The last two texture pages are byte identical. Only decode page 0.
            struct.pack_into('<I',data,12,1)
            tex,=decode_texture(data)
            file='stage-'+page+'.png'
            save_texture(tex,folder/file,verify)
            pages[page]=dict(file=file,w=tex['w'],h=tex['h'],ftx=sha(source))
    path=folder/'rig.json'
    if verify:
        require(json.loads(path.read_bytes())==payload,path,'source mismatch')
    else:
        publish(path,payload)
    if name=='cards':
        path=folder.parent/'index.json'
        if verify:
            require(json.loads(path.read_bytes())==index,path,'source mismatch')
        else:
            publish(path,index)
    return dict(objects=len(objects),textures=len(used)+len(payload.get('pages',{})),
                tracks=sum(len(c['tracks']) for c in payload['clips'].values()))


def run(data_root=ROOT/'data/dump',web_root=ROOT/'data/web',verify=True,banks=BANKS):
    return {bank:bake(bank,Path(data_root)/'cpk',Path(web_root),verify) for bank in banks}


def verify(data_root,web_root):
    return run(data_root,web_root,True)


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--bank',choices=BANKS)
    p.add_argument('--verify',action='store_true')
    p.add_argument('--data-root',type=Path,default=ROOT/'data/dump')
    p.add_argument('--web-root',type=Path,default=ROOT/'data/web')
    a=p.parse_args()
    print('verified' if a.verify else 'built',run(a.data_root,a.web_root,a.verify,(a.bank,) if a.bank else BANKS))
