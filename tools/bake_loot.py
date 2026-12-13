#!/usr/bin/env python3
"""Export local OEB treasure, pot and item resources. See docs/61."""
import argparse
from collections import Counter, defaultdict
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import struct
import sys
import tempfile
import unicodedata

sys.path.insert(0, str(Path(__file__).resolve().parent))
import eboot_extract
import enemy_arrange
import ftex_decode
import orb_payload as op
import text_probe
from bake_attic_audio import cue_map, parse_otm
from bake_heroes import bbox_of, motion, pose, require, same_parts, sample_parts, schedule, sha
from bake_hud import png, raster
from bake_levels import native as round_paths, round_bases
from bake_transmute import source_reader
from bake_story_flow import rooms as story_rooms
from build_routes import packs, source
from mbs_dump import parse_mbs

ROOT = Path(__file__).resolve().parents[1] / "data"
SCHEMA = "odin-sphere-port/loot@1"
CRATES = {19: ("crate00", "Woodenbox00", "A", ""),
          20: ("crate00", "Woodenbox00", "B", "_S"),
          21: ("crate01", "Woodenbox01", "A", "")}
KINDS = ("seed", "food", "ingredient", "material", "equipment", "bag", "potion",
         "coin", "key", "prism", "recipe", "formula", "text", "text2", "mandragora", "other")


def put(path, value, verify):
    binary = isinstance(value, bytes)
    body = value if binary else json.dumps(value, ensure_ascii=False, separators=(",", ":"),
                                           allow_nan=False).encode()
    if verify:
        require(path.read_bytes() == body, path, "source mismatch")
    else:
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
            tmp.write(body)
        os.replace(tmp.name, path)
    return sha256(body).hexdigest()


def unlocks(read, items):
    # 0x813c91de and 0x813c94c4 are inverse Thumb jump tables. Read their
    # targets rather than assuming that an ITEM row's subtype is a skill id.
    require(read(0x813c91de, "14s")[0].hex() == "a0f2a310962800f26b81dfe810f0"
            and read(0x813c94c4, "12s")[0].hex() == "01386c2800f2aa81dfe810f0",
            "unknown prism lookup")
    skills = {}
    for ident, half in enumerate(read(0x813c91ec, "<151H"), 419):
        op, next_op = read(0x813c91ec + 2*half, "<HH")
        if (op, next_op) == (0xf05f, 0x30ff):  # MOVS.W r0, #-1
            continue
        require(op >> 8 == 0x20 and items[ident][1] == 9, "prism MOVS", ident)
        skills[ident] = op & 255
    inverse = {}
    for skill, half in enumerate(read(0x813c94d0, "<109H"), 1):
        op, tail = read(0x813c94d0 + 2*half, "<HH")
        if op == 0x2000:  # No prism for the weapon node of each character.
            continue
        require(op in (0xf240, 0xf45f) and tail & 0x8f00 == 0, "skill MOV", skill)
        imm = ((op >> 10 & 1) << 11) | ((tail >> 12 & 7) << 8) | (tail & 255)
        # MOVW or MOVS.W (ThumbExpandImm, non-replicating form).
        item = imm if op == 0xf240 else ((imm & 127) | 128) << (32 - (imm >> 7))
        inverse[item] = skill
    require(skills == inverse and set(skills.values()) == set(range(110))-set(range(0,110,22)),
            "prism / skill lookup mismatch")

    # 0x813c9ae4 skips the first dessert record. Recipes follow two ordered
    # arrays, not the order in ItemList.fms or the filenames of the scripts.
    desserts = read(0x818222b8, "<27I")
    mains = read(0x81822324, "<34I")
    recipes = desserts[1:] + mains
    require(desserts[0] == 643 and set(recipes) == set(range(644,704)), "recipe tables")
    books = {ident:slot for slot,ident in enumerate(recipes,102)}
    for ident, row in enumerate(items):
        kind, subtype = row[1:3]
        if kind == 11 or kind == 13 or (kind == 12 and subtype < 23):
            books[ident] = {11:6, 12:32, 13:0}[kind] + subtype
    require(len(books) == 115 and set(books.values()) == set(range(55)) | set(range(102,162)),
            "archive coverage")
    return skills, books


def registry(root):
    image = (root / "vpk/eboot.bin").read_bytes()
    segments = eboot_extract.parse(image)[3]

    def read(address, fmt):
        size = struct.calcsize(fmt)
        for segment in segments:
            delta = address - segment["vaddr"]
            if 0 <= delta <= segment["filesz"] - size:
                return struct.unpack_from(fmt, image, segment["file"] + delta)
        raise ValueError(hex(address))

    require(read(0x81659804,"<9I") == tuple(range(4,13)), "bottle layer table")
    # Os2 item lookup 0x812a9ea0, drop table resolution 0x812a9aa6.
    items = [read(0x81811bbc + 52*i, "<13i") for i in range(846)]
    require(all(row[0] == i and -1 <= row[1] < len(KINDS) for i, row in enumerate(items)),
            "item index mismatch")
    tables = []
    for i in range(175):
        ptr, count = read(0x8182d210 + 8*i, "<II")
        require(count <= 256, "drop count", i, count)
        rows = []
        for j in range(count):
            group, token, grade, quantity, chance = read(ptr+20*j, "<iIiif")
            nested = bool(token >> 31)
            token &= 0x7fffffff
            require(0 <= group and token < (175 if nested else len(items))
                    and 0 <= chance <= 100, "drop row", i, j)
            row = dict(group=group, grade=grade, count=quantity, chance=chance)
            row["table" if nested else "id"] = token
            rows.append(row)
        tables.append(rows)
    require(sum(map(len, tables)) == 1523, "drop table layout")
    # item[2] is a local subtype, including ingredient rows after the food list.
    food = [read(0x8181f5d4 + 52*i, "<13i") for i in range(221)]
    gear = [read(0x81823d84 + 32*i, "<ififiifi") for i in range(121)]
    potions = [read(0x81822ba8 + 144*i, "<7i27f2i") for i in range(30)]
    for group in (gear, potions):
        require(all(row[0] == i for i,row in enumerate(group)), "subtype index")
    return (items, tables, dict(food=food, equipment=gear, potions=potions), unlocks(read, items),
            crate_rules(read, root/"cpk"))


