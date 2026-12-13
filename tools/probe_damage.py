#!/usr/bin/env python3
"""Read RE damage constants and produce independent offline combat test cases."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import struct
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'tools'))
import bake_growth
from bake_powers import IMAGE, TABLES, half, immediate, method, require, speed
from probe_movement import registry

BASE = 0x81000000


def f(value):
    return struct.unpack('<f', struct.pack('<f', value))[0]


def constants(image, data_root):
    require(sha256(image).hexdigest()==IMAGE, 'unknown executable')
    def literal(top, low=None):
        # A Thumb MOVT immediately before VMOV. The low half can be
        # established earlier, e.g. between the two random bound loads.
        a, b = half(image,BASE+top),half(image,BASE+top+2)
        require(a & 0xfbf0 == 0xf2c0,'MOVT',hex(top))
        hi = (a&15)<<12 | (a&1024)<<1 | (b&0x7000)>>4 | (b&255)
        lo = immediate(image,BASE+low) if low else 0
        return struct.unpack('<f', struct.pack('<I', hi<<16 | lo))[0]

    def v(pc):
        return speed(image,BASE+pc)

    # Every hero supplies its own STR/CON and ATK accessors.
    for hero,(table,_,_) in TABLES.items():
        slots = [method(image,table,slot) for slot in (0x44,0x48,0x520,0x524,0x52c,0x530,0x54c)]
        require(slots==[0x81325fec,0x81326006,0x81326e66,0x81326ee2,
                        0x81326f5c,0x81326fb6,0x81327106],hero,'stat accessors')
    require([immediate(image,x) for x in (0x8154e910,0x8154e914)]==[1,1],'base ATK/DEF')
    drg = {i:(name,value) for _,_,i,name,value,_ in registry(data_root)}
    switches = dict(drg[immediate(image,x)] for x in (0x81325fee,0x81326008,0x8133167c,0x8132bb08))
    require(switches==dict(CHARAPARAM_ATK_ENABLE=0,CHARAPARAM_DEF_ENABLE=0,
                           JUMP_RECOVER_INVI_TIME=120,WAKEUP_INVI_TIME=150),'RE player switches')
    require([immediate(image,x) for x in (0x813d5676,0x813d56bc,0x813d5704,
                                        0x813d574c,0x813d5794)]==[100]*5,'hero attack rates')
    result = dict(weights=[literal(x) for x in (0x1902b4,0x1902aa,0x1902be,0x190280)],
                  norm=literal(0x1902ea,0x1902e6), pct=literal(0x2ccb38,0x2ccb34),
                  spread=[literal(0x1902ce,0x1902c6),literal(0x1902da,0x1902d6)],
                  mask=literal(0x495f9c,0x495f98),
                  sweet=v(0x19033a), weakness=v(0x19034e), incoming=literal(0x19037e,0x19037a),
                  difficulty=[literal(0x18fb54,0x18fb50),v(0x18fb5e),v(0x18fb64),v(0x18fb6e)],
                  guard=literal(0x2cd68c,0x2cd688), minimum=v(0x2ccbec),
                  threshold=literal(0x18f828,0x18f824), remain=[v(0x18f834),v(0x18f838)],
                  chance=literal(0x18f8a4), luck=struct.unpack('<f',struct.pack('<I',
                      immediate(image,0x8118f8ac)))[0],
                  survival=[v(0x18f8e2),v(0x18fad6),literal(0x18f8f0,0x18f8ec),
                            literal(0x18f902,0x18f8fe)],
                  decay=[literal(0x18f948,0x18f944), literal(0x18f95a,0x18f956),
                         literal(0x18f92e,0x18f92a),literal(0x18f92e,0x18f92a)])
    require(v(0x2cd6a6)==result['minimum']==1 and result['mask']==32767 and
            result['weights']==[200,250,150,100] and result['norm']==f(1/255),'RE formula')
    return result


def reference(c,player,enemy,foe,incoming,mode,rate,guard,hp,maximum,n,rolls):
    """Separate Python reference. rolls contains two 15-bit draws and a percentile."""
    def rnd(bounds,draw):
        lo,hi = bounds
        return f(lo+f(f(hi-lo)*f(draw/c['mask'])))
    src,dst = (enemy,player) if incoming else (player,enemy)
    s,t,u,w = [f(x*c['norm']) for x in (src[0],src[4],dst[1],dst[5])]
    a,b,d,e = c['weights']
    power = f(f(s*a)+f(t*b))
    defense = f(f(u*d)+f(w*e))
    if incoming and mode==0:
        power = f(power*c['sweet'])
    raw = f(power-defense)
    if incoming:
        raw = f(raw*f(foe['attackRate']*c['pct']))
    else:
        raw = f(raw/f(foe['defenseRate']*c['pct']))
    amount = f(f(raw*rnd(c['spread'],rolls[0]))*f(rate))
    if incoming:
        amount = f(amount*c['incoming'])
    amount = max(c['minimum'],amount)
    saved = False
    if incoming:
        amount = f(amount*c['difficulty'][mode])
        chance = f(c['survival'][mode]*f(c['chance']+f(f(c['chance']*player[3])*c['luck'])))
        for _ in range(n):
            chance = f(chance*c['decay'][mode])
        if (hp>max(1,int(f(maximum*c['threshold']))) and amount>=hp
                and rolls[2]<max(1,int(chance))):
            remain = int(f(f(maximum*rnd(c['remain'],rolls[1]))*c['pct']))
            amount,saved,n = hp-max(1,remain),True,n+1
    if guard:
        amount = f(amount*c['guard'])
    amount = max(c['minimum'],amount)
    return dict(amount=int(min(hp-1,amount) if guard else amount),saved=saved,n=n)


def samples(data_root,web_root):
    image = (Path(data_root)/'vpk/eboot.bin').read_bytes()
    c = constants(image,data_root)
    source = json.loads((Path(web_root)/'growth/manifest.json').read_bytes())
    heroes = {k:{} for k in TABLES}
    foes = bake_growth.add_stats(heroes,image,source)
    require(foes==source['foes'] and len(foes['byClass'])==168 and
            all(r['otherRates'][:4]==[100]*4 for r in foes['byClass'].values()),'enemy stats')
    keys = sorted(foes['byClass'])
    cases = []
    for i in range(495):
        hero,level = list(TABLES)[i//99],i%99+1
        chart = heroes[hero]
        require(all(chart[k]==source['heroes'][hero][k] for k in chart),hero,'player stats')
        stats = chart['otherStats'][level-1]
        player = stats[:4]+[chart['otherStats'][0][4],0]
        hpmax = chart['hp'][level-1]
        key = keys[i%len(keys)]
        enemy_level = i*31%99+1
        rolls = [i*7283%32768,i*991%32768,i*67%100]
        for incoming in (False,True):
            guard = incoming and i%5==0
            hp = max(1,hpmax//(1+i%8))
            mode,n = i%4,i%3
            rate = [1,.85,1.3,1.9,2.5,4,.78][i%7]
            row = reference(c,player,foes['otherStats'][enemy_level-1],foes['byClass'][key],
                            incoming,mode,rate,guard,hp,hpmax,n,rolls)
            cases.append([hero,level,key,enemy_level,rolls,
                          dict(incoming=incoming,difficulty=mode,hp=hp,maxHp=hpmax,n=n,rate=rate,guard=guard),row])
    return c,cases


if __name__=='__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--data-root',type=Path,default=ROOT/'data/dump')
    parser.add_argument('--web-root',type=Path,default=ROOT/'data/web')
    parser.add_argument('--samples',action='store_true')
    args = parser.parse_args()
    const,cases = samples(args.data_root,args.web_root)
    print(json.dumps(cases if args.samples else dict(constants=const,cases=len(cases),
          saved=sum(x[-1]['saved'] for x in cases)),separators=(',',':')))
