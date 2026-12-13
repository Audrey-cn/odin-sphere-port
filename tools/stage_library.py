#!/usr/bin/env python3
"""
stage_library.py — 把 kind9 整关场景接入 data/web/scenes（非破坏）

不改动现有 469 个场景目录（其中 464 个与 data/work/bake_all 硬链接），
新场景落为 data/web/scenes/k9_<dir>/ 并生成 data/web/scenes/stage_manifest.json。
Area30 保留旧目录：它是唯一带 objective/exits 的 scene@2 手工关。

用法：
  python3 -I tools/osb_stage_scene.py --all --workers 6
  python3 -I tools/stage_library.py
"""

import datetime
import json
import os
import shutil
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STAGE = os.path.join(ROOT, "data/work/stage_scenes")
WEB = os.path.join(ROOT, "data/web/scenes")
OLD_MANIFEST = os.path.join(WEB, "manifest.json")
NEW_MANIFEST = os.path.join(WEB, "stage_manifest.json")
REPORT = os.path.join(STAGE, "build_report.json")
KEEP_OLD = {"Area30", "area04_a04", "area10_05"}   # Area30 有剧情数据；另两个无 OSB 源
SCHEMA = "odin-sphere-port/stage-library@1"


def link_tree(src, dst):
    os.makedirs(dst, exist_ok=True)
    n = 0
    for fn in sorted(os.listdir(src)):
        if not fn.endswith((".json", ".png")):
            continue
        s, d = os.path.join(src, fn), os.path.join(dst, fn)
        if os.path.exists(d):
            os.unlink(d)
        try:
            os.link(s, d)
        except OSError:
            shutil.copy2(s, d)
        n += 1
    return n


def entry(doc, dirname, old, nfiles):
    quads = sum(len(L.get("quads") or []) for L in (doc.get("layers") or []))
    return {
        "id": doc.get("id") or dirname,
        "dir": dirname,
        "origin": "kind9-stage",
        "schema": doc.get("schema"),
        "family": old.get("family") if old else None,
        "rounds": old.get("rounds") if old else [],
        "source": doc.get("source"),
        "bounds": doc.get("bounds"),
        "ground_y": doc.get("ground_y", 0),
        "has_platforms": bool(doc.get("platforms")),
        "platform_count": len(doc.get("platforms") or []),
        "has_spawns": bool(doc.get("spawns")),
        "spawn_count": len(doc.get("spawns") or []),
        "has_portals": bool(doc.get("portals")),
        "portal_count": len(doc.get("portals") or []),
        "layers": len(doc.get("layers") or []),
        "quads": quads,
        "textures": len(doc.get("textures") or []),
        "files": nfiles,
    }


def build():
    if not os.path.isfile(REPORT):
        raise SystemExit("先跑 tools/osb_stage_scene.py --all（缺 build_report.json）")
    report = json.load(open(REPORT))
    old = json.load(open(OLD_MANIFEST))
    old_by_id = {s["id"]: s for s in old.get("scenes", [])}
    keep_lc = {k.lower() for k in KEEP_OLD}
    scenes, nfiles, k9_ids = [], 0, set()
    # report 的 id 可能是旧目录名或 k9_* 派生名：按 scene.json id/目录名解析到工作目录
    work = {}
    for d in sorted(os.listdir(STAGE)):
        j = os.path.join(STAGE, d, "scene.json")
        if not os.path.isfile(j):
            continue
        work[d.lower()] = os.path.join(STAGE, d)
        doc_id = (json.load(open(j)).get("id") or "").lower()
        if doc_id:
            work.setdefault(doc_id, os.path.join(STAGE, d))
    for r in report["results"]:
        if not r["ok"] or r["id"].lower() in keep_lc:
            continue
        rid = r["id"].lower()
        if rid not in work and rid.startswith("k9_"):
            rid = rid[3:]
        src = work.get(rid) or os.path.join(STAGE, r["id"])
        dst = os.path.join(WEB, "k9_" + os.path.basename(src))
        nf = link_tree(src, dst)
        nfiles += nf
        doc = json.load(open(os.path.join(dst, "scene.json")))
        k9_ids.add(doc.get("id") or r["id"])
        scenes.append(entry(doc, os.path.basename(dst), old_by_id.get(doc.get("id")), nf))
    # 未重建成功 / 特意保留的旧场景原样留在库里
    kept = [old_by_id[k] for k in sorted(old_by_id) if k not in k9_ids]
    scenes.extend(kept)
    scenes.sort(key=lambda s: s["id"].lower())
    counts = {
        "scenes": len(scenes),
        "kind9_scenes": len(scenes) - len(kept),
        "kept_old": len(kept),
        "failed": report.get("failed", 0),
        "layers": sum(s.get("layers") or 0 for s in scenes),
        "quads": sum(s.get("quads") or 0 for s in scenes),
        "spawns": sum(s.get("spawn_count") or 0 for s in scenes),
        "platforms": sum(s.get("platform_count") or 0 for s in scenes),
        "linked_files": nfiles,
    }
    out = {
        "schema": SCHEMA,
        "generated_at": datetime.datetime.now(datetime.timezone.utc)
                        .strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source_report": "data/work/stage_scenes/build_report.json",
        "source_manifest": "data/web/scenes/manifest.json",
        "counts": counts,
        "scenes": scenes,
    }
    write_manifest(out)
    print("STAGE LIBRARY: %(scenes)d scenes (%(kind9_scenes)d kind9 + %(kept_old)d kept), "
          "%(layers)d layers, %(quads)d quads, %(spawns)d spawns, %(platforms)d platforms"
          % counts)
    return out