def field_tables(root, tables):
    """Ordinary enemy item tables, separate from the ranked room payout."""
    read = source_reader(root/"vpk/eboot.bin")
    # 0x813d52bc and 0x812a9cca read exactly eight indices per identity.
    pairs = {}
    for i in range(92):
        cls, variant, *row = read(0x8182d788 + 36*i, "<hh8i")
        key = f"{cls}:{variant}"
        require(key not in pairs and all(-1 <= v < len(tables) for v in row), key, row)
        pairs[key] = row
    foes = {k:v for k,v in pairs.items() if int(k.split(":")[0]) >= 24 and max(v) >= 0}
    refs = {v for row in foes.values() for v in row}
    require(len(foes) == 50 and refs == set(range(4, 53)), "field drop tables")
    groups = {}
    for i in sorted(refs):
        slots = [[] for _ in range(max(r["group"] for r in tables[i])+1)]
        for row in tables[i]:
            if row["chance"]:
                require(row.get("id", 0) > 0 and row["count"] > 0 and 0 <= row["grade"] < 9,
                        "field drop", i, row)
                slots[row["group"]].append({k:v for k,v in row.items() if k!="group"})
        groups[str(i)] = slots
    # 0x813ed188 reads RIL+6. An earlier round reached from the world
    # map can use a different column than its first visit.
    ril = source("Other/RoundInfoList.ril", root/"cpk").read_bytes()
    columns = {}
    for hero, paths in enumerate(round_paths(root)[0]):
        for stage, path in enumerate(paths):
            if not path or not path.startswith("ROUND/") or path.count("/") != 2:
                continue
            _, code, name = path.split("/")
            chapter = int(name.split("_")[0])
            offset = 8*(81*hero+9*stage)
            indices = [struct.unpack_from("<H", ril, offset+8*i+6)[0] for i in range(9)]
            require(indices[chapter] == chapter and max(indices) < 8, "RIL", path)
            columns[f"{code}/{chapter}"] = indices
    require(len(columns) == 35, "field RIL coverage")
    # 0x812cb352 creates 7:1. 0x2710 and 0x272e map to 813 and 817.
    require(read(0x812cb352, "<3H") == (0x2107, 0x2201, 0x2300)
            and 0x812ae392+2*read(0x812ae394,"<H")[0] == 0x812ae478
            and [0x812ae488+2*read(0x812ae488+i,"<B")[0] for i in (0,30)] ==
            [0x812ae4a8,0x812ae4d8] and read(0x812ae874, "<H")[0]==0x283c,
            "small chest dispatch")
    note, = parse_otm(source("OTM/OnMemory.otm", root/"cpk"))[817]
    frame, sid, level, flags, *_ = note
    cue = cue_map(root)[sid]
    require((frame,sid,level,flags,cue)==(8,296,80,0,"ON_MEMORY_0634"), "small chest sound")
    return dict(byClass=foes, columns=columns, tables=groups,
                sound=dict(frame=frame, cue=cue, level=level))


def crate_rules(read, cpk):
    """BreakObj's two animation IDs and range of independent fragment objects."""
    drg = source("DbReg/DbReg.drg", cpk).read_bytes()
    rules = {}
    for v, (key, rig, prefix, suffix) in CRATES.items():
        # 0x8129ec06, 0x811ab38c. The register addresses tell us which
        # original model to use even when its objects have identical names.
        idle, opened = read(0x81656978 + v*12 + 4, "<II")
        table = 0x811ab390
        start = table + 2*read(table+2*v, "<H")[0]
        mov1, low, high, branch = read(start, "<4H")
        require(mov1 == 0xf05f and low >> 8 == 12 and high >> 8 == 0x23
                and branch >> 11 == 28, "fragment range", v)
        first, last = low & 255, high & 255
        require((idle, opened, first, last) == ((6,7,8,11) if v==20 else (0,1,2,5)),
                "crate objects", v)
        # Patch1 registry indices, 0x8129ee7c..0x8129eeaa and 0x8129efae.
        typ, = struct.unpack_from("<f", drg, 4+4*(0x1d6+v-19))
        speed, lower, upper, angle, limit = struct.unpack_from("<5f", drg, 4+4*(0x1e6+5*int(typ)))
        require((typ, speed, lower, upper, angle, limit) == (2,18,-3,5,15,8),
                "crate debris", v)
        ids = [idle, opened, *range(first,last+1)]
        names = ["IDLE"+suffix, "OPEN"+suffix, *["FRAG%s_%d" % (suffix,j) for j in range(4)]]
        debris = dict(count=min(int(limit),last-first+1), speed=speed,
                      speedMinAdd=lower, speedMaxAdd=upper, angle=angle)
        rules[v] = dict(actions=dict(zip(names,ids)), kind="crate", locked=False, dir="loot/"+key,
                        idle=names[0], open=names[1], fragments=names[2:], debris=debris)
    return rules


def chest_lock(flag):
    # 0x812ae60a..56 subtracts one small key and saves the count by round.
    require(flag in (72,79,88,97,119), "unknown locked chest", flag)
    result = dict(id=632, count=1, scope="round", missingId=739, promptId=750)
    # 0x813e9b2a..6c only repairs two particular saves. An unopened chest
    # and a zero key count are also required before either rule applies.
    if flag == 79:
        result["recoverAfter"] = dict(rewardOeb="EnemyArrange/GWE/5_Volkenon_ARRANGE38.oeb")
    elif flag == 119:
        result["recoverAfter"] = dict(saveFlag=266)
    return result


def parse_drops(r, items, tables):
    # Offsets in the packed OEB. The deserialized object uses +b4/b6/b8/ba.
    table, item, grade, flag, z = struct.unpack_from("<hhHHi", r, 0x59)
    require(-1 <= table < len(tables) and -1 <= item < len(items), "OEB drop", table, item)
    drops, rolls = [], []
    if item > 0:
        # 0x813f5a0a, 0x812a9ea0. The grade is a one-based field on disk.
        graded = items[item][1] in (3, 6) and not 401 <= item <= 403
        drops.append(dict(id=item, grade=grade-1 if graded else 0, count=1))
    if table >= 0:
        groups = defaultdict(list)
        for row in tables[table]:
            if row["chance"] == 0:
                continue
            # OEB explicit tables in this release do not require recursive rolls.
            require("id" in row and row["id"] > 0 and row["count"] > 0, table, row)
            groups[row["group"]].append({k:v for k,v in row.items() if k != "group"})
        for _, group in sorted(groups.items()):
            if len(group) == 1 and group[0]["chance"] == 100:
                drops.append({k:v for k,v in group[0].items() if k != "chance"})
            else:
                require(sum(o["chance"] for o in group) <= 100, table, group)
                rolls.append(group)
    return dict(saveFlag=None if flag == 65535 else flag, dropTable=table,
                itemId=item, rawGrade=grade, offsetZ=z, drops=drops, rolls=rolls)


