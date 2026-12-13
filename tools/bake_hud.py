#!/usr/bin/env python3
"""Bake the local Refined gauges and OSB radar masks. Requires the scene and foe libraries."""
import argparse
from collections import Counter
from functools import lru_cache
from hashlib import sha256
import json
import math
from pathlib import Path
import struct
import sys
import zlib

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ftex_decode as ftx
from mbs_dump import parse_mbs
from mbs_preview import inv_bilinear, sample
from osb_probe import parse_table
from scene_extract import apply_trans

ROOT = Path(__file__).resolve().parents[1]
HEROES = ("gwen", "cornelius", "mercedes", "oswald", "velvet")
SCHEMA = "odin-sphere-port/hud@1"


def check(condition, message):
    if not condition:
        raise ValueError(message)


def png(width, height, pixels, palette=False):
    # Radar FTEX carries white silhouettes. Preserve the 256 alpha levels
    # in an indexed PNG instead of copying 3 redundant colour channels.
    chunk = ftx._png_chunk
    stride = width if palette else 4 * width
    check(len(pixels) == stride * height, "invalid bitmap size")
    raw = b"".join(b"\x00" + pixels[i:i + stride] for i in range(0, len(pixels), stride))
    header = struct.pack(">IIBBBBB", width, height, 8, 3 if palette else 6, 0, 0, 0)
    out = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header)
    if palette:
        out += chunk(b"PLTE", bytes([255]) * 768) + chunk(b"tRNS", bytes(range(256)))
    return out + chunk(b"IDAT", zlib.compress(raw, 6)) + chunk(b"IEND", b"")


