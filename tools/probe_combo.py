#!/usr/bin/env python3
"""Rebuild the compact ordinary attack tables from RE FMBS, DRG and eboot."""
import argparse
import json
from pathlib import Path
import re
import struct
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
import bake_heroes as bh
import bake_techniques
import probe_movement as pm
from bake_powers import TABLES, method
from bake_transmute import source_reader

PATTERN = re.compile(r'(?:B_)?(?:AIR_)?ATTACK(?:[234](?:_B)?)?')


def velocity(reg, hero, key):
    # Only the first horizontal impulse is shared across these actions.
    # Gwen's land GEN is a factor. All other GEN entries are decrements.
    n = int(key[-1]) if key[-1].isdigit() else 1
    if hero == 'mercedes' or key == 'ATTACK4_B' or (hero == 'oswald' and key == 'ATTACK4'):
        return [0, 0, 0]
    if hero == 'velvet':
        i = (0,0,1,2)[n-1]
        if 'AIR' in key:
            j = (0x55e,0x561,0x565)[i]
            return [reg[j], reg[j+2], reg[j+1]]
        j = (0x5ba,0x5bd,0x5c1)[i]
        return [reg[j], reg[j+1] if i==2 else reg[j+2], 0 if i==2 else reg[j+1]]
    if 'AIR' in key:
        j = {'gwen':0x10f,'cornelius':0x324,'oswald':0x4e6 if key.startswith('B_') else 0x4df}[hero]
        return [reg[j],reg[0x110],0]
    j = {'gwen':0x259+2*(n-1), 'cornelius':0x10d,
         'oswald':(0x4d3,0x4d7,0x4d9,0x4db)[n-1] if key.startswith('B_') else 0x4c6+2*(n-1)}[hero]
    return [reg[j],reg[j+1],0]


def extract(data):
    raw = (data/'vpk/eboot.bin').read_bytes()
    reg = {i:x for _,_,i,_,x,_ in pm.registry(data)}
    # The three direction/guard branches all compare the attack duration
    # in r5 with the same immediate, and skip the move while r5 <= limit.
    read = source_reader(data/'vpk/eboot.bin')
    limits = set()
    for addr in (0x81329df2, 0x81329e78, 0x81329e96):
        cmp, skip, direction, reject = read(addr, '<4H')
        bh.require(cmp>>8==0x2d and skip>>8==0xdd and direction==0x2e00 and reject>>8==0xdd,
                   hex(addr), 'dash command')
        limits.add((cmp & 255)+1)
    dash_start, = limits
    result = {'inputWait':reg[0x10c], 'dashStart':dash_start, 'rageBrake':[reg[0x4d5],reg[0x4d6]],
              'velvetPost':[reg[i] for i in range(0x5c4,0x5ca)],
              'gravity':{h:[reg[i],reg[i+1]] for h,i in (
                  ('gwen',0x269),('cornelius',0x325),('oswald',0x4e1),('B_oswald',0x4e8),('velvet',0x5e2))}}
    for hero,(rig,_,_) in bh.RIGS.items():
        bh.require(method(raw,TABLES[hero][0],0x14)==0x813cb922, hero, 'sB handler')
        name = f'RESD_{rig}.mbs'
        src = data/'cpk/Odin2_RE/Character'/name
        s = bh.mbs_dump.parse_mbs(src.read_bytes(),name)['sect']
        objects = {o['name']:o for o in s['obj'] if o['track_no']}
        mapping = {**bh.actions(hero), **bake_techniques.actions(hero)}
        if hero=='oswald':
            mapping.update({'B_'+k:'B_'+v.removeprefix('N_') for k,v in list(mapping.items())
                            if PATTERN.fullmatch(k)})
        result[hero] = out = {}
        for k,obj in mapping.items():
            if not PATTERN.fullmatch(k):
                continue
            o = objects[obj]
            tracks = s['track'][o['track_id']:o['track_id']+o['track_no']]
            sb = [struct.unpack('<5I', bytes.fromhex(row['hex'])) for t in tracks
                  for row in s['sb'][t['sb_id']:t['sb_id']+t['sb_no']]]
            move,cancel = [next((f for f,_,group,t,_ in sb if t==n and not group),None)
                            for n in (1,0)]
            stop, = [pos+r['frames'] for tr in tracks for pos,r in bh.schedule(s,tr) if r['flags']&0x2000]
            bh.require((move is None)==(hero=='mercedes') and (move or 0)<cancel<stop, hero,k)
            out[k] = [move,cancel,stop,*velocity(reg,hero,k)]
    bh.require(sum(len(result[h]) for h in bh.RIGS)==47, 'missing action')
    return result


if __name__=='__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--data-root', type=Path, default=ROOT/'data/dump')
    ap.add_argument('--verify', action='store_true')
    args = ap.parse_args()
    values = extract(args.data_root)
    if args.verify:
        module = (ROOT/'src/js/combo.js').read_text()
        found = re.search(r'export const WINDOWS = (.*?);',module,re.S)
        bh.require(found and json.loads(found.group(1))==values, 'combo.js differs from source')
        print('OK 47 RE attack tracks, 5 sB handlers, DRG movement and timing')
    else:
        print('export const WINDOWS = '+re.sub(r'\[[-.\d,\snull]+\]',
              lambda m:json.dumps(json.loads(m[0]),separators=(',',':')),json.dumps(values,indent=2))+';')
