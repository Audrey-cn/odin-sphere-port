#!/usr/bin/env python3
"""Measure RE character spacing from eboot's entity registry and S0 arguments."""
import argparse
import json
from pathlib import Path
import re
import struct
import sys
import capstone
from capstone import arm

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'tools'))
from enemy_registry import lookup_tables, require


def read_widths(data):
    code = (data/'vpk/eboot.bin').read_bytes()[0x10e0:0x8000e4]
    cs = capstone.Cs(capstone.CS_ARCH_ARM,capstone.CS_MODE_THUMB)
    cs.detail = True
    stack, registered, widths = {}, {}, []
    regs = {arm.ARM_REG_R7:0,arm.ARM_REG_R10:200,arm.ARM_REG_R4:100,arm.ARM_REG_R8:1}

    def value(x):
        if x.type == arm.ARM_OP_REG:
            return regs.get(x.reg)
        if x.type == arm.ARM_OP_IMM:
            return x.imm
        if x.type == arm.ARM_OP_FP:
            return x.fp
        raise ValueError(x.type)

    for ins in cs.disasm(code[0x3d5618:0x3e0bc6], 0x813d5618):
        op=ins.operands
        m=ins.mnemonic.split('.')[0]
        if m in ('mov','movs','movt','movw','vmov'):
            v=value(op[1])
            if m=='movt':
                v=v<<16 | (regs[op[0].reg]&65535)
            if m=='vmov' and op[1].type==arm.ARM_OP_REG and not ins.reg_name(op[1].reg).startswith('s'):
                v=struct.unpack('<f',struct.pack('<I',v))[0]
            regs[op[0].reg]=v
        elif m in ('add','adds'):
            regs[op[0].reg]=value(op[1 if len(op)==3 else 0])+value(op[-1])
        elif m in ('ldr','ldrd','str','strd'):
            require(op[-1].mem.base==arm.ARM_REG_SP,hex(ins.address))
            for i,r in enumerate(op[:-1]):
                off=op[-1].mem.disp+4*i
                if m.startswith('str'):
                    stack[off]=value(r)
                else:
                    regs[r.reg]=stack[off]
        elif m=='bl':
            callee=value(op[0])&0xffffffff
            ptr=regs[arm.ARM_REG_R0]
            if callee==0x815aae50:
                require(ptr==0x818d8758+112*len(widths),'record',hex(ptr))
                width=regs[arm.ARM_REG_S0]
                require(width>=0, 'negative width',len(widths),width)
                widths.append(int(width) if width.is_integer() else width)
            elif callee in (0x815aaecc,0x815aaf68):
                registered[ptr]=stack[0x18 if callee==0x815aaecc else 0x1c]
            else:
                require(callee in (0x815aaf5c,0x815a6a14,0x815aaf54),hex(callee))
            for r in (arm.ARM_REG_R0,arm.ARM_REG_R1,arm.ARM_REG_R2,arm.ARM_REG_R3,arm.ARM_REG_S0):
                regs.pop(r,None)
        else:
            raise ValueError(hex(ins.address),m)
    require(len(widths)==183,'stat count')
    index=lookup_tables(code,cs,registered)
    return {f'{c}:{v}':widths[i] for (npc,c,v),i in index.items() if not npc and (c==2 or c>=24)}


def extract(data,web):
    from enemy_registry import ENEMIES
    by_key=read_widths(data)
    require(len(by_key)==177 and all(by_key['2:'+str(i)]==80 for i in range(5)), 'player sizes')
    # Non-campaign practice spawns have no stats. Bind an id only when
    # all variant rows that can supply its art agree on the same width.
    by_name={}
    def add(name,key):
        by_name.setdefault(name,set()).add(by_key[key])
    for c,variants in ENEMIES.items():
        for i,name in enumerate(variants):
            add(name,f'{c}:{i}')
    for folder in ('foes','extra','finale'):
        for key,name in json.loads((web/folder/'manifest.json').read_bytes())['byClass'].items():
            add(name,key)
    return {'player':by_key['2:0'],
            'byClass':{c:[v for k,v in by_key.items() if k.split(':')[0]==c]
                       for c in dict.fromkeys(k.split(':')[0] for k in by_key if not k.startswith('2:'))},
            'byName':{name:next(iter(rows)) for name,rows in sorted(by_name.items()) if len(rows)==1}}


if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--data-root',type=Path,default=ROOT/'data/dump')
    p.add_argument('--web-root',type=Path,default=ROOT/'data/web')
    p.add_argument('--verify',action='store_true')
    opt=p.parse_args()
    values=extract(opt.data_root,opt.web_root)
    require(sum(map(len,values['byClass'].values()))==168,'incomplete non-player profiles')
    if opt.verify:
        src=(ROOT/'src/js/bodies.js').read_text()
        m=re.search(r'export const WIDTHS = (.*?);',src,re.S)
        require(m and json.loads(m[1])==values,'width mismatch')
        print('OK 183 records, five heroes, 168 class keys,',len(values['byName']),'unambiguous names')
    else:
        print('export const WIDTHS = '+json.dumps(values,separators=(',',':'))+';')
