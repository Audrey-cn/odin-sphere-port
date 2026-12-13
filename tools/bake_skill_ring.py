#!/usr/bin/env python3
"""Bake the Refined battle skill list, its arc and motion parameters, from local assets."""
import argparse
import hashlib
from itertools import groupby
import json
import os
from pathlib import Path
import struct
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/"tools"))
import bake_heroes as heroes
import bake_hud as hud
from bake_finale import IMAGE
from bake_powers import immediate
from probe_movement import number, require

SCHEMA = "odin-sphere-port/skill-ring@1"


def parameters(cpk):
    db = (cpk/"Odin2_RE/DbReg/DbRegDb.drg").read_bytes()
    old = (cpk/"Odin2_RE/DbReg/DbReg.drg").read_bytes()
    patch = (cpk/"Odin2_PATCH1_RE/DbReg/DbReg.drg").read_bytes()
    require(all(src[:4]==b"DRG\0" for src in (db,old,patch)),"DRG signature")
    num,count,_,first,table = struct.unpack_from("<5I",db,4)
    require(table==first+num*144 and len(db)==table+count*208,"DRG layout")
    pos, = (i for i in range(first,table,144) if db[i+80:i+88]==b"ABILITY\0")
    size,start = struct.unpack_from("<II",db,pos)
    entries = [db[table+j*208:table+(j+1)*208] for j in range(start,start+size)]
    signature = b"".join(row[4:8] for row in entries)
    require(size==174 and old.count(signature)==patch.count(signature)==1,"ability alignment")
    anchor = patch.index(signature)
    require(old.index(signature)==4+4*start and anchor==4+4*0x64b,"ability offset")
    prefix = "ABILITY_EXEC_UI_"
    params = {}
    for n,row in enumerate(entries):
        name = row[16:80].split(b"\0")[0].decode("ascii")
        if name.startswith(prefix):
            params[name[len(prefix):]] = number(patch[anchor+4*n:anchor+4*n+4])
    return dict(baseIndex=start,patchIndex=anchor//4-1,params=params)


def controls(image):
    require(hashlib.sha256(image).hexdigest()==IMAGE,"different game build")
    # Character selector 0x813c9e26 jumps to one of two immediate returns.
    offset = 0x813c9e44-0x81000000+0x10e0
    themes = ["AB"[immediate(image,0x813c9e44+2*n)] for n in image[offset:offset+5]]
    require(themes==list("AABBB"),"skill list theme")
    require([immediate(image,p) for p in (0x8145293a,0x8145294c,0x81453558,0x81453568,0x8145357a)]
            == [282,284,271,274,280],"skill list components")
    require([immediate(image,(0x814533bc+12*i if i else 0x814533b8)) for i in range(6)]==list(range(0x64f,0x655)),
            "skill list coordinates")
    return dict(themes=themes,limit=immediate(image,0x81453bf6))


def build(data_root):
    root = Path(data_root)
    cpk = root/"cpk"
    drg = parameters(cpk)
    opts = controls((root/"vpk/eboot.bin").read_bytes())
    folder = cpk/"Odin2_PATCH1_RE/GUI"
    src = folder/"RESD_Interface.mbs"
    s = heroes.mbs_dump.parse_mbs(src.read_bytes(),src.name)["sect"]
    pages = hud.ftx.decode_texture((folder/"SD_Interface.ftx").read_bytes())
    pages.append(dict(w=2,h=2,img=b"\xff"*16))
    sprites,clips = {},{}
    def extract(index,expected,slots,scale=2):
        obj = s["obj"][index]
        require(obj["name"]=="SYPHER_"+expected,index,expected)
        for slot,key in enumerate(slots):
            if key is None:
                continue
            tr = s["track"][obj["track_id"]+slot]
            frames = []
            for start,step in heroes.schedule(s,tr):
                layers = heroes.pose(s,step)
                require(layers,key,"empty skill list sprite")
                groups = []
                # Keep additive and ordinary passes separate for the overlay.
                for blend,group in groupby(layers,key=lambda layer: layer["blend"]):
                    require(blend in (0,1),key,"blend")
                    rows = []
                    for q in group:
                        require(q["flags"] in (1,5),key,"flags")
                        page = len(pages)-1 if q["flags"]&4 else q["tex"]
                        rows.append((q["dst"],q["uv"],page,q.get("color","#ffffffff"),q.get("tint","#ffffffff")))
                    name = f"{key}.{start}.{len(groups)}"
                    sprites[name] = hud.raster(pages,rows,scale)
                    groups.append([name,blend])
                frames.append(dict(start=start,groups=groups,key=step["key_id"],transform=step["trans_id"]))
            clips[key] = dict(object=index,track=tr["i"],duration=tr["time_sum"],loop=tr["time_once"],frames=frames)

    for i,theme in enumerate("AB"):
        extract(272+3*i,theme+"_BASE_1",["base"+theme],1)
        extract(282+2*i,"SELECT_"+theme,["line"+theme,"pow" if not i else None,"pp"+theme,"focus"+theme])
        intro = heroes.schedule(s,s["track"][s["obj"][271+3*i]["track_id"]])
        first = s["trans"][intro[0][1]["trans_id"]]
        end = s["trans"][intro[1][1]["trans_id"]]
        require(first["fog"].endswith("00") and end["move"][:2]==[drg["params"]["CENTER_X"],
                drg["params"]["CENTER_Y"]],"arc origin")
        clips["base"+theme].update(enterFrames=intro[1][0],enterScale=round(first["scale"][0],5))
    extract(280,"SLIDER",["slider"],1)
    frames,atlas = hud.pack(sprites)
    return dict(schema=SCHEMA,source=src.name,frames=frames,clips=clips,**drg,**opts),atlas


def verify(data_root="data/dump",web_root="data/web"):
    folder = Path(web_root)/"skill-ring"
    manifest,atlas = build(data_root)
    require(json.loads((folder/"manifest.json").read_bytes())==manifest,"skill list manifest")
    require((folder/"atlas.png").read_bytes()==atlas,"skill list atlas")
    return dict(frames=len(manifest["frames"]),params=len(manifest["params"]),bytes=len(atlas))


if __name__=="__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root",type=Path,default=ROOT/"data/dump")
    parser.add_argument("--web-root",type=Path,default=ROOT/"data/web")
    parser.add_argument("--verify",action="store_true")
    args = parser.parse_args()
    if args.verify:
        print(verify(args.data_root,args.web_root))
    else:
        data,pixels = build(args.data_root)
        out = args.web_root/"skill-ring"
        out.mkdir(exist_ok=True,parents=True)
        with tempfile.NamedTemporaryFile(dir=out,delete=False) as f:
            f.write(pixels)
        os.replace(f.name,out/"atlas.png")
        heroes.write_json(out/"manifest.json",data)
        print(out,len(data["frames"]),"frames,",len(pixels),"bytes")
