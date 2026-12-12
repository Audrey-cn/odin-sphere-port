#!/usr/bin/env python3
"""
bake_characters.py — 批量烘焙未入 web 的主角与首批战斗敌人

调用 tools/web_bake.py 的既有流程（MBS sa 轨道 + 同名 FTEX → PNG/JSON），
每个 rig 产出 data/web/<id>/<id>.json + tex*.png，并生成独立清单
data/web/characters_manifest.json（不碰 data/web/manifest.json）。

源选择
    ORSD 平目录优先（与 tools/bake_all.py 的选择一致），同时存在
    Odin2_RE/Character/RESD_<rig>.mbs 时记为 alternate 并各自记录 SHA-256
    （docs/18 风险 2：双源 SHA 不同，必须锁源）。RE-only rig 不受支持：
    web_bake 需要与 mbs 同目录同名的 .ftx，而 RE 侧是 SD_<rig>.ftx。

用法
    python3 -I tools/bake_characters.py                    # 全部
    python3 -I tools/bake_characters.py --only cornelius,axeknight
    python3 -I tools/bake_characters.py --selftest
"""

import argparse
import datetime
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mbs_dump
import web_bake
from scene_library import sha256_file

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ORSD = os.path.join(ROOT, "data/dump/cpk/Odin2_ORSD")
RE_CH = os.path.join(ROOT, "data/dump/cpk/Odin2_RE/Character")
WEB = os.path.join(ROOT, "data/web")
MANIFEST = os.path.join(WEB, "characters_manifest.json")
SCHEMA = "odin-sphere-port/characters@1"