@lru_cache(maxsize=18)
def blocks(w, h):
    return [b * 16 for b in ftx.morton_map(w // 4, h // 4)]


def gxt(data, index=0):
    c = ftx.parse_ftex(data)[1][index]
    g = data[c["gxt_off"]:c["gxt_off"] + c["sz1"]]
    info = ftx.parse_gxt(g)
    w, h = info["w"], info["h"]
    check(info["fmt"] == 0x87000000 and w*h == info["size"], "expected BC3")
    return w, h, g[info["off"]:info["off"]+w*h]


def actor_icon(base, name, action):
    # Icon_RE already has a one-layer raster for each actor animation. Decode
    # only the BC3 blocks touched by this pose, including non-aligned edges.
    path = base / ("RESD_" + name + "_Icon_RE.mbs")
    if not path.is_file():
        return None
    sect = parse_mbs(path.read_bytes())["sect"]
    objects = {o["name"]: o for o in sect["obj"] if o["track_no"]}
    obj = next((objects[k] for k in (action, "N_IDLE", "IDLE", "IDLE_A", "STAND_A", "STAND")
                if k in objects), None)
    if not obj:
        return None
    track = sect["track"][obj["track_id"]]
    t = sect["time"][track["time_id"]]
    key = sect["key"][t["key_id"]]
    check(key["layer_no"] == 1, path)
    layer = sect["layer"][key["layer_set"]]
    q = sect["quad"][layer["s2_id"]]
    tex = (base / ("SD_" + name + "_Icon_RE.ftx")).read_bytes()
    return icon_bitmap(q,gxt(tex,layer["tex"]),path), [name,obj["name"],t["key_id"]]


def icon_bitmap(q, texture, path):
    x, y = map(int, q["uv"][0])
    right, bottom = map(int, q["uv"][2])
    turned = bottom < y
    if turned:
        check(q["uv"] == [[x,y],[right,y],[right,bottom],[x,bottom]], path)
        y,bottom = bottom,y
    else:
        check(q["uv"] == [[x,y],[x,bottom],[right,bottom],[right,y]], path)
    w, h = right - x, bottom - y
    check(q["color"] == "#ffffffff" and w > 0 and h > 0, path)
    tw, th, image = texture
    check(0 <= x < right <= tw and 0 <= y < bottom <= th, path)
    layout = blocks(tw, th)
    out = bytearray(w * h * 4)
    for by in range(y // 4, (bottom + 3) // 4):
        for bx in range(x // 4, (right + 3) // 4):
            p = layout[by * (tw // 4) + bx]
            rgba = ftx.decode_dxt(image[p:p+16], 4, 4, 5)
            start, end = max(x,bx*4), min(right,bx*4+4)
            for j in range(max(y,by*4), min(bottom,by*4+4)):
                offset = ((j-y)*w + start-x)*4
                src = (j-by*4)*16 + (start-bx*4)*4
                out[offset:offset+(end-start)*4] = rgba[src:src+(end-start)*4]
    check(max(out[3::4]) > 0, path)
    if turned:
        # Top-left on the icon is bottom-left on the packed source sheet.
        dest = bytearray(len(out))
        for v in range(h):
            for u in range(w):
                i, j = (v*w+u)*4, (u*h+h-1-v)*4
                dest[j:j+4] = out[i:i+4]
        out,w,h = dest,h,w
    return w,h,*q["dst"][0],1,out


def hero_icons(base, hero, source, items, bindings):
    """One FMBS icon per native pose. Do not substitute the full-size rig's timing."""
    from bake_techniques import actions
    stem = Path(source["src"]).stem.replace("RESD_","")
    path = base / ("RESD_" + stem + "_Icon_RE.mbs")
    sect = parse_mbs(path.read_bytes())["sect"]
    tex = (base / ("SD_" + stem + "_Icon_RE.ftx")).read_bytes()
    check(sect["trans"] == [dict(i=0, move=[0,0,0],rotate=[0,0,0],scale=[10,10],fog="#ffffffff")],path)
    poses = {a["object"] for a in source["anims"].values()}
    poses.update(("TURN","WALK_END","MOVE_END_C"))
    poses.update(a for a in actions(hero).values() if isinstance(a,str))
    idle = source["anims"]["IDLE"]["object"]
    sheets, keys, motions = {}, {}, {}
    for obj in sect["obj"]:
        name = obj["name"]
        if name not in poses:
            continue
        check(obj["track_no"]==1 and name not in motions,(hero,name))
        t = sect["track"][obj["track_id"]]
        start = t["time_id"]
        rows = sect["time"][start:start+t["time_no"]]
        check(t["time_start"]==0 and not any(row["flags"] & 0x804 for row in rows[:-1]), (hero,name))
        timeline, frame = [], 0
        for row in rows:
            # C_ABSORB_A1 carries an unused three-frame tail at time_sum.
            if frame==t["time_sum"]:
                check(row is rows[-1] and row["flags"] & 0x800, (hero,name,frame))
                break
            key = sect["key"][row["key_id"]]
            check(key["layer_no"]==1 and row["trans_id"]==0, (hero,name,frame))
            layer = sect["layer"][key["layer_set"]]
            check(layer["flags"]==1, (hero,name,frame))
            idx, qid = layer["tex"], layer["s2_id"]
            if (idx,qid) not in keys:
                label = "actor_"+hero if name==idle and frame==0 else f"{hero}_{idx}_{qid}"
                if idx not in sheets:
                    sheets[idx] = gxt(tex,idx)
                items[label] = icon_bitmap(sect["quad"][qid],sheets[idx],(path,name,frame))
                bindings[label] = [stem,name,row["key_id"]]
                keys[idx,qid] = label
            timeline.append([frame,keys[idx,qid]])
            frame += row["frames"]
        check(frame==t["time_sum"] and frame>0, (hero,name))
        motions[name] = dict(frames=t["time_sum"], loop=t["time_once"], keys=timeline)
    check(motions.keys()==poses and "actor_"+hero in items, (hero,poses-motions.keys()))
    return motions


def raster(images, rows, res=2):
    """Static s7 pose, using s4 order, s2 colour and the game's non-affine UVs."""
    left = math.floor(min(p[0] for dst,*_ in rows for p in dst))
    top = math.floor(min(p[1] for dst,*_ in rows for p in dst))
    width = res * (math.ceil(max(p[0] for dst,*_ in rows for p in dst)) - left)
    height = res * (math.ceil(max(p[1] for dst,*_ in rows for p in dst)) - top)
    out = bytearray(width*height*4)
    for dst,uv,tex,tint,fog in rows:
        x0,x1 = math.floor(min(p[0] for p in dst)),math.ceil(max(p[0] for p in dst))
        y0,y1 = math.floor(min(p[1] for p in dst)),math.ceil(max(p[1] for p in dst))
        colours = [bytes.fromhex(c[1:]) for c in (tint if isinstance(tint,list) else [tint]*4)]
        mod = bytes.fromhex(fog[1:])
        for y in range(y0*res,y1*res):
            for x in range(x0*res,x1*res):
                st = inv_bilinear((x+.5)/res, (y+.5)/res, *dst)
                if st is None:
                    continue
                s,t = st
                weights = ((1-s)*(1-t),s*(1-t),s*t,(1-s)*t)
                u,v = (sum(w*p[c] for w,p in zip(weights,uv)) for c in range(2))
                rgba = sample(images[tex],u-.5,v-.5)
                if not rgba[3]:
                    continue
                rgba = [c * mod[i] * sum(w*p[i] for w,p in zip(weights,colours))/65025
                        for i,c in enumerate(rgba)]
                j = 4*((y-top*res)*width+x-left*res)
                a,b = rgba[3],out[j+3]*(1-rgba[3]/255)
                if a+b:
                    for i in range(3):
                        out[j+i] = round((rgba[i]*a+out[j+i]*b)/(a+b))
                    out[j+3] = round(a+b)
    check(any(out[3::4]), "empty HUD sprite")
    return width,height,left,top,res,out


def pack(items):
    # Padding keeps other glyphs out of the bilinear footprint on high-DPI screens.
    width, x, y, line = 1280, 2, 2, 0
    index = {}
    for name in sorted(items, key=lambda n: -items[n][1]):
        w,h,dx,dy,res,_ = items[name]
        check(w+4 <= width, "sprite too wide: "+name)
        if x+w+2 > width:
            x,y,line = 2,y+line+4,0
        index[name] = [x,y,w,h,dx,dy,res]
        x += w+4
        line = max(line,h)
    height = y+line+2
    pixels = bytearray(width*height*4)
    for name,(x,y,w,h,*_) in index.items():
        img = items[name][-1]
        for j in range(h):
            offset = ((y+j)*width+x)*4
            pixels[offset:offset+w*4] = img[j*w*4:(j+1)*w*4]
    return index,png(width,height,pixels)


def berserk(dump,db,tex,items,bindings):
    """Oswald's first meter, ready pulse and player-attached BERSERK effect."""
    from bake_boot import bake_section
    from bake_finale import IMAGE
    from build_routes import source
    from text_probe import parse_fms
    from scene_extract import layer_rows
    raw=(dump/"vpk/eboot.bin").read_bytes()
    check(sha256(raw).hexdigest()==IMAGE, "unknown cockpit program")
    code=memoryview(raw)[0x10e0:]
    for pc, signature in [
        (0x4170d0,"f421c4f85801"), (0x4170f2,"f521c4f85401"),
        (0x417168,"f721c4f85c01"), (0x4174d0,"f621002294f57afc"),
        (0x41acac,"41f2747077f570f9"), (0x41acc0,"41f2757077f566f9")]:
        check(code[pc:pc+len(signature)//2].hex()==signature, ("Berserk",hex(pc)))
    check(code[0x417118:0x41711c].hex()=="40f22a31","Berserk prompt")
    table=parse_fms(source("msgsheet/SystemMsg.fms",dump/"cpk").read_bytes())["entries"]
    check(table[810]["text"]=="##(BERSERK)","Berserk binding")
    name="N_GAUGE_OSWALD"
    obj=db["obj"][244]
    track=db["track"][obj["track_id"]]
    check(obj["name"]==name and track["time_no"]==26,"Berserk fill poses")
    paths=[]
    # Each pair of 24 solid triangles describes complementary sectors.
    # Store the authored perimeter and collapse repeated triangle origins.
    for slot in range(26):
        row=db["time"][track["time_id"]+slot]
        layers=list(layer_rows(db,db["key"][row["key_id"]]))
        check(len(layers)==49 and row["in_key"]==1 and row["trans_id"]==0,slot)
        _,plate,quad=layers[0]
        if not slot:
            items["rageDisk"]=raster(tex,[(quad["dst"],quad["uv"],plate["tex"],quad["color"],"#ffffffff")])
            bindings["rageDisk"]=[[name,0,0,0]]
        sectors=[]
        for start in (1,25):
            arc=[]
            for _,layer,q in layers[start:start+24]:
                a,b,c,d=q["dst"]
                check(layer["flags"]==5 and c==d==[0,0] and (not arc or a==arc[-1]),slot)
                if not arc:
                    arc.append(a)
                    color,blend=q["color"],layer["blend"]
                check(color==q["color"] and blend==layer["blend"],slot)
                arc.append(b)
            sectors.append(dict(points=arc,color=color,blend=blend))
        paths.append(dict(frames=row["frames"],sectors=sectors))
    rig=dict(clips={},poses=[],transforms=[],paths=paths,prompt=810)
    used=set()
    bake_section(rig,db,[(245,name+"_1",3),(246,name+"_2",8)],0,used)
    check(used=={0,1},"Berserk art")
    # Dedicated unmodulated atlas regions for live FMBS palette interpolation.
    for pose in rig["poses"]:
        for layer in pose:
            _,uv,index,_,_,flags=layer
            x,y=map(int,uv[0])
            r,b=map(int,uv[2])
            check(flags==1 and uv==[[x,y],[x,b],[r,b],[r,y]],"Berserk UV")
            key=f"rage_{index}_{x}_{y}"
            layer[2]=key
            if key in items:
                check(items[key][:2]==(r-x,b-y),key)
                continue
            atlas=tex[index]
            data=atlas["img"]
            stride=atlas["w"]
            pixels=b"".join(data[4*(i*stride+x):4*(i*stride+r)] for i in range(y,b))
            items[key]=(r-x,b-y,0,0,1,pixels)
            bindings[key]=["Interface",index,x,y,r,b]
    return rig


def gauges(dump,web):
    gui = dump/"cpk/Odin2_PATCH1_RE/GUI"
    db = parse_mbs((gui/"RESD_Interface.mbs").read_bytes())["sect"]
    tex = ftx.decode_texture((gui/"SD_Interface.ftx").read_bytes())
    objects = {o["name"]:o for o in db["obj"] if o["track_no"]}
    items,bindings = {},{}
    def draw(name,*poses):
        rows = []
        for obj,index,slot in poses:
            a = objects[obj]
            check(index < a["track_no"],obj)
            track = db["track"][a["track_id"]+index]
            check(slot < track["time_no"],obj)
            t = db["time"][track["time_id"]+slot]
            tr = db["trans"][t["trans_id"]]
            key = db["key"][t["key_id"]]
            count = key["layer_no"]
            if name.startswith("crystal"):
                # Render the separator separately only when PP is active.
                check(count == 3 and db["layer"][key["layer_set"]+1]["blend"] == 1,name)
                count = 1
            start=key["layer_set"]
            if name=="ppSlash":
                start+=2
                count=1
            for layer in db["layer"][start:start+count]:
                # The last XP frame collapses its 20 additive wedges to zero.
                if layer["blend"]:
                    check(name == "crest" and slot == 20, name)
                    continue
                q = db["quad"][layer["s2_id"]]
                rows.append((apply_trans(q["dst"],tr), q["uv"],layer["tex"],q["color"],tr["fog"]))
        items[name] = raster(tex,rows)
        bindings[name] = list(map(list,poses))
    gauge = "N_GAUGE_CLASSIC"
    draw("crest",(gauge,0,20))
    for i,hero in enumerate(HEROES):
        draw("weapon_"+hero,(gauge,1,i))
    for i in range(8):
        draw("crystalBlue"+str(i),(gauge,17,i))
        draw("crystalRed"+str(i),(gauge,18,i))
    draw("hpEmpty",(gauge,2,0))
    draw("hpFull",(gauge,2,10))
    draw("pow",(gauge,5,0))
    draw("powEnd",(gauge,5,10))
    draw("ppSlash",(gauge,17,0))
    for i in range(10):
        draw("level"+str(i),(gauge,8,i))
        draw("ppBlue"+str(i),(gauge,20,i))
        draw("ppRed"+str(i),(gauge,24,i))
        draw("limitBlue"+str(i),(gauge,21,i))
        draw("limitRed"+str(i),(gauge,25,i))
        draw("current"+str(i),(gauge,12,i))
        draw("limit"+str(i),(gauge,13,i))
    draw("radar",("N_GAUGE_RADAR",0,0))
    # 8145983a..81459874 dispatches these three FMBS objects directly.
    for i, suffix in enumerate("ABC",595):
        name = "M_POINT_"+suffix
        check(db["obj"][i]["name"] == name, name)
        draw("door"+suffix,(name,0,0))
    # Interface object 224. The six widths have distinct ornaments and
    # offsets. Its digit tracks 1..6 run from 100000 down to the units.
    phozon="N_GAUGE_PHOZON"
    for i in range(6):
        draw("phozonFrame"+str(i+1),(phozon,0,i))
        for digit in range(10):
            draw("phozon"+str(i+1)+"_"+str(digit),(phozon,i+1,digit))
    draw("playerEmpty",("HP_PLAYER",1,0))
    draw("playerFull",("HP_PLAYER",1,1))
    draw("enemyEmpty",("HP_ENEMY",0,0))
    draw("enemyFull",("HP_ENEMY",0,3))
    draw("bossEmpty",("N_BOSS_GAUGE",0,0),("N_BOSS_GAUGE_1",0,0))
    draw("bossFull",("N_BOSS_GAUGE",0,0),("N_BOSS_GAUGE_1",0,1))

    base = dump/"cpk/Odin2_RE/Icon_RE"
    motions = {}
    for hero in HEROES:
        d = json.loads((web/"heroes"/hero/(hero+".json")).read_bytes())
        motions[hero] = hero_icons(base,hero,d,items,bindings)
    for row in json.loads((web/"foes/manifest.json").read_bytes())["characters"]:
        who = row["id"]
        stem = Path(row["mbs"]).stem.replace("RESD_","")
        result = actor_icon(base,stem,row["actions"]["IDLE"])
        if result is not None:
            items["actor_"+who],bindings["actor_"+who] = result
    rage=berserk(dump,db,tex,items,bindings)
    index,atlas = pack(items)
    return index,bindings,atlas,motions,rage


def layout(cpk):
    """Match full named UI sections against the patched float table."""
    raw = (cpk/"Odin2_RE/DbReg/DbRegDb.drg").read_bytes()
    patch = (cpk/"Odin2_PATCH1_RE/DbReg/DbReg.drg").read_bytes()
    n, _, _, first, table = struct.unpack_from("<5I",raw,4)
    wanted = {
        "COCKPIT": (0x172f, ("CLASSIC_POS_X","CLASSIC_POS_Y","PXP_POS_X","PXP_POS_Y",
                              "RADAR_POS_X","RADAR_POS_Y","RADAR_WIDTH","RADAR_HEIGHT","RADAR_SCALE",
                              "BERSERKGAUGE_POS_X","BERSERKGAUGE_POS_Y","DISP_OFF_BERSERKGAUGE")),
        "RADAR": (0x1629, ("BG_ALPHA","ICON_SCALE_RATIO")),
        "STAGEMAP": (0x1897, ("POS_X","POS_Y","SCI_W","SCI_H","SCALE")),
    }
    out = {}
    for i in range(n):
        pos = first+144*i
        key = raw[pos+80:pos+112].split(b"\0")[0].decode()
        if key not in wanted:
            continue
        size, start = struct.unpack_from("<II",raw,pos)
        rows = [raw[table+j*208:table+(j+1)*208] for j in range(start,start+size)]
        signature = b"".join(r[4:8] for r in rows)
        index, fields = wanted[key]
        check(patch.count(signature)==1 and patch.index(signature)==4+index*4, key)
        values = {r[16:80].split(b"\0")[0].decode():round(struct.unpack_from("<f",patch,4+(index+j)*4)[0],6)
                  for j,r in enumerate(rows)}
        out[key] = {k:values[k] for k in fields}
    check(out.keys()==wanted.keys(),"missing cockpit data")
    return out


def tutorial_rooms(cpk):
    # The tutorial is outside the 35 chapter maps. Reuse their exact MPD
    # projection, including the ORB points which differ from the OSB floor.
    import bake_map_icons as icons
    import orb_payload as orb
    from build_routes import source
    raw = source("Round/Tutorial.orb",cpk).read_bytes()
    refs,start = orb.paths_of(raw)
    nodes,err = orb.nodes_of(raw[start:])
    check(not err and nodes[1]["kind"]==20, "Tutorial.orb")
    body = nodes[1]["body"]
    texture = orb.u16(body,28) if len(body)>=30 else 0
    rooms = {}
    for node in nodes[2:]:
        if node["kind"]==21:
            s,err = orb.parse_mapstage(node)
            check(not err, err)
            paths = s["path_indices"]
            oeb = refs[paths["oeb"]].replace("\\","/")
            check(oeb not in rooms, oeb)
            room = rooms[oeb] = icons.geometry(s,node,texture)
            room["origin"] = icons.stage_origin(source(refs[paths["osb"]].replace("\\","/"),cpk))
        else:
            check(node["kind"]==22,"unexpected tutorial entry")
            door,err = orb.parse_portal(node)
            check(not err,err)
            room["ports"][door["name"]] = [[round(x,4),round(y,4)] for x,y in door["points"]]
    check(len(rooms)==15 and sum(len(s["ports"]) for s in rooms.values())==31,"tutorial map count")
    return rooms


@lru_cache(maxsize=16384)
def mask_block(raw):
    # The standard decoder handles both alpha endpoint orders in BC3.
    block = ftx.decode_dxt(raw,4,4,5)
    alpha = block[3::4]
    if not any(alpha):
        return ()
    return tuple(alpha[i:i+4] for i in range(0,16,4))


def radar_mask(data):
    w,h,raw = gxt(data)
    layout = blocks(w,h)
    bw = w // 4
    widths = [sum(raw[layout[p]+8] != 0 for p in range(i,i+bw))*4
              for i in range(0,len(layout),bw)]
    # Stages wider than 2048 texels store the right tail below the main
    # strip. Block RGB records the occupied rectangle even over empty sky.
    split = w == 2048 and widths[0] == w and 0 < widths[h//8] < w
    span = widths[0] + (widths[h//8] if split else 0)
    if not span:
        return None
    rows = (h//8 if split else h//4)
    height = 4*sum(bool(i) for i in widths[:rows])
    check(all(i==widths[0] for i in widths[:height//4]),"ragged radar mask")
    parts = [(0,0,widths[0])]
    if split:
        parts.append((rows*bw,w,widths[rows]))
    pixels = bytearray(span*height)
    for start,left,part in parts:
        for y in range(0,height,4):
            row = start+y//4*bw
            offset = y*span+left
            for b in range(part//4):
                p = layout[row+b]
                for i,chunk in enumerate(mask_block(raw[p:p+16])):
                    a = offset+b*4+i*span
                    pixels[a:a+4] = chunk
    return span,height,pixels


def register(mask, bounds, lines):
    """Accept a fixed unit ratio only if the actual source floor matches."""
    width,height,pixels = mask
    points = []
    for x1,y1,x2,y2 in lines:
        length = math.hypot(x2-x1,y2-y1)
        if length < 4:
            continue
        n = max(1,min(8,math.ceil(length/100)))
        for i in range(n):
            t = (i+.5)/n
            points.append((round((x1+(x2-x1)*t)/5),round((y1+(y2-y1)*t)/5)))
    if not points:
        return None
    def matches(dx,dy):
        return sum(0 <= x+dx < width and 0 <= y+dy < height and
                   pixels[(y+dy)*width+x+dx] > 190 for x,y in points)
    # OSB x is local to the stage, y to the lowest floor. Closed rooms
    # usually include 20 px at each end, while wrapped stages omit it.
    dx = round((width-(bounds["x2"]-bounds["x1"])/5)/2)
    y0 = round(-bounds["y_top"]/5)
    shifts = list(dict.fromkeys([dx,20,0] if -3<=dx<=23 else [20,0]))
    opts = [(x,y0+y) for x in shifts for y in sorted(range(13,28),key=lambda y:abs(y-20))]
    x,y = max(opts,key=lambda pair:matches(*pair))
    hits = matches(x,y)
    if hits < .95*len(points):
        # Several stages put the mask around the collision rather than the
        # camera bounds. Search translations only. A vertical histogram over
        # the projected OSB points counts the support for each translation.
        def fit(sx):
            votes = Counter(row-py for px,py in points if 0<=px+sx<width
                            for row,v in enumerate(pixels[px+sx::width]) if v>190)
            if not votes:
                return (0,sx,y0)
            sy,n = votes.most_common(1)[0]
            return n,sx,sy
        lo,hi = -min(p[0] for p in points),width-max(p[0] for p in points)
        candidates = set(shifts+[dx,lo+20,hi-20])
        candidates.update(range(lo-10,hi+10,max(1,(hi-lo)//24)))
        peak = max(fit(sx) for sx in sorted(candidates))
        n,sx,sy = max(fit(sx) for sx in range(peak[1]-6,peak[1]+7))
        if n>hits:
            hits,x,y = n,sx,sy
    visible = sum(0<=px+x<width and 0<=py+y<height for px,py in points)
    if hits < .65*len(points) or hits < .90*visible:
        return None
    return {"x":x,"y":y,"hits":hits,"samples":len(points),"visible":visible}


def radars(dump, web, emit):
    stage = json.loads((web/"scenes/stage_manifest.json").read_bytes())["scenes"]
    motion = json.loads((web/"scenes/stage_motion.json").read_bytes())["scenes"]
    re = dump/"cpk/Odin2_RE"
    osbs = {p.stem.lower():p for p in (re/"Stage").rglob("*.osb")}
    textures = {p.stem.lower():p for p in (re/"Radar").glob("*.ftx")}
    maps,fallback = {},{}
    for scene in stage:
        key = scene["id"].lower()
        if key not in motion:
            continue
        source = osbs[key]
        entries = parse_table(source.read_bytes(),str(source))["entries"]
        refs = [r["text"] for r in entries if r["text"].startswith("Radar/")]
        check(len(refs)==1,"ambiguous radar for "+key)
        path = textures.get("sd_r"+Path(refs[0]).stem.lower())
        if path is None:
            fallback[key] = "no FTEX"
            continue
        mask = radar_mask(path.read_bytes())
        info = mask and register(mask,scene["bounds"],motion[key]["floors"])
        if not info:
            fallback[key] = "unverified floor"
            continue
        data = png(*mask,palette=True)
        file = sha256(data).hexdigest()[:20]+".png"
        emit("radar/"+file,data)
        maps[key] = dict(info,file=file,ftx=path.name)
    return maps,fallback


def run(verify=False, data_root=ROOT/"data/dump", web_root=ROOT/"data/web"):
    dump,web = Path(data_root),Path(web_root)
    root = web/"hud"
    seen = set()
    def emit(file, data):
        if file in seen:
            return
        seen.add(file)
        path = root/file
        if verify:
            check(path.read_bytes()==data,"HUD mismatch: "+str(path))
        else:
            path.parent.mkdir(parents=True,exist_ok=True)
            if not path.is_file() or path.read_bytes()!=data:
                path.write_bytes(data)
    index,bindings,atlas,motions,rage = gauges(dump,web)
    maps,fallback = radars(dump,web,emit)
    result = dict(schema=SCHEMA,sprites=index,bindings=bindings,maps=maps,fallback=fallback,
                  layout=layout(dump/"cpk"),tutorial=tutorial_rooms(dump/"cpk"),motions=motions,rage=rage)
    # Publish the atlas and matching UVs together, after the long radar pass.
    emit("atlas.png",atlas)
    emit("manifest.json",json.dumps(result,separators=(",",":")).encode())
    counts = {"sprites":len(index),"maps":len(maps),"uniqueMasks":len(seen)-2,
              "fallback":dict(Counter(fallback.values()))}
    print("HUD", "verified" if verify else "baked",counts)
    return counts


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify", action="store_true")
    parser.add_argument("--data-root",type=Path,default=ROOT/"data/dump")
    parser.add_argument("--web-root",type=Path,default=ROOT/"data/web")
    run(**vars(parser.parse_args()))
