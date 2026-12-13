#!/usr/bin/env python3
"""Independent SSB/ODB audit of RE act bindings and in-room conversations."""
import argparse
from collections import Counter
import json
from pathlib import Path
import struct
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bake_story_flow import HEROES, ROOT, opening, play_calls, require
from odb_dump import parse_odb


def check(data_root=ROOT/'data/dump', web_root=ROOT/'data/web'):
    cpk=Path(data_root)/'cpk'
    web=Path(web_root)
    def read(path):
        return json.loads((web/path).read_bytes())
    index=read('drama-ui/index.json')
    require(index['schema']=='odin-sphere-port/drama-cards@1','schema')
    rig=read('drama-ui/cards/rig.json')
    for frame in rig['clips']['home']['tracks'][1]['keys']:
        quads=rig['poses'][frame[2]]
        if not quads:
            continue
        require(len(quads)==111 and all(q[5]==1 for q in quads[:79]),'home ink')
        for dst,uv,tex,blend,color,attr in quads[79:]:
            require((blend,color,attr)==(0,'#000000ff',5) and dst[0][0]<dst[2][0]
                    and dst[0][1]<dst[2][1],'home mask')
        for dst,uv,*_ in quads:
            require(dst[0][0]==dst[1][0] and dst[0][1]==dst[3][1] and
                    all(uv[0][i]+uv[2][i]==uv[1][i]+uv[3][i] for i in (0,1)),'ink axis')
    voices=read('audio/runtime.json')['npc']
    films={e['id']:e for e in read('drama/manifest.json')['scenes']}
    events={}
    for chapters in read('text/story_events.json')['chapters'].values():
        for stages in chapters.values():
            for row in stages.values():
                for item in row['events']:
                    events.setdefault(item['id'],[]).append(item)
    pages,spoken,unvoiced=set(),set(),set()
    totals=Counter()
    for book,hero in zip('ABCDE',HEROES):
        for n in range(8):
            scripts=['1_H1','2','3','4','4_B','6'] if n else ['2','5','6']
            acts=index['books'][hero][str(n)]
            require(set(acts)==set(map(str,range(1,len(scripts)+1))),hero,n)
            for act,part in enumerate(scripts,1):
                stem=f'{book}{n}_{part}'
                raw=(cpk/'Odin2_OR'/(stem+'.ssb')).read_bytes()
                calls=play_calls(raw)
                ids=opening(raw) if part=='2' and n==0 else list(calls.values())
                row=acts[str(act)]
                kind={'1_H1':'home','3':'battle','4_B':'battle','5':'battle'}.get(part,'drama')
                require((row['script'],row['kind'])==(stem,kind),stem)
                if ids and ids[0].startswith('G0_'):
                    # Both scenes first display a G_Word. Later set changes in
                    # the same SSB do not introduce another act.
                    require(stem in ('C6_6','D3_6') and not row['default'] and not row['byId'],stem)
                    totals['omitted']+=1
                    continue
                page=row['default']['page']
                at=row['default']['offset']
                end=raw.index(0,at+4)
                require(struct.unpack_from('<I',raw,at)[0]==0x8065 and
                        raw[at+4:end].decode().lower()==page and
                        struct.unpack_from('<II',raw,(end+4)&~3)==(n,act),stem,'SSB location')
                image=web/'drama-ui/cards'/rig['pages'][page]['file']
                require(image.read_bytes()[:8]==b'\x89PNG\r\n\x1a\n',image)
                pages.add(page)
                totals[kind]+=1
                if kind=='drama':
                    require(row['byId']=={ids[0]:row['default']},stem,'only the first ODB')
                    require(all(films[e]['script']==stem for e in ids),stem)
                    continue
                require(not row['byId'],stem)
                for offset,eid in calls.items():
                    # 0x800f in the home and field scripts also plays NPC
                    # dialogue. Match all timed speaker cues to the RE event.
                    require(eid not in films and len(events[eid])==1,eid)
                    ev=events[eid][0]
                    mode=struct.unpack_from('<I',raw,offset+4)[0]
                    switch=ev['trigger'].lower().startswith(('switch','dramaswitch'))
                    require(mode==(2 if switch else 0),eid,mode)
                    file=cpk/'Odin2_RE/EventTxt'/(eid+'_16x9.ODB')
                    obj=parse_odb(file.read_bytes(),str(file))
                    cues=sorted((r['frame'],r['dur'],r['seq'],t['name']) for t in obj['objects']
                                for r in t['records'] if r['type']==2)
                    lines=sorted((r['frame'],r['dur'],r['id'],r['speaker']) for r in ev['lines'])
                    require(cues and cues==lines,eid,'NPC timing')
                    totals['lines']+=len(cues)
                    totals['switch' if switch else 'contact']+=1
                    if eid in voices:
                        require((web/'audio'/voices[eid]).is_file(),eid)
                        spoken.add(eid)
                    else:
                        unvoiced.add(eid)
    require(set(rig['pages'])==pages and len(pages)==48,'location inventory')
    require(len(spoken)==20 and unvoiced=={'D3_1_4'},'NPC audio inventory',unvoiced)
    require(totals==Counter(drama=113,home=35,battle=75,omitted=2,lines=91,switch=18,contact=3),totals)
    return dict(totals,pages=len(pages),npcVoices=len(spoken))


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--data-root',type=Path,default=ROOT/'data/dump')
    p.add_argument('--web-root',type=Path,default=ROOT/'data/web')
    args=p.parse_args()
    print('verified',check(args.data_root,args.web_root))
