#!/bin/sh
set -eu

here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
stage=$(mktemp -d "${TMPDIR:-/tmp}/acde-tests.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
"${ESBUILD:-${ACDEV_ESBUILD:-esbuild}}" "$here/run.mjs" --bundle --ignore-annotations --platform=neutral --format=esm \
  --inject:"$here/timers.mjs" --target=esnext --outfile="$stage/tests.mjs"
"${ACDE:-acde}" run "$stage/tests.mjs" "$stage/passed"
if [ ! -f "$stage/passed" ]; then
  echo "acde exited before the suite passed" >&2
  exit 1
fi
