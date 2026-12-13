#!/bin/bash
# Environment self-check. No long-running services.
set -u
cd "$(dirname "$0")/.." || exit 1
fail=0

echo "== versions"
node --version || fail=1
python3 --version || fail=1
git rev-parse --short HEAD || fail=1
git branch --show-current || fail=1

echo "== data present"
for p in data/dump/vpk/eboot.bin data/dump/cpk data/web; do
  if [ -e "$p" ]; then echo "ok  $p"; else echo "MISSING $p"; fail=1; fi
done

echo "== data must not be tracked"
if [ -n "$(git ls-files data)" ]; then echo "ERROR: data tracked"; fail=1; else echo "ok  data untracked"; fi

echo "== play.py selftest"
python3 -IB tools/play.py --selftest || fail=1

echo "== git state"
git status --short --branch --untracked-files=all | head -3

exit $fail
