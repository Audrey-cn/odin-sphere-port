#!/usr/bin/env python3
"""Extract the RE level table, OAB layout, original names, costs and icons."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import re
import struct
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'tools'))
import bake_heroes as bh
from bake_heroes import require
from bake_finale import IMAGE
from probe_gauges import gauges

SCHEMA = 'odin-sphere-port/growth@1'
HEROES = [('gwen','GWENDLYN','G'), ('cornelius','CORNELIUS','C'),
          ('mercedes','MERCEDES','M'), ('oswald','OSWALD','O'), ('velvet','VELBET','V')]
# SHA-256 of the numeric fields consumed below, including the unresolved
# parameters. Allows independent verification without installing Capstone.
NUMBERS = '5976050b87b1df5c0d8e26cd1a0c9d3a5c334cc2374346ce3a791e7e5d756cf2'
STATS = '08b9277011a3be05f340b31341621c40312c18a78170ed83d1c6fb0086f12fb6'
FOES = '7760bfe32d579c984100fa5bd6586d4e2bcfe2216e090bdd1368ad35a532af48'


def constructors(raw, table='skills'):
    """Read the static data initializers in the local PCSG00524 image."""
    import capstone
    from capstone import arm
    cs = capstone.Cs(capstone.CS_ARCH_ARM, capstone.CS_MODE_THUMB)
    cs.detail = True
    entries = {}
    if table == 'stats':
        start,end,callee = 0x1c59e6,0x1d24a4,0x8155112c
        dest,stride,stack_size,count = 0x81893f68,24,20,1485
        regs = {}
    elif table == 'rates':
        # 813d535c, 813d54a0, 813d5536 and 813d5604, respectively.
        start,end,callee = 0x3d5618,0x3e0bc6,0x815aae50
        dest,stride,stack_size,count = 0x818d8758,112,92,183
        regs = {arm.ARM_REG_R7:0,arm.ARM_REG_R10:200,arm.ARM_REG_R4:100,arm.ARM_REG_R8:1}
    else:
        # Constants set before the registrations (811b9010, 811b91d8).
        start,end,callee = 0x1b920c,0x1c5704,0x811b8b04
        dest,stride,stack_size,count = 0x81887cf8,92,92,540
        regs = {arm.ARM_REG_R7:0, arm.ARM_REG_R9:100}
    stack, result = {}, []
    def value(op):
        if op.type == arm.ARM_OP_REG:
            return regs.get(op.reg)
        if op.type == arm.ARM_OP_IMM:
            return op.imm
        raise ValueError(op.type)

    for ins in cs.disasm(raw[start+0x10e0:end+0x10e0], 0x81000000+start):
        op = ins.operands
        m = ins.mnemonic.split('.')[0]
        if m == 'vmov' and table == 'rates':
            # All of these move *to* an FP register. Only integer fields are used.
            require(ins.reg_name(op[0].reg).startswith('s'),hex(ins.address))
        elif m in ('mov','movs','movw','movt'):
            v = value(op[1])
            if m == 'movt':
                v = (v << 16) | (regs[op[0].reg] & 65535)
            regs[op[0].reg] = v
        elif m in ('add','adds'):
            regs[op[0].reg] = value(op[1] if len(op)==3 else op[0]) + value(op[-1])
        elif m in ('str','strd','ldr','ldrd'):
            require(op[-1].mem.base == arm.ARM_REG_SP, hex(ins.address))
            for i,r in enumerate(op[:-1]):
                addr = op[-1].mem.disp + 4*i
                if m.startswith('str'):
                    stack[addr] = value(r)
                else:
                    regs[r.reg] = stack[addr]
        elif m in ('bl','blx'):
            target = value(op[0]) & 0xffffffff
            if table == 'rates' and len(result) == count:
                # The next block reuses registers and spill slots from the rates.
                # The 65 NPC constructors take their stat index one slot later.
                if target in (0x815aaecc,0x815aaf68):
                    entries[regs[arm.ARM_REG_R0]] = stack[0x18 if target==0x815aaecc else 0x1c]
                else:
                    require(target in (0x815aaf5c,0x815a6a14,0x815aaf54),hex(ins.address))
            elif m == 'bl':
                expected = 0x81551178 if table=='stats' and len(result)>=495 else callee
                require(target == expected, hex(ins.address))
                args = [regs[r] for r in range(arm.ARM_REG_R0,arm.ARM_REG_R3+1)]
                args.extend(stack[i] for i in range(0,stack_size,4))
                require(args[0] == dest + stride*len(result), 'record pointer')
                result.append(args)
            else:
                require(table == 'stats' and target == 0x815d0cbc, hex(ins.address))
            for r in (arm.ARM_REG_R0,arm.ARM_REG_R1,arm.ARM_REG_R2,arm.ARM_REG_R3,
                      arm.ARM_REG_IP,arm.ARM_REG_LR):
                regs.pop(r,None)
        else:
            raise ValueError((hex(ins.address),m))
    require(len(result)==count, 'constructor count')
    if table == 'rates':
        import enemy_registry
        indices = enemy_registry.lookup_tables(raw[0x10e0:0x8000e4], cs, entries)
        require([indices[False,2,i] for i in range(5)]==list(range(5)), 'player stat IDs')
        return {f'{c}:{v}':dict(type=result[idx][1],hpRate=result[idx][2],
                                 attackRate=result[idx][3],defenseRate=result[idx][4],
                                 otherRates=result[idx][5:10])
                for (npc,c,v),idx in indices.items() if not npc and c>=24}
    return result


def add_stats(heroes, image, old):
    try:
        records = [r[1:] for r in constructors(image,'stats')]
        tables = {}
        for kind in range(5,10):
            start = 495+(kind-5)*198
            main, alt = records[start:start+99], records[start+99:start+198]
            tables[str(kind)] = dict(hp=[r[0] for r in main],alternateHp=[r[0] for r in alt])
        other = [r[1:7] for r in records[495:594]]
        require(all(r[1:7]==other[i%99] for i,r in enumerate(records[495:])),
                'enemy stat arrays differ')
        foes = dict(byClass=constructors(image,'rates'), tables=tables, otherStats=other)
        records = records[:495]
    except ModuleNotFoundError as exc:
        if exc.name != 'capstone' or old is None:
            raise
        records = []
        for key,_,_ in HEROES:
            hero = old['heroes'][key]
            records.extend([[hp,*fields] for hp,fields in zip(hero['hp'],hero['otherStats'])])
        foes = old['foes']
    fingerprint = hashlib.sha256(json.dumps(foes,sort_keys=True,separators=(',',':')).encode()).hexdigest()
    require(fingerprint==FOES, 'foe data changed',fingerprint)
    digest = hashlib.sha256(b''.join(struct.pack('<8i',*r) for r in records))
    require(digest.hexdigest()==STATS, 'character parameters changed')
    for i,(key,_,_) in enumerate(HEROES):
        body = records[i*99:(i+1)*99]
        hp = [r[0] for r in body]
        require(all(a<b for a,b in zip(hp,hp[1:])),key,'HP order')
        heroes[key].update(hp=hp,otherStats=[r[1:] for r in body])
    return foes


def skill_rows(image, fallback):
    """Join the 190-ID lookup to the six message columns for each rank."""
    offsets = [*struct.unpack_from('<190I',image,0x656d60),540]
    rows = {}
    digest = hashlib.sha256()
    try:
        regs = constructors(image)
    except ModuleNotFoundError as exc:
        if exc.name != 'capstone' or fallback is None:
            raise
        regs = None
        old = {n['id']:n['levels'] for h in fallback['heroes'].values() for n in h['nodes']}
        print('Capstone absent. Checking the numeric records against the audited SHA-256.')
    for ident, (first, stop) in enumerate(zip(offsets, offsets[1:])):
        ability = ident >= 110
        hero = (ident-110)//16 if ability else ident//22
        base = hero*648 + (92+(ident-110)%16 if ability else first%92)
        ranks = []
        require(stop-first in (1,3,5,9), ident, 'rank count')
        for step, j in enumerate(range(first,stop)):
            text_id = base+step
            if regs is not None:
                r = regs[j]
                require(r[1]==int(ability) and r[6:9]==[step+1,stop-first,stop-first],
                        ident, 'skill rank')
                require([r[k] for k in (2,3,4,5,24,25)] == [text_id+108*i for i in range(6)],
                        ident, 'message columns')
                # 81321840 sums +0x3c and +0x40 across all acquired ranks.
                data = [r[k] for k in (9,10,11,12,13,14,15,21,22,23,26,16,17)]
            else:
                row = old[ident][step]
                data = [row['cost'],row['aux'],row['powRaw'],row['pp'],*row['params'],
                        row['flag'],row['type'],row['iconId'],row['extra'],
                        row['atkBonus'],row['ppBonus']]
            digest.update(struct.pack('<13i',*data))
            ranks.append(dict(level=step+1, textId=text_id, cost=data[0], aux=data[1],
                              powRaw=data[2], pp=data[3], params=data[4:7], flag=data[7],
                              type=data[8], iconId=data[9], extra=data[10],
                              atkBonus=data[11], ppBonus=data[12]))
        rows[ident] = ranks
    require(digest.hexdigest()==NUMBERS, 'rank table changed')
    return rows


def plain(s):
    if s=='---':
        return ''
    return re.sub(r'@(?:[cs]\([0-9.]+\)|/[cs])', '', s).replace('##(ATTACK)','［攻擊］').strip()


def layout(folder, name, letter, index, rows, messages, icons):
    raw = (folder/f'ABILITY/OSE_{name}_P.OAB').read_bytes()
    def read(fmt, off):
        return struct.unpack_from('<'+fmt,raw,off)
    magic, a, b, header = read('4sIII',0)
    require((magic,a,b,header)==(b'OAB\0',16,76,308), name,'OAB')
    require(read('4sI',header)==(b'SKLH',38),name,'SKLH')
    start = header+8
    page = folder/f'GUI/RESD_SKILL_{letter}.mbs'
    art = bh.mbs_dump.parse_mbs(page.read_bytes(),page.name)['sect']['obj']
    nodes, edges = {}, []
    expected = set(range(22*index,22*(index+1))) | set(range(110+16*index,126+16*index))
    parts = start + 38*64
    slots = parts + 38*4*36
    links = slots + 38*25*12
    for i in range(38):
        at = start+64*i
        tag,x,y,n,ptr,count,off,ident,*unused = read('4s2f13i',at)
        require(ident in expected and ident not in nodes and unused==[-1]*8,name,ident)
        require(n==4 and at+ptr==parts and at+off==links, name,'section pointers')
        layers = []
        for length in (13,5,1,6):
            size, address = read('ii',parts+28)
            require(size==length and parts+address==slots, ident,'object list')
            layers.append([read('iii',slots+12*j)[1] for j in range(size)])
            slots += 12*size
            parts += 36
        ranks = rows[ident]
        names = set()
        for row in ranks:
            text = [plain(messages[row['textId']+108*k]) for k in range(6)]
            names.add(text[0])
            row.update(description=text[2],upgrade=text[3],command=text[4])
        require(len(names)==1,ident,'name changed')
        tid = ranks[0]['textId']
        icon = None
        if ident < 110:
            icon = icons[ranks[0]['iconId']]
            effect, = layers[2]
            require(art[effect+2]['name']==icon and art[layers[1][4]]['name']=='ICON_LEVELUP_'+icon[5:],
                    name,ident,'icon mismatch',icon)
        target_ids = []
        for j in range(count):
            dest,*ids,m,u,p,v = read('10i',links)
            require(ids==list(range(104,109)) and dest in expected and (ident<110)==(dest<110),
                    ident,dest,'link')
            target_ids.append(dest)
            edges.append((ident,dest,m,links+u,p,links+v))
            links += 40
        nodes[ident] = dict(id=ident, kind='psypher' if ident<110 else 'ability',
                            code=tag.decode('ascii'), x=round(x,3),y=round(y,3), links=target_ids,
                            icon='growth/'+icon+'.png' if icon else None,
                            name=messages[tid],english=messages[tid+108],
                            description=ranks[0]['description'],hint=plain(messages[tid+540]),
                            cost=ranks[0]['cost'],levels=ranks)
    require(set(nodes)==expected and len(edges)==51,name,'topology')
    require(sum(n['cost'] for n in nodes.values() if n['kind']=='ability')==64,name,'AP total')
    points = links+sum(12*m for _,_,m,*_ in edges)
    lines = []
    for ident,dest,m,u,p,v in edges:
        require(u==links and v==points, name,'point pointers')
        links += m*12
        points += p*12
        line = [[round(t,3) for t in read('ff',v+12*j)] for j in range(p)]
        for node,xy in ((nodes[ident],line[0]),(nodes[dest],line[-1])):
            require(math.dist((node['x'],node['y']),xy)<145,ident,dest,'endpoint')
        lines.append({'from':ident,'to':dest,'points':line})
    require(points==len(raw),name,'file length')
    return dict(nodes=[nodes[k] for k in sorted(nodes)],lines=lines)


def render_icon(layer, page):
    """Map the source atlas rectangle through the FMBS quad at 1 atlas px per pixel."""
    dst = layer['dst']
    uv = layer['uv']
    require(layer['tex']==0 and layer['blend']==0, 'icon layer')
    require(max(abs(a+c-b-d) for a,b,c,d in zip(*dst))<.07, 'non-affine icon')
    require(max(abs(v) for p in dst for v in p)<=96, 'icon outside canvas')
    x0,y0 = dst[0]
    ax,ay = dst[1][0]-x0,dst[1][1]-y0
    bx,by = dst[3][0]-x0,dst[3][1]-y0
    det = ax*by-ay*bx
    u,v = uv[0]
    du,dv = uv[1][0]-u,uv[1][1]-v
    eu,ev = uv[3][0]-u,uv[3][1]-v
    rgba = bytearray(96*96*4)
    for j in range(96):
        y = 2*j-95-y0
        for i in range(96):
            x = 2*i-95-x0
            a,b = (x*by-y*bx)/det, (ax*y-ay*x)/det
            if 0<=a<1 and 0<=b<1:
                px,py = int(u+a*du+b*eu), int(v+a*dv+b*ev)
                require(0<=px<page['w'] and 0<=py<page['h'],'atlas bounds')
                src = 4*(py*page['w']+px)
                dst_offset = 4*(j*96+i)
                rgba[dst_offset:dst_offset+4] = page['img'][src:src+4]
    require(max(rgba[3::4])>127,'empty icon')
    return rgba


def icon_atlas(folder, out, verify):
    p = folder/'OnMemory/RESD_Skill_Icon.mbs'
    raw = p.read_bytes()
    section = bh.mbs_dump.parse_mbs(raw,p.name)['sect']
    page, = bh.ftex_decode.decode_texture((folder/'OnMemory/SD_Skill_Icon.ftx').read_bytes())
    names = {}
    with tempfile.TemporaryDirectory(dir=None if verify else out) as td:
        for o in section['obj']:
            if not o['track_no']:
                continue
            name = o['name']
            require(re.fullmatch('ICON_[GCMOV][0-9]{2}',name),name)
            names[o['i']] = name
            layer, = bh.motion(raw,section,o)[0]['segs'][0]['layers']
            file = name+'.png'
            tmp = Path(td)/file
            bh.ftex_decode.write_png(tmp,96,96,render_icon(layer,page))
            if verify:
                require(tmp.read_bytes()==(out/file).read_bytes(),file,'icon changed')
            else:
                tmp.replace(out/file)
    require(len(names)==len(set(names.values()))==110,'icon count')
    return names


def run(data_root=ROOT/'data/dump',web_root=ROOT/'data/web',verify=False):
    dump,web = Path(data_root),Path(web_root)
    folder = dump/'cpk/Odin2_RE'
    out = web/'growth'
    path = out/'manifest.json'
    if not verify:
        out.mkdir(parents=True,exist_ok=True)
    old = json.loads(path.read_bytes()) if verify else None
    image = (dump/'vpk/eboot.bin').read_bytes()
    require(hashlib.sha256(image).hexdigest()==IMAGE,'different executable')
    rows = skill_rows(image,old)
    exp = struct.unpack_from('<99I',image,0x657058)
    gained = struct.unpack_from('<99I',image,0x6571e4)
    require(exp[0]==0 and all(a<b for a,b in zip(exp,exp[1:])) and exp[-1]==2500000,
            'experience thresholds')
    require(gained==(0,0)+(1,)*64+(0,)*33, 'AP milestones')
    levels = [dict(level=i+1,exp=x,ap=gained[min(i+1,98)]) for i,x in enumerate(exp)]
    messages = {r['id']:r['text'] for r in json.loads(
        (web/'text/re/msgsheet/Ability.json').read_bytes())['entries']}
    require(len(messages)==3240,'Ability text')
    icons = icon_atlas(folder,out,verify)
    heroes = {key:layout(folder,name,letter,i,rows,messages,icons)
              for i,(key,name,letter) in enumerate(HEROES)}
    foes = add_stats(heroes,image,old)
    manifest = dict(schema=SCHEMA,levels=levels,heroes=heroes,foes=foes,
                    gauges=gauges(dump,image))
    if verify:
        require(manifest==old,'growth mismatch')
    else:
        bh.write_json(path,manifest)
    counts = dict(heroes=len(heroes),nodes=len(rows),ranks=sum(map(len,rows.values())),
                  icons=len(icons),links=sum(len(h['lines']) for h in heroes.values()),
                  levels=len(levels))
    print('verified' if verify else 'wrote',counts)
    return counts


def verify(data_root='data/dump',web_root='data/web'):
    return run(data_root,web_root,True)


if __name__=='__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--verify',action='store_true')
    cli.add_argument('--data-root',type=Path,default=ROOT/'data/dump')
    cli.add_argument('--web-root',type=Path,default=ROOT/'data/web')
    args = cli.parse_args()
    run(args.data_root,args.web_root,args.verify)
