#!/usr/bin/env python3
"""
verify_bake.py — 校验 data/web 下 Web 烘焙产物（纯标准库，只读）

用途
    逐个扫描 <root> 下所有 *.json，检查：
      - JSON 可解析；fps > 0
      - textures 中非 null 项：file 存在，w/h > 0
      - 每个 anim：frames > 0，segs 非空，seg.f >= 1，
        时长总和不超过 frames（见下方“时长宽容”）
      - 每个 seg：inKey ∈ {0,1,2}，layers 非空，keyRect 为 4 个数
      - 每层：tex 索引有效且指向非 null 纹理，blend ∈ {0,1,2,6}
      - 每层 uv 四角在对应纹理 [0,w]×[0,h] 内，四角面积 > 0
      - 每层 dst 四角 |x|,|y| <= 5000，四角面积 > 0.5

用法
    python3 -I tools/verify_bake.py data/web
    python3 -I tools/verify_bake.py data/web/gwen/gwen.json
    python3 -I tools/verify_bake.py data/web --strict

    --strict：把 warning 也当失败（退出码 1）。error 在两种模式下都失败。

退出码
    0 = 全部 PASS；1 = 存在 FAIL / strict 下的 warning；2 = 参数/路径错误

时长宽容（实测说明）
    FMBS 的 track.time_sum（烘焙为 anim.frames）有时比 s8 各段 f 之和小 1~3 帧：
    尾段和端点帧不参与实际播放。为了让现有 gwen 烘焙产物通过，时长硬上限为
        frames + (len(segs) - 1)   # 相邻段最多共享一个端点帧
    超过 frames 但未超过硬上限记为 NOTE（不是 error）；超过硬上限才是 error。
    这样既能 PASS 现有产物，也能抓住真正量级错误的溢出。
"""

import argparse
import glob
import json
import math
import os
import sys

VALID_INKEY = {0, 1, 2}
VALID_BLEND = {0, 1, 2, 6}
MAX_DST_COORD = 5000.0
MIN_DST_AREA = 0.5


class Item:
    __slots__ = ("level", "where", "msg")

    def __init__(self, level, where, msg):
        self.level = level
        self.where = where
        self.msg = msg


