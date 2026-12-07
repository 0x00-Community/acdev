#!/usr/bin/env bash
# The Dopame OS guest under QEMU: acdev vm from this checkout (docs/agents/vm.md); the guest folder is .vm here (a --vm-dir given to it wins; vm.sh logs tails .vm).
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
dir=$root/.vm

if [[ ${1:-} == logs ]]; then
  exec tail -F "$dir/logs/serial.log"
fi
command -v bun >/dev/null || { echo 'vm: bun not found' >&2; exit 1; }
exec bun "$root/npm/bin/acde-cli.js" vm --vm-dir "$dir" "$@"
