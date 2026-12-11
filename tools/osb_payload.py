#!/usr/bin/env python3
"""
osb_payload.py — .osb 表后 payload（关卡道具/灯光/传送点）解析（纯标准库）

实测结构（590/590 个 RE Stage .osb 成立，见 docs/12-osb-payload解析.md）：

  0x10+size 起是 payload，由定长节点序列构成，节点连续铺满到文件末尾：
      u32 kind      节点类型（实测 2..16）
      u32 size      body 字节数
      body[size]    载荷（名字、坐标、尾字段）
      8 bytes       尾部固定 8 字节（计入节点步长，不是下一个节点头）

  节点步长 = 16 + size。名字固定在 body+8 的 16 字节槽（NUL 结尾）。
  坐标字段位于 body+0x1a 起（4 字节 float），按 kind 解释：

      kind  含 义              body+0x1a 起
      2     文件头              非坐标（尾部是本文件矩形）
      5     舞台头              舞台矩形 x1,y1,x2,y2（置信中）
      6     环境/光照对象       3 个标量，无坐标对（语义未定）
      7     特效/氛围记录       subtype + 名字，无坐标
      8     地面/碰撞折线       x1,y1,x2,y2 线段
      9     场景道具            scaleX,scaleY,x,y
      10    事件/层锚点         x,y 点列，步长 20（语义未定）
      11    传送点 PORTAL      x1,y1,x2,y2 门线
      12-16 容器/引用/复合节点  15 号同 9 号布局，14 号无坐标

用法
  python3 -I tools/osb_payload.py <osb...> [-o data/work/osb_payload]
"""

import argparse
import json
import os
import struct
import sys

BASE = 0x10
HEAD = 8            # 节点头
FOOT = 8            # 节点尾（固定，计入步长）
NAME_OFF = 8        # body 内名字偏移
NAME_MAX = 16       # 名字槽长度
COORD_OFF = 0x1A    # body 内坐标字段偏移

KIND_LABEL = {
    2: "file_header", 5: "stage_header", 6: "environment", 7: "effect",
    8: "floor_segment", 9: "prop", 10: "event_anchor", 11: "portal",
    12: "container", 13: "container", 14: "container_ref",
    15: "container_prop", 16: "container",
}


def f32(body, off):
    return struct.unpack_from("<f", body, off)[0]


def node_name(body):
    if len(body) < NAME_OFF + 2:
        return None
    raw = body[NAME_OFF:NAME_OFF + NAME_MAX]
    if b"\0" not in raw:  # 名字槽固定 16 字节且必有 NUL；否则不是名字
        return None
    raw = raw.split(b"\0", 1)[0]
    if not (1 <= len(raw) <= NAME_MAX and all(32 <= c < 127 for c in raw)):
        return None
    return raw.decode("latin1")


def known_ranges(kind, npts=0):
    """已解释字段的 body 内区间，其余非零字节作为未知字段导出。"""
    r = [(NAME_OFF, NAME_OFF + NAME_MAX)]
    if kind in (8, 9, 11, 15):
        r.append((COORD_OFF, COORD_OFF + 16))
    elif kind == 6:
        r.append((COORD_OFF, COORD_OFF + 12))
    elif kind == 10:
        for i in range(npts):
            a = COORD_OFF + i * 20
            r.append((a, a + 8))
    elif kind == 7:
        r.append((0, 4))
    return r


def unknown_runs(body, ranges):
    mask = bytearray(len(body))
    for a, b in ranges:
        for i in range(max(0, a), min(len(body), b)):
            mask[i] = 1
    runs, i = [], 0
    while i < len(body):
        if mask[i] or body[i] == 0:
            i += 1
            continue
        j = i
        while j < len(body) and not mask[j] and body[j] != 0:
            j += 1
        chunk = body[i:j]
        runs.append({"off": i, "bytes": chunk[:12].hex(),
                     "len": len(chunk)})
        i = j
    return runs[:6]


def coords_for(kind, body):
    n = len(body)
    if kind == 9 or kind == 15:
        if n < COORD_OFF + 16:
            return None
        return {"type": "transform",
                "scale": [f32(body, COORD_OFF), f32(body, COORD_OFF + 4)],
                "pos": [f32(body, COORD_OFF + 8), f32(body, COORD_OFF + 12)]}
    if kind == 8 or kind == 11:
        if n < COORD_OFF + 16:
            return None
        return {"type": "segment",
                "a": [f32(body, COORD_OFF), f32(body, COORD_OFF + 4)],
                "b": [f32(body, COORD_OFF + 8), f32(body, COORD_OFF + 12)]}
    if kind == 10:
        npts = 0
        while COORD_OFF + npts * 20 + 8 <= n:
            npts += 1
        pts = []
        for i in range(npts):
            a = COORD_OFF + i * 20
            x, y = f32(body, a), f32(body, a + 4)
            if x != x or y != y:  # NaN 点（实测存在）
                continue
            pts.append([x, y])
        return {"type": "points", "points": pts} if pts else None
    return None


