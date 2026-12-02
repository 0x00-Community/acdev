#!/bin/sh
set -eu

root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
ACDE=$(command -v "${ACDE:-acde}") || { echo 'set ACDE to the runtime under test' >&2; exit 1; }
case $ACDE in /*) ;; *) ACDE="$PWD/$ACDE" ;; esac
export ACDE
cd "$root"
sh npm/test/native/run.sh
python3 npm/test/commands/native-new.py "$ACDE" vendor/libacde-next/acde-api
python3 npm/test/commands/native-sdk.py "$ACDE"
python3 npm/test/commands/native-build.py "$ACDE"
python3 npm/test/release/native.py "$ACDE"
python3 npm/test/release/installed.py "$ACDE"
python3 scripts/pm/test/offline-e2e.py "$ACDE"
