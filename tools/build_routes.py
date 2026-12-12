#!/usr/bin/env python3
"""
build_routes.py — 五主角线性关卡链（ORB 回合顺序）

输出 data/web/scenes/routes.json：
  {chars: {gwen: {code:"GWE", scenes:[{id,osb,chapter}]}}}

顺序 = 章号 1..7，章内按 ORB 路径顺序。URL 用 ?route=gwen&step=N 走链，
不依赖 scene.json 的 next_scene（同一场景在不同章可能接不同下一关）。
"""

import glob
import json
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ROUNDS = os.path.join(ROOT, "data/work/enemy_arrange/rounds")
OUT = os.path.join(ROOT, "data/web/scenes/routes.json")
CHARS = {"gwen": "GWE", "cornelius": "COR", "mercedes": "MER",
         "oswald": "OSW", "velvet": "VEL"}


def build():
    chars = {}
    for char, code in CHARS.items():
        scenes = []
        files = sorted(glob.glob(os.path.join(ROUNDS, code, "*.orb.json")),
                       key=lambda p: int(re.search(r"(\d+)_", os.path.basename(p)).group(1)))
        for f in files:
            chapter = os.path.basename(f).replace(".orb.json", "")
            for s in json.load(open(f))["scenes"]:
                osb = s.get("osb") or ""
                if not osb:
                    continue
                scenes.append({"id": os.path.splitext(osb)[0],
                               "osb": osb, "chapter": chapter})
        chars[char] = {"code": code, "scenes": scenes}
        print("%-10s %s: %d scenes, start=%s" % (char, code, len(scenes),
                                                  scenes[0]["id"] if scenes else "-"))
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    json.dump({"schema": "odin-sphere-port/routes@1", "chars": chars},
              open(OUT, "w"), ensure_ascii=False, separators=(",", ":"))
    return chars


def verify():
    r = json.load(open(OUT))
    lib = {s["id"].lower(): s for s in
           json.load(open(os.path.join(ROOT, "data/web/scenes/stage_manifest.json")))["scenes"]}
    for char, c in r["chars"].items():
        assert c["scenes"], char
        missing = [s["id"] for s in c["scenes"] if s["id"].lower() not in lib]
        assert not missing, (char, missing[:5])
    print("VERIFY: routes OK, %d chars, %d steps"
          % (len(r["chars"]), sum(len(c["scenes"]) for c in r["chars"].values())))


if __name__ == "__main__":
    import sys
    verify() if "--verify" in sys.argv else build()
