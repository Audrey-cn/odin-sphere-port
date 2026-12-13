#!/usr/bin/env python3
"""Resolve RE hero and travelling chef OTM events against the local playable clips."""
import argparse
import json
from pathlib import Path
import struct
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import audio_probe as acb
from bake_attic_audio import parse_otm, cue_map, DATA, WEB, require
from bake_heroes import RIGS
from mbs_dump import parse_mbs
from bake_loot import put
from bake_powers import arrow_specs, immediate, jump, method, TABLES


def read(path):
    return json.loads(path.read_bytes())


def surface_cues(data_root, names):
    # 0x8164e460, row = sound slot, column = material.
    data = (data_root/'vpk/eboot.bin').read_bytes()
    offset = 0x64f540
    table = [struct.unpack_from('<6I', data, offset+i*24) for i in range(32)]
    require(table[0] == (540100,550100,560100,570100,580100,610100), 'surface table')
    require(all(row[0] == 540100+i for i,row in enumerate(table)), 'surface slots')
    return {50 if i==31 else i:[names[k] for k in row] for i,row in enumerate(table)}


def loop_notes(tabs, rows, cue):
    """Loop offsets in seconds for each simultaneous note, null for the lead-in."""
    require(cue['sequence_type']==0, 'unknown action loop type', cue['name'])
    result = []
    for note in cue['notes']:
        wave = rows['WaveformTable'][note['wave']]
        if acb.v(wave,'LoopFlag')==2:
            ext=rows['WaveformExtensionDataTable'][acb.v(wave,'ExtensionData')]
            a,b=acb.v(ext,'LoopStart'),acb.v(ext,'LoopEnd')
            require(0<=a<b<=acb.v(wave,'NumSamples'),'invalid PCM loop',cue['name'])
            result.append([x/acb.v(wave,'SamplingRate') for x in (a,b)])
            continue
        # GWENDLYN_0269 and _0270 repeat an event sequence. Packet 1201
        # begins the loop and packet 1200 stores its span in milliseconds.
        track=rows['TrackTable'][note['track']]
        cmd=rows['CommandTable'][acb.v(track,'EventIndex')]
        buf=acb.blob(tabs['CommandTable'],cmd['Command'])
        p=ms=0
        start=end=None
        while p<len(buf):
            op,size=struct.unpack_from('>HB',buf,p)
            p+=3
            if op==2001:
                ms+=struct.unpack_from('>I',buf,p)[0]
            elif op==1201:
                require(buf[p:p+size]==b'\x00\x00\xff\xff','action repeat',cue['name'])
                start=ms
            elif op==1200:
                end=ms
                require(end-start==struct.unpack_from('>I',buf,p+2)[0],'event period')
            p+=size
        if start is None:
            result.append(None)  # one-shot layer in VELBET_0360
        else:
            require(0<=start<end and note['ms']<end,'event range')
            result.append([0,(end-start)/1000] if note['ms']>=start else None)
    require(any(result),'loop without repeating notes',cue['name'])
    return result


def categories_and_loops(cpk, bank, used):
    """Use the cue's category, not the actor prefix or the old sound-slot range."""
    folder = cpk/'Odin2_BOOT/Sound'
    acf = (folder/'os_sound.acf').read_bytes()
    top = acb.UTFTable(acf,0)
    row = next(top.rows())
    labels = acb.UTFTable(acf,top.data_off+8+row['CategoryNameTable'][0])
    categories = {acb.v(r,'Index'):acb.v(r,'Name') for r in labels.rows()}
    require([categories[i] for i in (1,5,6)]==['SE','VOICE','SE_UI'],'ACF category names')
    _,tabs = acb.acb_tables((folder/'all_re.acb').read_bytes())
    seq = list(tabs['SequenceTable'].rows())
    commands = list(tabs['CommandTable'].rows())
    rows={key:list(tabs[key].rows()) for key in
          ('TrackTable','WaveformTable','WaveformExtensionDataTable')}
    rows['CommandTable']=commands
    loops = {}
    result = {}
    for cue in acb.cue_rows('all_re',tabs):
        if not cue['notes']:
            continue
        name=cue['name']
        if name in used and cue['length_ms'] is None:
            require(bank[name]==[[[n['wave'],n['ms']] for n in cue['notes']]],
                    'action loop order',name)
            loops[name]=loop_notes(tabs,rows,cue)
        index = acb.v(seq[cue['reference_index']],'CommandIndex')
        buf = acb.blob(tabs['CommandTable'],commands[index]['Command'])
        # Big endian command packets. ON_MEMORY_0850 starts with opcode
        # 0x51, so the category need not be the first packet.
        p = 0
        while p < len(buf):
            op, size = struct.unpack_from('>HB',buf,p)
            p += 3
            require(p+size<=len(buf),'truncated cue command')
            if op==0x41:
                require(size==4 and cue['name'] not in result,'category count',cue['name'])
                key, = struct.unpack_from('>I',buf,p)
                result[cue['name']] = categories[key]
            p += size
    require(result.keys()==bank.keys() and set(result.values())=={'SE','VOICE','SE_UI'},
            'all_re sound categories')
    require(result['MERCEDES_0257']==result['MERCEDES_0260']=='SE' and
            result['MERCEDES_0268']=='VOICE','Mercedes groups')
    require(loops['MERCEDES_0265']==[[55/26934,10723/26934]]*2 and
            loops['GWENDLYN_0269'].count([0,.4])==4, 'flight loops')
    return sorted(k for k,v in result.items() if v=='VOICE'),loops