def read_rooms(cpk, items, tables, rules):
    rels = sorted({p.relative_to(pack).as_posix() for pack in packs(cpk)
                   for p in (pack/"EnemyArrange").rglob("*.oeb")})
    rooms, sources, crates = defaultdict(list), defaultdict(list), defaultdict(list)
    used = set()
    counts = Counter()
    for rel in rels:
        data = source(rel, cpk).read_bytes()
        parsed = enemy_arrange.parse_oeb(data, rel)
        offset = enemy_arrange._paths(data)[1] + enemy_arrange.PRELUDE_SIZE
        for index, unit in enumerate(parsed["units"]):
            while data[offset+4] == 0x12:
                offset += enemy_arrange.WAVE_SIZE
            r = data[offset:offset+enemy_arrange.UNIT_SIZE]
            offset += enemy_arrange.UNIT_SIZE
            cls, v = unit["class_id"], unit["variant"]
            require(r[4] == 0x13 and struct.unpack_from("<II", r, 0x27) == (cls, v),
                    rel, index, "alignment")
            if unit["npc"]:
                continue
            entry = dict(unitIndex=index, classId=cls, variant=v, wave=unit["wave"],
                         **parse_drops(r, items, tables))
            if cls == 12 and v in rules:
                require(unit["fixed"] and unit["count"] == 1 and not unit["wave"], rel, index)
                # Leave the explicit drops in sources too, preserving that
                # index for older consumers. The crate is the only container.
                spec = {name:value for name,value in rules[v].items() if name != "actions"}
                crates[rel].append(dict(entry, **spec))
                counts["crate"] += 1
            if cls == 7 and v in (0, 2, 3):
                suffix = {0:"", 2:"_LUXE", 3:"_LOCKED"}[v]
                entry.update(kind="chest", locked=v==3, dir="loot/treasure",
                             idle="IDLE"+suffix, open="OPEN"+suffix)
                if v == 3:
                    entry["unlock"] = chest_lock(entry["saveFlag"])
            elif cls == 12 and v in (6, 7, 8):
                suffix = {6:"", 7:"_M", 8:"_L"}[v]
                entry.update(kind="pot", locked=False, dir="loot/pot",
                             idle="IDLE"+suffix, open="OPEN"+suffix)
            elif entry["dropTable"] >= 0 or entry["itemId"] > 0:
                entry["kind"] = "other"
            else:
                continue
            if entry["kind"] == "other":
                sources[rel].append(entry)
            else:
                require(unit["fixed"] and unit["count"] == 1, rel, index)
                rooms[rel].append(entry)
            counts[entry["kind"]] += 1
            for group in [entry["drops"], *entry["rolls"]]:
                used.update(row["id"] for row in group)
    require(len(rels) == 1033 and counts["chest"] == 218 and counts["pot"] == 152,
            "coverage", len(rels), counts)
    require(counts["crate"] == 68 and len(crates) == 19, "crate coverage", counts, len(crates))
    return dict(rooms), dict(sources), dict(crates), used, dict(files=len(rels), **counts)


def interlude(root, web, index, cue_sheet):
    """Resolve the native TutorialIndex, without changing route indices."""
    exe = (root/"vpk/eboot.bin").read_bytes()
    seg = eboot_extract.parse(exe)[3][0]
    code = memoryview(exe)[seg["file"]:seg["file"]+seg["filesz"]]
    # 0x81195084 indexes a TBB by TutorialIndex - 1, then MOVW/MOVT the
    # stage name into r0. round_bases has already verified the image hash.
    table = 0x19508c
    lo, a, hi, b = struct.unpack_from("<4H", code, table+2*code[table+index-1])
    require((lo, hi) == (0xf640, 0xf2c8) and not ((a|b) & 0x8f00), "tutorial label", index)
    def immediate(op, tail):
        return (op&15)<<12 | (op>>10 & 1)<<11 | (tail>>12)<<8 | (tail&255)
    addr = immediate(hi,b)<<16 | immediate(lo,a)
    offset = addr-seg["vaddr"]
    stage = bytes(code[offset:offset+32]).split(b"\0")[0].decode("ascii")
    # Full FMS blocks include alternate wording and dialogue. Keep these
    # available but separately expose the prompts seen on this task's path.
    first, last, unused = {
        "PSYPHER": (212, 225, (216,)),
        "MAGIC_MIX_01": (232, 244, (235,)),
        "MAGIC_MIX_02": (245, 253, ()),
        "MAGIC_MIX_03": (254, 263, ()),
        "MAURY_COOKING": (180, 196, (182, 192, 193, 194, 195, 196)),
    }[stage]
    node, = story_rooms(root/"cpk", web, "Tutorial", [stage])
    source_units = enemy_arrange.parse_oeb(source(node["oeb"], root/"cpk").read_bytes())["units"]
    require(len(source_units) == len(node["units"]), "interlude OEB", stage)
    for unit, original in zip(node["units"], source_units):
        unit["rawXY"] = [original["x"], original["y"]]
        require(unit["fixed"] and all(abs(v-o-unit[k]) <= 0.00051 for v,o,k in
                zip(unit["rawXY"], node["origin"], ("x","y"))), "unit origin", stage)
    node["tutorialIndex"] = index
    node["messages"] = [dict(id=i, text=cue_sheet[i]["text"]) for i in range(first,last+1)]
    node["messageOrder"] = [i for i in range(first,last+1) if i not in unused]
    return node


