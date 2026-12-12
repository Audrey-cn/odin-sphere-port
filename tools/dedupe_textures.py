#!/usr/bin/env python3
"""跨场景纹理去重：内容相同的 PNG 硬链接为同一 inode。

用法：
  python3 -I tools/dedupe_textures.py [目录 ...]
  默认目录：data/work/stage_scenes data/web/scenes

已同 inode 的链接跳过；跨文件系统的硬链接失败只告警不中断。
结束自检：同一内容若仍存在多个 inode 则退出码 1。
"""
import collections
import hashlib
import os
import sys

DEFAULT = ["data/work/stage_scenes", "data/web/scenes"]


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def pngs(root):
    for dp, _, fs in os.walk(root):
        for f in fs:
            if f.lower().endswith(".png"):
                yield os.path.join(dp, f)


def main(roots):
    by_hash = collections.defaultdict(list)
    for root in roots:
        if not os.path.isdir(root):
            print("skip (not a dir):", root, file=sys.stderr)
            continue
        for p in pngs(root):
            by_hash[sha256(p)].append(p)

    linked = freed = skipped_fs = 0
    for paths in by_hash.values():
        if len(paths) < 2:
            continue
        canon = paths[0]
        cst = os.stat(canon)
        for p in paths[1:]:
            st = os.stat(p)
            if (st.st_dev, st.st_ino) == (cst.st_dev, cst.st_ino):
                continue
            tmp = p + ".dedupe.tmp"
            try:
                os.link(canon, tmp)
                os.rename(tmp, p)
            except OSError as e:
                if os.path.exists(tmp):
                    os.unlink(tmp)
                skipped_fs += 1
                print("link failed:", p, e, file=sys.stderr)
                continue
            linked += 1
            freed += st.st_size

    # 自检：每个内容组都应只剩一个 inode
    bad = 0
    for h, paths in by_hash.items():
        inodes = {(os.stat(p).st_dev, os.stat(p).st_ino) for p in paths}
        if len(inodes) > 1:
            bad += 1
            print("still duplicated:", h, len(inodes), "inodes", file=sys.stderr)
    total_files = sum(len(v) for v in by_hash.values())
    print(f"files={total_files} contents={len(by_hash)} linked={linked} "
          f"freed={freed / 2**30:.2f}GiB cross_fs_failures={skipped_fs} "
          f"remaining_dup_groups={bad}")
    return 0 if bad == 0 and skipped_fs == 0 else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:] or DEFAULT))
