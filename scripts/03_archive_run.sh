#!/bin/bash
# Copy a walk_reading run directory (events/snapshots) into artifacts/evidence/.
# Never copies game assets.
set -u
cd "$(dirname "$0")/.." || exit 1
src="${1:-}"
if [ -z "$src" ] || [ ! -d "$src" ]; then
  echo "usage: scripts/03_archive_run.sh <run_dir>" >&2
  exit 2
fi
name="$(basename "$src")"
stamp="${RUN_ID:-$(date +%Y%m%d-%H%M)}"
dst="artifacts/evidence/$stamp-$name"
mkdir -p "$dst"
for f in events.jsonl latest.json complete.json; do
  [ -f "$src/$f" ] && cp "$src/$f" "$dst/"
done
# Per-hero and ending snapshots (small JSON only).
find "$src" -maxdepth 1 -name '*.json' -exec cp {} "$dst/" \;
du -sh "$dst"
echo "$dst"
