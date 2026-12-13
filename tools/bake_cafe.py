#!/usr/bin/env python3
"""Extract both Pooka restaurants from the local Refined build. See docs/92."""
import argparse
import json
from pathlib import Path
import struct
import sys

ROOT = Path(__file__).resolve().parents[1]
DATA, WEB = ROOT/'data/dump', ROOT/'data/web'
sys.path.insert(0, str(ROOT/'tools'))

import bake_cooking as cooking
import bake_prices
from bake_loot import put, source, text
from bake_powers import immediate, speed
from bake_transmute import require, source_reader
from text_probe import parse_fms

SCHEMA = 'odin-sphere-port/village-dishes@1'


def dialogue(web, msg, read, imm):
    """Follow the two virtual dispatches, then resolve the NPC index table."""
    for vptr in (0x817a2504, 0x817a2c5c):
        for slot, target in ((0x57c, 0x812b18ac), (0x580, 0x812b3122), (0x594, 0x812b372e)):
            require(read(vptr + slot, '<I')[0] == target+1, 'cook dispatch', hex(vptr), hex(slot))
    audio = web/'audio'
    index = json.loads((audio/'audio_manifest.json').read_bytes())
    npc = json.loads((audio/'runtime.json').read_bytes())['npc']
    cues = {r['cue_id']:r for r in index['cues'] if r['container']=='npc_re.acb'}
    # These are (message slot instruction, audio slot instruction) pairs.
    # The takeaway handover (slot 7) reuses the plated dish line (slot 6).
    calls = [(0x812b318e, 0x812b319c), (0x812b3274, 0x812b3282),
             (0x812b2bd8, 0x812b2be6), (0x812b34d2, 0x812b34e0),
             (0x812b1c40, 0x812b1c4e), (0x812b20e0, 0x812b20ee),
             (0x812b35fc, 0x812b360a)]
    voice_base = 0x8164eb40
    require(imm(0x8118b336)==voice_base & 0xffff and imm(0x8118b344)==472,
            'NPC voice table')
    result = {}
    for site, sound in calls:
        slot = imm(site)
        delta, = read(0x812b18b8+slot, '<B')
        message = imm(0x812b18b8+2*delta)
        voice_index = imm(sound)
        require(0<=voice_index<472 and msg[message], 'dialogue', slot)
        key, = read(voice_base+4*voice_index, '<I')
        row = cues[key]
        voice = row['name']
        require((audio/npc[voice]).is_file() and row['cue_length_ms']>0, 'voice', voice)
        line = dict(text=msg[message], original=msg[message],
                    voice=voice, cue=key, ms=row['cue_length_ms'])
        require(result.setdefault(str(message), line) == line, 'conflicting voice', message)
    require({int(k):r['cue'] for k,r in result.items()} ==
            {977:752, 981:753, 983:754, 984:755, 985:759, 986:756}, 'guest dialogue')
    return result


