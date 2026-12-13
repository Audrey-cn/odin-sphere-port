#!/usr/bin/env python3
"""Extract the RE attack power column and verified combat action bindings."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import struct
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bake_finale import IMAGE
from bake_heroes import RIGS, mbs_dump, require, write_json
from bake_powers import TABLES, immediate, jump, method, speed

SCHEMA = 'odin-sphere-port/attack-rates@1'
ROOT = Path(__file__).resolve().parents[1]
BASE = 0x81000000
DEST = 0x818a0c10
# Compared against a separate Capstone pass through the 1833 calls.
RATE_HASH = 'f4fe654ac8e5860825b4ce28410a8114177f1c5f63eeee12f015d1caff163ff7'


def modified(a,b):
    """ThumbExpandImm on the MOVS.W and ADD.W forms used by the table."""
    imm = ((a & 0x400) << 1) | ((b & 0x7000) >> 4) | (b & 255)
    if imm<1024:
        return (imm&255)*(1,0x10001,0x1000100,0x1010101)[imm>>8]
    return ((128 | (imm&127)) << (32-(imm>>7))) & 0xffffffff


def records(image):
    """Replay only the straight-line constructor block. Reject unknown opcodes.

    The 815a0890 callee writes r1 to +0 and s0 to +0x10. Nonvolatile
    single-precision registers are spilled repeatedly over this long block.
    """
    require(sha256(image).hexdigest()==IMAGE,'unsupported RE executable')
    code = memoryview(image)[0x10e0:]
    regs,fp,stack = [None]*16,[None]*32,{}
    rates = []
    pc = 0x3563f6
    while pc<0x384ce0:
        here = pc
        a,b = struct.unpack_from('<HH',code,pc)
        pc += 2
        if a & 0xf800 == 0x2000:  # MOVS Rd, #imm8
            regs[(a>>8)&7] = a&255
        elif a & 0xf000 == 0x9000:  # LDR/STR via SP
            rd,offset = (a>>8)&7,(a&255)*4
            if a&0x800:
                regs[rd] = stack.get(offset)
            else:
                stack[offset] = regs[rd]
        elif a & 0xf800 == 0x1800:  # ADDS
            rn = (a>>3)&7
            v = (a>>6)&7
            regs[a&7] = regs[rn]+(v if a&1024 else regs[v])
        elif a & 0xff00 in (0x4400,0x4600):  # ADD / MOV registers
            rd = (a&7) | ((a>>4)&8)
            v = regs[(a>>3)&15]
            regs[rd] = v if a&512 else regs[rd]+v
        else:
            pc += 2
            rd = (b>>8)&15
            sd = 2*(b>>12)+((a>>6)&1)
            if a&0xf800==0xf000 and b&0xd000==0xd000:  # forward BL
                require(b&0x2800==0x2800 and a&0x400==0 and
                        pc+((a&1023)<<12)+((b&2047)<<1)==0x5a0890,'BL',hex(here))
                idx = len(rates)
                require(regs[0]==DEST+108*idx and regs[1]==idx and fp[0] is not None,
                        'attack constructor',hex(here),idx,regs[:2],fp[0])
                rates.append(fp[0])
                regs[:4] = [None]*4
                regs[12] = regs[14] = None
                fp[:16] = [None]*16
            elif a&0xfbf0 in (0xf240,0xf2c0):  # MOVW/MOVT
                imm = ((a&15)<<12) | ((a&1024)<<1) | ((b&0x7000)>>4) | (b&255)
                regs[rd] = ((imm<<16) | (regs[rd]&65535)) if a&128 else imm
            elif a&0xfbff==0xf05f:
                regs[rd] = modified(a,b)
            elif a&0xfbe0==0xf100:
                regs[rd] = regs[a&15]+modified(a,b)
            elif a in (0xf8cd,0xf8dd,0xe9cd,0xe9dd):  # STR[D] / LDR[D] via SP
                pair = a&0xff00==0xe900
                offset = (b&255)*4 if pair else b&4095
                for target in ([b>>12,rd] if pair else [b>>12]):
                    if a&16:
                        regs[target] = stack.get(offset)
                    else:
                        stack[offset] = regs[target]
                    offset += 4
            elif a&0xffaf==0xed8d:  # VLDR/VSTR
                offset = (b&255)*4
                if a&16:
                    fp[sd] = stack[offset]
                else:
                    stack[offset] = fp[sd]
            elif a&0xfff0==0xee00 and b&0x0f7f==0xa10:  # VMOV Sd,Rt
                fp[2*(a&15)+((b>>7)&1)] = struct.unpack('<f',struct.pack('<I',regs[b>>12]))[0]
            elif a&0xffbf==0xeeb0 and b&0x0fd0==0xa40:
                fp[2*(b>>12)+((a>>6)&1)] = fp[2*(b&15)+((b>>5)&1)]
            elif a&0xffb0==0xeeb0 and b&0x0ff0==0xa00:
                fp[2*(b>>12)+((a>>6)&1)] = speed(image,BASE+here)
            else:
                raise ValueError(('unexpected attack instruction',hex(here),hex(a),hex(b)))
    require(pc==0x384ce0 and len(rates)==1833 and
            sha256(struct.pack('<1833f',*rates)).hexdigest()==RATE_HASH,'attack rates')
    return rates


def oswald(image, settings):
    require(method(image,TABLES['oswald'][0],0x14c)==0x813169a6,'Oswald attack dispatch')
    aliases = {i:immediate(image,jump(image,0x813169c6,i-0x455))
               for i in range(0x455,0x46f)}
    require(list(aliases.values())[:19]==[0x477,0x478,0x479,0x47a,0x47a,0x47b,0x47b,
            0x47c,0x47d,0x47e,0x47f,0x47f,0x480,0x480,0x481,0x482,0x483,0x484,0x485],
            'Oswald alternate attack IDs')
    def switch(pc,name):
        key,value = settings[immediate(image,pc)]
        require(key==name and value>0,'attack timing',key)
        return value

    motions = {}
    # In combo routines r4=0,1,2,>=3. The fourth attack changes IDs
    # mid-animation and has separate charged assignments (+0x220).
    for prefix,kind,timing,sites in (
        ('','LAND',0x81318322,(0x82fa,0x830a,0x831a,0x8352,0x8362,0x8358,0x8368)),
        ('AIR_','AIR',0x8131900e,(0x8fe2,0x8ff4,0x9006,0x9040,0x9050,0x9046,0x9056))):
        ids = [immediate(image,0x81310000+x) for x in sites]
        for suffix,i in zip(('','2','3'),ids):
            motions[prefix+'ATTACK'+suffix] = [[0,i]]
        for suffix,site,pair in (('',timing,ids[3:5]),('_C',timing+14,ids[5:])):
            change = switch(site,'SKILL_COMBO_4_CHANGE_SKILL_TIMING_'+kind+suffix)
            motions[prefix+'ATTACK4'+suffix] = [[0,pair[0]],[change,pair[1]]]
    up = immediate(image,0x8131af94)
    motions.update(UP_ATTACK=[[0,up]],AIR_UP_ATTACK=[[0,up]],
                   CHARGE=[[0,immediate(image,0x813192fe)],
                           [switch(0x813192dc,'CHARGEATK_SLASH_SWITCH_TIMING'),immediate(image,0x8131930a)]],
                   CHARGE2=[[0,immediate(image,0x8131943e)]],
                   GRAB_END=[[0,immediate(image,0x8131969e)]])
    for key,phases in list(motions.items()):
        if phases[0][1] in aliases:
            motions['B_'+key] = [[t,aliases[i]] for t,i in phases]
    motions['B_CHARGE'] = [[0,immediate(image,0x81319a4c)],
        [switch(0x81319a22,'B_CHARGEATK_SLASH_SWITCH_TIMING'),immediate(image,0x81319a58)]]
    motions['B_CHARGE2'] = [[0,immediate(image,0x8131997e)]]
    return motions,{str(k):v for k,v in aliases.items()}


def oswald_rates(image, settings):
    rates = records(image)
    motions,_ = oswald(image,settings)
    return {k:[[frame,rates[i]] for frame,i in rows] for k,rows in motions.items()}


def combo(image,ground,air):
    """Uncharged 1..4, then the distinct fourth charged setup."""
    motions = {}
    for prefix,sites in (('',ground),('AIR_',air)):
        for suffix,pc in zip(('','2','3','4','4_C'),sites):
            motions[prefix+'ATTACK'+suffix] = [[0,immediate(image,BASE+pc)]]
    return motions


def velvet(image, data_root):
    name = 'RESD_'+RIGS['velvet'][0]+'.mbs'
    section = mbs_dump.parse_mbs((Path(data_root)/'cpk/Odin2_RE/Character'/name).read_bytes(),name)['sect']
    # sB event 9 enters 813cb9a4 and sets mask 5 at +248. The combo
    # consumes it once at 8134a402 and advances the strike ordinal.
    require(method(image,TABLES['velvet'][0],0x14)==0x813cb922 and
            0x3cb94a+2*image[0x10e0+0x3cb94a+9]==0x3cb9a4,'Velvet sB 9')
    require(jump(image,0x81349178,0x4e40-0x4e21)==0x813494b2,'Velvet 4A/4B')
    def events(i):
        obj = section['obj'][i]
        starts = [0]
        for t in section['track'][obj['track_id']:obj['track_id']+obj['track_no']]:
            for row in section['sb'][t['sb_id']:t['sb_id']+t['sb_no']]:
                frame,_,group,kind,arg = struct.unpack('<5I',bytes.fromhex(row['hex']))
                if (group,kind,arg)==(0,9,0):
                    starts.append(frame)
        return sorted(starts)

    out = {}
    for name,index,sites in (
        ('ATTACK',None,(0x349abc,)),('ATTACK2',None,(0x349ac8,)),
        ('ATTACK3',83,(0x349df6,0x34a28a,0x34a2aa)),
        ('ATTACK4',84,(0x349adc,0x34a324,0x34a344)),
        ('ATTACK4_C_2',87,(0x349ad4,0x34a3be,0x34a3de)),
        ('ATTACK4_B',88,(0x34a118,0x34a2e2)),
        ('ATTACK4_B_C_2',91,(0x34a110,0x34a37c)),
        ('AIR_ATTACK',None,(0x34a7c4,)),('AIR_ATTACK2',None,(0x34a7d4,)),
        ('AIR_ATTACK3',None,(0x34a986,)),('AIR_ATTACK4',None,(0x34ac28,)),
        ('AIR_ATTACK4_C',None,(0x34ac22,))):
        frames = events(index) if index is not None else [0]
        require(len(frames)==len(sites),index,frames,sites)
        out[name] = [[t,immediate(image,BASE+pc)] for t,pc in zip(frames,sites)]
    return out


def mercedes(image):
    # Projectile constructors at 815a08fc save the attack ID (r2) at +4.
    # The projectile issues the same +14c virtual call as a melee hit.
    motions = {}
    arrows = {}
    for name,site,constructor in (
        ('ATTACK',0x30bcb2,0x387a58),('FIRST_SHOT',0x30bc52,0x387b76),
        ('LOW_SHOT',0x30cba6,0x38817a),('LOW_SHOT_L',0x30cf14,0x387ad2)):
        arrow = immediate(image,BASE+site)
        ref = {'ATTACK':0x387a48,'FIRST_SHOT':0x387b72,
               'LOW_SHOT':0x388174,'LOW_SHOT_L':0x387ace}[name]
        require(arrow==immediate(image,BASE+ref),name,'shot registration')
        arrows[str(arrow)] = attack = immediate(image,BASE+constructor)
        motions[name] = [[0,attack]]
    for name in ('ATTACK2','ATTACK3','AIR_ATTACK','AIR_ATTACK2','AIR_ATTACK3',
                 'FLY_ATTACK','FLY_ATTACK_UP','FLY_ATTACK_DOWN'):
        motions[name] = motions['ATTACK']
    return motions,arrows


def build(data_root):
    from probe_movement import registry
    image = (Path(data_root)/'vpk/eboot.bin').read_bytes()
    rates = records(image)
    settings = {i:(k,v) for _,_,i,k,v,_ in registry(data_root)}
    osw,aliases = oswald(image,settings)
    mer,arrows = mercedes(image)
    heroes = dict(gwen=combo(image,(0x2fe4e8,0x2fe4f2,0x2fe506,0x2fe512,0x2fe520),
                             (0x2fe9d8,0x2fe9e4,0x2fe9f6,0x2fea06,0x2fea38)),
                  cornelius=combo(image,(0x2f4d68,0x2f4d70,0x2f4d78,0x2f4d84,0x2f4d88),
                                  (0x2f5322,0x2f532c,0x2f5336,0x2f5340,0x2f5374)),
                  oswald=osw,velvet=velvet(image,data_root),mercedes=mer)
    for hero,motions in heroes.items():
        for key,phases in motions.items():
            require(phases[0][0]==0 and all(rates[i]>0 for t,i in phases),hero,key,phases)
    return dict(schema=SCHEMA,rates=rates,heroes=heroes,berserk=aliases,arrows=arrows)


def run(data_root=ROOT/'data/dump',web_root=ROOT/'data/web',verify=False):
    obj = build(data_root)
    path = Path(web_root)/'growth/attack-rates.json'
    if verify:
        require(obj==json.loads(path.read_bytes()),path,'source mismatch')
    else:
        write_json(path,obj)
    return dict(rows=len(obj['rates']),negative=sum(x<0 for x in obj['rates']),
                heroes={k:len(v) for k,v in obj['heroes'].items()})


def verify(data_root=ROOT/'data/dump',web_root=ROOT/'data/web'):
    return run(data_root,web_root,True)


if __name__=='__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--verify',action='store_true')
    parser.add_argument('--data-root',default=ROOT/'data/dump')
    parser.add_argument('--web-root',default=ROOT/'data/web')
    args = parser.parse_args()
    print(run(args.data_root,args.web_root,args.verify))
