#!/usr/bin/env bash
# The Dopame OS guest under QEMU: acdev vm from this checkout (docs/agents/vm.md); ACDEV_VM_DIR defaults to .vm here.
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
export ACDEV_VM_DIR=${ACDEV_VM_DIR:-$root/.vm}

if [[ ${1:-} == logs ]]; then
  exec tail -F "$ACDEV_VM_DIR/logs/serial.log"
fi
exec acdev vm "$@"
