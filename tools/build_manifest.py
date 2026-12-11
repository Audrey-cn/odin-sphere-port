#!/usr/bin/env python3
"""
从烘焙产物重建清单（data/web/manifest.json 与 data/web/props/manifest.json）

只读 data/web 下的 <dir>/<dir>.json 与 PNG，不碰源码。
角色包：data/web/<dir>/<dir>.json（排除 props/ 与 scenes/）
物件包：data/web/props/<id>/<id>.json

用法：python3 tools/build_manifest.py data/web
"""

import argparse
import json
import os
import sys


def tex_bytes(path):
    try:
        return os.path.getsize(path)
    except OSError:
        return 0


def bundle_entry(bdir, data):
    name = os.path.basename(bdir)
    acts = {}
    for an, av in (data.get("anims") or {}).items():
        acts[an] = {"frames": av.get("frames"), "segs": len(av.get("segs") or [])}
    texs = []
    total = tex_bytes(os.path.join(bdir, name + ".json"))
    for t in (data.get("textures") or []):
        if not t:
            continue
        p = os.path.join(bdir, t["file"])
        b = tex_bytes(p)
        total += b
        texs.append({"file": name + "/" + t["file"], "w": t["w"], "h": t["h"], "bytes": b})
    return {
        "id": name,
        "dir": name,
        "json": name + "/" + name + ".json",
        "fps": data.get("fps"),
        "actions": acts,
        "textures": texs,
        "bytes": total,
        "_source": data.get("src"),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("root", nargs="?", default="data/web")
    args = ap.parse_args()
    root = os.path.abspath(args.root)

    chars = []
    for d in sorted(os.listdir(root)):
        bdir = os.path.join(root, d)
        if not os.path.isdir(bdir) or d in ("props", "scenes"):
            continue
        jp = os.path.join(bdir, d + ".json")
        if not os.path.isfile(jp):
            continue
        with open(jp) as fh:
            data = json.load(fh)
        if data.get("schema"):
            continue
        e = bundle_entry(bdir, data)
        e["source"] = e.pop("_source")
        chars.append(e)

    manifest = {
        "schema": "odin-sphere-port/web-manifest@1",
        "source_root": "data/dump/cpk/Odin2_ORSD",
        "fps": 60,
        "characters": chars,
        "problems": [],
    }
    with open(os.path.join(root, "manifest.json"), "w") as fh:
        json.dump(manifest, fh, ensure_ascii=False, indent=1)

    # 物件：保留旧 manifest 里的 source/objects 语义，重算帧数与纹理
    pdir = os.path.join(root, "props")
    props = []
    if os.path.isdir(pdir):
        old = {}
        oldp = os.path.join(pdir, "manifest.json")
        if os.path.isfile(oldp):
            try:
                with open(oldp) as fh:
                    for p in json.load(fh).get("props", []):
                        old[p["id"]] = p
            except (OSError, ValueError):
                pass
        for d in sorted(os.listdir(pdir)):
            bdir = os.path.join(pdir, d)
            jp = os.path.join(bdir, d + ".json")
            if not os.path.isdir(bdir) or not os.path.isfile(jp):
                continue
            with open(jp) as fh:
                data = json.load(fh)
            e = bundle_entry(bdir, data)
            prev = old.get(d, {})
            props.append({
                "id": d,
                "source": prev.get("source", "data/dump/cpk/Odin2_ORSD/%s.mbs" % d),
                "anims": prev.get("anims", [{"name": k} for k in e["actions"]]),
                "frames": {k: v["frames"] for k, v in e["actions"].items()},
                "textures": [{"file": t["file"], "w": t["w"], "h": t["h"]}
                             for t in e["textures"]],
                "bytes": e["bytes"],
            })
        with open(os.path.join(pdir, "manifest.json"), "w") as fh:
            json.dump({"schema": "odin-sphere-port/props@1", "props": props},
                      fh, ensure_ascii=False, indent=1)

    print("characters: %d -> %s" % (len(chars), os.path.join(root, "manifest.json")))
    for c in chars:
        print("  %-12s %-4s anims=%d frames=%s bytes=%d"
              % (c["id"], "", len(c["actions"]),
                 {k: v["frames"] for k, v in c["actions"].items()}, c["bytes"]))
    if props:
        print("props: %d -> %s" % (len(props), os.path.join(pdir, "manifest.json")))
        for p in props:
            print("  %-16s %s" % (p["id"], p["frames"]))


if __name__ == "__main__":
    main()