def reward_slots(root, items, web):
    """Six authored slots. The initial RE clear routine copies the first three."""
    cpk = root/"cpk"
    result = {}
    inserts, lessons = {}, {}
    cue_sheet = text_probe.parse_fms(source("msgsheet/SystemMsg.fms", cpk).read_bytes())["entries"]
    counts = Counter()
    for relative in round_bases(root)[0]:
        data = source(relative, cpk).read_bytes()
        paths, start = op.paths_of(data)
        nodes, error = op.nodes_of(data[start:])
        require(not error, relative, error)
        for node in nodes:
            if node["kind"] != 21:
                continue
            stage, error = op.parse_mapstage(node)
            require(not error, relative, error)
            body = node["body"]
            # slot_start() locates TrRank1..5. TrRank0 precedes them by 12 B.
            first = op.slot_start(body)-12
            require(first == 0x2c + 2*body[0x2b] + 53, "treasure start", relative)
            rel = paths[stage["path_indices"]["oeb"]].replace("\\", "/")
            tutorial = body[first-1]
            if tutorial and relative == "Round/Tutorial.orb":
                lessons[rel] = tutorial
            elif tutorial:
                require(relative.startswith("Round/GWE/") and rel not in inserts,
                        "tutorial source", relative, rel)
                inserts[rel] = interlude(root, web, tutorial, cue_sheet)
            slots = []
            for k in range(6):
                rank, item, count, raw = struct.unpack_from("<IIHH", body, first+12*k)
                require(rank == (1,7,8,9,10,11)[k] and 0 <= item < len(items)
                        and bool(count) == bool(item), "reward", relative, k)
                # 0x813b90c8..d4 uses the field without the OEB's minus one.
                graded = items[item][1] in (3,6) and not 401 <= item <= 403
                slots.append(dict(slot=k, rank=rank, id=item, count=count, rawGrade=raw,
                                  grade=raw if graded else 0))
                counts[k] += bool(item)
            if slots[0]["id"]:
                require(rel not in result and stage["flag_2a"], "unexpected reward stage", rel)
                result[rel] = slots
            else:
                require(not any(x["id"] for x in slots[1:3]), rel, "missing initial reward")
    require([counts[j] for j in range(6)] == [325,226,85,13,16,1], "reward coverage", counts)
    require([s["id"] for s in result["EnemyArrange/Tutorial_ARRANGE09.oeb"][:3]]
            == [1,730,0], "Gwen tutorial rewards")
    require(sorted(x["tutorialIndex"] for x in inserts.values()) == [2,4,5,6,7] and
            all(lessons[x["oeb"]] == x["tutorialIndex"] for x in inserts.values()),
            "tutorial index mismatch")
    return result, inserts


def text(value):
    # Plain-text fields preserve the source's glyphs, punctuation and widths.
    # Numeric @Z runs are filled by format_values after the grade is known.
    return re.sub(r"@[sc]\([\d.]+\)|@/[sc]", "", value)


def format_values(desc, values):
    for value in values:
        desc = desc.replace("@Z%g@/Z", format(value,"g"), 1)
    require("@" not in desc and "##(" not in desc and "%g" not in desc,
            "unhandled FMS markup", desc)
    return desc


def item_metadata(cpk, items, used, extra, links):
    skills, books = links
    sheet = text_probe.parse_fms(source("msgsheet/ItemList.fms", cpk).read_bytes())["entries"]
    messages = text_probe.parse_fms(source("msgsheet/SystemMsg.fms", cpk).read_bytes())["entries"]
    require(len(sheet) == 2620 and sheet[846]["text"] == "NONE", "ItemList alignment")
    differences = [(i, slot) for i, slot in books.items()
                   if messages[1553+slot]["text"] not in sheet[i]["text"]]
    require(differences == [(733, 35)], "archive title check", differences)
    catalog, active = [], {}
    for i, row in enumerate(items):
        name, description = sheet[i]["text"], sheet[i+846]["text"]
        catalog.append(dict(id=i, name=name, description=description, fields=row))
        if i not in used:
            continue
        require(0 < i < len(items) and row[9] > 0, i, row)
        kind, pose = KINDS[row[1]], row[9]
        desc = text(description)
        record = dict(id=i, name=format_values(text(name), []), kind=kind, subtype=row[2], pose=pose, idle="ITEM_"+str(pose),
                      dir="loot/treasure", icon="loot/icons/%d.png" % pose)
        if kind == "prism":
            record["skillId"] = skills[i]
        if kind in ("recipe", "formula", "text", "text2"):
            record["archiveId"] = books[i]
        if kind == "coin":
            require(row[10] == row[11] and row[10] > 0, i, row)
            record["value"] = row[10]
        if kind in ("food", "ingredient"):
            food = extra["food"][row[2]]
            # Fold the wide Latin characters and digits for this check only.
            match = re.search(r"(?:獲得(\d+)exp、)?最大HP上昇(\d+)並恢復(\d+)HP",
                              unicodedata.normalize("NFKC", desc))
            if match:
                xp, max_hp, hp = int(match[1] or 0), int(match[2]), int(match[3])
                require(food[:5] == (xp,xp,max_hp,max_hp,hp), i, "food/FMS disagreement")
                record["effect"] = dict(xp=xp, maxHp=max_hp, hp=hp)
            else:
                require(not any(food[:5]), "unparsed food", i)
        if kind == "equipment":
            gear = extra["equipment"][row[2]]
            record["defense"] = gear[1]
            desc = format_values(desc, [gear[3]])
            record["bonuses"] = [
                dict(code=gear[j], value=round(gear[j+1],5),
                     text=format_values(text(sheet[gear[j+2]]["text"]), [gear[j+1]]))
                for j in (2,5) if gear[j+2] != 2618]
        if kind == "potion":
            params = extra["potions"][row[2]]
            labels = [format_values(text(sheet[j]["text"]), []) for j in params[4:7] if j != 2558]
            grades = [[round(v,5) for v in params[j:j+len(labels)]] for j in range(7,34,3)]
            record.update(labels=labels, grades=grades,
                          descriptions=[format_values(desc, values) for values in grades])
            desc = record["descriptions"][0]
        record["description"] = format_values(desc, [])
        active[str(i)] = record
    require(active["8"].get("effect") == dict(xp=30, maxHp=2, hp=30), "mulberry text")
    require(active["414"]["value"] == 1 and active["414"]["pose"] == 725, "silver coin")
    return catalog, active


def texture_set(path):
    data = ftex_decode.decode_texture(path.read_bytes())
    require(all(t["img"] is not None or t.get("dummy") for t in data), path)
    return data


def icon(out, images, clip, pose, grade, verify):
    # The 18px OnMemory_Icon_RE atlas is a greyscale radar marker. Use the
    # normally blended coloured layers from the actual world pickup instead.
    seg = clip["segs"][0]
    rows = [(l["dst"], l["uv"], l["tex"], l.get("color","#ffffffff"),
             l.get("tint","#ffffffff")) for l in seg["layers"] if l["blend"] == 0]
    require(rows, "missing item layers", pose)
    res = 2 if pose in (254,713,716,719,722,725) else 1
    w,h,_,_,_,pixels = raster(images, rows, res=res)
    if pose in (254,725):
        require(w >= 66 and h >= 66 and max(pixels[3::4]) > 200, pose, w,h)
    if pose == 254:
        require(any(pixels[i+3] > 180 and max(pixels[i:i+3])-min(pixels[i:i+3])>45
                    for i in range(0,len(pixels),4)), "mulberry colour")
    name = "icons/%d%s.png" % (pose, "_"+str(grade) if grade else "")
    digest = put(out/name, png(w,h,pixels), verify)
    return "loot/"+name, digest