# role/class_id 取自 docs/14 §3.6；class_id=None 表示该 rig 未落在 1–39 的
# 名字映射（docs/14 §八 class 40+ 未解），不是“没有 class”。
RIGS = [
    # ---- 5 名主角（Gwendolyn 已在 data/web/gwen）
    {"id": "cornelius", "role": "player", "rig": "Pooka01", "class_id": None,
     "note": "Cornelius 的 Pooka 战斗形态；CorneliusH.mbs 是 DramaObj 演出 rig（无 ATTACK/JUMP）",
     "anims": {"IDLE": "STAND_A", "WALK": "MOVE_1", "ATTACK": "ATTACK_1",
               "ATTACK2": "ATTACK_2", "ATTACK3": "ATTACK_3",
               "HURT": "KNOCKBACK", "JUMP": "JUMP_A_1", "GUARD": "GUARD"}},
    {"id": "mercedes", "role": "player", "rig": "Mercedes", "class_id": 18,
     "anims": {"IDLE": "STAND_A", "WALK": "MOVE_1", "ATTACK": "ATTACK_A_1",
               "ATTACK2": "ATTACK_B_1", "ATTACK3": "ATTACK_C_1",
               "HURT": "KNOCKBACK_STAND_A", "JUMP": "JUMP_1", "GUARD": "GUARD"}},
    {"id": "oswald", "role": "player", "rig": "Oswald", "class_id": 20,
     "anims": {"IDLE": "STAND", "WALK": "MOVE_1", "ATTACK": "ATTACK_1",
               "ATTACK2": "ATTACK_2", "ATTACK3": "ATTACK_3",
               "HURT": "KNOCKBACK", "JUMP": "JUMP_1", "GUARD": "GUARD"}},
    {"id": "velvet", "role": "player", "rig": "Velbet", "class_id": None,
     "note": "Velbet.mbs 是 Velvet 本体 rig（纹理 SD_Velbet 为人形）；Pooka01 不是 Velvet",
     "anims": {"IDLE": "STAND", "WALK": "MOVE_1", "ATTACK": "ATTACK_1",
               "ATTACK2": "ATTACK_2", "ATTACK3": "ATTACK_3",
               "HURT": "KNOCKBACK", "JUMP": "JUMP_1", "GUARD": "GUARD"}},

    # ---- 首批战斗敌人（Brigand/ElfKnight/Salamanoid 已在 data/web）
    {"id": "axeknight", "role": "enemy", "rig": "Axeknight", "class_id": 2,
     "anims": {"IDLE": "IDLE_A", "WALK": "MOVE", "ATTACK": "ATTACK_A1",
               "ATTACK2": "ATTACK_B1", "HURT": "KNOCKBACK", "DIE": "DIE"}},
    {"id": "berserker", "role": "enemy", "rig": "Berserker", "class_id": 3,
     "anims": {"IDLE": "IDLE_A", "WALK": "MOVE_A", "ATTACK": "ATTACK_A",
               "ATTACK2": "ATTACK_B", "HURT": "KNOCKBACK", "DIE": "DIE"}},
    {"id": "valkyie", "role": "enemy", "rig": "Valkyie", "class_id": 31,
     "anims": {"IDLE": "STAND_A", "WALK": "MOVE", "ATTACK": "ATTACK_A_A",
               "ATTACK2": "ATTACK_B_A", "HURT": "KNOCKBACK_A",
               "GUARD": "GUARD", "DIE": "DIE"}},
    {"id": "warrior", "role": "enemy", "rig": "Warrior", "class_id": 33,
     "anims": {"IDLE": "IDLE", "WALK": "MOVE", "ATTACK": "ATTACK_1_A",
               "ATTACK2": "ATTACK_2", "HURT": "KNOCKBACK",
               "GUARD": "GUARD", "DIE": "DIE_1_A"}},
    {"id": "grizzly", "role": "enemy", "rig": "Grizzly", "class_id": None,
     "note": "class 1–39 无名字映射，疑 docs/14 未解的 34",
     "anims": {"IDLE": "IDLE", "WALK": "MOVE", "ATTACK": "ATTACK_1",
               "ATTACK2": "ATTACK_2", "HURT": "KNOCKBACK", "DIE": "DIE"}},
    {"id": "elfhunter", "role": "enemy", "rig": "Elfhunter", "class_id": 8,
     "anims": {"IDLE": "Z_IDLE", "WALK": "Z_MOVE", "ATTACK": "Z_ATTACK_1",
               "ATTACK2": "Z_ATTACK_2_A", "HURT": "Z_KNOCKBACK",
               "DIE": "Z_DIE_1"}},
    {"id": "geist", "role": "enemy", "rig": "Geist", "class_id": 12,
     "anims": {"IDLE": "STAND", "WALK": "WALK", "ATTACK": "ATTACK",
               "ATTACK2": "SHOT_1", "HURT": "KNOCKBACK", "DIE": "DEATH"}},
    {"id": "mage", "role": "enemy", "rig": "Mage", "class_id": 28,
     "anims": {"IDLE": "IDLE_A", "WALK": "MOVE_A", "ATTACK": "MAGIC_A_1",
               "ATTACK2": "MAGIC_B_1", "HURT": "KNOCKBACK", "DIE": "DIE"}},
    {"id": "gargoyle", "role": "enemy", "rig": "Gargoyle", "class_id": None,
     "anims": {"IDLE": "IDLE_A", "WALK": "MOVE_A_1", "ATTACK": "FIRE_A",
               "ATTACK2": "FIREBALL_1", "HURT": "IMPACT_1", "DIE": "DIE"}},
    {"id": "redcaps", "role": "enemy", "rig": "RedCaps", "class_id": None,
     "anims": {"IDLE": "IDLE_A_01", "WALK": "MOVE_01", "ATTACK": "ATTACK_A",
               "ATTACK2": "DAGGER_A", "HURT": "KNOCKBACK", "DIE": "DIE"}},
]


def rel(path):
    return os.path.relpath(path, ROOT)


def locate(rig):
    """返回 (mbs, ftx, alt_mbs, alt_ftx)；ORSD 优先，候选各自独立存在。"""
    om = os.path.join(ORSD, rig + ".mbs")
    ot = os.path.join(ORSD, rig + ".ftx")
    rm = os.path.join(RE_CH, "RESD_" + rig + ".mbs")
    rt = os.path.join(RE_CH, "SD_" + rig + ".ftx")
    if os.path.isfile(om):
        return om, ot, (rm if os.path.isfile(rm) else None), (rt if os.path.isfile(rt) else None)
    return rm, rt, None, None


