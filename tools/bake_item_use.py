#!/usr/bin/env python3
"""Extract item use modes and delays from the local RE executable."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bake_transmute import source_reader, require


def extract(data):
    read = source_reader(data/'vpk/eboot.bin')
    # ITEM +1c is a small jump table index. +20 is copied to bag +58.
    require(read(0x813349e8, '<H') == (0x69ed,) and
            read(0x813349f4, '<2H') == (0xe8df, 0xf005) and
            read(0x812abefe, '<2H') == (0x6a00, 0x65a0), 'ITEM dispatch')
    for index, branch in enumerate(read(0x813349f8, '<6B')):
        require(read(0x813349f8+branch*2+4, '<H') == (0x2201+index,), index)
    modes = ('EAT', 'DRINK', 'HOIST', 'THROW', 'DUMP', 'PLANT')
    items = {}
    for i in range(846):
        row = read(0x81811bbc + 52*i, '<13i')
        require(row[0] == i, 'item index', i)
        if row[1] in (1, 2, 6) and 0 <= row[7] < len(modes):
            items[str(i)] = dict(mode=modes[row[7]], delay=row[8])
    require(items['8'] == {'mode':'EAT', 'delay':75} and
            items['382'] == {'mode':'DRINK', 'delay':45} and
            items['392'] == {'mode':'HOIST', 'delay':45}, 'item classes')
    return items
