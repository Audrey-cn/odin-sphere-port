#!/usr/bin/env python3
"""Extract Refined item prices, wallet, bag, box and vendor policies. See docs/87."""
import argparse
from itertools import accumulate
import json
from pathlib import Path
import struct
import sys
import unicodedata

ROOT = Path(__file__).resolve().parents[1]
DATA, WEB = ROOT / "data/dump", ROOT / "data/web"
SCHEMA = "odin-sphere-port/prices@1"
sys.path.insert(0, str(ROOT / "tools"))
from bake_loot import put
from bake_powers import immediate, speed
from bake_transmute import require, source_reader
from build_routes import source
from probe_movement import number
from text_probe import parse_fms


def params(dump):
    """Match whole original sections, then address values by the patch index."""
    re = dump / "cpk/Odin2_RE/DbReg"
    names = (re/"DbRegDb.drg").read_bytes()
    original = (re/"DbReg.drg").read_bytes()
    patch = (dump/"cpk/Odin2_PATCH1_RE/DbReg/DbReg.drg").read_bytes()
    require(all(d[:4] == b"DRG\0" for d in (names, original, patch)), "DRG")
    groups, count, _, first, table = struct.unpack_from("<5I", names, 4)
    require(first+groups*144 == table and table+count*208 == len(names), "DRG layout")
    settings = {}
    for i in range(groups):
        off = first + 144*i
        group = names[off+80:off+112].split(b"\0")[0]
        if group not in (b"VENDOR", b"PLAN", b"ITEMEDIT"):
            continue
        n, begin = struct.unpack_from("<II", names, off)
        rows = [names[table+j*208:table+(j+1)*208] for j in range(begin,begin+n)]
        values = b"".join(r[4:8] for r in rows)
        pos = patch.find(values)
        # The unpatched numeric build has four extra PLAN entries right
        # before INTERITIPS_FORCE_RESET. Its two spans align independently.
        spans = (values[:28*4], values[28*4:]) if group == b"PLAN" else (values,)
        require(all(original.count(s) == 1 and original.index(s)%4 == 0 for s in spans)
                and patch.count(values) == 1
                and pos >= 4 and pos%4 == 0, "DRG section", group)
        for j, r in enumerate(rows):
            key = r[16:80].split(b"\0")[0].decode("ascii")
            offset = pos+4*j
            settings[(offset-4)//4] = key, number(patch[offset:offset+4])

    def lookup(index, name):
        key, value = settings[index]
        require(name == key, hex(index), name, key)
        return value
    return lookup


def extract(dump, web):
    path = dump/"vpk/eboot.bin"
    read = source_reader(path)  # Enforces the local executable fingerprint.
    image = path.read_bytes()
    drg = params(dump)
    catalog = json.loads((web/"loot/catalog.json").read_bytes())
    require(catalog["schema"] == "odin-sphere-port/loot-catalog@1", "catalog schema")

    def imm(pc):
        return immediate(image, pc)

    def word(pc):
        # Thumb MOVW, MOVT pair loading the same register.
        a, b, c, d = read(pc, "<4H")
        require(a & 0xfbf0 == 0xf240 and c & 0xfbf0 == 0xf2c0
                and (b ^ d) & 0xf00 == 0, "constant pair", hex(pc))
        hi = ((c & 15) << 12) | ((c & 0x400) << 1) | ((d & 0x7000) >> 4) | (d & 255)
        return imm(pc) | (hi << 16)

    def setting(pc, name):
        return drg(imm(pc), name)

    def sheet(name):
        return parse_fms(source("msgsheet/"+name+".fms", dump/"cpk").read_bytes())["entries"]

    # Registration, non-special fallback buy and ordinary resale.
    count, base, size = imm(0x812a9310), word(0x812a931c), imm(0x812a9324)
    require((count, base, size) == (846, 0x81811bbc, 52) and len(catalog["items"]) == count,
            "item table")
    require(read(0x8146ac30, "<H")[0] == 0x6a80 and
            all(read(pc, "<H")[0] == 0x6ac0 for pc in (0x8146cdc8,0x8146ce54,0x8146cf14)),
            "vendor price offsets")
    # Direct award for bags, keys and the various unlocks. Ordinary products
    # are spawned as separate ground items, even when the bag is already full.
    direct = set()
    for kind, delta in enumerate(read(0x812a9fd2, "<9B"), 5):
        if imm(0x812a9fd2+2*delta):
            direct.add(kind)
    require(direct == {5,8,9,10,11,12,13}, "direct delivery types")
    by_item = {}
    for i, item in enumerate(catalog["items"]):
        row = read(base+size*i, "<13i")
        require(row[0] == i == item["id"] and list(row) == item["fields"] and
                min(row[10],row[11],row[3]) >= 0, "catalog differs from ITEM", i)
        if i:
            by_item[str(i)] = dict(buy=row[10], sell=row[11], limit=row[3], direct=row[1] in direct)

    # 0x812a9e82 sums thresholds through the current zero-based grade.
    grades = list(read(word(0x813ca5f2), "<9i"))
    cumulative = list(accumulate(grades))
    buy_rate = number(struct.pack("<I", word(0x813caba2)))
    require(buy_rate == 0.1 == number(struct.pack("<I",word(0x813cabbc))) and
            speed(image,0x813cabc8) == 0.25 and grades[0] == 0 and
            all(g > 0 and g%10 == 0 for g in grades[1:]), "grade terms")
    # 0x81322f36 returns the global ability ID for each character.
    ability = sheet("Ability")
    charm = [imm(0x81322f3e+2*d) for d in read(0x81322f3e,"<5B")]
    require(charm == [124,140,156,172,188], "Charm IDs")
    for h, ident in enumerate(charm):
        offset = 648*h+92+(ident-110)%16
        require(ability[offset+108]["text"] == "CHARM" and
                "20%折扣" in unicodedata.normalize("NFKC", ability[offset+216]["text"]),
                "Charm text", ident)

    # Only Ragna and Titan are converted directly to G at pickup. The other
    # three use their own stack counts. Ignore nominal face values for those.
    require(read(0x812a9772,"<12s")[0].hex() == "b0f5cf7f02d0b0f5d07f01d1", "gold predicate")
    gold = {414:setting(0x81337c06,"SECOND_GOLD_RAGNA"),
            416:setting(0x81337c18,"SECOND_GOLD_TITAN")}
    coins = []
    for row in (item["fields"] for item in catalog["items"] if item["fields"][1] == 7):
        i = row[0]
        require(row[10] == row[11] > 0 and row[3] == 999, "coin", i)
        coins.append(dict(id=i, gold=row[11] if i in gold else 0, secondGold=gold.get(i,0),
                          limit=row[3]))
    max_gold = word(0x8146b7b8)
    require(max_gold == word(0x8146ca88) == word(0x8146cbce) == word(0x81337c36) == 999999
            and [c["id"] for c in coins] == list(range(414,419)), "wallet")
    require(not setting(0x8146b72c,"NO_GOLD") and not setting(0x8146ade6,"PRICE_GOLD_FORCE_SET")
            and not setting(0x8146d6d2,"OPEN_ALL_ITEMBOX"), "debug mode")

    # A shared fixed slot map, independent capacities for the bag and boxes.
    fixed = imm(0x812aa920)
    reserved = [imm(0x812aa960+2*d) for d in read(0x812aa960,f"<{fixed}H")]
    require(len(set(reserved)) == fixed == 34 and
            set(reserved) == {int(k) for k,v in by_item.items() if v["limit"]}, "stack slots")
    first = imm(0x812aabfa)
    bag = dict(base=imm(0x812abcda)-fixed,
               add={str(first+j):imm(pc) for j,pc in enumerate(
                   (0x813ca6ee,0x813ca6f2,0x813ca6f6,0x813ca6fa))})
    box = dict(base=imm(0x812aa92c)-fixed, limit=imm(0x812abc38),
               npc=read(0x813c9f2e,"<B")[0], sharedBook=imm(0x8146da64),
               count=1+read(0x8146daa0,"<B")[0])
    require(bag == {"base":32,"add":{"371":6,"372":7,"373":9,"374":10}}
            and box == {"base":128,"limit":99,"npc":34,"sharedBook":5,"count":5},
            "storage settings")
    # The sale and storage panels use ItemTable, not the category ring.
    # Its last two rows are the only fixed slots visible in these menus.
    grid = dict(columns=read(0x81432286,"<B")[0], rows=4,
                bagPages=imm(0x8143329c), boxPages=imm(0x8143378a),
                seeds=reserved[10:17], mandragoras=reserved[5:10])
    require(read(0x81432250,"<6H") == (6,6,6,6,44,81) and
            grid["columns"]*grid["rows"] == bag["base"] and
            grid["bagPages"]*bag["base"] == bag["base"]+sum(bag["add"].values()) and
            grid["boxPages"]*bag["base"] == box["base"] and
            grid["seeds"] == list(range(1,8)) and grid["mandragoras"] == [249,245,246,247,248],
            "storage grid")
    drop = dict(x=setting(0x8146c4d6,"DROP_BASE_X"), y=setting(0x8146c4e2,"DROP_BASE_Y"),
                step=setting(0x8146c4ee,"DROP_ADD_X"), choices=imm(0x8146c4fa))
    ground = read(0x8146baaa,"<B")[0]
    line = imm(0x8146bb58)
    sell = imm(0x8146c62e)
    require((ground,line,sell) == (32,9,20), "order limits")
    result = dict(schema=SCHEMA, byItem=by_item, grades=grades, cumulative=cumulative,
                  buyBonus=[n//10 for n in cumulative], sellDivisor=40, discountAbility=charm,
                  maxGold=max_gold, coins=coins, groundLimit=ground, lineLimit=line,
                  sellLimit=sell, bag=bag, box=box, grid=grid, drop=drop)
    audit(result, read)
    return result


def audit(data, read):
    """Check each stock entry against the independent price data, without publishing stock."""
    items = data["byItem"]
    overrides = grades = 0
    stock = set()
    for i in range(1338):
        ident, buy, second, grade, owned, flag = read(0x8182e478+20*i,"<IIIHHi")
        row = items[str(ident)]
        stock.add(ident)
        overrides += buy != 0
        grades += grade > 1
        require(0 < grade <= len(data["grades"]) and (flag == -1 or row["direct"])
                and owned in (0,1),
                "stock shape",i)
        for override in (buy,second):
            price = override or row["buy"] + data["buyBonus"][grade-1]
            require(0 < price <= data["maxGold"], "stock price",i)
    require((len(stock),overrides,grades) == (128,104,214), "stock coverage")
    require(items["1"]["buy"] == 5 and items["1"]["sell"] == 1 and
            items["8"]["sell"] == 2 and items["360"]["sell"] == 500 and
            data["buyBonus"] == [0,15,35,60,90,130,185,260,360] and
            [c["gold"] for c in data["coins"]] == [1,0,10,0,0] and
            [c["secondGold"] for c in data["coins"]] == [2,0,20,0,0],
            "unexpected economy")


def run(data_root=DATA, web_root=WEB, check=False):
    data = extract(Path(data_root),Path(web_root))
    put(Path(web_root)/"shops/prices.json", data, check)
    return dict(items=len(data["byItem"]), stacks=sum(r["limit"]>0 for r in data["byItem"].values()),
                grades=len(data["grades"]), coins=len(data["coins"]), stockRows=1338)


def verify(data_root=DATA, web_root=WEB):
    return run(data_root,web_root,True)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--data-root",type=Path,default=DATA)
    cli.add_argument("--web-root",type=Path,default=WEB)
    cli.add_argument("--verify",action="store_true")
    args = cli.parse_args()
    print("verified" if args.verify else "wrote", run(args.data_root,args.web_root,args.verify))
