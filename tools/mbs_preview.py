#!/usr/bin/env python3
"""
MBS + FTEX → 单帧 PNG 预览（quad 组装链路验证 / Phase 1 运行时原型）

把一个关键帧的图层集按 painter 顺序光栅化：
layer(s4) → quad(s0s1s2, dst 四角 + uv 四角) → texture(s4.tex)，
双线性逆映射逐像素采样，normal/加法混合。
仅用于静态校验，不含时间线插值与 s7 变换（运行时在 src/ 做）。

用法：
  python3 tools/mbs_preview.py Gwendlyn.mbs --obj STAND_A
  python3 tools/mbs_preview.py area21.mbs --key 0
"""

import argparse
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ftex_decode
import mbs_dump


def _cross(u, v):
    return u[0] * v[1] - u[1] * v[0]


def inv_bilinear(px, py, a, b, c, d):
    """点 (px,py) 逆映到双线性四边形参数 (p,q)。

    角约定同 vit_quad78pc：a=c0(左上) b=c1(左下) c=c2(右下) d=c3(右上)，
    p 沿 a→b，q 沿 a→d。四边形外返回 None。
    """
    aa = (a[0] - b[0] + c[0] - d[0], a[1] - b[1] + c[1] - d[1])
    bb = (b[0] - a[0], b[1] - a[1])
    hh = (d[0] - a[0], d[1] - a[1])
    dd = (a[0] - px, a[1] - py)
    k2 = _cross(aa, hh)
    k1 = _cross(aa, dd) + _cross(bb, hh)
    k0 = _cross(bb, dd)
    roots = []
    if abs(k2) < 1e-9:
        if abs(k1) > 1e-9:
            roots = [-k0 / k1]
    else:
        disc = k1 * k1 - 4 * k2 * k0
        if disc >= 0:
            r = math.sqrt(disc)
            roots = [(-k1 - r) / (2 * k2), (-k1 + r) / (2 * k2)]
    for q in roots:
        den = aa[1] * q + bb[1]
        if abs(den) < 1e-9:
            den = aa[0] * q + bb[0]
            p = -(hh[0] * q + dd[0]) / den if abs(den) > 1e-9 else 0
        else:
            p = -(hh[1] * q + dd[1]) / den
        if -1e-4 <= p <= 1 + 1e-4 and -1e-4 <= q <= 1 + 1e-4:
            return min(max(p, 0.0), 1.0), min(max(q, 0.0), 1.0)
    return None


def sample(tex, u, v):
    w, h, img = tex["w"], tex["h"], tex["img"]
    u = min(max(u, 0), w - 1.001)
    v = min(max(v, 0), h - 1.001)
    x0, y0 = int(u), int(v)
    fx, fy = u - x0, v - y0
    out = []
    for ch in range(4):
        a = img[(y0 * w + x0) * 4 + ch]
        b = img[(y0 * w + x0 + 1) * 4 + ch]
        cc = img[((y0 + 1) * w + x0) * 4 + ch]
        e = img[((y0 + 1) * w + x0 + 1) * 4 + ch]
        out.append(int(a * (1 - fx) * (1 - fy) + b * fx * (1 - fy)
                       + cc * (1 - fx) * fy + e * fx * fy))
    return out


