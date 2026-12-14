#!/bin/bash
# v2.1 hard gate: run the acceptance set required for the v2.1 close-out.
# One browser (CDP 19327) and the 8765 service must already be running.
# Each test is logged separately; the script keeps going after a failure and
# prints a summary so a red item is reported instead of silently dropping.
set -u
cd "$(dirname "$0")/.." || exit 1
: "${ODIN_CDP:=http://127.0.0.1:19327}"
: "${ODIN_ORIGIN:=http://127.0.0.1:8765}"
export ODIN_CDP ODIN_ORIGIN
STAMP="${STAMP:-$(date +%Y%m%d-%H%M%S)}"
OUT="artifacts/evidence/v21-gate-$STAMP"
LOG="artifacts/logs/v21-gate-$STAMP.log"
mkdir -p "$OUT" artifacts/logs
: > "$LOG"
echo "v2.1 gate $STAMP  cdp=$ODIN_CDP origin=$ODIN_ORIGIN" | tee -a "$LOG"

fail=0
run() { # name, command...
  local name="$1"; shift
  local log="artifacts/logs/v21-gate-$STAMP-$name.log"
  echo "--- $name: $*" | tee -a "$LOG"
  if ODIN_OUTPUT="$OUT/$name" "$@" >"$log" 2>&1; then
    echo "PASS $name" | tee -a "$LOG"
    tail -3 "$log" | tee -a "$LOG"
    return 0
  fi
  local code=$?
  echo "FAIL $name (exit $code) -> $log" | tee -a "$LOG"
  tail -25 "$log" | tee -a "$LOG"
  fail=$((fail+1))
}

run touchpad        node tools/accept_touchpad.mjs
run controls        node tools/accept_controls.mjs
run mobile          node tools/accept_mobile.mjs
run mobile_native   node tools/accept_mobile_native_ux.mjs
run playable        node tools/accept_playable.mjs
run finale          node tools/accept_finale.mjs
run village_audio   node tools/accept_village_audio.mjs
run scene_memory    node tools/check_scene_memory.mjs --seed=artifacts/evidence/20261213-final4-odin-reading-fVRxjr/complete.json --steps=30

echo "--- five-book parallel (isolated browsers)" | tee -a "$LOG"
if node tools/walk_books_parallel.mjs --jobs=5 --seed=artifacts/evidence/20261213-final4-odin-reading-fVRxjr/complete.json \
    >"artifacts/logs/v21-gate-$STAMP-books.log" 2>&1; then
  echo "PASS books" | tee -a "$LOG"
else
  echo "FAIL books -> artifacts/logs/v21-gate-$STAMP-books.log" | tee -a "$LOG"
  tail -25 "artifacts/logs/v21-gate-$STAMP-books.log" | tee -a "$LOG"
  fail=$((fail+1))
fi

echo "SUMMARY fail=$fail  log=$LOG  evidence=$OUT" | tee -a "$LOG"
exit $((fail > 0 ? 1 : 0))
