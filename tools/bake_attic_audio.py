#!/usr/bin/env python3
"""Read RE OTM timelines and match Alice's events to the local cue bank."""
import argparse
import functools
import json
from pathlib import Path
import struct
import sys

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / 'data/dump'
WEB = ROOT / 'data/web'
SCHEMA = 'odin-sphere-port/attic-audio@1'
sys.path.insert(0, str(ROOT / 'tools'))
ATTIC_CUES = {
    'catMeow': 'ALICE_0401', 'aliceIdle': 'ALICE_0402',
    'atticEnter': 'ALICE_0403', 'atticDoor': 'ALICE_0404',
    'atticStep': 'ALICE_0405', 'sit': 'ALICE_0400', 'stand': 'ALICE_0415',
    'atticRustle': 'ALICE_0419', 'bookPickup': 'ALICE_0420',
    'pageOpen': 'ON_MEMORY_0630', 'pageTurn': 'ON_MEMORY_0631',
    'pageClose': 'ON_MEMORY_0632',
}


def require(condition, *reason):
    if not condition:
        raise ValueError(*reason)


def parse_otm(path):
    """Object index -> [(frame, sound ID, level, flags, local track, x, y)].

    The +8 field in a note is reserved here. Follow the two levels of ranges
    directly, since some banks share ranges or leave unreferenced records.
    """
    raw = Path(path).read_bytes()
    require(len(raw) >= 120 and struct.unpack_from('<4sII', raw) ==
            (b'OTBM', len(raw)-120, 120), path, 'OTBM header')
    version, objects, groups, notes = struct.unpack_from('<4H', raw, 0x54)
    a, b, c = struct.unpack_from('<3Q', raw, 0x60)
    require(version == 5 and a == 120 and b == a+4*objects and c == b+4*groups
            and (c+16*notes+15) & ~15 == len(raw), path, 'OTBM ranges')
    events = {}
    for idx in range(objects):
        start, count = struct.unpack_from('<HH', raw, a+4*idx)
        if not count:
            continue
        require(start+count <= groups, path, idx, 'group span')
        entries = []
        for group in range(start, start+count):
            first, size, track = struct.unpack_from('<HBB', raw, b+4*group)
            require(first+size <= notes, path, group, 'note span')
            for n in range(first, first+size):
                frame, flags, level, sid, _, x, y = struct.unpack_from('<HBBIIhh', raw, c+16*n)
                entries.append((frame, sid, level, flags, track, x, y))
        if entries:
            events[idx] = sorted(entries, key=lambda e: e[0])
    return events


def _registers(data_root):
    """Extract r3 at each of 743 consecutive sound registrations, in ID order."""
    with (Path(data_root)/'vpk/eboot.bin').open('rb') as f:
        f.seek(0x10e0 + 0x1840ac)
        code = f.read(0x8118b136 - 0x811840ac)
    rows = {}
    i = 0
    cue = None
    while i < len(code):
        a, = struct.unpack_from('<H', code, i)
        i += 2
        if a < 0xe800:
            continue
        b, = struct.unpack_from('<H', code, i)
        i += 2
        if a & 0xf800 == 0xf000 and b & 0xd000 == 0xd000:  # BL forward
            dest = 0x811840ac + i + ((a & 1023) << 12) + ((b & 2047) << 1)
            if dest != 0x8154ba0c:
                continue
            require(a & 0x400 == 0 and b & 0x2800 == 0x2800 and cue is not None,
                    'registration', len(rows))
            rows[len(rows)] = cue
            cue = None
            continue
        if b & 0x8f00 != 0x0300:
            continue
        imm = ((a & 0x400) << 1) | ((b & 0x7000) >> 4) | (b & 255)
        if a & 0xfbf0 == 0xf240:  # MOVW r3
            cue = ((a & 15) << 12) | imm
        elif a & 0xfbf0 == 0xf2c0:  # MOVT r3
            require(cue is not None, 'unpaired MOVT', len(rows))
            cue |= (((a & 15) << 12) | imm) << 16
        elif a & 0xfbff == 0xf05f:  # MOVS.W r3
            if imm == 0x3ff:
                cue = -1
            else:
                require(imm >= 0x400, 'unexpected MOVS.W', hex(imm))
                cue = (128 | (imm & 127)) << (32 - (imm >> 7))
    require(len(rows) == 743 and rows[66] == 100113 and rows[230] == 160400
            and rows[742] == 140350, 'unexpected sound registry', len(rows))
    return rows


@functools.lru_cache(maxsize=4)
def cue_map(data_root=DATA):
    """Resolve explicit RE IDs and legacy registered IDs. Omit dynamic slots."""
    import audio_probe
    data_root = Path(data_root)
    _, tables = audio_probe.acb_tables((data_root/'cpk/Odin2_BOOT/Sound/all_re.acb').read_bytes())
    result = {c['cue_id']: c['name'] for c in audio_probe.cue_rows('all_re', tables) if c['notes']}
    require(min(result) >= 743, 'overlapping sound banks')
    for sid, cue in _registers(data_root).items():
        if cue in result:
            result[sid] = result[cue]
    return result