def projectiles(dump, web, names, bank):
    """Track frame-zero Effect.otm cues and the extra launch call of skill 45."""
    raw = (dump/'vpk/eboot.bin').read_bytes()
    sheet = read(web/'powers/rapid/rapid.json')
    specs = arrow_specs(raw)
    require(sheet['arrows']==specs and sheet['src']=='RESD_Effect.mbs','refresh bake_powers.py')
    require(immediate(raw,0x8130d4b0)==325 and jump(raw,0x81313f2e,325-267)==0x81314d0c,
            'skill 45 dispatch')
    specs['325'] = dict(out='OUT',fly='FLY',hit='HIT')
    mb = dump/'cpk/Odin2_RE/OnMemory/RESD_Effect.mbs'
    otm = dump/'cpk/Odin2_RE/OTM/Effect.otm'
    objects = parse_mbs(mb.read_bytes(),mb.name)['sect']['obj']
    require(len(objects)==struct.unpack_from('<H',otm.read_bytes(),0x56)[0], 'Effect/OTM index')
    records = parse_otm(otm)
    ids = {key:immediate(raw,0x81000000+addr) for key,addr in [
        ('OUT',0x314d60),('FLY',0x314d1e),('HIT',0x314d26),('OUT_L',0x31433a),
        ('FLY_L',0x314304),('HIT_L',0x314308),('FLY_U',0x3143c4),
        ('HOMING',0x314362),('HIT_HOMING',0x31436a)]}
    result = {}
    for ident, spec in specs.items():
        hit = []
        for phase in ('out','fly','hit'):
            tag = spec[phase]
            if not tag:
                continue
            index = ids[tag]
            obj = objects[index]
            require(sheet['anims'][tag]['object']==obj['name'],'effect object',ident,tag)
            for frame,sid,level,flag,track,x,y in records.get(index,[]):
                require(phase=='hit' and frame==flag==0 and track<obj['track_no'] and
                        names[sid] in bank,'unexpected projectile note',ident,tag)
                hit.append([frame,sid,names[sid],level,flag])
        expected = [(130262,90),(130263,50)] if ident=='269' else [(130262,100)]
        require([(r[1],r[3]) for r in hit]==expected,'hit sound',ident)
        result[ident] = dict(hit=hit)
    # 8130d4bc..cc calls the actor's +3c sound method with r1=130257,
    # r2=127 after each launch. Express full volume on the OTM scale.
    start = 0x10e0+0x30d4bc
    require(raw[start:start+18].hex()=='2168201ccb6b4ff6d141c0f201017f229847' and
            method(raw,TABLES['mercedes'][0],0x3c)==0x813ccd3e,'rapid cue call')
    snd = 0x10000+immediate(raw,0x8130d4c2)
    require(snd==130257 and names[snd] in bank,'rapid launch sound')
    result['325']['out'] = [[0,snd,names[snd],100,0]]
    return result


