#!/usr/bin/env python3
"""Refined battle scoring, currency awards, and exchanges on a repeat clear."""
import argparse
from collections import Counter
import json
from pathlib import Path
import struct
import sys

ROOT = Path(__file__).resolve().parents[1]
DATA, WEB = ROOT/'data/dump', ROOT/'data/web'
sys.path.insert(0, str(ROOT/'tools'))
from bake_levels import round_bases, unit_data
from bake_loot import put, source
from bake_powers import immediate, jump, speed
from bake_prices import params
from bake_transmute import require, source_reader
from mbs_dump import parse_mbs
import orb_payload as op
from text_probe import parse_fms

SCHEMA = 'odin-sphere-port/battle-pay@1'


def clocks(raw, read):
    """Read s2 and the stacked category in the 183 stat constructors.

    The integer fields alone in growth.foes do not include the time allowance.
    This straight-line Thumb sequence only needs a small subset of the ISA.
    """
    def imm16(a,b):
        return ((a & 15)<<12) | ((a & 1024)<<1) | ((b >> 4)&0x700) | (b & 255)

    def modified(a,b):
        bits = imm16(a,b) & 0xfff
        if bits==1023:
            return 0xffffffff
        if bits<256:
            return bits
        require(bits>=1024, 'unhandled modified immediate', bits)
        return ((128 | (bits & 127)) << (32-(bits>>7))) & 0xffffffff

    def pair(pc):
        a,b,c,d = read(pc,'<4H')
        require(a&0xfbf0==0xf240 and c&0xfbf0==0xf2c0 and (b^d)&0xf00==0, hex(pc))
        return imm16(a,b) | (imm16(c,d)<<16)

    def transfer(reg, offset, load):
        if load:
            regs[reg] = stack[offset]
        else:
            stack[offset] = regs[reg]

    # Initial values and frame layout are shared with bake_growth.constructors.
    regs = {7:0,10:200,4:100,8:1}
    stack, floats, indices, stats = {}, {}, {}, []
    pc = 0x813d5618
    while pc<0x813e0bc6:
        a,b = read(pc,'<2H')
        dst = (b>>8)&15
        if a&0xf800==0x2000:
            regs[(a>>8)&7] = a&255
        elif a&0xff00==0x4600:
            regs[(a&7)|((a>>4)&8)] = regs[(a>>3)&15]
        elif a&0xf800==0x1800 and a&0x600==0x400:
            regs[a&7] = regs[(a>>3)&7]+((a>>6)&7)
        elif a&0xf000==0x9000:
            transfer((a>>8)&7,4*(a&255),a&0x800)
        elif a&0xffef==0xe9cd:
            transfer(b>>12,4*(b&255),a&16)
            transfer(dst,4*(b&255)+4,a&16)
        elif a&0xffef==0xf8cd:
            transfer(b>>12,b&0xfff,a&16)
        elif a&0xfbf0==0xf240:
            regs[dst] = imm16(a,b)
        elif a&0xfbf0==0xf2c0:
            regs[dst] = (regs[dst]&65535) | (imm16(a,b)<<16)
        elif a&0xfbff==0xf05f:
            regs[dst] = modified(a,b)
        elif a&0xfbe0==0xf100:
            regs[dst] = regs[a&15]+modified(a,b)
        elif a&0xfff0==0xee00 and b&0xf7f==0xa10:
            sr = ((a&15)<<1) | ((b>>7)&1)
            floats[sr] = struct.unpack('<f',struct.pack('<I',regs[b>>12]))[0]
        elif a&0xffb0==0xeeb0 and b&0xff0==0xa00:
            floats[(b>>11)&30 | ((a>>6)&1)] = speed(raw,pc)
        elif a&0xffbf==0xeeb0 and b&0xfd0==0xa40:
            floats[(b>>11)&30 | ((a>>6)&1)] = floats[2*(b&15)+((b>>5)&1)]
        elif a&0xfc00==0xf000 and b&0xf800==0xf800:
            target = pc+4+((a&1023)<<12)+((b&2047)<<1)
            if target==0x815aae50:
                require(regs[0]==0x818d8758+112*len(stats), 'stat record', hex(pc))
                stats.append((stack[0x24],floats.pop(2),regs[1]))
            elif target==0x815aaecc:
                require(regs[0] not in indices, 'duplicate registration', hex(pc))
                indices[regs[0]] = stack[0x18]
            else:
                require(target in (0x815aaf68,0x815aaf5c,0x815a6a14,0x815aaf54),
                        'unknown constructor', hex(pc))
            for reg in (0,1,2,3,12,14):
                regs.pop(reg,None)
        else:
            raise ValueError('unsupported initializer',hex(pc),hex(a),hex(b))
        pc += 4 if a>=0xe800 else 2
    require(len(stats)==183 and len(indices)==272, 'registrations')
    require(read(0x815aae94,'<I')[0]==0x1a12ed80 and
            read(0x815aaea0,'<H')[0]==0x6343, 's2 -> +0x48 and category -> +0x34')
    by_class = {}
    for i in range(104):
        base = pair(jump(raw,0x813cdfc4,i))
        count = immediate(raw,jump(raw,0x813ce650,i))
        for v in range(count):
            idx = indices[base+v*0x68]
            group,sec,kind = stats[idx]
            require(sec>=0 and 2*sec==int(2*sec), 'time units',i,v,sec)
            by_class[i+2,v] = (group,sec,kind)
    require(len(by_class)==len(indices), 'class mapping')
    return by_class


