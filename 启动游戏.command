#!/bin/sh
# Launch with a consistent loopback origin so the browser can find its saves.
set -eu
cd "$(dirname "$0")"
exec python3 -I tools/play.py --open