def bake_one(spec):
    mbs, ftx, alt_mbs, alt_ftx = locate(spec["rig"])
    if not os.path.isfile(mbs):
        raise RuntimeError("rig source not found: %s.mbs" % spec["rig"])
    if not os.path.isfile(ftx):
        raise RuntimeError(
            "no sibling texture %s (RE-only rig unsupported by web_bake)"
            % rel(ftx))

    objs = {o["name"] for o in mbs_dump.parse_mbs(
        open(mbs, "rb").read(), mbs)["sect"]["obj"]}
    resolved, missing = [], []
    for key, obj in spec["anims"].items():
        if obj in objs:
            resolved.append((key, obj))
        else:
            missing.append(key)
    if not resolved:
        raise RuntimeError("none of the mapped actions exist in %s" % spec["rig"])

    out_dir = os.path.join(WEB, spec["id"])
    web_bake.bake(mbs, resolved, out_dir, spec["id"])
    bundle = os.path.join(out_dir, spec["id"] + ".json")
    data = json.load(open(bundle))

    tex_files = [t["file"] for t in data["textures"] if t]
    nbytes = os.path.getsize(bundle) + sum(
        os.path.getsize(os.path.join(out_dir, f)) for f in tex_files)
    actions = {k: {"frames": a["frames"], "segs": len(a["segs"])}
               for k, a in data["anims"].items()}

    entry = {
        "id": spec["id"], "role": spec["role"], "dir": rel(out_dir),
        "rig": spec["rig"], "class_id": spec["class_id"],
        "source_mbs": rel(mbs), "source_mbs_sha256": sha256_file(mbs),
        "source_ftx": rel(ftx), "source_ftx_sha256": sha256_file(ftx),
        "actions": actions,
        "actions_count": len(actions),
        "frames_total": sum(a["frames"] for a in data["anims"].values()),
        "missing_actions": missing,
        "textures": len(tex_files),
        "bytes": nbytes,
        "tracks_in_mbs": len(objs),
    }
    if alt_mbs:
        entry["alternate_mbs"] = rel(alt_mbs)
        entry["alternate_mbs_sha256"] = sha256_file(alt_mbs)
    if alt_ftx:
        entry["alternate_ftx"] = rel(alt_ftx)
        entry["alternate_ftx_sha256"] = sha256_file(alt_ftx)
    if spec.get("note"):
        entry["note"] = spec["note"]
    return entry


def selftest():
    ids = [r["id"] for r in RIGS]
    assert len(ids) == len(set(ids)), "duplicate ids: %s" % ids
    assert all(r["anims"] for r in RIGS), "rig without actions"
    if not os.path.isdir(ORSD):
        print("SELFTEST: registry only (no data/dump/cpk/Odin2_ORSD)")
        return 0
    checked = 0
    for spec in RIGS:
        mbs, ftx, _, _ = locate(spec["rig"])
        if not os.path.isfile(mbs) or not os.path.isfile(ftx):
            raise AssertionError("%s: missing source %s" % (spec["id"], mbs))
        objs = {o["name"] for o in mbs_dump.parse_mbs(
            open(mbs, "rb").read(), mbs)["sect"]["obj"]}
        missing = [k for k, o in spec["anims"].items() if o not in objs]
        assert len(missing) < len(spec["anims"]), "%s: no mapped action" % spec["id"]
        checked += 1
    print("SELFTEST: PASS (%d rigs, %d sources resolved)" % (len(RIGS), checked))
    return 0


def main():
    ap = argparse.ArgumentParser(description="batch bake characters")
    ap.add_argument("--only", help="逗号分隔的 id 子集")
    ap.add_argument("--selftest", action="store_true")
    args = ap.parse_args()
    if args.selftest:
        return selftest()

    wanted = None
    if args.only:
        wanted = {s.strip() for s in args.only.split(",") if s.strip()}
        unknown = wanted - {r["id"] for r in RIGS}
        if unknown:
            raise SystemExit("unknown id(s): %s" % ", ".join(sorted(unknown)))
    specs = [r for r in RIGS if wanted is None or r["id"] in wanted]

    os.makedirs(WEB, exist_ok=True)
    entries, failures = [], []
    for spec in specs:
        print("== %s (%s <- %s)" % (spec["id"], spec["role"], spec["rig"]))
        try:
            entries.append(bake_one(spec))
        except (OSError, ValueError, RuntimeError, SystemExit) as e:
            failures.append({"id": spec["id"], "error": str(e)})
            print("  FAILED: %s" % e)

    manifest = {
        "schema": SCHEMA,
        "generated": datetime.datetime.now().isoformat(timespec="seconds"),
        "source_policy": "ORSD 平目录优先；RE/Character/RESD_*.mbs 记为 alternate 并各自锁 SHA-256",
        "characters": entries,
        "failures": failures,
        "summary": {"requested": len(specs), "baked": len(entries),
                    "failed": len(failures)},
    }
    with open(MANIFEST, "w") as fp:
        json.dump(manifest, fp, ensure_ascii=False, indent=1)
    print("SUMMARY: requested=%d baked=%d failed=%d -> %s"
          % (len(specs), len(entries), len(failures), rel(MANIFEST)))
    for f in failures:
        print("  FAIL %s: %s" % (f["id"], f["error"]))
    return 0 if not failures else 1


if __name__ == "__main__":
    sys.exit(main())
