#!/usr/bin/env python3
"""Compile local Bookshelf slots, archive scripts, page frames and their FMBS artwork."""
import argparse
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor
import json
from pathlib import Path
import re
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bake_bosses import publish, quad_layers, require, sha, tracks
from drama_export import program
from ftex_decode import decode_texture, write_png
from hitbox_bake import read_s3
from mbs_dump import parse_mbs
from scene_extract import apply_trans

ROOT = Path(__file__).resolve().parents[1] / 'data'
SHELF = 'Archive_00'
TOKEN = re.compile(r'@PAGE_BEGIN|@TEXT\s*\((.*?)^\s*\)|@(MONE_TEMPLATE|MONE_OVERLAP|MONE|FRAME)\s*\(([^)]+)\)', re.M | re.S)
MARKUP = re.compile(r'@/?[yscbi](?:\s*\([\d,\s.\-]*\))?')


def document(source, wanted):
    raw = re.sub(r'//[^\n]*', '', source.read_text(encoding='utf-8-sig'))
    pages = []
    template = None
    for tag in TOKEN.finditer(raw):
        text, command, payload = tag.groups()
        if tag[0] == '@PAGE_BEGIN':
            pages.append(dict(art=[], frames=[], frameIds=[], template=template))
        elif command == 'FRAME':
            pages[-1]['frameIds'].append(int(payload))
        elif text is not None:
            lines = [v.strip() for v in MARKUP.sub('', text).splitlines()]
            clean = '\n'.join(line for line in lines if line)
            require('@' not in clean, source, clean)
            pages[-1]['frames'].append(clean)
        else:
            pieces = [x.strip() for x in payload.split(',')]
            if command == 'MONE_OVERLAP':
                pieces = pieces[1:]
            bank = Path(pieces[0]).stem
            clip = pieces[2]
            wanted[bank].add(clip)
            if command == 'MONE_TEMPLATE':
                template = [bank, clip]
                if pages:
                    pages[-1]['template'] = template
            else:
                pages[-1]['art'].append([bank, clip, int(pieces[3]), int(pieces[4]), command])
    require(len(pages) == raw.count('@PAGE_BEGIN') and all(p['template'] for p in pages), source)
    require(sum(len(p['frames']) for p in pages) == raw.count('@TEXT'), source, 'missing text')
    require(all(len(p['frames']) == len(p['frameIds']) for p in pages), source, 'missing frame')
    return dict(name=source.stem, pages=pages)


def compile_books(data, web):
    archive = data / 'cpk/Odin2_RE/ArchiveViewer'
    names = (archive/'ArchiveListBookShelf.txt').read_text(encoding='utf-8-sig').splitlines()
    labels = json.loads((web/'text/re/msgsheet/SystemMsg.json').read_bytes())['entries']
    titles = {r['id']-1553: r['text'] for r in labels if 1553 <= r['id'] <= 1715}
    require(len(names) == 4*len(titles) == 652, 'unexpected bookshelf size')
    wanted = defaultdict(set)
    wanted[SHELF].add('BOOKSHELF')
    books = []
    stats = Counter()
    for i, title in sorted(titles.items()):
        docs = []
        for j, file in enumerate(names[4*i:4*i+4]):
            if file == 'Dummy.txt':
                continue
            require(j == len(docs) and Path(file).name == file, 'non-contiguous slot', i, j)
            doc = document(archive/file, wanted)
            docs.append(doc)
            stats['documents'] += 1
            stats['pages'] += len(doc['pages'])
            stats['frames'] += sum(len(p['frames']) for p in doc['pages'])
        if docs:
            clip = 'BOOK_%03d' % i
            wanted[SHELF].add(clip)
            books.append(dict(id=i, title=title, clip=clip, docs=docs))
    require(len(books) == 115 and stats == {'documents':120, 'pages':196, 'frames':283}, stats)
    return books, wanted, stats


def save(path, body, verify):
    if verify:
        require(body == json.loads(path.read_bytes()), path, 'source mismatch')
    else:
        publish(path, body)


