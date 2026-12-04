#!/usr/bin/env bash
set -euo pipefail
case $RUNNER_OS in
  Linux) cpus=$(nproc) ;;
  macOS) cpus=$(sysctl -n hw.logicalcpu) ;;
  *) exit 1 ;;
esac
jobs=$((cpus / 2))
if ((jobs < 1)); then jobs=1; fi
root="${XDG_CACHE_HOME:-$HOME/.cache}/acdev-ci/$RUNNER_NAME"
mkdir -p "$root/cargo" "$root/rustup" "$root/target-ces"
printf 'CARGO_HOME=%s/cargo\nRUSTUP_HOME=%s/rustup\nCARGO_TARGET_DIR=%s/target-ces\nCARGO_BUILD_JOBS=%s\n' \
  "$root" "$root" "$root" "$jobs" >> "$GITHUB_ENV"
for dir in /opt/nanobrew/prefix/bin /opt/homebrew/bin "$HOME/.local/bin" "$HOME/.cargo/bin"; do
  if [[ -d $dir ]]; then printf '%s\n' "$dir" >> "$GITHUB_PATH"; fi
done