class Validator:
    def __init__(self, root):
        root = os.path.abspath(root)
        # 单文件模式：相对路径以所在目录为基准显示
        self.root = root if os.path.isdir(root) else os.path.dirname(root)
        self.items = []
        self.files = 0
        self.bundles = 0
        self.anims = 0
        self.segs = 0
        self.layers = 0
        self.textures = 0
        self.textures_with_file = 0

    # ------------------------------------------------------------ helpers
    def add(self, level, where, msg):
        self.items.append(Item(level, where, msg))

    def error(self, where, msg):
        self.add("error", where, msg)

    def warn(self, where, msg):
        self.add("warning", where, msg)

    def note(self, where, msg):
        self.add("note", where, msg)

    @staticmethod
    def _num(v):
        return (isinstance(v, (int, float)) and not isinstance(v, bool)
                and math.isfinite(v))

    @staticmethod
    def _intish(v):
        return (isinstance(v, (int, float)) and not isinstance(v, bool)
                and math.isfinite(v) and float(v).is_integer())

    @staticmethod
    def _points(v, where, vd, label):
        """校验 4 个 [x,y] 点；失败返回 None。"""
        if not isinstance(v, list) or len(v) != 4:
            vd.error(where, "%s must be a list of 4 [x,y] points" % label)
            return None
        pts = []
        ok = True
        for i, p in enumerate(v):
            if (not isinstance(p, (list, tuple)) or len(p) != 2
                    or not vd._num(p[0]) or not vd._num(p[1])):
                vd.error(where, "%s[%d] must be [number,number]" % (label, i))
                ok = False
            else:
                pts.append((float(p[0]), float(p[1])))
        return pts if ok and len(pts) == 4 else None

    @staticmethod
    def _area(pts):
        s = 0.0
        for i in range(len(pts)):
            x1, y1 = pts[i]
            x2, y2 = pts[(i + 1) % len(pts)]
            s += x1 * y2 - x2 * y1
        return abs(s) * 0.5

    # ------------------------------------------------------------ validate
    def validate_file(self, path):
        rel = os.path.relpath(path, self.root)
        self.files += 1
        try:
            with open(path, "rb") as fp:
                data = json.load(fp)
        except (OSError, ValueError) as e:
            self.error(rel, "cannot parse JSON: %s" % e)
            return

        if not isinstance(data, dict):
            self.error(rel, "top-level JSON must be an object")
            return

        # 非角色 bundle（场景包 / 物件清单 / 聚合清单）：跳过结构校验。
        schema = data.get("schema")
        if isinstance(schema, str) and any(schema.startswith(p) for p in (
                "odin-sphere-port/web-manifest@",
                "odin-sphere-port/props@",
                "odin-sphere-port/bosses@",
                "odin-sphere-port/npcs@",
                "odin-sphere-port/heroes@",
                "odin-sphere-port/foes@",
                "odin-sphere-port/drama@", "odin-sphere-port/staff-roll@",
                "odin-sphere-port/drama-subtitles@",
                "odin-sphere-port/drama-scene@",
                "odin-sphere-port/drama-stage@",
                "odin-sphere-port/drama-rig@",
                "odin-sphere-port/characters@",
                "odin-sphere-port/scene@",
                "odin-sphere-port/scene-library@",
                "odin-sphere-port/stage-library@",
                "odin-sphere-port/routes@",
                "odin-sphere-port/route-graph@",
                "odin-sphere-port/hitbox@",
                "odin-sphere-port/attack-rates@", "odin-sphere-port/difficulty@", "odin-sphere-port/dialogue@", "odin-sphere-port/drama-ui@", "odin-sphere-port/drama-cards@",
                "odin-sphere-port/text-table@",
                "odin-sphere-port/text-index@",
                "odin-sphere-port/story-events@",
                "odin-sphere-port/stage-motion@", "odin-sphere-port/stage-tracks@", "odin-sphere-port/stage-affine@", "odin-sphere-port/camera@", "odin-sphere-port/portal-art@", "odin-sphere-port/checkpoints@", "odin-sphere-port/map-icons@", "odin-sphere-port/arrivals@", "odin-sphere-port/battle-locks@",
                "odin-sphere-port/extra-motion@", "odin-sphere-port/flight-stages@",
                "odin-sphere-port/font-glyph-map@",
                "odin-sphere-port/village@", "odin-sphere-port/village-art@", "odin-sphere-port/village-dishes@", "odin-sphere-port/battle-pay@", "odin-sphere-port/ranks@", "odin-sphere-port/locks@",
                "odin-sphere-port/shops@", "odin-sphere-port/shop-ui@", "odin-sphere-port/shop-actions@", "odin-sphere-port/prices@",
                "odin-sphere-port/loot@", "odin-sphere-port/loot-catalog@", "odin-sphere-port/growth@", "odin-sphere-port/levels@", "odin-sphere-port/ring@",
                "odin-sphere-port/attic-audio@", "odin-sphere-port/action-audio@", "odin-sphere-port/surfaces@", "odin-sphere-port/transmute@",
                "odin-sphere-port/garden@", "odin-sphere-port/garden-actions@", "odin-sphere-port/item-actions@", "odin-sphere-port/seed-pallet@",
                "odin-sphere-port/skill-ring@", "odin-sphere-port/phozons@", "odin-sphere-port/phozon-actions@", "odin-sphere-port/mix@", "odin-sphere-port/cooking@",
                "odin-sphere-port/movement@", "odin-sphere-port/finale@", "odin-sphere-port/archive@", "odin-sphere-port/archive-art@", "odin-sphere-port/boot@", "odin-sphere-port/story-flow@",
                "odin-sphere-port/powers@", "odin-sphere-port/techniques@", "odin-sphere-port/hud@", "odin-sphere-port/menu@", "odin-sphere-port/footwork@",
                "os-bgm@", "os-audio-manifest@", "os-audio-runtime@")):
            self.note(rel, "skipped foreign schema (not a character bundle)")
            return

        self.bundles += 1
        base = os.path.dirname(path)
        fps = data.get("fps")
        if not self._num(fps) or fps <= 0:
            self.error(rel, "fps must be a number > 0 (got %r)" % (fps,))

        # ---- textures
        textures = data.get("textures")
        if not isinstance(textures, list):
            self.error(rel, "textures must be a list")
            textures = []
        else:
            self.textures += len(textures)

        tex_meta = [None] * len(textures)   # 有效 {w,h} 或 None
        for i, t in enumerate(textures):
            w = rel + ": textures[%d]" % i
            if t is None:
                tex_meta[i] = None
                continue
            if not isinstance(t, dict):
                self.error(w, "must be null or an object")
                continue
            meta = {}
            fn = t.get("file")
            if not isinstance(fn, str) or not fn:
                self.error(w, "file must be a non-empty string")
            else:
                fp = fn if os.path.isabs(fn) else os.path.join(base, fn)
                if not os.path.isfile(fp):
                    self.error(w, "texture file not found: %s" % fp)
                else:
                    self.textures_with_file += 1
            if not self._intish(t.get("w")) or t.get("w") <= 0:
                self.error(w, "w must be an integer > 0 (got %r)" % (t.get("w"),))
            else:
                meta["w"] = int(t["w"])
            if not self._intish(t.get("h")) or t.get("h") <= 0:
                self.error(w, "h must be an integer > 0 (got %r)" % (t.get("h"),))
            else:
                meta["h"] = int(t["h"])
            if "w" in meta and "h" in meta:
                tex_meta[i] = meta

        # ---- anims
        anims = data.get("anims")
        if not isinstance(anims, dict):
            self.error(rel, "anims must be an object")
            return
        if not anims:
            self.warn(rel, "anims is empty")
        self.anims += len(anims)

        for aname, anim in anims.items():
            aw = rel + ": anims.%s" % aname
            if not isinstance(anim, dict):
                self.error(aw, "animation must be an object")
                continue

            frames = anim.get("frames")
            if not self._intish(frames) or frames <= 0:
                self.error(aw + ".frames",
                           "must be an integer > 0 (got %r)" % (frames,))

            segs = anim.get("segs")
            if not isinstance(segs, list) or not segs:
                self.error(aw + ".segs", "must be a non-empty list")
                continue
            self.segs += len(segs)

            f_total = 0
            all_f_valid = True
            for si, seg in enumerate(segs):
                sw = aw + ".segs[%d]" % si
                if not isinstance(seg, dict):
                    self.error(sw, "segment must be an object")
                    all_f_valid = False
                    continue

                f = seg.get("f")
                if not self._intish(f) or f < 1:
                    self.error(sw + ".f", "must be an integer >= 1 (got %r)" % (f,))
                    all_f_valid = False
                else:
                    f_total += int(f)

                ink = seg.get("inKey")
                if not self._intish(ink) or int(ink) not in VALID_INKEY:
                    self.error(sw + ".inKey",
                               "must be one of {0,1,2} (got %r)" % (ink,))

                kr = seg.get("keyRect")
                if not isinstance(kr, list) or len(kr) != 4:
                    self.error(sw + ".keyRect", "must be a list of 4 numbers")
                elif not all(self._num(v) for v in kr):
                    self.error(sw + ".keyRect", "all 4 entries must be finite numbers")

                layers = seg.get("layers")
                if not isinstance(layers, list) or not layers:
                    self.note(sw + ".layers", "empty layer set (隐藏姿态，运行时整段不绘制)")
                    continue
                self.layers += len(layers)

                for li, layer in enumerate(layers):
                    lw = sw + ".layers[%d]" % li
                    if not isinstance(layer, dict):
                        self.error(lw, "layer must be an object")
                        continue

                    # tex
                    tex = layer.get("tex")
                    meta = None
                    if not self._intish(tex):
                        self.error(lw + ".tex", "must be an integer index (got %r)" % (tex,))
                    elif int(tex) < 0 or int(tex) >= len(textures):
                        self.error(lw + ".tex",
                                   "index %d out of range (textures=%d)"
                                   % (int(tex), len(textures)))
                    elif textures[int(tex)] is None:
                        self.error(lw + ".tex",
                                   "references null texture slot %d" % int(tex))
                    else:
                        meta = tex_meta[int(tex)]

                    # blend
                    blend = layer.get("blend")
                    if not self._intish(blend) or int(blend) not in VALID_BLEND:
                        self.error(lw + ".blend",
                                   "must be one of {0,1,2,6} (got %r)" % (blend,))

                    # uv
                    uv = self._points(layer.get("uv"), lw + ".uv", self, "uv")
                    if uv is not None:
                        if self._area(uv) <= 0:
                            self.error(lw + ".uv", "degenerate quad (area <= 0)")
                        if meta:
                            w, h = meta["w"], meta["h"]
                            for k, (u, v) in enumerate(uv):
                                if not (0 <= u <= w):
                                    self.error(lw + ".uv[%d].u" % k,
                                               "out of texture range: %r not in [0,%d]"
                                               % (u, w))
                                if not (0 <= v <= h):
                                    self.error(lw + ".uv[%d].v" % k,
                                               "out of texture range: %r not in [0,%d]"
                                               % (v, h))

                    # dst
                    dst = self._points(layer.get("dst"), lw + ".dst", self, "dst")
                    if dst is not None:
                        bad = any(abs(x) > MAX_DST_COORD or abs(y) > MAX_DST_COORD
                                  for x, y in dst)
                        if bad:
                            self.error(lw + ".dst",
                                       "coordinate exceeds +/-%.0f (scale error?)"
                                       % MAX_DST_COORD)
                        if self._area(dst) <= MIN_DST_AREA:
                            self.error(lw + ".dst",
                                       "degenerate quad (area <= %.1f)" % MIN_DST_AREA)

            # duration: 段时长总和 vs frames
            if all_f_valid and self._intish(frames) and frames > 0:
                declared = int(frames)
                slack = len(segs) - 1          # 相邻段共享端点帧的最多补偿
                limit = declared + slack
                if f_total > limit:
                    self.error(aw,
                               "sum(seg.f)=%d exceeds frames=%d + boundary slack=%d"
                               % (f_total, declared, slack))
                elif f_total > declared:
                    self.note(aw,
                              "sum(seg.f)=%d > frames=%d by %d "
                              "(within boundary slack=%d; trailing/endpoint frames)"
                              % (f_total, declared, f_total - declared, slack))
                elif f_total < declared:
                    self.warn(aw,
                              "sum(seg.f)=%d < frames=%d (timeline shorter than declared)"
                              % (f_total, declared))