def build_bank(args):
    data, output, verify, bank, names = args
    folder = output/bank
    if not verify:
        folder.mkdir(exist_ok=True, parents=True)
    gui = next(path / 'GUI' for path in (data/'cpk/Odin2_PATCH1_RE', data/'cpk/Odin2_RE')
               if (path/'GUI'/('RESD_'+bank+'.mbs')).is_file())
    mbs, ftx = gui/('RESD_'+bank+'.mbs'), gui/('SD_'+bank+'.ftx')
    binary = mbs.read_bytes()
    sec = parse_mbs(binary, mbs.name)['sect']
    poses, ids, clips, slots = [], {}, {}, []

    def stream(track):
        keys = []
        for frame, row in program(sec, track):
            key = row['key_id'], row['trans_id'], row['flags'] & 1
            if key not in ids:
                ids[key] = len(poses)
                quads = quad_layers(sec, row, None)
                # PAPER_10's secondary slip is at -282 before reflection.
                # Its matching shadow and FRAME 2 centre are both near +282.
                if key[2]:
                    for q in quads:
                        q['dst'] = [[-x, y] for x, y in q['dst']]
                poses.append(quads)
            keys.append([frame, ids[key], row['in_key'] or row['in_trans']])
        return dict(length=track['time_sum'], loop=track['time_once'], keys=keys)

    for o in sec['obj']:
        if o['name'] not in names:
            continue
        timelines = list(tracks(sec, o))
        streams = [stream(t) for t in timelines]
        if bank == SHELF and o['name'] == 'BOOKSHELF':
            require(len(streams) == 170, 'expected 163 slots and scenery')
            # First track contains the wall, last one the ornaments. The two
            # keys in each intermediate slot are separate states, not a loop.
            for i, t in enumerate(streams[1:164]):
                require(t['length'] == 2 and len(t['keys']) == 2, i, 'shelf switch')
                q = poses[t['keys'][1][1]][-1]
                x, y = [round(sum(p[k] for p in q['dst'])/4, 3) for k in (0,1)]
                slots.append([x, y])
                clips[f'SLOT_{i}'] = dict(tracks=[t])
            clips['ORNAMENTS'] = dict(tracks=streams[164:])
            streams = streams[:1]
        require(o['name'] not in clips and streams, bank, o['name'])
        clips[o['name']] = dict(id=o['i'], tracks=streams)
        if bank == 'ArchiveFrame00':
            # The script's FRAME indexes the text regions of the fully-open
            # template, ordered by track then by hit polygon within that track.
            polygons = []
            for t in timelines:
                row = list(program(sec, t))[-1][1]
                key = sec['key'][row['key_id']]
                start = key['hit_set']
                for h in sec['hit'][start:start+key['hit_no']]:
                    poly, _ = read_s3(binary, h['s3_id'])
                    polygons.append(apply_trans(poly, sec['trans'][row['trans_id']]))
            if polygons:
                clips[o['name']]['boxes'] = polygons
    require(names <= set(clips), bank, names-set(clips))
    used = {q['tex'] for p in poses for q in p}
    textures = {}
    for i, image in enumerate(decode_texture(ftx.read_bytes())):
        if i not in used:
            continue
        require(image['img'] and image['w'] > 4, bank, i)
        target = folder/f'{i}.png'
        with tempfile.TemporaryDirectory(dir=None if verify else folder) as tmp:
            path = Path(tmp)/target.name
            write_png(path, image['w'], image['h'], image['img'])
            if verify:
                require(sha(path) == sha(target), target, 'texture mismatch')
            else:
                path.replace(target)
        textures[str(i)] = dict(file=target.name, w=image['w'], h=image['h'])
    require(used == set(map(int, textures)), bank, used)
    body = dict(schema='odin-sphere-port/archive-art@1', bank=bank, mbs=sha(mbs), ftx=sha(ftx),
                clips=clips, poses=poses, textures=textures)
    save(folder/'rig.json', body, verify)
    return bank, slots, len(clips), len(textures)


def run(data_root=ROOT/'dump', web_root=ROOT/'web', verify=True, workers=3):
    data, web = Path(data_root), Path(web_root)
    output = web/'archive'
    books, wanted, stats = compile_books(data, web)
    jobs = [(data, output, verify, name, names) for name, names in wanted.items()]
    with ProcessPoolExecutor(max_workers=workers) as pool:
        for bank, slots, clips, textures in pool.map(build_bank, jobs):
            if bank == SHELF:
                for book in books:
                    book['at'] = slots[book['id']]
            print(bank, clips, textures, flush=True)
    save(output/'index.json', dict(schema='odin-sphere-port/archive@1', books=books), verify)
    print('verified' if verify else 'built', len(books), 'books', dict(stats))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--verify', action='store_true')
    run(verify=parser.parse_args().verify)
