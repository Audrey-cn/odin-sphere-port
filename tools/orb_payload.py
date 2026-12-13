#!/usr/bin/env python3
"""
orb_payload.py — .orb 路径表之后的舞台图（MAPSTAGE / PORTAL）解析（纯标准库）

实测结构（52/52 个 .orb 成立，见 docs/19-舞台与世界坐标.md）：

  0x10 u32 n          路径数
  0x14 u32 pool_end   路径池结束偏移（相对 0x10）
  0x18 u32[n]         路径偏移（相对 0x10）
  0x10+off char[]     路径，NUL 结尾
  pool_end 起         舞台图 payload：节点序列，节点步长 = 16 + size
      u32 kind        1=round 头  20=round 场景图头  21=MAPSTAGE  22=PORTAL
      u32 size        body 字节数
      body[size]
      8 bytes         节点尾。**kind 21/22 已证实这 8 字节是 payload 数据**
                      （可变长列表的末尾），不是固定元数据；kind 20 亦随文件变化，
                      暂按数据段对待。见 docs/19 §1。

  kind 21 MAPSTAGE（body 233..329 字节）
      +0x00 u32 subtype(2/3/4)      +0x04 u32 0
      +0x08 char[16] name           +0x18 u16 0
      +0x1a f32 x1,y1,x2,y2        舞台矩形（与 OSB stage_rect 常相等）
      +0x2a u8 标记、+0x2b u8 K、K×u16 扩展 id；之后是 65 字节固定块（含两个 f32 锚点，
      +0x13/+0x17/+0x19/+0x1b 四个 u16 分别引用 OSD/OSB/OEB/FMS 路径，ffff=无）
      再后是 5 条 12 字节槽记录，id 固定 0x07..0x0b
      char[16] 剧情消息表名（如 VEL_REST5 → msgsheet/DramaMsg_VEL_REST5.fms）
      48 字节 0；尾 = u16 C + C×(char[16]+4×u16) + u16 N + N×u16（N 为偶数）

  kind 22 PORTAL（body 103/111/119/127 字节）
      +0x1a f32 x,y（点 0）        +0x22 u16 link_index（0..4，语义未定）
      +0x24 char[16] 门户名         +0x34 char[16] 目标 MAPSTAGE（空=单向）
      +0x44 char[16] 目标门户        +0x54 起：23 字节头（首 u16 为标志）
      偏移 0 u16 portal_flags（0 普通 / 3 死端 / 1,2,4,5 少见）
      偏移 23 u16 C（额外点数），25 起 C×8 字节点，最后 u16 终止符
      （flags!=3 为 0xffff；flags==3 死端为 0..6 的小值，语义未定）

用法
  python3 -I tools/orb_payload.py <orb...> [-o data/work/orb_payload]
  python3 -I tools/orb_payload.py --selftest <orb...>
"""

import argparse
import glob
import json
import os
import struct
import sys

MAGIC = b"ORB\0"
BASE = 0x10
STEP_HEAD = 8
STEP_FOOT = 8


def u16(b, o):
    return struct.unpack_from("<H", b, o)[0]


def u32(b, o):
    return struct.unpack_from("<I", b, o)[0]


def f32(b, o):
    return struct.unpack_from("<f", b, o)[0]


def name_slot(b, o, size=16):
    """16 字节 NUL 结尾名字槽；无 NUL 或非可打印则返回 None。"""
    if o + size > len(b):
        return None
    raw = b[o:o + size]
    if b"\0" not in raw:
        return None
    s = raw.split(b"\0", 1)[0]
    if len(s) and all(32 <= c < 127 for c in s):
        return s.decode("latin1")
    return ""


def paths_of(d):
    n = u32(d, 0x10)
    pool_end = BASE + u32(d, 0x14)
    offs = [u32(d, 0x18 + 4 * i) for i in range(n)]
    paths = []
    for o in offs:
        st = BASE + o
        en = d.index(0, st)
        paths.append(d[st:en].decode("latin1"))
    return paths, pool_end


def nodes_of(pay):
    """节点序列；节点尾 8 字节作为 nd['trailer'] 返回，由各 kind 自行消费。"""
    nodes = []
    off = 0
    while off + STEP_HEAD <= len(pay):
        kind, size = struct.unpack_from("<II", pay, off)
        if off + STEP_HEAD + size + STEP_FOOT > len(pay):
            return None, "node_overrun@0x%x" % off
        body = pay[off + STEP_HEAD:off + STEP_HEAD + size]
        trailer = pay[off + STEP_HEAD + size:off + STEP_HEAD + size + STEP_FOOT]
        nodes.append({"abs": off, "kind": kind, "size": size,
                      "body": body, "trailer": trailer})
        off += STEP_HEAD + size + STEP_FOOT
    if off != len(pay):
        return None, "trailing@0x%x" % off
    return nodes, None


def slot_start(body):
    """MAPSTAGE 的 5 条槽记录：起始处连续 5 个 u32 = 7,8,9,10,11，步长 12。"""
    for st in range(0x2A, len(body) - 59):
        if all(u32(body, st + 12 * j) == 7 + j for j in range(5)):
            return st
    return None