def write_manifest(doc):
    tmp = NEW_MANIFEST + ".tmp"
    with open(tmp, "w", encoding="utf-8") as stream:
        json.dump(doc, stream, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, NEW_MANIFEST)


def refresh_portals():
    """Refresh metadata only. Do not unlink or rebuild any scene files."""
    manifest = json.load(open(NEW_MANIFEST))
    assert manifest["schema"] == SCHEMA
    count = changed = 0
    for s in manifest["scenes"]:
        if s.get("origin") != "kind9-stage":
            continue
        doc = json.load(open(os.path.join(WEB, s["dir"], "scene.json")))
        assert doc["id"] == s["id"]
        n = len(doc.get("portals") or [])
        changed += int(s.get("portal_count") != n or s.get("has_portals") != bool(n))
        count += n
        s.update(has_portals=bool(n), portal_count=n)
    if changed:
        write_manifest(manifest)
    print("Updated %d scene entries, %d kind9 portals" % (changed, count))


def verify():
    m = json.load(open(NEW_MANIFEST))
    assert m.get("schema") == SCHEMA
    scenes = m["scenes"]
    ids = [s["id"] for s in scenes]
    dirs = [s["dir"] for s in scenes]
    assert len(ids) == len(set(ids)), "场景 id 重复"
    assert len(dirs) == len(set(dirs)), "场景目录重复"
    for s in scenes:
        d = os.path.join(WEB, s["dir"], "scene.json")
        assert os.path.isfile(d), "缺 scene.json: " + d
        doc = json.load(open(d))
        if s.get("origin") == "kind9-stage":
            n = len(doc.get("portals") or [])
            assert s.get("has_portals") == bool(n) and s.get("portal_count") == n, s["id"]
        b = doc.get("bounds", {})
        assert b.get("x2", 0) > b.get("x1", 0), s["id"]
        assert b.get("y_top", 1) < b.get("y_bottom", 0), s["id"]
        for t in doc.get("textures") or []:
            assert os.path.isfile(os.path.join(WEB, s["dir"], t["file"])), (s["id"], t["file"])
    old = {s["id"]: s for s in json.load(open(OLD_MANIFEST))["scenes"]}
    assert set(old) - set(ids) == set(), "旧场景未全部覆盖"
    print("VERIFY: %d scenes, ids unique, textures present, old ids covered" % len(scenes))


def main():
    if sys.argv[1:] == ["--verify"]:
        verify()
    elif sys.argv[1:] == ["--refresh-portals"]:
        refresh_portals()
    elif len(sys.argv)>1:
        raise SystemExit("usage: stage_library.py [--verify | --refresh-portals]")
    else:
        build()


if __name__ == "__main__":
    main()