def sections(dump,read,va,filename,shape,indirect):
    """The same directory loader at 0x8119216a relocates both binaries."""
    require(read(va, '24s')[0].split(b'\0')[0].decode()==filename, 'source path')
    blob = source(filename,dump/'cpk').read_bytes()
    count,zero,start = struct.unpack_from('<3I',blob)
    require(count==len(shape) and start==12+4*count and zero==0
            and not any(blob[12:start]), filename, 'header')
    expected = start+16*count
    for n,(rows,size) in enumerate(shape):
        at,num,stride,flags = struct.unpack_from('<4I',blob,start+n*16)
        require(at==expected and (num,stride,flags)==(rows,size,int(indirect)),
                filename,'section',n)
        if indirect:
            require(struct.unpack_from('<2I',blob,at)==(num,0),'row count',n)
            at += 8
        expected = at+num*stride
        yield blob[at:expected]
    require(expected==len(blob), filename, 'trailing bytes')


def score(dump,web,raw,read):
    weights,limits,payments = sections(dump,read,0x81650d68,'Other/ScoreParam.bin',
                                       [(10,96),(8,16),(40,25)],False)
    def sheet(name):
        data = source('msgsheet/'+name+'.fms',dump/'cpk').read_bytes()
        return parse_fms(data)['entries']

    terms = sheet('BattleScore')
    help_text = sheet('SystemMsg')
    require('Ｄ至Ｓ' in help_text[395]['text'] and len(terms)==24 and
            all(t['index']==i for i,t in enumerate(terms)), 'rank labels')
    labels = [t['text'] for t in terms]
    require(all(str(v) in labels[i] for i,v in enumerate((20,50,75,100,200),1))
            and read(0x8119228c,'<H')[0]==0x2818, 'score counters')
    objects = parse_mbs(source('GUI/RESD_Interface.mbs',dump/'cpk').read_bytes())['sect']['obj']
    first = immediate(raw,0x8145ae5a)
    ranks = [obj['name'].removeprefix('LV_') for obj in objects[first:first+5]]
    require(first==456 and ranks==list('SABCD') and
            [obj['name'] for obj in objects[600:605]]==['RANKGAUGE_'+r for r in ranks],
            'GUI ranks')
    rows = [list(row) for row in struct.iter_unpack('<24f',weights)]
    # The loop reads row 8 via +0x300. The trailing row 9 is not a weight
    # for a ninth chapter and is not substituted for the per-term caps.
    require(len(rows)==10 and rows[:8]==[rows[0]]*8 and
            all(x>=0 for row in rows for x in row) and
            read(0x81192252,'<I')[0]==0x7340f513,'weights/caps')
    thresholds = [list(row) for row in struct.iter_unpack('<4I',limits)]
    require(thresholds==[[1000,750,500,250]]*8, 'rank thresholds')
    coins = [immediate(raw,pc) for pc in
             (0x813b90f6,0x813b90fc,0x813b9102,0x813b9108,0x813b910e)]
    wallet = json.loads((web/'shops/prices.json').read_bytes())['coins']
    require(coins==[418,417,415,416,414]==list(read(0x81658b04,'<5I'))
            and set(coins)=={v['id'] for v in wallet} and
            {v['id']:v['gold'] for v in wallet if v['gold']}=={414:1,416:10}, 'coin order')
    # The native routine takes chapter*5 + difficulty, then (4-rank)*5.
    require(read(0x811922e6,'<5B')==(3,4,6,8,10) and
            immediate(raw,0x81192306)==25 and immediate(raw,0x81192316)==5 and
            read(0x8119230e,'<I')[0]==0x0004f1d2, 'pay layout')
    pay = [[[list(payments[base+5*(4-r):base+5*(5-r)]) for r in range(5)]
            for base in range(ch*125,ch*125+125,25)] for ch in range(8)]
    for ch in pay:
        for tier in ch:
            totals = [row[3]*10+row[4] for row in tier]
            require(totals==sorted(totals,reverse=True) and min(totals)>0,'currency order')
    drg = params(dump)
    def field(pc,name):
        return drg(immediate(raw,pc),'SCORE_'+name)
    tuning = dict(keepSec=field(0x813b8f7e,'TIME_KEEP_SEC'),
                  zeroSec=field(0x813b8c88,'TIME_ZERO_SEC'),
                  damagedKeep=field(0x813b8d1e,'DAMAGED_KEEP'),
                  damagedDec=field(0x813b8d52,'DAMAGED_DEC'),
                  timeRatio=[1,1,field(0x813b8fac,'TIME_EXPERT_RATIO'),
                             field(0x813b8fb6,'TIME_HELL_RATIO')])
    require(tuning['zeroSec']>0 and tuning['damagedDec']>0, 'invalid divisor')
    return dict(schema=SCHEMA,coins=coins,ranks=ranks,labels=labels,
                weights=rows[:8],caps=rows[8],thresholds=thresholds,pay=pay,params=tuning)


