#!/usr/bin/env python3
"""Bake the post-tutorial Os2UI_ModeSelect using the local, supplied SD bank."""
import argparse
import json
from pathlib import Path
import struct
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/"tools"))
import eboot_extract
from bake_boot import bake_section, parse_mbs, decode_texture, write_png
from bake_bosses import publish, require, sha
from bake_finale import IMAGE
from build_routes import source
from text_probe import parse_fms

SCHEMA = "odin-sphere-port/difficulty@1"


def parameters(dump):
    binary = dump/"vpk/eboot.bin"
    require(sha(binary) == IMAGE, "unknown ModeSelect program")
    raw = binary.read_bytes()
    code = memoryview(raw)[eboot_extract.parse(raw)[3][0]["file"]:]
    require(bytes(code[0x6c79e0:0x6c79f4]).rstrip(b"\0")==b"Os2UI_ModeSelect" and
            bytes(code[0x6c79f4:0x6c7a28]).replace(b"\0",b"") ==
            b"GUI/RESD_Mode_Select.mbsGUI/SD_Mode_Select.ftx", "ModeSelect source")
    # 8144379c calls 811976ac. If locked, limit to three rows and raise
    # the root Y from 35 to 65. The top dialog reads patch index 0x1999.
    for offset, signature in ((0x4435d8,"41f69910"), (0x44362e,"00f24e210b22"),
                              (0x443788,"c4f20c21"), (0x4437a4,"0320d8f8bc110022"),
                              (0x4437b0,"c4f28222"), (0x4437d0,"9921aef7fdf9"),
                              (0x44382e,"05215bf01bfa"), (0x44386e,"c0eb80010131"),
                              (0x443886,"1e219847"), (0x44346c,"0231201c59f00cfc"),
                              (0x4438d4,"3c226ef5bbff"), (0x444dcc,"40f25732"),
                              (0x444d66,"0020c4f250306060")):
        require(code[offset:offset+len(signature)//2].hex() == signature, hex(offset))
    db = (dump/"cpk/Odin2_PATCH1_RE/DbReg/DbReg.drg").read_bytes()
    font, help_font = struct.unpack_from("<2f", db, 4+0x16d1*4)
    full_y, header_y = struct.unpack_from("<2f", db, 4+0x1998*4)
    require((font, help_font, full_y, header_y)==(18,20,35,-165), "ModeSelect DB")
    return dict(count=code[0x4437a4], enter=code[0x443886], fade=code[0x4438d4],
                y=65, fullY=full_y, headerY=header_y, helpY=208, font=font, helpFont=help_font)


def run(data_root, web_root, check):
    dump, web = Path(data_root), Path(web_root)
    cpk, out = dump/"cpk", web/"difficulty"
    if not check:
        out.mkdir(parents=True, exist_ok=True)
    params = parameters(dump)
    messages = parse_fms(source("msgsheet/SystemMsg.fms",cpk).read_bytes())["entries"]
    texts = {str(i):messages[i]["text"] for i in (*range(153,158), *range(590,594))}
    require(texts["153"].count("\n")==1 and "HELL" in messages[145]["text"] and
            [texts[str(i)] for i in range(154,158)]==["SWEET","NORMAL","EXPERT","HELL"]
            and all(texts[str(i)] and "\n" not in texts[str(i)] for i in range(590,594)),
            "ModeSelect SystemMsg")
    mbs = source("GUI/RESD_Mode_Select.mbs",cpk)
    tex = source("GUI/SD_Mode_Select.ftx",cpk)
    ui = source("GUI/RESD_Interface.mbs",cpk)
    rig = dict(schema=SCHEMA, mbs=sha(mbs), ftx=sha(tex), interface=sha(ui),
               params=params, text=texts, textures={}, clips={}, poses=[], transforms=[], bounds=[])
    used = set()
    bake_section(rig, parse_mbs(mbs.read_bytes(),mbs.name)["sect"], [(5,"DIFFICULTY",12)],0,used)
    tracks = rig["clips"]["DIFFICULTY"]["tracks"]
    require(used=={0} and [(t["length"], t["loop"]) for t in tracks]==[(1,-1),(60,0),(12,-1)]*4,
            "difficulty track timing")
    for normal,focus,confirm in zip(tracks[::3],tracks[1::3],tracks[2::3]):
        require([k[0] for k in focus["keys"]]==[0,30] and
                [k[0] for k in confirm["keys"]]==list(range(0,12,2)), "focus/flash keys")
        _,_,pose,_,tr,*_ = normal["keys"][0]
        x,y,*rest = rig["transforms"][tr]
        require(rest==[1,1,0,0,0,"#ffffffff"],"button transform")
        xs,ys = zip(*(p for q in rig["poses"][pose] for p in q[0]))
        rig["bounds"].append([min(xs)+x,min(ys)+y,max(xs)-min(xs),max(ys)-min(ys)])
    require(rig["bounds"]==[[-125,i*70-149,252,61] for i in range(4)],"button positions")
    params["confirm"] = tracks[2]["length"]
    atlas, = decode_texture(tex.read_bytes())
    require((atlas["w"],atlas["h"])==(1024,512) and atlas["img"], "SD_Mode_Select")
    target = out/"0.png"
    with tempfile.TemporaryDirectory(dir=None if check else out) as folder:
        tmp = Path(folder)/target.name
        write_png(tmp,atlas["w"],atlas["h"],atlas["img"])
        if check:
            require(sha(tmp)==sha(target),"stale ModeSelect atlas")
        else:
            tmp.replace(target)
    rig["textures"]["0"] = dict(file=target.name,w=atlas["w"],h=atlas["h"])
    # Both strips use the existing Interface atlases. Preserve independent
    # keys, transforms, colours and source indices for stageView/appendPose.
    bank = web/"menu/Interface"
    shared = json.loads((bank/"rig.json").read_bytes())
    require(shared["mbs"]==rig["interface"],"refresh bake_menu.py first")
    used.clear()
    objects = [(882+i, f"MULTI_F_2_{i+1}",1) for i in range(3)]
    objects += [(855+i, f"MULTI_HELP_{i+1}",1) for i in range(3)]
    bake_section(rig, parse_mbs(ui.read_bytes(),ui.name)["sect"], objects, 1, used)
    require([rig["clips"][name]["tracks"][0]["length"] for _,name,_ in objects]
            ==[18,60,18,9,60,9],"dialog timing")
    for i in sorted(used):
        meta = shared["textures"][str(i)]
        require((bank/meta["file"]).is_file(), "missing Interface atlas")
        rig["textures"][str(i+1)] = dict(meta,file="../menu/Interface/"+meta["file"])
    for pose in rig["poses"]:
        for _,uv,index,*_ in pose:
            meta = rig["textures"][str(index)]
            require(all(0<=x<=meta["w"] and 0<=y<=meta["h"] for x,y in uv),"UV",index)
    if check:
        require(json.loads((out/"rig.json").read_bytes())==rig,"stale difficulty rig")
    else:
        publish(out/"rig.json",rig)
    return len(rig["bounds"])


def verify(data_root,web_root):
    return run(data_root,web_root,True)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify",action="store_true")
    parser.add_argument("--data-root",type=Path,default=ROOT/"data/dump")
    parser.add_argument("--web-root",type=Path,default=ROOT/"data/web")
    args=parser.parse_args()
    print("verified" if args.verify else "built",run(args.data_root,args.web_root,args.verify),"difficulty tiers")
