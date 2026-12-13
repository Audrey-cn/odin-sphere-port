#!/bin/bash
# Baseline played acceptance. Requires the 8765 server and a disposable CDP browser.
set -u
cd "$(dirname "$0")/.." || exit 1
: "${ODIN_CDP:=http://127.0.0.1:19327}"
: "${ODIN_ORIGIN:=http://127.0.0.1:8765}"
export ODIN_CDP ODIN_ORIGIN
RUN_ID="${RUN_ID:-$(date +%Y%m%d-%H%M)-baseline}"
mkdir -p artifacts/logs artifacts/evidence
OUT="artifacts/evidence/$RUN_ID"
mkdir -p "$OUT"
log="artifacts/logs/$RUN_ID-accept-playable.log"

node tools/check_browser_isolation.mjs 2>&1 | tee -a "$log"
ODIN_OUTPUT="$OUT" node tools/accept_playable.mjs 2>&1 | tee -a "$log"
exit ${PIPESTATUS[0]}
