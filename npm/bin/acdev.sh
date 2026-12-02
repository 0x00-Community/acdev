#!/bin/sh
self=$0
while [ -h "$self" ]; do
  link=$(readlink "$self") || exit 1
  case $link in
    /*) self=$link ;;
    *) self=$(dirname "$self")/$link ;;
  esac
done
root=$(CDPATH='' cd -P "$(dirname "$self")/.." && pwd -P) || exit 1
runtime=${ACDEV_RUNTIME:-$root/libexec/acde}
if [ ! -x "$runtime" ]; then
  printf 'acdev: no executable acde runtime at %s; install acdev 2.0 or set ACDEV_RUNTIME\n' "$runtime" >&2
  exit 1
fi
ACDEV_CLI_ROOT=$root/lib/acdev
[ -d "$ACDEV_CLI_ROOT" ] || ACDEV_CLI_ROOT=$root
export ACDEV_CLI_ROOT
exec "$runtime" cli "$@"
