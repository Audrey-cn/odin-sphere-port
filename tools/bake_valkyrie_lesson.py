#!/usr/bin/env python3
"""Extract FIRST_STAGE_04's action checks, timing and summon parameters."""
import hashlib
import json
from pathlib import Path
import struct
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bake_powers import immediate
from enemy_registry import require


def valkyrie_lesson(exe):
    """Addresses in this function are relative to 0x81190000."""
    code = memoryview(exe)[0x10e0 + 0x190000:]
    for lo, hi, digest in (
        (0x5cf8, 0x5e24, '73e36f67e0cdcc5313416bce8ab396f6cf16dc6cacf2293c772f58631e2d4392'),
        (0x645e, 0x6476, '1a4b55b836e695874755f73de0957c8df5f392d2939e3146c194e3b5e059deaa'),
        (0xef64, 0xfad8, '76d0b99ead13017b6cfec2ff18a6e38012457488510a809ad7ad2cf6818e8c77'),
        (0xfe0a, 0xfe22, '2275ecfeaa94f9be5edf8aab04687438ec2b72d2e59ecfdd821956a6d506adcd')):
        require(hashlib.sha256(code[lo:hi]).hexdigest() == digest, hex(lo), 'FIRST_STAGE_04')

    def mov(pc):
        return immediate(exe, 0x81190000 + pc)

    def cmp(pc):
        require(code[pc+1] & 248 == 0x28, hex(pc), 'CMP imm8')
        return code[pc]

    def scalar(pc):
        a, b = struct.unpack_from('<HH', code, pc)
        require(a & 0xfbf0 == 0xf2c0, hex(pc), 'MOVT')
        high = ((a & 15) << 12) | ((a & 1024) << 1) | ((b & 0x7000) >> 4) | (b & 255)
        return struct.unpack('<f', struct.pack('<HH', 0, high))[0]

    distance, target, air = map(scalar, (0x5d6e, 0x5db2, 0x5da4))
    require((distance, target, air) == (-scalar(0x5d7c), -scalar(0x5dbe), scalar(0x5de4)),
            'asymmetric entry')

    # Thresholds use strictly greater-than except for combo and phozons.
    def drill(hint, state, wait, summon=None, after=None, *, repeat=False, clear=False):
        row = dict(hint=mov(hint), state=cmp(state), wait=cmp(wait) if wait else 0)
        if summon:
            row['spawn'] = dict(classId=mov(summon), variant=mov(summon+2),
                                after=cmp(after) if after else 0, repeat=repeat)
        if clear:
            row['clear'] = True
        return row

    drills = [
        drill(0xf090, 0xf06c, None,   0xf0b6, 0xf09e, clear=True),
        drill(0xf18a, 0xf134, 0xf1c8, 0xf17a, 0xf150, clear=True),
        drill(0xf1f8, 0xf208, 0xf234),
        drill(0xf262, 0xf272, 0xf294),
        drill(0xf320, 0xf306, 0xf356, 0xf2e0, 0xf2be, repeat=True),
        drill(0xf3da, 0xf398, 0xf414, 0xf3d2, clear=True),
        drill(0xf458, 0xf498, 0xf4dc, 0xf48c, 0xf466, clear=True),
        drill(0xf566, 0xf54c, 0xf59a, 0xf528, repeat=True),
        drill(0xf61e, 0xf604, 0xf652, 0xf5e0, repeat=True),
    ]
    drills[0]['spawn']['side'] = 1
    drills[1]['promptAfter'] = cmp(0xf184)
    drills[5]['exitAfter'] = cmp(0xf3ea)
    drills[6]['checkAfter'] = cmp(0xf466)
    drills[6]['spawn']['height'] = air
    require([r['hint'] for r in drills] == [324, *range(326, 334)], 'lesson order')

    notices = {}
    for msg, timers in ((0xf6c4, 0xf6ca), (0xf75a, 0xf75e), (0xf770, 0xf774),
                        (0xf7fc, 0xf7fe), (0xf808, 0xf80c), (0xf816, 0xf818),
                        (0xf822, 0xf826), (0xf8da, 0xf8dc), (0xf968, 0xf96a),
                        (0xfa76, 0xfa7a), (0xfa84, 0xfa86)):
        notices[str(mov(msg))] = [mov(timers), mov(timers+2)]
    return dict(distance=distance, target=target, air=air, drills=drills, notices=notices,
                combo=cmp(0xf076), guard=cmp(0xf212), clearAfter=cmp(0xf6a2),
                battleAfter=cmp(0xf6f0), seedAfter=cmp(0xf7c8), phozons=cmp(0xf87c),
                seed=cmp(0xfe1a), fruit=cmp(0x645e), plantHint=mov(0xf894),
                emitHint=mov(0xf916), eatHint=mov(0xf9a4), exitHint=mov(0xfac8))


if __name__ == '__main__':
    image = Path(__file__).resolve().parents[1] / 'data/dump/vpk/eboot.bin'
    print(json.dumps(valkyrie_lesson(image.read_bytes()), ensure_ascii=False))