def extract(dump, web):
    path = dump/'vpk/eboot.bin'
    read = source_reader(path)  # Checks the executable fingerprint and ELF segment bounds.
    raw = path.read_bytes()
    def imm(pc):
        return immediate(raw, pc)

    def load(name):
        return json.loads((web/name).read_bytes())

    def sheet(name):
        f = source('msgsheet/'+name+'.fms', dump/'cpk')
        return {e['index']:e['text'] for e in parse_fms(f.read_bytes())['entries']}

    msg, names = sheet('SystemMsg'), sheet('ItemList')
    data, prices = load('cooking/manifest.json'), load('shops/prices.json')
    catalog, loot = load('loot/catalog.json'), load('loot/manifest.json')['items']
    require(data['schema']==cooking.SCHEMA and prices['schema']==bake_prices.SCHEMA and
            catalog['schema']=='odin-sphere-port/loot-catalog@1', 'upstream schemas')
    config = cooking.registry(dump/'cpk')
    require(config==data['params'] and not config['NO_INGREDIENT'], 'cooking registry')

    def item(i):
        row = list(read(0x81811bbc+52*i, '<13i'))
        entry = catalog['items'][i]
        require(row==entry['fields'] and row[0]==entry['id']==i and
                entry['name']==names[i], 'ITEM', i)
        return row

    def food(i):
        row = item(i)
        require(row[1]==1, 'food type', i)
        terms = list(read(0x8181f5d4+52*row[2], '<13i'))
        require(terms==catalog['food'][row[2]], 'food table', i)
        return terms

    # Both the budget check and deduction load the price in descending offset
    # order. The three denominations are separate inventory counters.
    coins = list(read(0x816c756c, '<3I'))
    require(coins==[418,417,415] and
            set(coins)=={c['id'] for c in prices['coins'] if not c['gold']}, 'coins')
    for i in coins:
        require(item(i)[1]==7 and loot[str(i)]['kind']=='coin', 'coin', i)
    offsets = []
    for sites in ((0x8141ef68,0x8141ef6c,0x8141ef72), (0x81420a02,0x81420a06,0x81420a0c)):
        row = [read(pc+2,'<H')[0] & 0xfff for pc in sites]
        require(row==[38,37,36], 'price order', row)
        offsets = row
    require(read(0x81420a3c, '<H')[0]==0x4249, 'negative count for debit')
    # The two town variants skip the Maury usage counter and recipe award.
    require(read(0x812b1db8, '<I')[0]==0x8083f040, 'nonzero variant branch')
    rewards = [read(pc+2,'<H')[0] & 0xfff for pc in (0x812b1d98,0x812b1d9e,0x812b1ec2)]
    require(rewards==[0,8,16] and imm(0x812b1f24)==9999, 'town reward offsets')

    # 0x812a9f38 grants a cookie only for the four café takeaway chains,
    # and only if space remains after receiving the actual order.
    gift = imm(0x812b1b10)
    require(gift==20 and food(gift)[:5]==[50,50,5,5,100] and
            loot[str(gift)]['effect']==dict(xp=50,maxHp=5,hp=100), 'cookie')
    gifts = set()
    for a,b in ((0x812a9f38,0x812a9f38), (0x812a9f40,0x812a9f44),
                (0x812a9f4c,0x812a9f50), (0x812a9f58,0x812a9f5c)):
        lo, hi = (read(pc, '<H')[0] for pc in (a,b))
        require(lo >> 8 == hi >> 8 == 0x28, 'cookie condition')
        gifts.update(range(lo & 255, (hi & 255)+1))
    require(gifts=={21,25,26,27,28,31,32}, 'takeaway IDs')
    # Dish position adjustments are applied to native (down-positive) Y.
    y_adjust = {}
    for index,delta in enumerate(read(0x812b2228, '<32B'), 672):
        target = 0x812b2228+2*delta
        if target!=0x812b2276:
            y_adjust[index] = int(speed(raw,target))
    require(y_adjust=={672:2,673:3,691:2,692:3,703:3}, 'plate height')

    recipes, menus = {}, {}
    for group,order,info,count,gate_pc in (
        ('dishes',0x81822324,0x818224f0,imm(0x812a9b64),0x81420cee),
        ('cafe',0x818222b8,0x818223ac,imm(0x812a9b52),0x81420b90)):
        require(read(gate_pc, '<I')[0]==0xdb034540, 'chapter comparison')
        menus[group] = []
        for i,book in enumerate(read(order, f'<{count}I')):
            check, *flags = read(info+12*i, '<I5b')
            row = item(book)
            require(check==book and len(set(flags))==1 and row[1]==10 and
                    0<=row[2]<61, 'menu', group, book)
            addr = 0x8181ea64+48*row[2]
            ident, upgrade, dish, *tail = read(addr, '<9i8Bi')
            require(ident==book, 'dish lookup', book)
            gate = flags[0]
            if book==643:
                require(gate==9 and dish==gift and tail[-1]==-1, 'hidden cookie')
                continue
            old = data['recipes'][str(book)]
            require(1<=gate<=7 and old['menuFlags']==flags and old['group']==group and
                    old['item']==dish and old['original']==names[dish] and
                    old['unlock']==upgrade and old['menu'] in data['frames'] and
                    old['ingredients']==[v for v in tail[:6] if v], 'recipe', book)
            price = {str(c):read(addr+off, '<B')[0] for c,off in zip(coins,offsets)}
            cost = {k:n for k,n in price.items() if n}
            require(cost and not any(tail[9:14]) and
                    old['restaurant']['coinBytes']==tail[6:14], 'cost', book)
            effects = food(dish)
            exp,max_hp,heal = (effects[n//4] for n in rewards)
            require([old['restaurant']['exp'],old['restaurant']['maxHp'],old['heal']]==
                    [exp,max_hp,heal] and exp>0 and max_hp>0, 'reward', book)
            takeout = item(dish)[7]==0
            require(takeout==old['takeout'] and (takeout or len(old['chain'])==3),
                    'dining', book)
            if takeout:
                for part in old['chain']:
                    e = data['itemOverrides'][str(part)]['effect']
                    require(food(part)[:5]==[e['xp'],e['xp'],e['maxHp'],e['maxHp'],e['hp']]
                            and item(part)[6]==e['next'], 'takeaway', part)
            dy = config['DISH_ADD_POS_Y']+y_adjust.get(book,0)
            recipes[str(book)] = dict(id=book, gate=gate, cost=cost, exp=exp, maxHp=max_hp,
                heal=heal, bonus=[0,0,0], unlock=0, gift=gift if dish in gifts else 0,
                dy=dy, mercedesDy=dy+(int(speed(raw,0x812b226e)) if book in y_adjust else 0))
            menus[group].append(book)
    require(menus['dishes']+menus['cafe']==data['order'] and
            set(map(int,recipes))==set(range(644,704)) and
            {r['id'] for r in recipes.values() if r['gift']}=={644,645,646,647}, 'full coverage')
    for group,counts in [('dishes',[1,2,6,16,24,29,34]),('cafe',[2,3,5,11,16,21,26])]:
        require([sum(recipes[str(i)]['gate']<=n for i in menus[group])
                 for n in range(1,8)]==counts, group, 'progression')

    setting = bake_prices.params(dump)
    second = {}
    for key,name,pc in [('exp','EXP',0x812aa512), ('maxHp','ADDHP',0x812aa572),
                        ('heal','HEALHP',0x812aa5a2)]:
        second[key] = [setting(imm(pc+offset), 'SECOND_FOOD_'+name+'_'+suffix)
                       for offset,suffix in ((0,'RATIO'),(16,'ADD'))]
    messages = {str(i):text(msg[i]) for i in (406,407,743,961,962,982,987,991,994,995)}
    # Preserve the manual's glyphs on the optional second line. The menu
    # currently uses only the first line. Gift templates still take %s.
    messages['743'] = messages['743'].replace('@#(2)', '△').replace('@#(34)', '↓')
    return dict(schema=SCHEMA, coins=coins, menus=menus, recipes=recipes,
                dialogue=dialogue(web,msg,read,imm), messages=messages, second=second)


def run(data_root=DATA, web_root=WEB, verify=False):
    dump, web = Path(data_root), Path(web_root)
    result = extract(dump,web)
    put(web/'village/dishes.json',result,verify)
    return dict(recipes=len(result['recipes']), coins=len(result['coins']),
                dialogue=len(result['dialogue']),
                gifts=sum(bool(row['gift']) for row in result['recipes'].values()),
                **{group:len(ids) for group,ids in result['menus'].items()})


def verify(data_root=DATA, web_root=WEB):
    return run(data_root,web_root,True)


if __name__=='__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--verify',action='store_true')
    cli.add_argument('--data-root',default=DATA)
    cli.add_argument('--web-root',default=WEB)
    args = cli.parse_args()
    print('verified' if args.verify else 'wrote', run(args.data_root,args.web_root,args.verify))