def confidence(kind, coords):
    if coords is None:
        return "none"
    if kind in (8, 9, 11):
        return "high"
    return "medium"


def parse_file(path):
    data = open(path, "rb").read()
    if data[:4] != b"OSB\0":
        return None, "fail_magic"
    _count, size = struct.unpack_from("<II", data, BASE)
    start = BASE + size
    if not (8 <= start <= len(data)):
        return None, "fail_table"
    payload = data[start:]
    nodes, off = [], 0
    while off + HEAD <= len(payload):
        kind, n = struct.unpack_from("<II", payload, off)
        if off + HEAD + n + FOOT > len(payload):
            return None, "fail_node_overrun@0x%x" % off
        body = payload[off + HEAD:off + HEAD + n]
        nodes.append({"abs": start + off, "kind": kind, "size": n, "body": body})
        off += HEAD + n + FOOT
    if off != len(payload):
        return None, "fail_trailing@0x%x" % off

    stage, floors, records = None, [], []
    kinds = {}
    for nd in nodes:
        kinds[nd["kind"]] = kinds.get(nd["kind"], 0) + 1
        coords = coords_for(nd["kind"], nd["body"])
        if nd["kind"] == 5 and coords is None:
            v = [f32(nd["body"], COORD_OFF + 4 * i) for i in range(4)]
            if all(x == x for x in v):
                stage = {"x1": min(v[0], v[2]), "x2": max(v[0], v[2]),
                         "y1": min(v[1], v[3]), "y2": max(v[1], v[3]),
                         "confidence": "medium",
                         "offsets": [COORD_OFF + 4 * i for i in range(4)]}
        if nd["kind"] == 8 and coords:
            floors.append({"raw_offset": nd["abs"],
                           "a": coords["a"], "b": coords["b"]})
        name = node_name(nd["body"])
        if name:
            npts = 0
            if nd["kind"] == 10:
                while COORD_OFF + npts * 20 + 8 <= len(nd["body"]):
                    npts += 1
            records.append({
                "name": name,
                "kind": nd["kind"],
                "kind_label": KIND_LABEL.get(nd["kind"], "unknown"),
                "raw_offset": nd["abs"],
                "payload_offset": nd["abs"] - start,
                "coords": coords,
                "confidence": confidence(nd["kind"], coords),
                "unknown": unknown_runs(
                    nd["body"], known_ranges(nd["kind"], npts)),
            })

    out = {
        "source": path,
        "payload": {"start": start, "len": len(payload),
                    "nodes": len(nodes), "kinds": kinds},
        "stage_rect": stage,
        "floors": floors,
        "records": records,
    }
    return out, ("ok" if records else "ok_no_named")


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("osb", nargs="+")
    ap.add_argument("-o", "--out", default="data/work/osb_payload")
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)

    status, named, with_coords = {}, 0, 0
    by_kind, floor_total, payload_total = {}, 0, 0
    for path in args.osb:
        res, st = parse_file(path)
        status[st] = status.get(st, 0) + 1
        if res is None:
            print("FAIL %s: %s" % (path, st), file=sys.stderr)
            continue
        stem = os.path.splitext(os.path.basename(path))[0]
        with open(os.path.join(args.out, stem + ".json"), "w") as f:
            json.dump(res, f, ensure_ascii=False, indent=1)
        named += len(res["records"])
        with_coords += sum(1 for r in res["records"] if r["coords"])
        for r in res["records"]:
            by_kind[r["kind"]] = by_kind.get(r["kind"], 0) + 1
        floor_total += len(res["floors"])
        payload_total += res["payload"]["len"]

    failed = sum(v for k, v in status.items() if k.startswith("fail"))
    print("files: %d   payload bytes: %d" % (len(args.osb), payload_total))
    print("status:", "  ".join("%s=%d" % kv for kv in sorted(status.items())))
    print("failed: %d" % failed)
    print("named records: %d   with coordinates: %d" % (named, with_coords))
    print("named by kind:", "  ".join("kind%d=%d" % kv for kv in sorted(by_kind.items())))
    print("floor segments: %d" % floor_total)
    print("output:", args.out)


if __name__ == "__main__":
    main()