def bottle(body, d, obj, grade):
    # 0x813c90d0: hide the nine members in [4..12], then show grade+4.
    # Select by authored track label (b14), not order within the global table.
    tracks = d["track"].copy()
    start = obj["track_id"]
    labels = {}
    for j in range(obj["track_no"]):
        t = tracks[start+j]
        label = t["b14"]
        if 4 <= label <= 12:
            labels[label] = j
            if label != grade+4:
                tracks[start+j] = dict(t, time_start=0,time_no=0,time_sum=0,time_once=-1)
    require(sorted(labels) == list(range(4,13)), "grade labels", obj)
    if obj["main"] in labels.values():
        obj = dict(obj, main=labels[grade+4])
    return motion(body, dict(d, track=tracks), obj)


def publish(out, key, path, ftx, animation, images, verify, *, role="prop"):
    folder = out/key
    textures, anims, hits, files = [], {}, {}, {}
    shared = role == "potion"
    for i, image in enumerate(images):
        if image["img"] is None:
            textures.append(None)
            continue
        name = "tex%d.png" % i
        w, h = image["w"], image["h"]
        if shared:
            name = "../treasure/"+name
            files[name] = sha(folder.parent/"treasure"/("tex%d.png" % i))
        else:
            files[name] = put(folder/name, png(w,h,image["img"]), verify)
        textures.append(dict(file=name, w=w, h=h))
    for action, (a,b) in animation.items():
        require(len(a["segs"]) == len(b["segs"]) and
                sum(s["f"] for s in a["segs"]) == a["frames"], action, "duration")
        for seg, hit in zip(a["segs"], b["segs"]):
            require(seg["f"] == hit["f"] and all(textures[l["tex"]] for l in seg["layers"]),
                    action, "segment")
        anims[action], hits[action] = a,b
    peak = max(len(s["layers"]) for a in anims.values() for s in a["segs"])
    bundle = dict(src=path.name, fps=60, textures=textures, anims=anims, maxLayers=peak)
    hitbox = dict(schema="odin-sphere-port/hitbox@1", source=path.name, fps=60,
                  space="transformed RE px, x forward, y down", actions=hits)
    files[key+".json"] = put(folder/(key+".json"), bundle, verify)
    files["hitbox.json"] = put(folder/"hitbox.json", hitbox, verify)
    release = {}
    for action, b in hits.items():
        if not shared and action.startswith("IDLE"):
            require(any(k["role"] == "hurt" for k in b["segs"][0]["boxes"]), action)
        if action.startswith("OPEN"):
            # 0x812ae82c–860 advances at animation end or state frame 30.
            release[action] = min(30, b["frames"]) if key=="treasure" else 0
    return dict(id=key, dir="loot/"+key, role=role, mbs=path.name, ftx=ftx.name,
                actions={k:a["object"] for k,a in anims.items()},
                maxLayers=peak, idleRect=anims["IDLE"]["segs"][0]["keyRect"],
                files=files, mbsSha256=sha(path), ftxSha256=sha(ftx), releaseFrames=release)


def bake_banks(cpk, out, items, grades, verify):
    banks, icons = [], {}
    for key,stem,rig,actions in (
        ("pot","Character","Pot00",dict(IDLE="S_IDLE", OPEN="S_DIE",
            IDLE_M="M_IDLE", OPEN_M="M_DIE", IDLE_L="L_IDLE", OPEN_L="L_DIE")),
        ("treasure","OnMemory","OnMemory",dict(IDLE="TREASURE_A", OPEN="TREASURE_C",
            HIT="TREASURE_B", IDLE_LUXE="TREASURE_A_E", OPEN_LUXE="TREASURE_C_E",
            IDLE_LOCKED="TREASURE_A_F", OPEN_LOCKED="TREASURE_C_F",
            IDLE_SMALL="TREASURE_S_A", OPEN_SMALL="TREASURE_S_C1"))
    ):
        path = source(stem+"/RESD_"+rig+".mbs", cpk)
        ftx = source(stem+"/SD_"+rig+".ftx", cpk)
        body = path.read_bytes()
        d = parse_mbs(body, path.name)["sect"]
        actors = d["obj"]
        by_name = {o["name"]:o for o in actors if o["track_no"]}
        images = texture_set(ftx)
        animation = {tag:motion(body,d,by_name[name]) for tag,name in actions.items()}
        bottles = {}
        if key == "treasure":
            require(actors[813]["name"] == actions["IDLE_SMALL"]
                    and actors[817]["name"] == actions["OPEN_SMALL"]
                    and animation["OPEN_SMALL"][0]["frames"] == 26, "small chest")
            for item in items.values():
                pose = item["pose"]
                obj = actors[pose]
                item["iconSource"] = dict(file=path.name, object=obj["name"], frame=0,
                                          layerBlend=0)
                if obj["name"].startswith("ITEM_MAGICMIX_"):
                    bottles[pose] = item
                    continue
                tag = item["idle"]
                if tag not in animation:
                    animation[tag] = motion(body,d,obj)
                    name, digest = icon(out,images,animation[tag][0],pose,0,verify)
                    require(name == item["icon"],name)
                    icons[name] = digest
        banks.append(publish(out,key,path,ftx,animation,images,verify))
        for pose,item in sorted(bottles.items()):
            key2 = "mix_"+str(pose)
            item.update(dir="loot/"+key2, idle="IDLE", gradeIdle={}, gradeIcon={})
            clips = {}
            for grade in sorted({0, *grades[item["id"]]}):
                require(0 <= grade < 9, "OEB grade", pose, grade)
                action = "GRADE_"+str(grade) if grade else "IDLE"
                clips[action] = bottle(body,d,actors[pose],grade)
                name, digest = icon(out,images,clips[action][0],pose,grade,verify)
                item["gradeIdle"][str(grade)] = action
                item["gradeIcon"][str(grade)] = name
                icons[name] = digest
            banks.append(publish(out,key2,path,ftx,clips,images,verify,role="potion"))
    return banks, icons


