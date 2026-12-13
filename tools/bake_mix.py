#!/usr/bin/env python3
"""Bake RE's three MAGIC_MIX lessons and the class 18:1 rig. See docs/69."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import struct
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import bake_loot as loot
import bake_shops
from bake_finale import IMAGE
from bake_heroes import motion, require, sha
from build_routes import source
from eboot_extract import parse
from mbs_dump import parse_mbs

ROOT = Path(__file__).resolve().parents[1] / "data"
SCHEMA = "odin-sphere-port/mix@1"
BASES = {244, *range(375,401)}


def native(root):
    image = (root/"vpk/eboot.bin").read_bytes()
    require(sha256(image).hexdigest() == IMAGE, "unrecognized executable")
    segments = parse(image)[3]

    def read(address, fmt):
        for seg in segments:
            offset = address - seg["vaddr"]
            if 0 <= offset <= seg["filesz"] - struct.calcsize(fmt):
                return struct.unpack_from(fmt, image, seg["file"] + offset)
        raise ValueError(hex(address))

    # 0x812a9eec, 0x812a9efc. The last row is an empty sentinel.
    count, = read(0x812a9efc, "<B")
    rows = [read(0x81824ca4 + i*44, "<11i") for i in range(count)]
    require(count == 84 and not any(rows[-1]) and
            all(r[0] and r[1] and r[4] for r in rows[:-1]), "mix rows")
    thresholds = read(0x818367b0, "<9i")
    require(thresholds == (0, 150, 200, 250, 300, 400, 550, 750, 1000), "grade table")
    # 0x8143cb0e TBB -> MOVS r0, #category.
    table = 0x8143cb12
    groups = {}
    for token, offset in enumerate(read(table, "<8B"), 836):
        value, op = read(table + 2*offset, "<BB")
        require(op == 0x20, "mix category", token)
        groups[token] = value
    require(list(groups.values()) == [0, 1, 2, 6, 4, 6, 14, 15], "mix category table")
    # Each callback compares the output id to 0x17e (CMP.W r1/r2, #382).
    for i, addr in enumerate((0x811a058c, 0x811a0914, 0x811a0dbe)):
        require(read(addr, "<2H") == (0xf5b2 if i == 1 else 0xf5b1, 0x7fbf),
                "mix task callback", i)
    return read, thresholds, groups, rows[:-1]


def result_id(rows, groups, items, base, ingredient):
    """0x8143cb60. Apply one material at a time, in input order."""
    singles = [(i, r[0], r[1], r[4]) for i, r in enumerate(rows) if not (r[2] or r[3])]
    kind = items[ingredient][1]
    # Four *ordered searches*, each restarting at the start of the table.
    for test in (
        lambda b, a: (base == b or (base == 244 and b == 841)) and ingredient == a,
        lambda b, a: base == b and ingredient not in (217, 235) and groups.get(a) == kind,
        lambda b, a: items[base][1] == groups.get(b) and ingredient == a,
        lambda b, a: groups.get(a) == kind or (a == 844 and 16 <= ingredient <= 19),
    ):
        for index, b, a, result in singles:
            if test(b, a):
                return result, index
    return base, None


def f32(value):
    return struct.unpack("<f", struct.pack("<f", value))[0]


def gain(value, target, grade, percent):
    # Source VFP multiplies in this order, then applies the dilution penalty.
    bonus = f32(1 + f32(percent * f32(0.01)))
    scale = 1
    if grade + 1 <= target:
        diff = f32(target - f32((grade + 1) * f32(.8)))
        scale = f32(1 + f32(diff * f32(.115)))
    return f32(f32(value*bonus)*scale)


def inventory_coverage(root, inventory, items, pickups, rewards):
    """Reconstruct the material IDs and all existing grade pairs independently of loot JSON."""
    rooms, sources, _, used, _ = pickups
    initial = [r for rows in rewards.values() for r in rows[:3] if r["id"]]
    original = used | loot.EXTRA_ITEMS | {r["id"] for r in initial}
    # The first 112 shops are on the five player routes. Later stock belongs
    # to separate modes, which the normal loot exporter does not include.
    goods = [r for stock in bake_shops.native(root)[:112] for r in stock]
    stock_ids = {r["id"] for r in goods}
    available = original | stock_ids
    require(len(original) == 332 and len(stock_ids-original) == 36 and
            set(inventory["items"]) == {str(k) for k in available}, "inventory coverage")
    # #400 is obtainable by mixing #244 with #235 even without a world pickup.
    available.add(400)
    materials = {i for i in available if items[i][4] > 0}
    added = materials & (stock_ids-original)
    require(len(materials-added) == 132 and len(added) == 18 and
            all(items[i][1] == 4 for i in added), "material coverage", len(materials), added)

    world = {(i,0) for i in original & BASES}
    world.update((r["id"],r["grade"]) for r in initial if r["id"] in BASES)
    for mapping in (rooms,sources):
        for props in mapping.values():
            for prop in props:
                for group in [prop["drops"], *prop["rolls"]]:
                    world.update((r["id"],r["grade"]) for r in group if r["id"] in BASES)
    shops = {(r["id"],r["grade"]-1) for r in goods if r["id"] in BASES}
    expected = world | shops
    for field in ("gradeIdle", "gradeIcon"):
        actual = {(int(k),int(g)) for k,v in inventory["items"].items() for g in v.get(field,{})}
        require(actual == expected and len(world) == 78 and len(shops-world) == 13,
                field, "grade coverage", expected-actual, actual-expected)
    return available, materials, world, expected


def rules_for(tables, available):
    rows, groups, items, _ = tables
    ingredients = {}
    for ident in sorted(available):
        row = items[ident]
        if row[4] <= 0:
            continue
        # Graded bottle predicate 0x812a9ea0. 401..403 can only be added.
        graded = row[1] in (3, 6) and not 401 <= ident <= 403
        target, = struct.unpack("<f", struct.pack("<i", row[5]))
        ingredients[ident] = dict(kind=row[1], points=row[4], target=target, graded=graded,
            gain=[int(gain(row[4], target, g, 0)) for g in range(9)],
            gainWisdom=[int(gain(row[4], target, g, 30)) for g in range(9)])
    rules = {b:{a:result_id(rows, groups, items, b, a)[0] for a in ingredients}
             for b, item in ingredients.items() if item["graded"]}
    require(set(rules) == BASES, "bottle coverage", set(rules) ^ BASES)
    require({out for d in rules.values() for out in d.values()} == set(rules),
            "orphan mix output")
    require(set(r[4] for r in rows) == set(range(375,401)) and
            rules[244][217] == 399 and rules[244][235] == 400 and
            rules[385][246] == 375 and rules[382][245] == 392 and
            rules[376][401] == 376 and rules[377][401] == 376 and
            rules[382][8] == 382, "recipe priority")
    return dict(items=ingredients, rules=rules, groups=groups, recipes=[row[:5] for row in rows])


def combine(tables, base, materials, percent=0):
    """0x8143cdb8/ce76 plus 0x8143ca1e. Round each VFP operation to float32."""
    rows, groups, items, thresholds = tables
    result, grade, points = base["id"], base["grade"], base.get("points", 0)
    trace = []
    for material in materials:
        ident = material["id"]
        row = items[ident]
        target, = struct.unpack("<f", struct.pack("<i", row[5]))
        value = row[4]
        if material["grade"] >= 0:
            value += sum(thresholds[:material["grade"]+1]) + material.get("points", 0)
        for _ in range(material["count"]):
            result, recipe = result_id(rows, groups, items, result, ident)
            penalty = .5 if result != ident and row[1] in (3, 6) else 1
            added = int(f32(gain(value, target, grade, percent)*penalty))
            points += added
            while grade < 8 and points >= thresholds[grade+1]:
                grade += 1
                points -= thresholds[grade]
            if grade == 8:
                points = 0
            trace.append(dict(ingredient=ident, recipe=recipe, gain=added, id=result,
                              grade=grade, points=points))
    return dict(id=result, grade=grade, count=1, points=points), trace


def carrot(read, cpk, out, verify):
    path = source("OnMemory/RESD_OnMemory.mbs", cpk)
    ftx = source("OnMemory/SD_OnMemory.ftx", cpk)
    raw = path.read_bytes()
    section = parse_mbs(raw, path.name)["sect"]
    # The class 18 MBS selector is a Thumb TBB indexed by variant. For 1,
    # read the object ids loaded into the state machine's local registers.
    table = 0x812ad12a
    branch = table + 2*read(table+1, "B")[0]
    offsets = {"TURN":0, "WAIT3":6, "WAIT1":10, "WAIT2":12, "OUT2":16,
               "COME2":20, "WAIT":24, "OUT":26, "COME":30, "IDLE":32, "MOVE":34}
    ids = {tag:read(branch+offset, "B")[0] for tag, offset in offsets.items()}
    require(set(ids.values()) == set(range(16, 27)), "Carotty switch", ids)
    # Same named object group, no direct IMPACT dispatch in the selector.
    ids["IMPACT"] = 27
    clips = {}
    for tag, index in sorted(ids.items(), key=lambda pair:pair[1]):
        obj = section["obj"][index]
        require(obj["name"] == "CAROTTY_"+tag, tag, index)
        clips[tag] = motion(raw, section, obj, foe=True)
    bank = loot.publish(out, "carrotty", path, ftx, clips, loot.texture_set(ftx),
                        verify, role="mandragora")
    bank["dir"] = "mix/carrotty"
    actions = dict(buried="WAIT", emerge="COME", idle="IDLE", move="MOVE", turn="TURN",
                   impact="IMPACT", hide="OUT", deepBuried="WAIT2", deepEmerge="COME2",
                   deepHide="OUT2", rustle="WAIT1", deepRustle="WAIT3")
    require(set(actions.values()) == clips.keys(), "action map")
    frames = {tag:a["frames"] for tag, (a, _) in clips.items()}
    require(frames["COME"] == frames["COME2"] == 38 and frames["MOVE"] == 35,
            "Carotty timing")
    require(read(0x812ad7d0, "4s")[0].hex() == "b1ee000a" and
            read(0x812adae2, "4s")[0].hex() == "f2ee080a" and
            all(read(v, "4s")[0].hex() == "5ff41670" for v in (0x812ad422, 0x812ad622)),
            "Carotty move, turn and escape timer")
    idle, = read(0x812ad6b8, "B")
    minimum, = read(0x812ad7ca, "B")
    require(idle == minimum == 30, "Carotty movement interval")
    return bank, dict(id=bank["id"], dir=bank["dir"], classId=18, variant=1, itemId=245,
                      actions=actions, frames=frames, speed=4, turnSpeed=12, idleFrames=idle,
                      moveMinFrames=minimum, moveMaxFrames=minimum+255, escapeFrames=600)


def coverage(web, inventory, refs):
    banks = {bank["dir"]:bank for bank in inventory["characters"]}
    icons, checked = {}, set()
    for ident, grade in sorted(refs):
        item = inventory["items"][str(ident)]
        icon, idle = item["icon"], item["idle"]
        if "gradeIcon" in item:
            icon = item["gradeIcon"][str(grade)]
            idle = item["gradeIdle"][str(grade)]
        bank = banks[item["dir"]]
        require(idle in bank["actions"], "pickup clip", ident, grade)
        if bank["dir"] not in checked:
            for name, digest in bank["files"].items():
                require(sha(web/bank["dir"]/name) == digest, "referenced pickup file", name)
            checked.add(bank["dir"])
        digest = sha(web/icon)
        require(digest == inventory["icons"][icon], "inventory icon", ident, grade)
        icons[icon] = digest
    return icons


def bottle_bank(out, shared, key, clip, verify):
    # Every new bottle uses exactly the same OnMemory pages as Carotty.
    # One grade per folder keeps even the largest pickup JSON below 1.2 MiB.
    anim, hits = clip
    require(all(s["f"] == h["f"] for s, h in zip(anim["segs"], hits["segs"]))
            and len(anim["segs"]) == len(hits["segs"]) and
            sum(s["f"] for s in anim["segs"]) == anim["frames"] == hits["frames"],
            "bottle timeline", key)
    peak = max(len(s["layers"]) for s in anim["segs"])
    textures = [dict(t, file="../carrotty/"+t["file"]) for t in shared["textures"]]
    package = dict(src=shared["src"], fps=60, textures=textures,
                   anims=dict(IDLE=anim), maxLayers=peak)
    hitbox = dict(schema="odin-sphere-port/hitbox@1", source=shared["src"], fps=60,
                  space="transformed RE px, x forward, y down", actions=dict(IDLE=hits))
    files = {key+".json":loot.put(out/key/(key+".json"), package, verify),
             "hitbox.json":loot.put(out/key/"hitbox.json", hitbox, verify)}
    return dict(id=key, dir="mix/"+key, role="potion", actions=dict(IDLE=anim["object"]),
                sharedTextures="mix/carrotty", files=files)


def bottle_overrides(cpk, out, inventory, formula, active, icons, world, expected, verify):
    path = source("OnMemory/RESD_OnMemory.mbs", cpk)
    raw = path.read_bytes()
    section = parse_mbs(raw, path.name)["sect"]
    images = loot.texture_set(source("OnMemory/SD_OnMemory.ftx", cpk))
    shared = json.loads((out/"carrotty/carrotty.json").read_bytes())
    require(shared["src"] == path.name and len(shared["textures"]) == len(images),
            "common texture pages")
    overrides, banks, old_refs = {}, [], set()
    for ident in formula["rules"]:
        key = str(ident)
        old = inventory["items"].get(key)
        require(bool(old) == (ident != 400), "unexpected bottle in inventory", key)
        item = active[key]
        pose = item["pose"]
        obj = section["obj"][pose]
        require(obj["name"].startswith("ITEM_MAGICMIX_"), "bottle object", pose)
        item["iconSource"] = dict(file=path.name, object=obj["name"], frame=0, layerBlend=0)
        if old:
            require(all(old[k] == v for k, v in item.items() if k not in ("dir", "idle")),
                    "loot item metadata", ident)
            folder = out.parent / old["dir"]
            clips = json.loads((folder/(folder.name+".json")).read_bytes())["anims"]
            boxes = json.loads((folder/"hitbox.json").read_bytes())["actions"]
        item.update(gradeDir={}, gradeIdle={}, gradeIcon={})
        for grade in range(9):
            g = str(grade)
            clip = loot.bottle(raw, section, obj, grade)
            if old and g in old["gradeIcon"]:
                name, idle, directory = old["gradeIcon"][g], old["gradeIdle"][g], old["dir"]
                require(clips[idle] == clip[0] and boxes[idle] == clip[1],
                        "existing bottle differs", key, grade)
                icon, digest = loot.icon(out.parent/"loot", images, clip[0], pose, grade, True)
                require(name == icon and inventory["icons"][icon] == digest,
                        "existing bottle icon differs", key, grade)
                old_refs.add((ident, grade))
            # Keep the same 165 standalone grade paths across stock changes.
            # 13 of them also appear in shop pickups. Validate both encodings.
            if (ident, grade) not in world:
                bank = bottle_bank(out, shared, "bottle_%d_%d" % (pose, grade), clip, verify)
                banks.append(bank)
                idle, directory = "IDLE", bank["dir"]
                name, digest = loot.icon(out, images, clip[0], pose, grade, verify)
                name = "mix/" + name.split("/", 1)[1]
                icons[name] = digest
            item["gradeDir"][g] = directory
            item["gradeIdle"][g] = idle
            item["gradeIcon"][g] = name
            if grade == 0:
                item.update(icon=name, idle=idle, dir=directory)
        overrides[key] = item
    icons.update(coverage(out.parent, inventory, old_refs))
    require(len(banks) == 165 and old_refs == expected and len(overrides) == 27 and
            len({b["id"] for b in banks}) + len(world) == 9*len(BASES),
            "grade coverage", len(banks), len(old_refs))
    return overrides, banks


def run(data_root=ROOT/"dump", web_root=ROOT/"web", verify=True):
    root, web = Path(data_root), Path(web_root)
    out = web/"mix"
    inventory = json.loads((web/"loot/manifest.json").read_bytes())
    growth = json.loads((web/"growth/manifest.json").read_bytes())
    skills = {n["id"]:n["levels"][0]["params"][0] for hero in growth["heroes"].values()
              for n in hero["nodes"] if n["code"] == "WOND"}
    require(skills == {i:30 for i in range(125,190,16)}, "wisdom effect")
    read, thresholds, groups, rows = native(root)
    items, drop_tables, metadata, links, rules = loot.registry(root)
    tables = rows, groups, items, thresholds
    pickups = loot.read_rooms(root/"cpk", items, drop_tables, rules)
    crates = pickups[2]
    rewards, interludes = loot.reward_slots(root, items, web)
    available, material_ids, world, expected = inventory_coverage(root,inventory,items,pickups,rewards)
    variants = {r[2]:r[0] for r in items if r[1] == 14}
    require(variants == {0:249, 1:245, 2:246, 3:247, 4:248}, "mandragora item types")
    lessons, refs = {}, {(item, 0) for item in variants.values()}
    for anchor, node in interludes.items():
        stage, oeb = node["stage"], node["oeb"]
        if not stage.startswith("MAGIC_MIX_"):
            continue
        index = node["tutorialIndex"] - 4
        require(node == inventory["interludes"][anchor] and oeb not in rewards, stage)
        crate, = crates[oeb]
        require(not crate["rolls"] and [dict(crate, releaseFrame=0)] == inventory["crates"][oeb],
                "lesson crate", stage)
        base, extra = crate["drops"]
        lesson = dict(stage=stage, anchor=anchor, crateIndex=crate["unitIndex"],
                      dropTable=crate["dropTable"], base=base)
        if index == 0:
            unit, = [i for i, u in enumerate(node["units"]) if u["classId"] == 18]
            variant = node["units"][unit]["variant"]
            require(variant == 1 and extra["id"] == 711, "lesson 1")
            lesson.update(mandrakeIndex=unit, variant=variant, formulaId=extra["id"])
            materials = [dict(id=variants[variant], grade=0, count=1)]
        else:
            materials = [extra]
        result, trace = combine(tables, base, materials)
        wisdom, _ = combine(tables, base, materials, 30)
        require((base["id"], materials[0]["id"], materials[0]["count"]) ==
                [(244,245,1), (375,245,1), (382,8,2)][index], "lesson ingredients", stage)
        require(result == dict(id=382, count=1, grade=int(index==2), points=(30,30,2)[index])
                and wisdom == dict(result, points=(39,39,48)[index]), "lesson grade", stage)
        lesson.update(materials=materials, result=result, resultWisdom=wisdom, steps=trace)
        lessons[oeb] = lesson
        refs.update((r["id"], r["grade"]) for r in (base, extra, *materials, result))
    require(len(lessons) == 3 and len(refs) == 11, "lesson coverage", refs)
    require(combine(tables, dict(id=244, grade=0), [dict(id=245, grade=0, count=3)])[0]["id"]
            == 379, "sequential recipe priority")
    bank, actor = carrot(read, root/"cpk", out, verify)
    formula = rules_for(tables, available)
    require(set(formula["items"]) == material_ids and
            all(set(row) == material_ids for row in formula["rules"].values()),
            "incomplete ingredient matrix")
    # 0x814352be compares the number of selected materials against +0x1e8.
    limit, mov, store, offset = read(0x8143c8c8, "<BBHH")
    require((limit, mov, store, offset) == (12, 0x20, 0xf8c4, 0x1e8), "mix limit")
    refs.update((i, 0) for i, row in formula["items"].items() if not row["graded"])
    icons = coverage(web, inventory, refs)
    _, active = loot.item_metadata(root/"cpk", items, available, metadata, links)
    overrides, bottles = bottle_overrides(root/"cpk", out, inventory, formula, active, icons,
                                          world, expected, verify)
    payload = dict(schema=SCHEMA, thresholds=thresholds, maxMaterials=limit, wisdomIds=sorted(skills),
                   wisdomPercent=30, lessons=lessons, mandrakes={1:actor}, characters=[bank,*bottles],
                   mandrakeItems=variants, icons=icons, itemOverrides=overrides, **formula)
    loot.put(out/"manifest.json", payload, verify)
    print("verified" if verify else "built", "mix", len(lessons), "lessons,",
          len(icons), "icons,", len(bank["actions"]), "Carotty actions,",
          len(bottles), "new bottle grades,", len(formula["items"]), "materials")
    return json.loads((out/"manifest.json").read_bytes())


def verify(data_root=ROOT/"dump", web_root=ROOT/"web"):
    return run(data_root, web_root, verify=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify", action="store_true")
    parser.add_argument("--data-root", type=Path, default=ROOT/"dump")
    parser.add_argument("--web-root", type=Path, default=ROOT/"web")
    args = parser.parse_args()
    run(args.data_root, args.web_root, args.verify)
