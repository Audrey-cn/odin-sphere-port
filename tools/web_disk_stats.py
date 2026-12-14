#!/usr/bin/env python3
"""Deduplicated disk accounting for data/web (hardlink-aware).

Reports the size the checkout actually occupies (one block set per inode),
which is the number the project quotes for `data/web` (v1.5/v2.0 used `du`).
Logical per-path totals differ because scene WebP atlases are hard-linked.

Usage:
  python3 -I tools/web_disk_stats.py [root] [--json out.json]
"""
import argparse
import collections
import json
import os
import sys


def classify(name):
    if name.endswith(".json.br"):
        return "json.br"
    if name.endswith(".json.gz"):
        return "json.gz"
    if name.endswith(".json"):
        return "json"
    if name.endswith(".webp"):
        return "webp"
    if name.endswith(".m4a"):
        return "audio.m4a"
    return os.path.splitext(name)[1].lower() or "other"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("root", nargs="?", default="data/web")
    ap.add_argument("--json", dest="json_path")
    args = ap.parse_args()
    seen = {}
    sizes = collections.Counter()
    counts = collections.Counter()
    for dirpath, _, files in os.walk(args.root):
        for name in files:
            path = os.path.join(dirpath, name)
            try:
                st = os.stat(path)
            except OSError:
                continue
            key = (st.st_dev, st.st_ino)
            if key in seen:
                continue
            seen[key] = path
            kind = classify(name)
            sizes[kind] += st.st_size
            counts[kind] += 1
    total = sum(sizes.values())
    rows = [{"kind": k, "files": counts[k], "bytes": sizes[k], "mib": round(sizes[k] / 2**20, 3)}
            for k in sorted(sizes, key=lambda k: -sizes[k])]
    report = {"root": os.path.abspath(args.root), "inodes": len(seen),
              "bytes": total, "mib": round(total / 2**20, 3), "categories": rows}
    for row in rows:
        print(f"{row['kind']:12s} {row['files']:7d} {row['mib']:9.2f} MiB")
    print(f"{'TOTAL(dedup)':12s} {len(seen):7d} {total / 2**20:9.2f} MiB")
    if args.json_path:
        with open(args.json_path, "w") as fh:
            json.dump(report, fh, indent=1)
    return 0


if __name__ == "__main__":
    sys.exit(main())
