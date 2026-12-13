#!/usr/bin/env python3
"""Bake the local logo, publisher credits and title opening. See docs/52."""
import argparse
from pathlib import Path
import json
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bake_attic_audio import parse_otm, cue_for
from bake_bosses import publish, require, sha, tracks
from drama_export import program
from ftex_decode import decode_texture, write_png
from mbs_dump import parse_mbs
from scene_extract import layer_rows
from text_probe import parse_fms

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = "odin-sphere-port/boot@1"
SOURCES = [
    ("Odin2_RE/GUI/RESD_Logo.mbs", "SD_logo.ftx", [(0, "RE_LOGO", 5)]),
    ("Odin2_PATCH1_RE/GUI/RESD_title.mbs", "SD_title.ftx",
     [(30, "RE_TITLE", 8), (31, "RE_TITLE_2", 31)]),
    ("Odin2_BOOT/SD_Booter_UI.mbs", "SD_Booter_UI.ftx",
     [(434, "LOADING_A", 1), (869, "MULTI_F_1_1", 1),
      (870, "MULTI_F_1_2", 1), (871, "MULTI_F_1_3", 1)]),
]


def bake_section(payload, section, objects, offset, used):
    """Keep the next authored key, including hidden endpoints used for fades."""
    poses, transforms = {}, {}

    def pose(i):
        if i not in poses:
            index = len(payload["poses"])
            poses[i] = index
            quads = []
            for _, layer, q in layer_rows(section, section["key"][i]):
                used.add(layer["tex"])
                quads.append([q["dst"], q["uv"], offset+layer["tex"],
                              layer["blend"], q["color"], layer["flags"]])
            payload["poses"].append(quads)
        return poses[i]

    def transform(i):
        if i not in transforms:
            tr = section["trans"][i]
            transforms[i] = len(payload["transforms"])
            payload["transforms"].append([*tr["move"][:2], *tr["scale"], *tr["rotate"], tr["fog"]])
        return transforms[i]

    for index, name, count in objects:
        obj = section["obj"][index]
        require((obj["name"], obj["track_no"]) == (name, count), "wrong bank", name)
        streams = []
        for tr in tracks(section, obj):
            rows = []
            end = tr["time_id"] + tr["time_no"]
            for start, row in program(section, tr):
                # S8 interpolation targets the following stored key. In a loop
                # this may be a distinct one-frame endpoint after the jump.
                nxt = section["time"][min(end-1, row["i"] + 1)]
                require(not row["sfx_id"], "new sound cue", name, row)
                rows.append([start, row["frames"], pose(row["key_id"]), pose(nxt["key_id"]),
                             transform(row["trans_id"]), transform(nxt["trans_id"]),
                             row["in_key"], row["in_trans"], row["flags"]])
            require(rows and rows[-1][0]+rows[-1][1] == tr["time_sum"], name, tr)
            streams.append(dict(length=tr["time_sum"], loop=tr["time_once"], keys=rows))
        payload["clips"][name] = dict(id=index, main=obj["main"], tracks=streams)


def run(data_root=ROOT/"data/dump", web_root=ROOT/"data/web", verify=True):
    root = Path(web_root)
    out = root/"boot/logo"
    if not verify:
        out.mkdir(parents=True, exist_ok=True)
    payload = dict(schema=SCHEMA, sources=[], clips={}, poses=[], transforms=[], textures={})
    menu = root/"menu/title"
    title = json.loads((menu/"rig.json").read_bytes())
    for source, (file, texture, objects) in enumerate(SOURCES):
        mbs = Path(data_root)/"cpk"/file
        ftx = mbs.with_name(texture)
        hashes = dict(mbs=sha(mbs), ftx=sha(ftx))
        payload["sources"].append(dict(path=file, **hashes))
        used = set()
        offset = 16*source
        bake_section(payload, parse_mbs(mbs.read_bytes(), file)["sect"], objects, offset, used)
        if source==1:
            require(all(title[k] == v for k, v in hashes.items()), "refresh bake_menu.py first")
            for i in sorted(used):
                meta = title["textures"][str(i)]
                require((menu/meta["file"]).is_file(), "missing title atlas", meta)
                payload["textures"][str(offset+i)] = dict(meta, file="../../menu/title/"+meta["file"])
            continue
        for i, t in enumerate(decode_texture(ftx.read_bytes())):
            if i not in used:
                continue
            require(t["img"], "empty atlas", i)
            target = out/f"{offset+i}.png"
            with tempfile.TemporaryDirectory(dir=None if verify else out) as folder:
                temp = Path(folder)/target.name
                write_png(temp, t["w"], t["h"], t["img"])
                if verify:
                    require(sha(target) == sha(temp), "logo texture", i)
                else:
                    temp.replace(target)
            payload["textures"][str(offset+i)] = dict(file=target.name, w=t["w"], h=t["h"])
    path=Path(data_root)/"cpk/Odin2_BOOT/msgsheet/CommonMsg.fms"
    messages=parse_fms(path.read_bytes())["entries"]
    payload["save"]={str(i):messages[i]["text"] for i in (1,2,3,13)}
    require(all(messages[int(i)]["index"]==int(i) and text and "\n" not in text
                for i,text in payload["save"].items()), "save prompts")
    otm_path=Path(data_root)/"cpk/Odin2_RE/OTM/title.otm"
    title_events=parse_otm(otm_path)
    note,=title_events[payload["clips"]["RE_TITLE_2"]["id"]]
    frame,sid,level,flag,track,_,_=note
    cue=cue_for(sid,data_root,web_root)
    require((frame,sid,level,flag,track)==(48,100732,110,0,30) and
            cue=="ON_MEMORY_0732", "title sound")
    payload["tone"]=dict(frame=frame,cue=cue,level=level)
    for pose in payload["poses"]:
        for dst, uv, tex, _, _, _ in pose:
            meta = payload["textures"][str(tex)]
            require(len(dst)==len(uv)==4 and all(0<=x<=meta["w"] and 0<=y<=meta["h"] for x,y in uv),
                    "atlas bounds", tex, uv)
    path = out/"rig.json"
    if verify:
        require(json.loads(path.read_bytes()) == payload, "stale boot animation")
    else:
        publish(path, payload)
    streams = [s for clip in payload["clips"].values() for s in clip["tracks"]]
    return dict(tracks=len(streams), segments=sum(len(s["keys"]) for s in streams),
                poses=len(payload["poses"]), textures=len(payload["textures"]))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify", action="store_true")
    args = parser.parse_args()
    print("verified" if args.verify else "built", run(verify=args.verify))
