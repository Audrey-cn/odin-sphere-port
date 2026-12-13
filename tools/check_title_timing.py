#!/usr/bin/env python3
"""Check title state dispatch, animation clocks and music against the local RE dump."""
import argparse
import json
from pathlib import Path
import struct
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from audio_probe import acb_tables, cue_rows
from bake_attic_audio import cue_for, parse_otm
from mbs_dump import parse_mbs
from text_probe import parse_fms

DEFAULT = Path(__file__).resolve().parents[1] / 'data/dump'


def check(ok, *detail):
    if not ok:
        raise ValueError(*detail)


def inspect(data_root=DEFAULT):
    dump = Path(data_root)
    cpk = dump / 'cpk'
    code = (dump / 'vpk/eboot.bin').read_bytes()[0x10e0:]

    def expect(at, signature):
        raw = bytes.fromhex(signature)
        check(code[at:at + len(raw)] == raw, 'unexpected Thumb code', hex(0x81000000 + at))

    def movs(at, register):
        value, op = code[at:at+2]
        check(op == 0x20 + register, 'expected MOVS immediate', hex(at))
        return value

    def call(at, target):
        a, b = struct.unpack_from('<HH', code, at)
        check(a & 0xf800 == 0xf000 and b & 0xd000 == 0xd000, 'expected BL', hex(at))
        s = a >> 10 & 1
        rel = ((a & 1023) << 12) | ((b & 2047) << 1)
        rel |= (1 ^ s ^ (b >> 13 & 1)) << 23 | (1 ^ s ^ (b >> 11 & 1)) << 22
        check(at + 4 + rel - (s << 24) == target, 'BL target', hex(at), hex(target))

    # CommonMsg and SD_Booter_UI handle storage before the RE title runs.
    common = parse_fms((cpk/'Odin2_BOOT/msgsheet/CommonMsg.fms').read_bytes())['entries']
    names = []
    for offset, target, msg in [(0x1fb4,0x1c5a,1),(0x215a,0x1e76,3),(0x205e,0x1c5a,2)]:
        check(movs(offset,2)==msg and common[msg]['index']==msg, 'storage notice', msg)
        call(offset+2,target)
        names.append(msg)
    expect(0x1d54, '00f26230 c9f89406')  # 866 + lines * 3
    expect(0x1f48, '00f26230 c7f89406')
    expect(0xa32, '5ff4d971')
    call(0xa36, 0x49ec08)
    expect(0xaa8, '3c2919d9')  # hold > 60 when showing a progress book
    expect(0xac0, '1e290dd9')
    call(0xac6, 0x634)
    expect(0xbda, 'c4f24020')  # 48.0
    expect(0xbee, 'c3f6cc60 c4f86c03')  # 0.4
    ui = parse_mbs((cpk/'Odin2_BOOT/SD_Booter_UI.mbs').read_bytes(), 'ui')['sect']
    for i, name, length in [(434,'LOADING_A',115),(869,'MULTI_F_1_1',18),
                            (870,'MULTI_F_1_2',60),(871,'MULTI_F_1_3',18)]:
        obj=ui['obj'][i]
        check(obj['name']==name and ui['track'][obj['track_id']]['time_sum']==length, name)
    # UI 55 (logo) belongs to a different state machine from UI 11 (title).
    expect(0x3ec002, 'dfe8 11f0')  # TBH
    check(0x3ec006 + 2*struct.unpack_from('<H', code, 0x3ec006 + 6*2)[0] == 0x3ec4ae, 'logo state')
    expect(0x3ec402, 'b0b9 a9b9')  # former display flag / scene pointer
    check(movs(0x3ec42c, 2) == 6 and movs(0x3ec4be, 1) == 55, 'logo')
    call(0x3ec4c2, 0x3fe698)
    check(movs(0x447116, 1)==0, 'RE_LOGO')
    call(0x447118, 0x49ec08)
    expect(0x44711c, 'a08f e0b9')  # ignore subsequent presses in this object
    check([movs(i,1) for i in (0x447126,0x447136)]==[2,19], 'fast logo')
    call(0x447128, 0x3c4af0)
    call(0x447138, 0x3c4af0)
    expect(0x447140, 'b1ee000a')  # VMOV s0, #4.0
    call(0x447146, 0x49c04a)
    expect(0x49c04a, '0021 c4f27a41')  # 1000.0
    expect(0x49c066, 'c0f83c11')
    expect(0x44715a, 'd4f87802 10f40050 02d0')
    call(0x447166, 0x4b5126)
    check(movs(0x3ecb78, 2) == 11, 'title request')
    expect(0x3ecb7e, 'c1f8 1821')  # queued object ID
    call(0x3fe968, 0x46934c)
    check(movs(0x469350, 2) == 11, 'title constructor')
    expect(0x469ec2, 'dfe8 01f0')  # states 5, 6 and 10
    check([0x469ec6+2*code[0x469ec6+i] for i in (0, 1, 5)] ==
          [0x469ecc, 0x469ed4, 0x469f36], 'title dispatch')
    call(0x469ece, 0x469b7e)
    call(0x469ed6, 0x46980e)
    call(0x469f38, 0x4695c6)
    # Title end bit -> substate 1. Its entry skips input exactly once.
    expect(0x469bd2, 'd7f88802 10f40050 06d0')
    check(movs(0x469be4, 2) == 1, 'publisher -> title')
    call(0x469e08, 0x4b531c)
    expect(0x469e0e, '0ad0')
    expect(0x469e24, '1be0')
    call(0x469e2c, 0x3c4f04)
    expect(0x3c4f1c, '91f88c30')
    expect(0x3c4f22, '91f8ac30')
    expect(0x3c4f28, '91f8ad30')
    expect(0x3c4f38, '682a ead3')
    expect(0x469e32, '14d0')
    expect(0x469e42, '40f24710')  # MOVW r0, #327
    call(0x469e4e, 0x3eea42)
    check(movs(0x469e5a, 2) == 2 and movs(0x469eaa, 1) == 6, 'input -> fade -> menu')
    fade = [movs(0x469e8c, 2), movs(0x469930, 2)]
    call(0x469e8e, 0x1b2850)
    call(0x469932, 0x1b286c)
    check(fade == [30, 30], 'transition', fade)
    expect(0x469960, '5ff43470')  # MOVS.W r0, #720
    expect(0x469a44, 'd7f8481a')
    expect(0x469a4a, '0139')
    check(movs(0x469a58, 1) == movs(0x469e70, 1) == 10, 'idle exits')
    # UI 11 result 5 starts a mode-3 scene and queues UI 11 again.
    check(movs(0x469630,2)==60 and movs(0x46967a,0)==5, 'idle fade')
    call(0x469632,0x1b2850)
    call(0x3e8730,0x3e853a)
    check(movs(0x3e8560,6)==3 and movs(0x3e85a0,0)==11, 'scene and UI request')
    expect(0x3e8568,'686d 0696 0290')  # old +54 goes into the request at +8
    expect(0x3e8576,'0130 6865')
    expect(0x3ed704,'c3f888a0')
    expect(0x3ed724,'c3f8a450')
    call(0x2e0e,0xfbad6)
    call(0x12d410,0xfbb1a)
    expect(0x12d416,'066a 002e 4468')
    expect(0x12d424,'032e 02d0')
    expect(0x12d43a,'c8f89c47')  # selected scene -> +79c
    call(0x130f26,0x1302a0)
    expect(0x13035a,'d4f89c07 a0fb0121 8908 4a18 8918 4918 401a 6946 01eb8000')
    expect(0x1303a0,'abaaaaaa')  # UMULL followed by high >> 2 gives floor(i / 6)
    call(0x13037e,0x12d03e)
    reels=['OP_0_0']+[hero+'0_0_0' for hero in 'ABCDE']
    for i,eid in enumerate(reels):
        at=0x13031c+10*i
        expect(at,'4cf2%02x20'%(0x34+16*i))
        expect(at+4+2*(i==5),'c8f26410 %02x90'%i)
        name=code[0x64c234+i*16:0x64c244+i*16].split(b'\0')[0].decode()
        check(name=='op_drama'+('' if not i else '_'+eid[0].lower())+'.ssb',name)
        ssb=(cpk/'Odin2_OR'/name).read_bytes()
        check(ssb.count((eid+'.ODB').encode())==2 and ssb.count(b'op_press_start')==3, name, eid)
    press=parse_mbs((cpk/'Odin2_RE/OnMemory/RESD_op_press_start.mbs').read_bytes(),'press')['sect']
    t=press['track'][0]
    check(press['obj'][0]['name']=='PRESS' and t['time_sum']==116 and t['time_once']==0,'reel prompt')
    check([(r['frames'],r['key_id'],r['in_key']) for r in press['time'][1:5]]==
          [(48,0,2),(12,1,2),(48,1,2),(8,0,1)],'reel pulse')

    # The menu and both title clips use the same three FMBS players.
    obj_ids = []
    for at, play in [(0x469bcc, 0x469bce), (0x469e1e, 0x469e20),
                     (0x46984c, 0x469852), (0x46985e, 0x469860)]:
        obj_ids.append(movs(at, 1))
        call(play, 0x49ec08)
    check(obj_ids == [30, 31, 32, 33], 'objects', obj_ids)
    title = parse_mbs((cpk/'Odin2_PATCH1_RE/GUI/RESD_title.mbs').read_bytes(), 'title')['sect']
    logo = parse_mbs((cpk/'Odin2_RE/GUI/RESD_Logo.mbs').read_bytes(), 'logo')['sect']
    clocks = {}
    for bank, obj_id, name in zip([logo, title, title, title, title], [0, *obj_ids],
                                   ['RE_LOGO', 'RE_TITLE', 'RE_TITLE_2', 'RE_BG', 'RE_TITLE_START']):
        obj = bank['obj'][obj_id]
        check(obj['name'] == name, obj)
        track = bank['track'][obj['track_id'] + obj['main']]
        clocks[name] = [track['time_sum'], track['time_once']]
    check(list(clocks.values()) == [[202,-1], [721,-1], [9725,725], [18000,0], [527,67]], clocks)
    tr=title['track'][title['obj'][31]['track_id']+12]
    rows=title['time'][tr['time_id']:tr['time_id']+tr['time_no']]
    final=rows[-3]
    check([tr['time_sum'],tr['time_once'],sum(r['frames'] for r in rows[:-3]),
           final['frames'],final['flags'],final['in_trans']]==[1003,-1,943,60,8,2],'title shrink')
    for key,scale,alpha in [(final,.89,'ff'),(rows[-2],.84,'00')]:
        transform=title['trans'][key['trans_id']]
        check(all(abs(s-scale)<1e-6 for s in transform['scale']) and
              transform['fog']=='#ffffff'+alpha,'title fade',transform)
    tr = title['track'][title['obj'][31]['track_id']+30]
    times = title['time'][tr['time_id']:tr['time_id']+tr['time_no']]
    start = sum(t['frames'] for t in times[:2])
    end = start + times[2]['frames']
    check([start, end, tr['time_once'], tr['time_sum']] == [750,810,910,1010], tr)
    check(times[2]['in_trans'] == 1 and
          [title['trans'][t['trans_id']]['fog'] for t in times[1:4]] ==
          ['#ffffff00', '#ffffff00', '#ffffffff'], 'prompt fade')
    check([(r['frames'], r['key_id'], r['in_key']) for r in times[5:8]] ==
          [(60,23,2), (40,24,2), (1,23,2)], 'prompt loop')
    # Land on a visible pose because the GUI bake discarded zero-alpha keys.
    for obj_id in (33, 35, 47, 71):
        obj = title['obj'][obj_id]
        for i in range(1 if obj_id == 33 else obj['track_no']):
            tr = title['track'][obj['track_id'] + i]
            t = title['time'][tr['time_id']:tr['time_id']+tr['time_no']]
            first = 2 if obj_id == 33 else 1
            a, b = t[first:first+2]
            frame = sum(row['frames'] for row in t[:first])
            clock = (frame, a['frames'], a['in_trans'])
            check(clock == ((11,25,2) if obj_id == 33 else (10,20,1)), obj_id, i, clock)
            ta, tb = (title['trans'][row['trans_id']] for row in (a,b))
            check(a['key_id'] == b['key_id'] and ta['move'] == tb['move']
                  and ta['fog'] == '#ffffff00' and tb['fog'] == '#ffffffff', 'title opacity')
            if obj_id == 33:
                check(ta['move'][:2] == [0,-50] and all(abs(n-.99)<1e-6 for n in ta['scale'])
                      and tb['scale'] == [1,1], 'logo transform')
            else:
                check(ta['scale'] == tb['scale'], 'button transform')

    # Match the named block independently against the numeric PATCH1 values.
    named = (cpk/'Odin2_RE/DbReg/DbRegDb.drg').read_bytes()
    patch = (cpk/'Odin2_PATCH1_RE/DbReg/DbReg.drg').read_bytes()
    table, = struct.unpack_from('<I', named, 20)
    rows = [named[table+208*i:table+208*(i+1)] for i in range(0x19a9, 0x19b8)]
    sig = b''.join(r[4:8] for r in rows)
    check(rows[8][16:80].rstrip(b'\0') == b'TITLE_PLAY_WAIT' and patch.count(sig) == 1
          and patch.index(sig)+8*4 == 4+0x19a9*4, 'title BGM wait')
    expect(0x469bea, '41f6a910')
    call(0x469bf0, 0x191f94)
    wait, = struct.unpack_from('<f', patch, 4+0x19a9*4)
    check(wait == 0, 'unexpected BGM delay', wait)
    music = [movs(0x469c2c, 0), movs(0x469d5a, 0)]
    expect(0x469c2e, '3066')
    expect(0x469d5c, '3066')
    expect(0x3ee93c, '256e')  # audio task +0x60
    call(0x3ee966, 0x4aae92)
    expect(0x4aaf84, '291c 3a1c')
    call(0x4aaf88, 0x4ea2f0)
    expect(0x3ee9a8, 'a06e 0130')
    expect(0x469e64, '886e 0028')
    _, bank = acb_tables((cpk/'Odin2_BOOT/Sound/bgm.acb').read_bytes())
    cue = {c['cue_id']:c for c in cue_rows('bgm', bank) if c['notes']}
    lengths = {cue[i]['name']:cue[i]['length_ms'] for i in music}
    check(lengths == {'BGM40':58500, 'BGM63':37222}, lengths)
    events = parse_otm(cpk/'Odin2_RE/OTM/title.otm')
    expect(0x469ae4, 'c5eb8506 b600 16f12b05')  # 43 + 12 * row
    call(0x469b10, 0x49ec08)
    check(movs(0x469b1c,1)==34, 'menu title exit')
    call(0x469b1e, 0x49ec08)
    expect(0x469b22,'d7f82808 10f40050 24d0')  # wait for row animation
    for i,name in [(34,'RE_TITLE_END'),(43,'RE_NEWGAME_3'),(55,'RE_LOAD_3'),(79,'RE_MODE_3')]:
        obj=title['obj'][i]
        check(obj['name']==name, name)
        tr=title['track'][obj['track_id']+(0 if i==34 else 4)]
        keys=title['time'][tr['time_id']:tr['time_id']+tr['time_no']]
        check(tr['time_sum']==60 and tr['time_once']==-1 and keys[-2]['in_trans']==1, name, tr)
        fog=[title['trans'][r['trans_id']]['fog'] for r in keys]
        if i==34:
            check([r['frames'] for r in keys]==[59,1] and fog==['#ffffffff','#ffffff00'], name)
            end_tr=title['trans'][keys[-1]['trans_id']]
            check(end_tr['move'][:2]==[0,-50] and all(abs(s-1.01)<1e-6 for s in end_tr['scale']), name)
        else:
            check([r['frames'] for r in keys]==[30,29,1] and
                  fog[1:]==['#ffffff00','#ffffff80' if i==55 else '#ffffffff'], name, fog)
            check(events[i][0][:2]==(0,334), name, events[i])
    check(cue_for(334,dump)=='ON_MEMORY_0805', 'confirmation sound')
    check(events[31] == [(48, 100732, 110, 0, 30, 0, 0)], 'title OTM')
    check(cue_for(327, dump) == 'TITLE_0701' and cue_for(100732, dump) == 'ON_MEMORY_0732'
          and movs(0x469e4c, 3) == 127, 'sound table')
    return dict(clocks=clocks, promptFade=[start, end], press='TITLE_0701',
                musicStart=wait, musicMs=lengths, transition=fade, menuIdle=720,
                notices=names, logoFast=4, menuExit=60, confirm='ON_MEMORY_0805',
                titleShrink=[943,1003],reelFade=60,reels=reels,reelPrompt=116)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--data-root', default=DEFAULT, type=Path)
    print(json.dumps(inspect(parser.parse_args().data_root)))
