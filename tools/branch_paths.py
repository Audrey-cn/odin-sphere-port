#!/usr/bin/env python3
"""Offline first-entry walks opening every portal lock, including paid branches."""
import argparse
from collections import Counter
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bake_locks import ROOT, SCHEMA, put, replay, require, search

KINDS = ('reward', 'chest', 'other', 'shop')


def routes(web, include_empty=False):
    graph = json.loads((web/'scenes/route_graph.json').read_bytes())['chars']
    first = json.loads((web/'village/route.json').read_bytes())['world']['first']
    locks = json.loads((web/'village/locks.json').read_bytes())
    require(locks['schema'] == SCHEMA, 'rebake village/locks.json')
    result, totals = [], Counter()
    for hero, route in graph.items():
        rooms = route['scenes']
        doors, sources, arrivals = ({int(i): v for i, v in locks[key][hero].items()}
                                    for key in ('doors', 'sources', 'appearOnly'))
        for n, chapter in enumerate(route['chapters'], 1):
            start = first[hero].get(str(n), chapter['start'])
            local = {i for i, r in enumerate(rooms) if r['chapter'] == chapter['chapter']}
            expected = {row['flag'] for i in local for row in doors.get(i, {}).values()}
            path = search(rooms, dict(chapter, start=start), doors, sources, arrivals,
                          KINDS, len(expected))
            require(path and path[0] == start and path[-1] == chapter['goal']
                    and path[-1] not in path[:-1] and set(path) <= local, hero, n, path)
            # Arrival-only portals can be destinations but cannot start a hop.
            # Exclude world-map/return actions and check the named receiving end.
            for a, b in zip(path, path[1:]):
                p, = [d for d in rooms[a]['portals'] if d['target'] == b]
                back, = [d for d in rooms[b]['portals'] if d['id'] == p['targetPortal']]
                require(not p['flags'] and p['id'] not in arrivals.get(a, ())
                        and back['target'] == a and back['targetPortal'] == p['id'], hero, n, a, b)
            # A later merchant may point to an already-spent stock bit.
            offers, seen = {}, set()
            for i in dict.fromkeys(path):
                for row in sources.get(i, ()):
                    if row['kind'] == 'shop':
                        if row['flag'] in seen:
                            continue
                        seen.add(row['flag'])
                    if row['kind'] == 'other':
                        require(row['special']['trigger'] == 'hit', hero, n, row)
                    offers.setdefault(i, []).append(row)
            steps, take = replay(rooms, path, doors, offers, arrivals, KINDS)
            flags = [doors[s['node']][s['portal']]['flag'] for s in steps]
            cost = sum(t['buy'] for t in take if t['kind'] == 'shop')
            require(len(flags) == len(expected) and set(flags) == expected
                    and not any(s['need'] for s in steps)
                    and cost == locks['routes'][hero][str(n)]['allCost'], hero, n, steps)
            totals.update(chapters=1, locked=int(bool(flags)), stations=len(path),
                          doors=len(flags), gold=cost)
            totals.update(t['kind'] for t in take)
            if flags or include_empty:
                result.append(dict(hero=hero, chapter=n, path=path, take=take, flags=flags))
    require(totals == dict(chapters=35, locked=20, stations=624, doors=46, gold=140,
                           reward=35, chest=8, shop=3, other=4), totals)
    return result


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--web-root', type=Path, default=ROOT/'web')
    cli.add_argument('--all', action='store_true', help='include the 15 chapters without locks')
    cli.add_argument('--verify', action='store_true', help='compare, without writing')
    cli.add_argument('output', type=Path, help='local test manifest, outside version control')
    args = cli.parse_args()
    paths = routes(args.web_root, args.all)
    put(args.output, paths, args.verify)
    print('verified' if args.verify else 'wrote', args.output, 'chapters', len(paths),
          'stations', sum(len(p['path']) for p in paths),
          'locks', sum(len(p['flags']) for p in paths))
