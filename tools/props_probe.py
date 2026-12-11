#!/usr/bin/env python3
"""
props_probe.py — Odin2_ORSD 可互动物件普查 / 烘焙

实测背景
  * ORSD 里没有以 Chest/Box/Barrel/Tree/... 命名的 .mbs；物件信息在
    s9 对象名里：ITEM_1、COIN_1、PLANT、CHEST_OPEN_LOOP、OPEN_HATCH、
    BREAK、DIE、WAKE 等。
  * 因此普查分两路：
      文件名疑似物件（sikake/_obj/Waste/Wood/Beehive/Cauldron/...）
      对象名含物件名词或动作词（ITEM/COIN/PLANT/TREE/CHEST/HATCH/OPEN/BREAK/...）
  * 动作名就是 s9 对象名（MBS 不单独存轨道名）。

用法
  # 只扫文件名疑似物件的 mbs
  python3 -I tools/props_probe.py scan --dir data/dump/cpk/Odin2_ORSD

  # 全量扫：对象名里出现物件名词/动作词的文件
  python3 -I tools/props_probe.py scan --all

  # 扫指定文件（文件名/对象名/动作词三张表）
  python3 -I tools/props_probe.py scan data/dump/.../area08_sikake.mbs \
      data/dump/.../Beehive.mbs

  # 烘焙一个物件的动作（复用 web_bake.bake，输出 <root>/<id>/<id>.json + texN.png）
  python3 -I tools/props_probe.py bake data/dump/cpk/Odin2_ORSD/area08_sikake.mbs \
      --id area08_sikake --anims IDLE=IDLE_1 BREAK=BREAK HIT=HIT \
      -o data/web/props

  # 单独重建 manifest（从已有 props 目录扫描 id/动作/帧数/纹理）
  python3 -I tools/props_probe.py manifest -o data/web/props
"""

import argparse
import glob
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ftex_decode
import mbs_dump
import web_bake

FILENAME_RE = re.compile(
    r"chest|box|barrel|pot|vine|plant|tree|door|gate|coin|item|orb|seed|hatch|"
    r"beehive|cauldron|cafe|kitchin|kitchen|restaurant|installation|waste|wood|"
    r"sikake|_obj|staff|feather|ring|butterfly|treasure", re.I)
OBJ_RE = re.compile(
    r"CHEST|TREASURE|BOX|BARREL|POT|VINE|PLANT|TREE|DOOR|GATE|COIN|ORB|ITEM|"
    r"SEED|FLOWER|FRUIT|HATCH|LAMP|TORCH|CRYSTAL|SWITCH|LEVER")
ACTION_RE = re.compile(
    r"OPEN|CLOSE|BREAK|BROKEN|DIE|WAKE|APPEAR|DISAPPEAR|VANISH|PICK|HATCH|"
    r"EXPLODE|KNOCK")
OPEN_BREAK_RE = re.compile(r"OPEN|CLOSE|BREAK|BROKEN|DIE|HATCH|PICK|EXPLODE")


def parse(path):
    return mbs_dump.parse_mbs(open(path, "rb").read(), path)["sect"]


def ftx_meta(path):
    ftx = os.path.splitext(path)[0] + ".ftx"
    if not os.path.exists(ftx):
        return {"path": None, "textures": []}
    data = open(ftx, "rb").read()
    try:
        ents, chunks = ftex_decode.parse_ftex(data, ftx)
    except Exception as e:
        return {"path": ftx, "error": str(e), "textures": []}
    tex = []
    for e, c in zip(ents, chunks):
        g = data[c["gxt_off"]:c["gxt_off"] + c["sz1"]]
        try:
            info = ftex_decode.parse_gxt(g)
            tex.append({"name": e["name"], "w": info["w"], "h": info["h"],
                        "fmt": hex(info["fmt"])})
        except Exception as ex:
            tex.append({"name": e["name"], "error": str(ex)})
    return {"path": ftx, "textures": tex}


def action_objs(sect, pat):
    out = []
    for o in sect["obj"]:
        if not pat.search(o["name"]):
            continue
        tr = sect["track"][o["track_id"]] if o["track_id"] < len(sect["track"]) else None
        out.append({
            "name": o["name"], "track": o["track_id"],
            "time_no": tr["time_no"] if tr else 0,
            "frames": tr["time_sum"] if tr else 0,
            "rect": [round(v, 1) for v in o["rect"]],
        })
    return out


def scan_file(path, verbose=False):
    try:
        sect = parse(path)
    except Exception as e:
        print("  !! 解析失败: %s" % e)
        return None
    meta = ftx_meta(path)
    acts = action_objs(sect, ACTION_RE)
    objs = action_objs(sect, OBJ_RE)
    fname_hit = bool(FILENAME_RE.search(os.path.basename(path)))
    row = {
        "file": os.path.basename(path),
        "obj_count": len(sect["obj"]),
        "quad_count": len(sect["quad"]),
        "ftx": bool(meta["path"]),
        "textures": meta["textures"],
        "actions": acts,
        "prop_names": objs,
        "filename_prop": fname_hit,
    }
    flags = []
    if fname_hit:
        flags.append("FILE")
    if objs:
        flags.append("OBJ")
    ob = [a for a in acts if OPEN_BREAK_RE.search(a["name"])]
    if ob:
        flags.append("OPEN/BREAK")
    print("  %-26s obj%-3d quad%-5d ftx%s tex%-2d %-18s actions=%s"
          % (row["file"], row["obj_count"], row["quad_count"],
             "Y" if row["ftx"] else "N", len(row["textures"]),
             ",".join(flags) or "-",
             ", ".join(a["name"] for a in acts[:10]) or "-"))
    if verbose:
        if objs:
            print("      prop-named: %s" % ", ".join(o["name"] for o in objs[:20]))
        if ob:
            print("      open/break: %s" % ", ".join(
                "%s(T%s/%d,%df)" % (a["name"], a["track"], a["time_no"], a["frames"])
                for a in ob))
    return row