def broken_crate(body, section, obj):
    """Preserve terminal transparent keys and sample the two independent fades."""
    action, hit = motion(body, section, obj, foe=True)
    require(not any(s["boxes"] for s in hit["segs"]), "broken crate has hurt boxes")
    tracks = section["track"][obj["track_id"]:obj["track_id"]+obj["track_no"]]
    # Only the broken crates use this path. Their last row is a transparent
    # one-frame endpoint. in_trans=1 on the preceding interval fades to it.
    samples = []
    for track in tracks:
        rows = schedule(section, track)
        keys = [pose(section,row,keep_transparent=True) for _,row in rows]
        frames = []
        for i,(start,row) in enumerate(rows):
            require(start == len(frames), "crate track gap")
            first = keys[i]
            if row["in_trans"] or row["in_key"]:
                last = keys[i+1]
                require(same_parts(first,last) and row["in_key"] <= 1 and row["in_trans"] <= 1,
                        "unrecognized crate tween")
                if row["in_trans"]:
                    require(all(p.get("tint") == "#ffffff00" for p in last),
                            "unexpected crate fade")
            for j in range(row["frames"]):
                t = j/row["frames"]
                layers = sample_parts(first,last,t,1) if row["in_key"] else first
                if row["in_trans"]:
                    layers = [dict(p,tint="#ffffff%02x" % round(255*(1-t))) for p in layers]
                frames.append(layers)
        require(all(p.get("tint") == "#ffffff00" for p in frames[-1]), "crate end")
        samples.append(frames)
    segs, boxes = [], []
    for original, hb in zip(action["segs"],hit["segs"]):
        for frame in range(hb["start"], hb["start"]+hb["f"]):
            layers = [p for stack in samples for p in stack[min(frame,len(stack)-1)]]
            if frame != hb["start"] and layers == segs[-1]["layers"]:
                segs[-1]["f"] += 1
                boxes[-1]["f"] += 1
                continue
            bounds = bbox_of([p for layer in layers for p in layer["dst"]])
            segs.append(dict(original,f=1,inKey=0,layers=layers,keyRect=bounds))
            boxes.append(dict(hb,f=1,i=len(boxes),start=frame))
    return dict(action,segs=segs), dict(hit,segs=boxes)


def crate_banks(cpk, out, rules, verify):
    for key in sorted({model[0] for model in CRATES.values()}):
        group = [v for v in CRATES if CRATES[v][0] == key]
        rig = CRATES[group[0]][1]
        path = source("Character/RESD_"+rig+".mbs", cpk)
        ftx = source("Character/SD_"+rig+".ftx", cpk)
        body = path.read_bytes()
        section = parse_mbs(body,path.name)["sect"]
        clips = {}
        for variant in group:
            names = ["IDLE","DIE","FRAG_00","FRAG_01","FRAG_02","FRAG_03"]
            for (tag,idx), expected in zip(rules[variant]["actions"].items(),names):
                obj = section["obj"][idx]
                require(obj["name"] == CRATES[variant][2]+"_"+expected, rig, idx)
                render = broken_crate if expected == "DIE" else motion
                clips[tag] = render(body, section, obj)
        yield publish(out,key,path,ftx,clips,texture_set(ftx),verify)


def egg_motion(raw, section, obj):
    """Keep cut-off s8 rows as tween endpoints, without playing their tails."""
    times = section["time"]
    timings = {}
    for tr in section["track"][obj["track_id"]:obj["track_id"]+obj["track_no"]]:
        last = tr["time_id"] + tr["time_no"] - 1
        if tr["time_no"] > 1 and times[last-1]["flags"] & 8:
            require(times[last]["flags"] & 0x800, "egg terminal", tr)
            tr["time_no"] -= 1
        for start, row in schedule(section, tr):
            timings[row["i"]] = start
    clip, action = motion(raw, section, obj, foe=True)
    poses = [pose(section,row,keep_transparent=True) for row in times]
    segments, boxes = [], []
    for seg, hit in zip(clip["segs"],action["segs"]):
        for frame in range(hit["start"],hit["start"]+hit["f"]):
            layers = []
            for index in seg["times"]:
                if index is None:
                    continue
                row = times[index]
                first = poses[index]
                mode = row["in_key"] or row["in_trans"]
                if not mode:
                    layers.extend(first)
                    continue
                last = poses[index+1]
                require(same_parts(first,last), "egg tween", index)
                t = (frame-timings[index])/row["frames"]
                require(0 <= t < 1, "egg time", index, frame)
                sampled = sample_parts(first,last,t,mode)
                t = t*t*(3-2*t) if row["in_trans"] == 2 else t if row["in_trans"] else 0
                for a,b,layer in zip(first,last,sampled):
                    ca,cb = [bytes.fromhex(s.get("tint","#ffffffff")[1:]) for s in (a,b)]
                    tint = bytes(round(x+(y-x)*t) for x,y in zip(ca,cb)).hex()
                    layers.append(dict(layer,tint="#"+tint))
            rect = bbox_of([p for layer in layers for p in layer["dst"]])
            segments.append(dict(seg,f=1,inKey=0,layers=layers,keyRect=rect))
            boxes.append(dict(hit,f=1,i=frame,start=frame))
    return dict(clip,segs=segments),dict(action,segs=boxes)


def egg_bank(root, out, verify):
    cpk = root/"cpk"
    path = source("Character/RESD_SalamanderEgg00.mbs",cpk)
    ftx = source("Character/SD_SalamanderEgg00.ftx",cpk)
    raw = path.read_bytes()
    section = parse_mbs(raw,path.name)["sect"]
    read = source_reader(root/"vpk/eboot.bin")
    idle, opened = read(0x81656978+29*12+4, "<II")
    objs = [section["obj"][i] for i in (idle,opened)]
    require([o["name"] for o in objs]==["IDLE","DIE"],"egg objects")
    clips = {name:egg_motion(raw,section,o) for name,o in zip(("IDLE","OPEN"),objs)}
    require([c[0]["frames"] for c in clips.values()]==[160,110]
            and not any(h["boxes"] for h in clips["OPEN"][1]["segs"]), "egg durations")
    bank = publish(out,"salamander-egg",path,ftx,clips,texture_set(ftx),verify)
    notes = parse_otm(source("OTM/SalamanderEgg00.otm",cpk))[opened]
    require([(t,sid,level,flag) for t,sid,level,flag,*_ in notes] ==
            [(0,103006,90,0),(1,313,0,0)],"egg sounds")
    cue = cue_map(root)[notes[0][1]]
    require(cue=="RE_OBJ_break_su","egg break")
    return bank, dict(kind="egg",dir=bank["dir"],idle="IDLE",open="OPEN",releaseFrame=0,
                      sound=dict(frame=0,cue=cue,level=notes[0][2]))


# Successor items include fruit stones, roast bones and the six takeaway
# dishes. Check the six additional transmutation results too (docs/74).
FOOD_EXTENSIONS={10,12,*range(14,33),34,36,38,229,230,231,233}
EXTRA_ITEMS=FOOD_EXTENSIONS | {351,352,353}