def parse_mapstage(nd):
    body, trailer = nd["body"], nd["trailer"]
    st = slot_start(body)
    if st is None:
        return None, "no_slot_table"
    nm = name_slot(body, 8)
    if nm is None:
        return None, "bad_name"
    rect = [f32(body, 0x1A + 4 * i) for i in range(4)]
    if not all(v == v for v in rect):
        return None, "nan_rect"
    # V = 0x2a..slot：u8 标记 + u8 K + K×u16 + 65 字节固定块，见 docs/37。
    v = body[0x2A:st]
    if not (len(v) >= 67 and (len(v) - 67) % 2 == 0):
        return None, "bad_v"
    k = v[1]
    if v[0] not in (0, 1) or len(v) != 67 + 2 * k:
        return None, "bad_extra_id_count"
    extra_ids = [u16(v, 2 + 2 * i) for i in range(k)]
    block = v[2 + 2 * k:]
    if len(block) != 65:
        return None, "bad_block"
    anchor = [f32(block, 11), f32(block, 15)]
    # 文件路径池去重，不能按 .osd / .osb 的出现顺序推断舞台归属。
    path_indices = {}
    for ext, offset in (("osd", 0x13), ("osb", 0x17), ("oeb", 0x19), ("fms", 0x1b)):
        index = u16(block, offset)
        path_indices[ext] = index if index != 0xffff else None
    slots = []
    for j in range(5):
        o = st + 12 * j
        slots.append({"id": u32(body, o), "ref": u32(body, o + 4),
                      "flags": u32(body, o + 8)})
    # 名字槽 + 48 字节 0
    if any(body[st + 76:st + 124]):
        return None, "nonzero_pad"
    drama = name_slot(body, st + 60)
    if drama is None:
        return None, "bad_drama_slot"
    tail = body[st + 124:] + trailer
    c = u16(tail, 0)
    o = 2
    variants = []
    for _ in range(c):
        if o + 24 > len(tail):
            return None, "variant_overrun"
        vn = name_slot(tail, o)
        if vn is None:
            return None, "bad_variant_name"
        variants.append({"name": vn, "fields": list(struct.unpack_from("<4H", tail, o + 16))})
        o += 24
    if o + 2 > len(tail):
        return None, "no_id_count"
    n_id = u16(tail, o)
    o += 2
    if n_id % 2 or o + 2 * n_id != len(tail):
        return None, "id_list_len"
    ids = [u16(tail, o + 2 * i) for i in range(n_id)]
    return {
        "kind": 21, "name": nm,
        "subtype": u32(body, 0),
        "rect": {"x1": rect[0], "y1": rect[1], "x2": rect[2], "y2": rect[3]},
        "anchor": anchor,
        "path_indices": path_indices,
        "flags": list(block[:11]),
        "type_raw": u32(block, 29),
        "level_raw": u32(block, 33),
        "flag_2a": v[0], "extra_ids": extra_ids,
        "slots": slots,
        "drama_sheet": drama or None,
        "variants": variants,
        "ids": ids,
        "raw_offset": nd["abs"],
    }, None


def parse_portal(nd):
    body, trailer = nd["body"], nd["trailer"]
    if len(body) < 0x54 + 19:
        return None, "short_body"
    x, y = f32(body, 0x1A), f32(body, 0x1E)
    if not (x == x and y == y):
        return None, "nan_point"
    ptype = u16(body, 0x22)
    src = name_slot(body, 0x24)
    dst_stage = name_slot(body, 0x34)
    dst_portal = name_slot(body, 0x44)
    if src is None or dst_stage is None or dst_portal is None:
        return None, "bad_name_slot"
    rec = body[0x54:] + trailer
    flag = u16(rec, 0)
    c = u16(rec, 23)
    off = 25
    if off + 8 * c + 2 != len(rec):
        return None, "point_list_len"
    pts = [[x, y]]
    for i in range(c):
        px, py = struct.unpack_from("<ff", rec, off + 8 * i)
        if not (px == px and py == py):
            return None, "nan_point"
        pts.append([px, py])
    term = u16(rec, off + 8 * c)
    return {
        "kind": 22, "name": src, "portal_flags": flag,
        "link_index": ptype,
        "points": pts,
        "target_stage": dst_stage or None,
        "target_portal": dst_portal or None,
        "term": term,
        "raw_offset": nd["abs"],
    }, None


