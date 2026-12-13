#!/bin/bash
# Fresh continuous five-book + ending run, then the independent audit.
# Requires the 8765 server and a disposable CDP browser (ODIN_CDP).
set -u
cd "$(dirname "$0")/.." || exit 1
: "${ODIN_CDP:=http://127.0.0.1:19327}"
: "${ODIN_ORIGIN:=http://127.0.0.1:8765}"
export ODIN_CDP ODIN_ORIGIN
RUN_ID="${RUN_ID:-$(date +%Y%m%d-%H%M)-continuous}"
mkdir -p artifacts/logs artifacts/evidence
root="$(mktemp -d "${TMPDIR:-/tmp}/odin-reading-$RUN_ID-XXXX")" || exit 1
log="artifacts/logs/$RUN_ID-walk-reading.log"
echo "RUN_ID=$RUN_ID"
echo "FINAL_ROOT=$root" | tee "$log"

( ODIN_OUTPUT="$root" node tools/walk_reading.mjs --all-books ) 2>&1 | tee -a "$log"
status=${PIPESTATUS[0]}
if [ "$status" -ne 0 ]; then
  echo "walk_reading failed ($status); audit skipped" | tee -a "$log"
  exit "$status"
fi

node tools/audit_reading.mjs "$root"/odin-reading-* 2>&1 | tee -a "$log"
status=${PIPESTATUS[0]}
if [ "$status" -eq 0 ]; then
  scripts/03_archive_run.sh "$root"/odin-reading-* || true
fi
exit "$status"
