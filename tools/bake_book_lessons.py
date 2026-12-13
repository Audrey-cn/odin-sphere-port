#!/usr/bin/env python3
"""Read the four non-Valkyrie tutorial tasks from the supplied RE executable."""
import argparse
import hashlib
import json
from pathlib import Path
import struct
import sys

sys.path.insert(0,str(Path(__file__).resolve().parent))
from bake_powers import immediate, speed
from enemy_registry import require

ROOT=Path(__file__).resolve().parents[1]
BASE=0x81000000


def book_lessons(exe):
    """Return the timed messages, prompt order and state thresholds per room."""
    code=memoryview(exe)[0x10e0:]
    for lo,hi,sha in (
        (0x1a1222,0x1a12d6,'71f838574ca1bcc21d597c974a62f9a135f5ad14bde78344b127e6fba28526a1'),
        (0x1a13d2,0x1a1808,'53e230a14659728d090e2e67ad7ed6be0fa985f204b9e4cb4d30693b214420bb'),
        (0x1a18ca,0x1a1db0,'7f3ba50e6cf7fee4dd2ff9685cf7078e0e76c381c1364129b9737d635d870be9'),
        (0x1a1e5c,0x1a1ef8,'ac9f219a684d8388bb97c8a09b8630ad97a2082b06f2b141d31250e3cac067f1'),
        (0x195cf8,0x195e24,'73e36f67e0cdcc5313416bce8ab396f6cf16dc6cacf2293c772f58631e2d4392'),
        (0x315160,0x31519e,'78f87f2b59b0ff9aee3336c5c434a73ef247927243e699fcdcd1e669c28193b1')):
        require(hashlib.sha256(code[lo:hi]).hexdigest()==sha,hex(lo),'tutorial routine')

    def halves(pc):
        return struct.unpack_from('<2H',code,pc)

    def target(pc):
        a,b=halves(pc)
        if a&0xf800!=0xf000 or b&0xd000!=0xd000:
            return None
        sign=(a>>10)&1
        i1,i2=1^((b>>13)&1)^sign,1^((b>>11)&1)^sign
        return pc+4-(sign<<24)+(i1<<23)+(i2<<22)+((a&1023)<<12)+((b&2047)<<1)

    # Some sites move r0 into place after loading r1. Accept either form.
    def message(pc):
        for at in (pc-8,pc-10):
            a,b=halves(at)
            if a in (0xf240,0xf45f) and (b>>8)&15==1:
                return immediate(exe,BASE+at)
        raise ValueError('expected message id in r1',hex(pc))

    def cmp(pc):
        a=halves(pc)[0]
        require(a&0xf800==0x2800,hex(pc),'CMP imm8')
        return a&255

    def movt(pc):
        a,b=halves(pc)
        require(a&0xfbf0==0xf2c0,hex(pc),'MOVT')
        return ((a&15)<<12)|((a&0x400)<<1)|((b&0x7000)>>4)|(b&255)

    def ratio(pc):
        hi=movt(pc+4)
        v=struct.unpack('<f',struct.pack('<I',hi<<16|immediate(exe,BASE+pc)))[0]
        rounded=round(v,2)
        require(struct.pack('<f',v)==struct.pack('<f',rounded),pc,v)
        return rounded

    def row(lo,hi,after,rules):
        timed=[]
        hints=[]
        finish=[]
        spawns=[]
        for pc in range(lo,hi,2):
            fn=target(pc)
            if fn in (0x19572a,0x1957a2):
                id=message(pc)
                hold,delay=halves(pc-4)
                require(hold>>8==0x22 and delay>>8==0x23,hex(pc),'r2/r3 timers')
                timed.append(dict(message=id,delay=delay&255,hold=hold&255,hint=after.get(id),wait=0))
            elif fn==0x195e98:
                priority=halves(pc-2)[0]
                require(priority>>8==0x22,hex(pc),'r2 priority')
                hint=dict(id=message(pc),priority=priority&255)
                if not hints or hint!=hints[-1]:
                    hints.append(hint)
            elif fn==0x195cf8:
                enemy,variant=halves(pc-4)
                require(enemy>>8==0x21 and variant==0x2200,hex(pc),'spawn')
                spawns.append(enemy&255)
            elif fn==0x3b869a:
                finish.append(pc)
        require(len(finish)==(0 if lo==0x1a173a else 1),hex(lo),'finish',finish)
        require(set(after.values())<={h['id'] for h in hints},hex(lo),hints)
        require(timed and set(after)<={t['message'] for t in timed},hex(lo),timed)
        if spawns:
            rules.update(spawnClasses=list(dict.fromkeys(spawns)),spawnDistance=distance,approachDistance=goal)
        return dict(**timed[0],subsequent=timed[1:],hints=hints,rules=rules)

    def distance_at(pc):
        require(halves(pc-2)[0]==0x2000,hex(pc),'spawn MOVS')
        return int(struct.unpack('<f',struct.pack('<HH',0,movt(pc)))[0])

    distance,goal=distance_at(0x195d6e),distance_at(0x195db2)
    require((distance,goal)==(800,400),distance,goal)
    require(target(0x1a17b8)==0x1a173a and target(0x1a17be)==0x1a13d2 and
            bytes(code[0x655b4c:0x655b62])==b'MERCEDES\0\0\0\0MERCEDES2\0','room order')
    result={
        'cornelius':[row(0x1a1222,0x1a12ca,{}, {})],
        'mercedes':[row(0x1a173a,0x1a17a4,{285:286},{}),
                    row(0x1a13d2,0x1a173a,{284:288,291:292},dict(
                        firstSpawnAfter=cmp(0x1a146e),chargeState=cmp(0x1a1532),
                        clearAfter=cmp(0x1a15c4),resetBefore=cmp(0x1a1636),
                        chargeParam=immediate(exe,BASE+0x31517c),finishAfter=cmp(0x1a170e)))],
        'oswald':[row(0x1a18ca,0x1a1da4,{295:296,299:299},dict(
            buildAbove=ratio(0x1a1a36),firstBelow=ratio(0x1a1bc4),secondBelow=speed(exe,BASE+0x1a1c60),
            lastBelow=ratio(0x1a1cc0),finishAfter=cmp(0x1a1d78)))],
        'velvet':[row(0x1a1e5c,0x1a1eec,{},dict(finishAfter=cmp(0x1a1ec2)))]}
    for hero,ids in {'cornelius':[283,281],'mercedes':[285,284,290,291,293],
                     'oswald':[294,295,299,303,304],'velvet':[311]}.items():
        actual=[t['message'] for room in result[hero] for t in [room,*room['subsequent']]]
        require(actual==ids,hero,'timed message order',actual)
    return result


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--data-root',type=Path,default=ROOT/'data/dump')
    args=p.parse_args()
    print(json.dumps(book_lessons((args.data_root/'vpk/eboot.bin').read_bytes()),ensure_ascii=False))