def shop_goods(web):
    stock = json.loads((web/"shops/stock.json").read_bytes())
    require(stock["schema"] == "odin-sphere-port/shops@1", "shop stock")
    goods = {(r["id"], r["grade"]-1) for stores in stock["rooms"].values()
             for store in stores for r in store["stock"]}
    require(len({k for k,_ in goods}) == 128 and all(0<=g<9 for _,g in goods), "goods")
    return [dict(id=k,grade=g) for k,g in sorted(goods)]


def run(data_root=ROOT/"dump", web_root=ROOT/"web", verify=True):
    root, out = Path(data_root), Path(web_root)/"loot"
    cpk = root/"cpk"
    items, tables, extra, links, rules = registry(root)
    field = field_tables(root, tables)
    field_goods = [d for groups in field["tables"].values() for group in groups for d in group]
    rooms, sources, crates, used, stats = read_rooms(cpk, items, tables, rules)
    rewards, inserts = reward_slots(root, items, out.parent)
    initial = [s for slots in rewards.values() for s in slots[:3] if s["id"]]
    new_prisms = [s["id"] for s in initial if items[s["id"]][1] == 9]
    require(len(new_prisms) == len(set(new_prisms)) == 47 and used.isdisjoint(new_prisms),
            "prism source overlap")
    used.update(s["id"] for s in initial)
    stats.update(rewardRooms=len(rewards), firstClearSlots=len(initial), interludes=len(inserts))
    used.update(EXTRA_ITEMS)
    goods = shop_goods(out.parent)
    stats["shopOnly"] = len({r["id"] for r in goods}-used)
    used.update(r["id"] for r in goods)
    used.update(d["id"] for d in field_goods)
    catalog, active = item_metadata(cpk, items, used, extra, links)
    for key, item in active.items():
        if "effect" in item:
            nxt=items[int(key)][6]
            if nxt:
                require(str(nxt) in active and nxt!=item["id"], "missing food successor",key,nxt)
                item["effect"]["next"]=nxt
    require(sum("skillId" in i for i in active.values()) == 105
            and sum("archiveId" in i for i in active.values()) == 89, "unlock coverage")
    psy = inserts["EnemyArrange/GWE/1_Valentine_ARRANGE15.oeb"]
    chest, = rooms[psy["oeb"]]
    require(psy["stage"]=="PSYPHER" and chest["saveFlag"] == 255 and
            chest["drops"] == [dict(id=421, count=1, grade=0)] and active["421"]["skillId"] == 6,
            "Gwen first prism")
    gw, mer = (rooms["EnemyArrange/Tutorial_ARRANGE%02d.oeb" % n] for n in (4,7))
    require([entry["variant"] for entry in gw] == [0,6,7,7,6] and
            gw[0]["saveFlag"] == 256 and gw[0]["drops"] == [dict(id=414, count=5, grade=0)] and
            all(not r["drops"] and not r["rolls"] for r in gw[1:]), "Gwen tutorial")
    require(len(mer)==1 and mer[0]["saveFlag"] == 257 and
            mer[0]["drops"] == [dict(id=8, count=1, grade=0)], "Mercedes tutorial")
    grades = defaultdict(set)
    for s in initial + goods + field_goods:
        grades[s["id"]].add(s["grade"])
    for mapping in (rooms, sources):
        for props in mapping.values():
            for prop in props:
                for group in [prop["drops"], *prop["rolls"]]:
                    for row in group:
                        grades[row["id"]].add(row["grade"])
    banks, icons = bake_banks(cpk, out, active, grades, verify)
    banks.extend(crate_banks(cpk, out, rules, verify))
    egg, field["egg"] = egg_bank(root,out,verify)
    banks.append(egg)
    release = {b["dir"]:b["releaseFrames"] for b in banks}
    field["box"] = dict(kind="chest", dir="loot/treasure", idle="IDLE_SMALL", open="OPEN_SMALL",
                        releaseFrame=release["loot/treasure"]["OPEN_SMALL"], fade=60)
    for props in (*rooms.values(), *crates.values()):
        for prop in props:
            prop["releaseFrame"] = release[prop["dir"]][prop["open"]]
    stats.update(items=len(active), poses=len({v["pose"] for v in active.values()}))
    catalog_sha = put(out/"catalog.json", dict(schema="odin-sphere-port/loot-catalog@1",
                                  items=catalog, tables=tables, **extra), verify)
    stats.update(icons=len(icons), banks=len(banks))
    payload = dict(schema=SCHEMA, items=active, rooms=rooms, sources=sources, rewardSlots=rewards,
                   characters=banks, interludes=inserts, crates=crates, fieldDrops=field,
                   icons=icons, catalogSha256=catalog_sha, stats=stats)
    put(out/"manifest.json", payload, verify)
    print("verified" if verify else "built", "loot", stats)
    return payload