def cue_for(sound_id, data_root=DATA, web_root=WEB):
    return cue_map(data_root).get(sound_id)


def entrance(dump, clips):
    # New Game. Wait for the animated books, then run the two timed states.
    # Their sound IDs and delays are outside the OTM, in the stage logic.
    with (dump/'vpk/eboot.bin').open('rb') as f:
        f.seek(0x10e0+0x2f0210)
        raw = f.read(0x60)
    lengths = {max(t['length'] for t in clips[f'BOOK{i}_1']['tracks']) for i in range(1, 8)}
    require(lengths == {75}, 'book reveal duration', lengths)
    frame = lengths.pop()
    rows = []
    for offset in (0, 0x46):
        event = raw[offset:offset+14]
        require(event[1:8] == bytes.fromhex('205ff0ff310022') and event[9] == 0x23
                and raw[offset+23] == 0x28 and raw[offset+25] == 0xd9, 'attic entry states')
        rows.append((frame, event[0], event[8]))
        frame += raw[offset+22]+1
    require(rows == [(75, 233, 127), (156, 234, 127)] and frame == 177, rows, frame)
    return rows


def run(data_root=DATA, web_root=WEB, verify=False):
    from mbs_dump import parse_mbs
    dump, web = Path(data_root), Path(web_root)
    re = dump/'cpk/Odin2_RE'
    path = re/'Character/RESD_Alice.mbs'
    sec = parse_mbs(path.read_bytes(), path.name)['sect']
    otm = re/'OTM/Alice.otm'
    raw = otm.read_bytes()
    notes = parse_otm(otm)
    require(struct.unpack_from('<3H', raw, 0x56) == (len(sec['obj']), 33, 65), 'Alice OTM')
    require(len(notes) == 33 and sum(map(len, notes.values())) == 65, 'Alice note coverage')
    offset, = struct.unpack_from('<Q', raw, 0x70)
    require(all(struct.unpack_from('<I', raw, offset+16*i+8)[0] == 0 for i in range(65)),
            'Alice reserved note field')
    rigs = json.loads((web/'menu/Alice/rig.json').read_bytes())['clips']
    alias = {name:key for key,name in ATTIC_CUES.items()}
    cues = cue_map(dump)
    used = {}

    def sound(sid):
        used[str(sid)] = alias[cues[sid]]
        return used[str(sid)]

    clips = {}
    for idx, entries in notes.items():
        obj = sec['obj'][idx]
        name = obj['name']
        require(obj['i'] == idx and name not in clips, name, 'object index')
        rows = clips[name] = []
        for frame, sid, level, flags, track, x, y in entries:
            require(flags == x == y == 0 and track < obj['track_no'], name, 'Alice note')
            t = sec['track'][obj['track_id']+track]
            require(frame < t['time_sum'], name, frame, 'note after track')
            if name in rigs:
                baked = rigs[name]['tracks'][track]
                require((baked['length'],baked['loop']) == (t['time_sum'],t['time_once']),
                        name, 'OTM and baked animation track mismatch')
            rows.append([frame, sound(sid), level, track])
    require(clips.keys() - rigs.keys() == {'END_BOOK_B'}, 'Alice menu range')
    entry = [[frame, sound(sid), level] for frame,sid,level in entrance(dump, rigs)]
    require(set(used.values()) == set(ATTIC_CUES), 'Alice sound coverage')
    info = dict(schema=SCHEMA, entry=entry, clips=clips)
    audio = web/'audio/runtime.json'
    if audio.exists():
        actions = json.loads(audio.read_bytes())['actions']
        for key, name in ATTIC_CUES.items():
            require(actions['common'].get(key) == [name] and actions['cues'].get(name),
                    key, 'stale audio index, run audio_export.py --reindex')
    dest = web/'attic-audio.json'
    if verify:
        require(json.loads(dest.read_bytes()) == info, dest, 'stale timeline')
    else:
        dest.write_text(json.dumps(info, separators=(',', ':'))+'\n', encoding='utf8')
    return dict(clips=len(clips), events=sum(map(len, clips.values())), entry=len(entry), cues=len(used))


def verify(data_root=DATA, web_root=WEB):
    return run(data_root, web_root, True)


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--verify', action='store_true')
    cli.add_argument('--data-root', type=Path, default=DATA)
    cli.add_argument('--web-root', type=Path, default=WEB)
    args = cli.parse_args()
    print('verified' if args.verify else 'wrote', run(args.data_root, args.web_root, args.verify))