def timeline(cpk, web, name, hero, names, surfaces, bank, missing):
    folder = 'Odin2_RE'
    rig = 'RESD_'+name+'.mbs'
    src = cpk/folder/'Character'/rig
    otm = cpk/'Odin2_PATCH1_RE/OTM'/(name+'.otm')
    if not otm.exists():
        otm = cpk/folder/'OTM'/(name+'.otm')
    records = parse_otm(otm)
    sect = parse_mbs(src.read_bytes(),rig)['sect']
    objs = sect['obj']
    require(len(objs) == struct.unpack_from('<H',otm.read_bytes(),0x56)[0], name,'OTM object count')
    index = {o['name']:o['i'] for o in objs if o['track_no']}
    output = {}
    paths = ['cooking/'+hero+'/'+hero]
    if hero!='maury':
        paths.extend(['heroes/'+hero+'/'+hero,'footwork/'+hero,'techniques/'+hero,
                      'powers/'+hero,'phozons/'+hero,'garden/'+hero,'item-actions/'+hero])
    for path in paths:
        bundle = read(web/(path+'.json'))
        require(bundle['src'] == rig, path, 'different hero')
        for tag,clip in bundle['anims'].items():
            parts = clip.get('parts') or [dict(object=clip['object'], start=0, frames=clip['frames'])]
            events = []
            for part in parts:
                obj = part['object']
                idx = part.get('index',index.get(obj))
                require(idx is not None and objs[idx]['name']==obj, rig, path, obj, 'object')
                for frame,sid,level,flag,track,x,y in records.get(idx,[]):
                    if frame>=part['frames']:
                        continue
                    cue = surfaces[sid][0] if sid in surfaces else names.get(sid)
                    if cue not in bank:
                        missing.add(sid)
                        continue
                    # 8147149c..1532 uses the OTM group's local FMBS track.
                    # The cue can repeat before the main pose loops.
                    require(track<objs[idx]['track_no'],'OTM track',rig,tag,track)
                    local=sect['track'][objs[idx]['track_id']+track]
                    end,once=local['time_sum'],local['time_once']
                    require(frame<end and once<end,'OTM frame',rig,tag,frame)
                    period=end-once if 0<=once<=frame else part['frames']
                    for local_frame in range(frame,part['frames'],period):
                        t=local_frame+part['start']
                        require(0 <= t < clip['frames'], rig, tag, t)
                        events.append([t,sid,cue,level,flag])
            if events:
                events.sort(key=lambda r:r[0])
                require(tag not in output or events==output[tag], path,tag,'duplicate clip')
                output[tag] = events
    return output


def run(data_root=DATA, web_root=WEB, verify=False):
    data, web = Path(data_root), Path(web_root)
    names = cue_map(data)
    surfaces = surface_cues(data, names)
    bank = read(web/'audio/runtime.json')['actions']['cues']
    missing = set()
    heroes = {hero:timeline(data/'cpk', web, rig, hero, names, surfaces, bank, missing)
              for hero,(rig,*_) in {**RIGS,'maury':('Cook03',)}.items()}
    require([row[0] for row in heroes['gwen']['RUN'][:3]]==[4,24,44], 'run')
    require([row[0] for row in heroes['gwen']['HT_EAT_A2'] if row[1]==67]==[82,115], 'dining')
    require(heroes['maury']['TABLE_COME'][0][:2]==[255,103001], 'table')
    require([r[0] for r in heroes['mercedes']['WALK']]==[24,65,106,147],'walk subtrack')
    for hero in RIGS:
        clips=heroes[hero]
        for tag,slots in [('EAT_1',[66,67]),('EAT_2',[66,67]),
                          ('DRINK_1',[64]),('DRINK_2',[64]),('THROW',[260])]:
            require([row[1] for row in clips[tag] if row[1] in (64,66,67,260)]==slots,
                    hero,tag,'item cue sequence')
    used={event[2] for clips in heroes.values() for events in clips.values() for event in events}
    voices,loops=categories_and_loops(data/'cpk',bank,used)
    result = dict(schema='odin-sphere-port/action-audio@1',surfaces=surfaces,heroes=heroes,
                  voices=voices,loops=loops,shots=projectiles(data,web,names,bank),
                  unresolved=sorted(missing))
    put(web/'action-audio.json',result,verify)
    counts = {h:(len(rows),sum(map(len,rows.values()))) for h,rows in heroes.items()}
    print('OTM clips/notes',counts, 'unresolved', sorted(missing))
    return result


def verify(data_root=DATA,web_root=WEB):
    return run(data_root,web_root,True)


if __name__=='__main__':
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--data-root',default=DATA)
    cli.add_argument('--web-root',default=WEB)
    cli.add_argument('--verify',action='store_true')
    args=cli.parse_args()
    run(args.data_root,args.web_root,args.verify)
