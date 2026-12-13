#!/usr/bin/env python3
"""Build local FMBS title, character selection and menu rigs from the supplied GUI banks."""
import argparse
import json
import struct
import sys
import tempfile
from pathlib import Path
from concurrent.futures import ProcessPoolExecutor

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bake_bosses import tracks, quad_layers, sha, require, publish
from drama_export import program
from mbs_dump import parse_mbs
from ftex_decode import decode_texture, write_png

ROOT = Path(__file__).resolve().parents[1]
BANKS = {'worldmap':range(26), 'SKILL_COMMON':range(1,132),'title': range(30,95), 'Save_UI': [0],
         'Alice': range(2,135), 'Area30':[1], 'Area30_2':[2,3],
         'Interface': [*range(314,324),*range(325,441),442,444,445,446,
                       *range(449,605),*range(664,721),*range(852,855),
                       *range(721,766),*range(801,832),*range(834,844),
                       *range(880,901,3),*range(901,922,3),926,927,929,930,931]}


def pause_data(cpk):
    """Original menu positions and help lines, in the same bank as their FMBS."""
    from build_routes import source
    from text_probe import parse_fms
    db = (cpk/'Odin2_RE/DbReg/DbRegDb.drg').read_bytes()
    patch = (cpk/'Odin2_PATCH1_RE/DbReg/DbReg.drg').read_bytes()
    count, _, _, groups, table = struct.unpack_from('<5I',db,4)
    slots = {'PAUSEMENU':(0x1857,12),'KEYCONFIG':(0x18fb,7),'PLAYERINFO':(0x1902,74)}
    result = {}
    for i in range(count):
        pos = groups+i*144
        name = db[pos+80:pos+112].split(b'\0')[0].decode()
        if name not in slots:
            continue
        addr, total = slots[name]
        size, start = struct.unpack_from('<II',db,pos)
        rows = [db[table+j*208:table+(j+1)*208] for j in range(start,start+size)]
        signature = b''.join(row[4:8] for row in rows)
        require(size==total and patch.count(signature)==1 and patch.index(signature)==4+addr*4,name)
        result[name] = {r[16:80].split(b'\0')[0].decode():round(struct.unpack_from('<f',patch,4+(addr+j)*4)[0],6)
                        for j,r in enumerate(rows)}
    require(result.keys()==slots.keys(),'pause layout')
    messages = parse_fms(source('msgsheet/SystemMsg.fms',cpk).read_bytes())['entries']
    result['names'] = [line['text'] for line in messages[60:68]]
    result['help'] = [line['text'] for line in messages[68:76]]
    result['options'] = {str(i):messages[i]['text'] for i in range(528,665)}
    require(result['names']=='SKILL EQUIPMENT RETRY HOME TEXT STORY OPTION SYSTEM'.split(),'pause order')
    return result


def bake(job):
    bank, data_root, web_root, verify = job
    folder = Path(web_root)/'menu'/bank
    base = Path(data_root)/'cpk'
    group = {'Area30':'Area','Area30_2':'Character','Alice':'Character'}.get(bank,'GUI')
    source = next(r for r in ('Odin2_PATCH1_RE','Odin2_RE')
                  if (base/r/group/('RESD_'+bank+'.mbs')).exists())
    mbs = base/source/group/('RESD_'+bank+'.mbs')
    ftx = mbs.with_name('SD_'+bank+'.ftx')
    sect = parse_mbs(mbs.read_bytes(),mbs.name)['sect']
    poses, pool, clips = [], {}, {}
    for i in BANKS[bank]:
        obj = sect['obj'][i]
        if not obj['name'] or not obj['track_no']:
            continue
        streams = []
        for track in tracks(sect,obj):
            keys = []
            for start,row in program(sect,track):
                key = row['key_id'],row['trans_id']
                if key not in pool:
                    pool[key] = len(poses)
                    poses.append(quad_layers(sect,row,None,book_variants=bank=='Alice'))
                keys.append([start,pool[key],row['in_key'] or row['in_trans']])
            if any(poses[k[1]] for k in keys):
                stream = dict(length=track['time_sum'],loop=track['time_once'],keys=keys)
                if bank=='Alice' and row['flags'] & 8 and track['time_once']<0:
                    stream['hideEnd'] = True
                streams.append(stream)
        require(obj['name'] not in clips,bank,i,obj['name'])
        clips[obj['name']] = dict(id=i,tracks=streams)
    used = {layer['tex'] for pose in poses for layer in pose}
    textures = {}
    if not verify:
        folder.mkdir(parents=True,exist_ok=True)
    for i,t in enumerate(decode_texture(ftx.read_bytes())):
        if i not in used:
            continue
        require(t['img'],bank,i)
        target = folder/(str(i)+'.png')
        with tempfile.TemporaryDirectory(dir=None if verify else folder) as tmp:
            img = Path(tmp)/target.name
            write_png(img,t['w'],t['h'],t['img'])
            if verify:
                require(sha(img)==sha(target),bank,i,'texture')
            else:
                img.replace(target)
        textures[str(i)] = dict(file=target.name,w=t['w'],h=t['h'])
    require(used==set(map(int,textures)),bank,'atlas indices')
    payload = dict(schema='odin-sphere-port/menu@1',bank=bank,source=source,
                   mbs=sha(mbs),ftx=sha(ftx),clips=clips,poses=poses,textures=textures)
    if bank=='Interface':
        payload['pause'] = pause_data(base)
    path = folder/'rig.json'
    if verify:
        require(payload==json.loads(path.read_bytes()),path,'source mismatch')
    else:
        publish(path,payload)
    return bank,len(clips),sum(len(c['tracks']) for c in clips.values()),len(poses),len(textures)


def run(data_root=ROOT/'data/dump', web_root=ROOT/'data/web', verify=True, workers=3):
    with ProcessPoolExecutor(max_workers=workers) as pool:
        jobs=[(bank,data_root,web_root,verify) for bank in BANKS]
        for stats in pool.map(bake,jobs):
            print('verified' if verify else 'built', *stats,flush=True)


if __name__=='__main__':
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument('--verify',action='store_true')
    run(verify=args.parse_args().verify)