def render_key(texs, sect, key_id, ss=2):
    key = sect["key"][key_id]
    xs, ys = [], []
    layers = []
    for i in range(key["layer_set"], key["layer_set"] + key["layer_no"]):
        L = sect["layer"][i]
        if L["tex"] >= len(texs) or L["s2_id"] >= len(sect["quad"]):
            continue
        q = sect["quad"][L["s2_id"]]
        if L["flags"] & 0x02:      # 空 rect
            continue
        layers.append((L, q))
        xs += [p[0] for p in q["dst"]]
        ys += [p[1] for p in q["dst"]]
    if not layers:
        return None

    scale = 2
    pad = 8
    x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
    cw = int((x1 - x0) * scale) + pad * 2
    ch = int((y1 - y0) * scale) + pad * 2
    ox, oy = pad - x0 * scale, pad - y1 * scale   # y 向上：锚到画布左上
    canvas = bytearray(cw * ch * 4)

    for L, q in layers:
        tex = texs[L["tex"]]
        d0, d1, d2, d3 = q["dst"]
        u0, u1, u2, u3 = q["uv"]
        qx = [p[0] for p in q["dst"]]
        qy = [p[1] for p in q["dst"]]
        for Y in range(int(oy + min(qy) * scale), int(oy + max(qy) * scale) + 1):
            for X in range(int(ox + min(qx) * scale), int(ox + max(qx) * scale) + 1):
                acc = [0, 0, 0, 0]
                for sy in range(ss):
                    for sx in range(ss):
                        wx = (X + (sx + 0.5) / ss - ox) / scale
                        wy = (Y + (sy + 0.5) / ss - oy) / scale
                        pq = inv_bilinear(wx, wy, d0, d1, d2, d3)
                        if pq:
                            p, qq = pq
                            u = ((1 - p) * (1 - qq) * u0[0] + p * (1 - qq) * u1[0]
                                 + p * qq * u2[0] + (1 - p) * qq * u3[0])
                            v = ((1 - p) * (1 - qq) * u0[1] + p * (1 - qq) * u1[1]
                                 + p * qq * u2[1] + (1 - p) * qq * u3[1])
                            r, g, b, a = sample(tex, u, v)
                            acc[0] += r; acc[1] += g; acc[2] += b; acc[3] += a
                a = acc[3] // (ss * ss)
                if not a:
                    continue
                r, g, b = acc[0] // (ss * ss), acc[1] // (ss * ss), acc[2] // (ss * ss)
                di = (Y * cw + X) * 4
                if L["blend"] == 0:
                    ia = canvas[di + 3] / 255.0
                    na = a / 255.0
                    A = na + ia * (1 - na)
                    if A <= 0:
                        continue
                    canvas[di + 0] = int((r * na + canvas[di + 0] * ia * (1 - na)) / A)
                    canvas[di + 1] = int((g * na + canvas[di + 1] * ia * (1 - na)) / A)
                    canvas[di + 2] = int((b * na + canvas[di + 2] * ia * (1 - na)) / A)
                    canvas[di + 3] = int(A * 255)
                else:   # 1=加法@1/4，2=加法（6 暂归为加法）
                    k = 0.25 if L["blend"] == 1 else 1.0
                    na = a / 255.0 * k
                    canvas[di + 0] = min(255, int(canvas[di + 0] + r * na))
                    canvas[di + 1] = min(255, int(canvas[di + 1] + g * na))
                    canvas[di + 2] = min(255, int(canvas[di + 2] + b * na))
                    canvas[di + 3] = 255
    return cw, ch, bytes(canvas)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("mbs")
    ap.add_argument("--ftx", help="默认取同目录同名 .ftx")
    ap.add_argument("--obj", help="对象名（取其轨道第一个关键帧）")
    ap.add_argument("--key", type=int, help="直接指定 s6 关键帧 id")
    ap.add_argument("-o", dest="out", default="/tmp/mbs_preview.png")
    args = ap.parse_args()

    mbs_path = args.mbs
    ftx_path = args.ftx or os.path.splitext(mbs_path)[0] + ".ftx"
    texs = ftex_decode.decode_texture(open(ftx_path, "rb").read())
    sect = mbs_dump.parse_mbs(open(mbs_path, "rb").read(), mbs_path)["sect"]

    key_id = args.key
    if key_id is None:
        name = args.obj
        if name is None:
            main_objs = [o for o in sect["obj"] if o["main"]]
            name = (main_objs[0]["name"] if main_objs else sect["obj"][0]["name"])
        obj = next(o for o in sect["obj"] if o["name"] == name)
        tr = sect["track"][obj["track_id"]]
        t = sect["time"][tr["time_id"]]
        key_id = t["key_id"]
        print("object %r track %d -> time %d -> key %d (%d layers)"
              % (name, obj["track_id"], tr["time_id"], key_id,
                 sect["key"][key_id]["layer_no"]))

    out = render_key(texs, sect, key_id)
    if out is None:
        print("key %d has no drawable layers" % key_id)
        sys.exit(1)
    w, h, img = out
    ftex_decode.write_png(args.out, w, h, img)
    print("key %d (%ux%u) -> %s" % (key_id, w, h, args.out))


if __name__ == "__main__":
    main()