def check_links(web_root=ROOT/"web"):
    """Fast runtime-side check, independent of the source reader and synthesizer."""
    web = Path(web_root)
    out = web/"loot"
    data = json.loads((out/"manifest.json").read_bytes())
    require(data["schema"] == SCHEMA and sha(out/"catalog.json") == data["catalogSha256"],
            "loot manifest or catalog")
    catalog = json.loads((out/"catalog.json").read_bytes())
    require(catalog["schema"] == "odin-sphere-port/loot-catalog@1", "catalog schema")
    actions = {}
    seen = {}
    for bank in data["characters"]:
        folder = web/bank["dir"]
        for relative, digest in bank["files"].items():
            path = (folder/relative).resolve()
            require(out.resolve() in path.parents, "asset outside loot", path)
            if path not in seen:
                seen[path] = sha(path)
            require(seen[path] == digest, "changed loot asset", path)
        rig = json.loads((folder/(bank["id"]+".json")).read_bytes())
        clips = {k:v["object"] for k,v in rig["anims"].items()}
        hits = json.loads((folder/"hitbox.json").read_bytes())["actions"]
        require(clips == bank["actions"] and hits.keys() == clips.keys(), bank["id"], "clips")
        actions[bank["dir"]] = clips
    for name, digest in data["icons"].items():
        require(sha(web/name) == digest, "changed icon", name)

    used_icons = set()
    drops = []
    field = data["fieldDrops"]
    egg = field["egg"]
    eggs = [s for entries in data["sources"].values() for s in entries
            if s["classId"]==12 and s["variant"]==29 and s["saveFlag"] is not None]
    require(actions[egg["dir"]]=={"IDLE":"IDLE","OPEN":"DIE"}
            and sorted(s["saveFlag"] for s in eggs)==list(range(344,351))
            and all(s["dropTable"]==105 and s["offsetZ"]==-25 for s in eggs),"egg links")
    box = field["box"]
    require([actions[box["dir"]][box[k]] for k in ("idle","open")] ==
            ["TREASURE_S_A", "TREASURE_S_C1"] and box["releaseFrame"]==26 and box["fade"]==60,
            "small chest actions")
    require({str(t) for row in field["byClass"].values() for t in row} ==
            field["tables"].keys() and len(field["columns"])==35, "field table links")
    for table, groups in field["tables"].items():
        rows = [dict(d,group=i) for i,g in enumerate(groups) for d in g]
        require(rows == [r for r in catalog["tables"][int(table)] if r["chance"]],
                "field drop rows", table)
        drops.extend(rows)
    for mapping in ("rooms", "sources", "crates"):
        for rel,props in data[mapping].items():
            for prop in props:
                if mapping != "sources":
                    for state in ("idle", "open"):
                        require(prop[state] in actions[prop["dir"]], "missing prop action", prop)
                    if prop["locked"]:
                        require(prop["unlock"] == chest_lock(prop["saveFlag"]), "lock",rel)
                if mapping == "crates":
                    require(len(prop["fragments"]) == prop["debris"]["count"] == 4
                            and all(tag in actions[prop["dir"]] for tag in prop["fragments"])
                            and prop["releaseFrame"] == 0, "crate break", rel)
                    refs = [o for o in data["sources"].get(rel,[]) if o["unitIndex"]==prop["unitIndex"]]
                    if prop["drops"] or prop["rolls"]:
                        require(len(refs) == 1 and all(refs[0][k] == prop[k] for k in
                                ("drops","rolls","saveFlag","offsetZ")), "crate source", rel)
                    else:
                        require(not refs, "unexpected crate source", rel)
                for group in [prop["drops"], *prop["rolls"]]:
                    drops.extend(group)
    for rel, slots in data["rewardSlots"].items():
        require([s["rank"] for s in slots] == [1,7,8,9,10,11] and
                [s["slot"] for s in slots] == list(range(6)) and slots[0]["id"] > 0,
                "reward head", rel)
        drops.extend(s for s in slots[:3] if s["id"] > 0)
    for drop in drops+shop_goods(web)+[dict(id=k, grade=0) for k in sorted(EXTRA_ITEMS)]:
        item = data["items"][str(drop["id"])]
        require(catalog["items"][item["id"]]["fields"][9] == item["pose"],
                "pose mismatch", drop)
        for grade in ("0", str(drop["grade"])):
            idle, icon = item["idle"], item["icon"]
            if "gradeIdle" in item:
                idle, icon = item["gradeIdle"][grade], item["gradeIcon"][grade]
            require(actions[item["dir"]][idle] == item["iconSource"]["object"]
                    and icon in data["icons"], "unresolved pickup", drop)
            used_icons.add(icon)
    require(used_icons == data["icons"].keys(), "unreferenced icons")
    archive = {b["id"] for b in json.loads((web/"archive/index.json").read_bytes())["books"]}
    growth = json.loads((web/"growth/manifest.json").read_bytes())["heroes"]
    skills = {n["id"] for hero in growth.values() for n in hero["nodes"]
              if n["kind"] == "psypher" and n["id"] % 22}
    books = {i["archiveId"] for i in data["items"].values() if "archiveId" in i}
    prisms = [data["items"][str(d["id"])]["skillId"] for d in drops
              if data["items"][str(d["id"])]["kind"] == "prism"]
    require(len(books) == 89 and books <= archive and
            len(prisms) == 105 and sorted(prisms) == sorted(skills), "unlock references")
    for item in data["items"].values():
        if item["kind"] == "equipment":
            require(item["defense"] == catalog["equipment"][item["subtype"]][1],
                    "defense", item["id"])

    routes = json.loads((web/"scenes/route_graph.json").read_bytes())["chars"]
    locks, keys = Counter(), Counter()
    for hero in routes.values():
        for room in hero["scenes"]:
            rel = room["oeb"]
            for box in data["rooms"].get(rel, []):
                if box["locked"]:
                    locks[rel.rsplit("_ARRANGE",1)[0]] += 1
                for drop in box["drops"]:
                    if drop["id"] == 632:
                        keys[rel.rsplit("_ARRANGE",1)[0]] += drop["count"]
            for drop in data["rewardSlots"].get(rel,[])[:3]:
                if drop["id"] == 632:
                    keys[rel.rsplit("_ARRANGE",1)[0]] += drop["count"]
    require(keys == locks and len(keys) == sum(keys.values()) == 5 and
            data["items"]["632"]["kind"] == "key", "small key counts", keys, locks)
    tutorial = json.loads((web/"story-flow.json").read_bytes())["tutorials"]
    inserts = data["interludes"]
    require(len(inserts) == 5 and inserts.keys() <= {r["oeb"] for r in routes["gwen"]["scenes"]},
            "tutorial triggers")
    for room in inserts.values():
        require(set(room["messageOrder"]) <= {m["id"] for m in room["messages"] if m["text"]} and
                all(p["target"] is None for p in room["portals"]), "tutorial prompts", room["oeb"])
    for mode, rooms in (("campaign", [r for c in routes.values() for r in c["scenes"]]),
                        ("tutorial", [r for t in tutorial.values() for r in t]),
                        ("interlude", list(inserts.values()))):
        counts = Counter()
        for room in rooms:
            for mapping in ("rooms", "sources", "crates"):
                for prop in data[mapping].get(room["oeb"], []):
                    unit = room["units"][prop["unitIndex"]]
                    require(all(unit[k] == prop[k] for k in ("classId", "variant", "wave")),
                            "unit mismatch", room["id"], prop)
                    counts[prop["kind"]] += 1
        expected = {"campaign":dict(chest=200, pot=137, other=49,crate=51),
                    "tutorial":dict(chest=2,pot=4), "interlude":dict(chest=1,other=4,crate=4)}[mode]
        require(dict(counts) == expected, mode, "coverage", counts)
        print(mode, "loot links", dict(counts))
    print("verified loot links", len(actions), "banks", len(used_icons), "icons")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--verify", action="store_true", help="recompute every output from the dump")
    mode.add_argument("--links", action="store_true", help="check hashes, grades and route references")
    args = parser.parse_args()
    if args.links:
        check_links()
    else:
        run(verify=args.verify)