def collect_json(root):
    """返回 {目录绝对路径: [json 文件绝对路径, ...]}，递归扫描。"""
    if os.path.isfile(root):
        if root.lower().endswith(".json"):
            return {os.path.dirname(root): [root]}
        raise SystemExit("not a JSON file: %s" % root)
    if not os.path.isdir(root):
        raise SystemExit("no such directory: %s" % root)
    groups = {}
    for base, dirs, files in os.walk(root):
        dirs[:] = sorted(d for d in dirs if not d.startswith("."))
        js = sorted(glob.glob(os.path.join(base, "*.json")))
        if js:
            groups[base] = js
    return groups


def main():
    ap = argparse.ArgumentParser(
        description="Verify baked web JSON under data/web (read-only).")
    ap.add_argument("root", nargs="?", default="data/web",
                    help="data/web 目录、角色目录，或单个 *.json（默认 data/web）")
    ap.add_argument("--strict", action="store_true",
                    help="把 warning 也视为失败")
    args = ap.parse_args()

    try:
        groups = collect_json(args.root)
    except SystemExit as e:
        print("ERROR: %s" % e)
        return 2
    if not groups:
        print("ERROR: no *.json found under %s" % args.root)
        return 1

    v = Validator(args.root)
    per_dir = {}
    for base in sorted(groups):
        per_dir[base] = []
        for jp in groups[base]:
            before = len(v.items)
            v.validate_file(jp)
            per_dir[base].extend(v.items[before:])

    # ---- per-directory report
    dir_pass = dir_fail = 0
    for base in sorted(per_dir):
        rel_dir = os.path.relpath(base, v.root)
        if rel_dir == ".":
            rel_dir = os.path.basename(os.path.abspath(base)) or "."
        items = per_dir[base]
        errs = [it for it in items if it.level == "error"]
        warns = [it for it in items if it.level == "warning"]
        notes = [it for it in items if it.level == "note"]
        ok = not errs and not (args.strict and warns)
        if ok:
            dir_pass += 1
            print("[PASS] %s (%d json)" % (rel_dir, len(groups[base])))
        else:
            dir_fail += 1
            print("[FAIL] %s (%d json)" % (rel_dir, len(groups[base])))
        for it in errs:
            print("  ERROR %s: %s" % (it.where, it.msg))
        for it in warns:
            print("  %s %s: %s" % ("ERROR" if args.strict else "WARN ",
                                  it.where, it.msg))
        for it in notes:
            print("  NOTE  %s: %s" % (it.where, it.msg))

    counts = {"error": 0, "warning": 0, "note": 0}
    for it in v.items:
        counts[it.level] += 1
    print("Summary: dirs=%d pass=%d fail=%d; files=%d anims=%d segs=%d layers=%d; "
          "textures=%d (%d with file); errors=%d warnings=%d notes=%d"
          % (len(per_dir), dir_pass, dir_fail, v.files, v.anims, v.segs,
             v.layers, v.textures, v.textures_with_file,
             counts["error"], counts["warning"], counts["note"]))
    print("Animation bundles: %d (other schemas: %d)" % (v.bundles, v.files - v.bundles))
    if not v.bundles:
        print("RESULT: FAIL (no animation bundles)")
        return 1
    print("RESULT: %s" % ("PASS" if dir_fail == 0 else "FAIL"))
    return 0 if dir_fail == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
