#!/bin/bash
# Snapshot the current content of changed files as patches, including untracked ones.
set -u
cd "$(dirname "$0")/.." || exit 1
if [ "$#" -eq 0 ]; then
  echo "usage: scripts/04_patch_snapshot.sh <file...>" >&2
  exit 2
fi
stamp="${RUN_ID:-$(date +%Y%m%d-%H%M)}"
mkdir -p artifacts/patches
for f in "$@"; do
  [ -f "$f" ] || { echo "skip missing $f" >&2; continue; }
  base="$(echo "$f" | tr '/' '-')"
  out="artifacts/patches/$stamp-$base.patch"
  if git ls-files --error-unmatch "$f" >/dev/null 2>&1; then
    git diff -- "$f" > "$out"
  else
    git diff --no-index -- /dev/null "$f" > "$out" 2>/dev/null
  fi
  echo "$out"
done