def iter_files(paths, scan_all, directory):
    if paths:
        return sorted(paths)
    pat = "*.mbs" if scan_all else "*.mbs"
    files = sorted(glob.glob(os.path.join(directory, pat)))
    if scan_all:
        return files
    return [f for f in files if FILENAME_RE.search(os.path.basename(f))]


def do_scan(args):
    files = iter_files(args.mbs, args.all, args.dir)
    print("scan %d mbs (%s)" % (len(files), "all" if args.all else "filename filter"))
    rows = []
    for f in files:
        r = scan_file(f, verbose=args.verbose)
        if r and (args.all or r["filename_prop"] or r["actions"] or r["prop_names"]):
            rows.append(r)
    # 汇总：真正有 open/break 动作的
    cand = []
    for r in rows:
        ob = [a for a in r["actions"] if OPEN_BREAK_RE.search(a["name"])]
        if ob:
            cand.append(r)
    print("\n== 有 OPEN/CLOSE/BREAK/DIE/HATCH/PICK 动作的 mbs: %d" % len(cand))
    for r in cand:
        print("  %-26s ftx=%s actions=%s" % (
            r["file"], "Y" if r["ftx"] else "N",
            ", ".join(a["name"] for a in r["actions"] if OPEN_BREAK_RE.search(a["name"]))[:140]))
    if args.json:
        json.dump({"rows": rows}, sys.stdout, ensure_ascii=False, indent=1)
        print()
    return rows


def do_bake(args):
    anim_map = [a.split("=", 1) for a in args.anims]
    out_root = os.path.abspath(args.out)
    scene_dir = os.path.join(out_root, args.id)
    os.makedirs(scene_dir, exist_ok=True)
    web_bake.bake(os.path.abspath(args.mbs), anim_map, scene_dir, args.id)
    # 更新/写入 manifest
    update_manifest(out_root, args.id, os.path.abspath(args.mbs), anim_map)


def update_manifest(root, ident, mbs_path, anim_map):
    path = os.path.join(root, "manifest.json")
    if os.path.exists(path):
        try:
            man = json.load(open(path))
        except Exception:
            man = {"schema": "odin-sphere-port/props@1", "props": []}
    else:
        man = {"schema": "odin-sphere-port/props@1", "props": []}
    entries = [p for p in man.get("props", []) if p.get("id") != ident]
    # 读刚烘焙的 json
    data = json.load(open(os.path.join(root, ident, ident + ".json")))
    entry = {
        "id": ident,
        "source": os.path.relpath(mbs_path, os.getcwd()),
        "anims": [{"name": k, "objects": o} for k, o in anim_map],
        "frames": {k: v["frames"] for k, v in data["anims"].items()},
        "textures": data["textures"],
    }
    entries.append(entry)
    entries.sort(key=lambda e: e["id"])
    man["props"] = entries
    with open(path, "w") as fp:
        json.dump(man, fp, ensure_ascii=False, indent=1)
    print("manifest -> %s (%d props)" % (path, len(entries)))


def do_manifest(args):
    root = os.path.abspath(args.out)
    path = os.path.join(root, "manifest.json")
    props = []
    for d in sorted(os.listdir(root)):
        p = os.path.join(root, d, d + ".json")
        if not os.path.isdir(os.path.join(root, d)) or not os.path.exists(p):
            continue
        data = json.load(open(p))
        props.append({
            "id": d,
            "source": data.get("src"),
            "anims": list(data.get("anims", {}).keys()),
            "frames": {k: v["frames"] for k, v in data.get("anims", {}).items()},
            "textures": data.get("textures", []),
        })
    man = {"schema": "odin-sphere-port/props@1", "props": props}
    with open(path, "w") as fp:
        json.dump(man, fp, ensure_ascii=False, indent=1)
    print("manifest -> %s (%d props)" % (path, len(props)))


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("scan")
    s.add_argument("mbs", nargs="*")
    s.add_argument("--dir", default="data/dump/cpk/Odin2_ORSD")
    s.add_argument("--all", action="store_true", help="扫全目录（默认按文件名过滤）")
    s.add_argument("--verbose", action="store_true")
    s.add_argument("--json", action="store_true")

    b = sub.add_parser("bake")
    b.add_argument("mbs")
    b.add_argument("--id", required=True)
    b.add_argument("--anims", nargs="+", required=True,
                   help="KEY=OBJECT_NAME，如 IDLE=IDLE_1 BREAK=BREAK")
    b.add_argument("-o", "--out", default="data/web/props")

    m = sub.add_parser("manifest")
    m.add_argument("-o", "--out", default="data/web/props")

    args = ap.parse_args()
    if args.cmd == "scan":
        do_scan(args)
    elif args.cmd == "bake":
        do_bake(args)
    else:
        do_manifest(args)


if __name__ == "__main__":
    main()