def replacements(dump,web,read,items):
    tables = sections(dump,read,0x81650d80,'Other/ExchangeItem.bin',
                      [(n,8) for n in (4,4,7,6,6,8,6)], True)
    mix = json.loads((web/'mix/manifest.json').read_bytes())['itemOverrides']
    result = []
    for table in tables:
        out = []
        for item,chance,raw_grade,count,pad in struct.iter_unpack('<IBBBB',table):
            require(str(item) in items and 0<chance<=100 and count>0 and
                    raw_grade in range(1,5) and not pad, 'exchange row')
            grade = raw_grade if item==244 else 0
            if grade:
                require(str(grade) in mix[str(item)]['gradeIcon'], 'bottle grade', grade)
            out.append(dict(id=item,chance=chance,grade=grade,count=count))
        # 0x81192358 rolls once per candidate. The total is a data invariant
        # only, not an instruction to make a single weighted selection.
        require(sum(r['chance'] for r in out)==100,'exchange coverage')
        result.append(out)
    return result


def extract(dump,web):
    path = dump/'vpk/eboot.bin'
    read = source_reader(path)
    raw = path.read_bytes()
    out = score(dump,web,raw,read)
    loot = json.loads((web/'loot/manifest.json').read_bytes())
    slots = loot['rewardSlots']
    out['exchange'] = replacements(dump,web,read,loot['items'])
    rates = clocks(raw,read)
    growth = json.loads((web/'growth/manifest.json').read_bytes())['foes']['byClass']
    require({f'{c}:{v}':kind for (c,v),(_,_,kind) in rates.items() if c>=24}==
            {k:r['type'] for k,r in growth.items()},'growth classes')
    out['noOverkill'] = [f'{c}:{v}' for (c,v),(group,_,kind) in rates.items() if c>=24 and
                         (group==5 or kind==7)]
    require(len(out['noOverkill'])==18, 'excluded foes')
    # 0x813f406e..8c strips direct awards, equipment and three special
    # consumables on previously scored stages. Afterwards it fills the holes.
    once = {i+5 for i,v in enumerate(read(0x812a9fd2,'<9B'))
            if immediate(raw,0x812a9fd2+2*v)}
    require(once=={5,8,9,10,11,12,13},'direct awards')
    # The check at 0x813f07f0 goes through the same ITEM dispatch as the
    # vendor. This is not equivalent to the repeat-clear exclusion list.
    prices = json.loads((web/'shops/prices.json').read_bytes())['byItem']
    direct_items = [i for i in range(1,846) if read(0x81811bbc+52*i+4,'<I')[0] in once]
    require(len(direct_items)==421 and
            direct_items==sorted(int(i) for i,p in prices.items() if p['direct']),
            'direct award table vs vendor')
    by_oeb,repeat,seconds,direct = {},{},{},[]
    for relative in round_bases(dump)[0]:
        blob = source(relative,dump/'cpk').read_bytes()
        paths,start = op.paths_of(blob)
        nodes,error = op.nodes_of(blob[start:])
        require(not error,relative,error)
        for node in nodes:
            if node['kind']!=21:
                continue
            stage,error = op.parse_mapstage(node)
            require(not error,relative,error)
            rel = paths[stage['path_indices']['oeb']].replace('\\','/')
            require(rel not in seconds,'duplicate OEB',rel)
            info,units = unit_data(dump/'cpk',rel,1)
            total = 0
            for unit,flags in zip(units,info['flags']):
                if unit['npc'] or flags&8:
                    continue
                key = unit['class_id'],unit['variant']
                group,sec,_ = rates[key]
                if group!=5:
                    total += unit['count']*sec
            seconds[rel] = total
            body = node['body']
            block = 0x2c+2*body[0x2b]
            tier = op.u32(body,block+29)
            require(block+65==op.slot_start(body) and tier==stage['type_raw'] and
                    0<=tier<=4,rel,'difficulty')
            if not op.u32(body,block+57):
                continue
            require(rel in slots and stage['flag_2a'],rel,'reward mismatch')
            by_oeb[rel] = tier
            kept = []
            remove = False
            for i in range(3):
                rank,item,count,grade = struct.unpack_from('<IIHH',body,block+53+12*i)
                row = slots[rel][i]
                require((rank,item,count,grade)==tuple(row[k] for k in
                        ('rank','id','count','rawGrade')),rel,'reward slots')
                if not item:
                    continue
                category, = read(0x81811bbc+52*item+4,'<I')
                drop = category in once or category==4 or 202<=item<=204
                require(not (remove and drop),rel,'adjacent replacements')
                remove = drop
                if not drop:
                    kept.append(i)
            # The initial RoundClearBoss count at +0x1d8 diverts these two
            # battles away from the result screen and the physical chest.
            if any(f&4 for f in info['flags']):
                require(not kept and read(0x81811bbc+52*slots[rel][0]['id']+4,'<I')[0]==9,
                        'expected direct prism award')
                direct.append(rel)
            elif relative not in ('Round/Tutorial.orb','Round/Ragnarok.orb'):
                repeat[rel] = kept
    require(len(seconds)==929 and set(by_oeb)==set(slots) and len(repeat)==317 and
            Counter(by_oeb.values())=={0:71,1:78,2:83,3:67,4:26}, 'room coverage')
    require([slots[k][0]['id'] for k in direct]==[503,532], 'direct-only rooms')
    out.update(byOeb=by_oeb,repeat=repeat,seconds=seconds,directOnly=direct,directItems=direct_items)
    return out


def run(data_root=DATA,web_root=WEB,verify=False):
    web = Path(web_root)
    out = extract(Path(data_root),web)
    put(web/'village/rewards.json',out,verify)
    return dict(counters=len(out['caps']),coins=len(out['coins']),payments=len(out['pay'])*25,
                clocks=len(out['seconds']),stages=len(out['byOeb']),repeat=len(out['repeat']),
                directOnly=len(out['directOnly']),directItems=len(out['directItems']),
                exchanges=sum(map(len,out['exchange'])))


def verify(data_root=DATA,web_root=WEB):
    return run(data_root,web_root,True)


if __name__=='__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--verify',action='store_true')
    cli.add_argument('--data-root',default=DATA)
    cli.add_argument('--web-root',default=WEB)
    args = cli.parse_args()
    print('verified' if args.verify else 'wrote',run(args.data_root,args.web_root,args.verify))