def parse_orb(path):
    d = open(path, "rb").read()
    if d[:4] != MAGIC:
        return None, "fail_magic"
    paths, pool_end = paths_of(d)
    if not (pool_end <= len(d)):
        return None, "fail_pool"
    pay = d[pool_end:]
    nodes, err = nodes_of(pay)
    if nodes is None:
        return None, err
    stages, portals, status = [], [], "ok"
    cur_stage = -1
    counts = {}
    for nd in nodes:
        counts[nd["kind"]] = counts.get(nd["kind"], 0) + 1
        if nd["kind"] == 21:
            rec, err = parse_mapstage(nd)
            if err:
                return None, "fail_kind21@0x%x:%s" % (nd["abs"], err)
            for ext, index in rec["path_indices"].items():
                if index is not None and (index >= len(paths) or
                                          not paths[index].lower().endswith("." + ext)):
                    return None, "fail_kind21@0x%x:invalid_%s_index_%d" % (nd["abs"], ext, index)
            stages.append(rec)
            cur_stage = len(stages) - 1
        elif nd["kind"] == 22:
            rec, err = parse_portal(nd)
            if err:
                return None, "fail_kind22@0x%x:%s" % (nd["abs"], err)
            rec["stage_index"] = cur_stage
            rec["stage_name"] = stages[cur_stage]["name"] if cur_stage >= 0 else None
            portals.append(rec)
        elif nd["kind"] not in (1, 20):
            status = "unknown_kind%d" % nd["kind"]
    if stages and portals and cur_stage < 0:
        status = "portal_without_stage"
    return {
        "schema": "orb-payload@1",
        "source": path,
        "path_count": len(paths),
        "payload_start": pool_end,
        "payload_len": len(pay),
        "node_counts": {str(k): v for k, v in sorted(counts.items())},
        "round_header_kind1": nodes[0]["body"].hex() if nodes and nodes[0]["kind"] == 1 else None,
        "scene_graph_header_kind20": nodes[1]["body"].hex() if len(nodes) > 1 and nodes[1]["kind"] == 20 else None,
        "stages": stages,
        "portals": portals,
        "status": status,
    }, ("ok" if status == "ok" else status)


def _scan_orbs(dump_root):
    return sorted(glob.glob(os.path.join(dump_root, "**", "*.orb"), recursive=True))


def selftest(files):
    """结构自检：失败即抛错。文件为空时自动扫 data/dump。"""
    if not files:
        files = _scan_orbs("data/dump")
    if not files:
        print("no .orb files found (pass paths or run from repo root)", file=sys.stderr)
        sys.exit(1)
    stats = {"files": 0, "nodes": 0, "stages": 0, "portals": 0, "failed": 0}
    kinds = {}
    for p in files:
        res, st = parse_orb(p)
        stats["files"] += 1
        if res is None:
            print("FAIL %s: %s" % (p, st), file=sys.stderr)
            stats["failed"] += 1
            continue
        stats["nodes"] += sum(res["node_counts"].values())
        stats["stages"] += len(res["stages"])
        stats["portals"] += len(res["portals"])
        for k, v in res["node_counts"].items():
            kinds[k] = kinds.get(k, 0) + v
        # 逐文件断言
        assert res["node_counts"].get("1") == 1, p
        assert res["node_counts"].get("20") == 1, p
        assert set(res["node_counts"]) <= {"1", "20", "21", "22"}, p
        for s in res["stages"]:
            assert [sl["id"] for sl in s["slots"]] == [7, 8, 9, 10, 11], p
            assert all(x == x for x in s["rect"].values()), p
            assert all(x == x for x in s["anchor"]), p
            assert s["drama_sheet"] is None or s["drama_sheet"].isascii(), p
        for pr in res["portals"]:
            assert pr["stage_index"] >= 0, p
            assert len(pr["points"]) >= 1, p
            assert pr["term"] == 0xFFFF or pr["portal_flags"] == 3, (p, pr["term"])
    assert stats["failed"] == 0, "parse failures"
    print("files: %d   nodes: %d   MAPSTAGE: %d   PORTAL: %d   failed: %d"
          % (stats["files"], stats["nodes"], stats["stages"],
             stats["portals"], stats["failed"]))
    print("kinds:", "  ".join("kind%s=%d" % kv for kv in sorted(kinds.items(), key=lambda x: int(x[0])))
          )
    print("selftest OK")


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("orb", nargs="*")
    ap.add_argument("-o", "--out", default="data/work/orb_payload")
    ap.add_argument("--selftest", action="store_true")
    args = ap.parse_args()
    if args.selftest:
        selftest(args.orb)
        return
    if not args.orb:
        ap.error("need .orb paths (or --selftest)")
    os.makedirs(args.out, exist_ok=True)
    status, nodes, stages, portals = {}, 0, 0, 0
    for path in args.orb:
        res, st = parse_orb(path)
        status[st] = status.get(st, 0) + 1
        if res is None:
            print("FAIL %s: %s" % (path, st), file=sys.stderr)
            continue
        nodes += sum(res["node_counts"].values())
        stages += len(res["stages"])
        portals += len(res["portals"])
        stem = os.path.splitext(os.path.basename(path))[0]
        with open(os.path.join(args.out, stem + ".json"), "w") as f:
            json.dump(res, f, ensure_ascii=False, indent=1)
    print("files: %d   nodes: %d   MAPSTAGE: %d   PORTAL: %d"
          % (len(args.orb), nodes, stages, portals))
    print("status:", "  ".join("%s=%d" % kv for kv in sorted(status.items())))
    print("output:", args.out)


if __name__ == "__main__":
    main()
