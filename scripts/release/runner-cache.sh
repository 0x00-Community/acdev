#!/usr/bin/env bash
set -euo pipefail

profile=$1
[[ $profile == test || $profile == release ]]
[[ ${RUNNER_NAME:-} =~ ^[A-Za-z0-9_.-]+$ ]]

root="${XDG_CACHE_HOME:-$HOME/.cache}/acdev-ci/$RUNNER_NAME"
mkdir -p "$root/cargo" "$root/rustup" "$root/target-$profile" "$root/tools"
printf 'CARGO_HOME=%s/cargo\nRUSTUP_HOME=%s/rustup\nCARGO_TARGET_DIR=%s/target-%s\n' "$root" "$root" "$root" "$profile" >> "$GITHUB_ENV"
printf 'RELEASE_CACHE=%s/tools\nACDEV_ESBUILD_ARCHIVE_DIR=%s/tools/esbuild\nSCCACHE_DIR=%s/tools/sccache\n' \
  "$root" "$root" "$root" >> "$GITHUB_ENV"

for dir in /opt/nanobrew/prefix/bin /opt/homebrew/bin "$HOME/.local/bin" "$HOME/.cargo/bin"; do
  if [[ -d $dir ]]; then printf '%s\n' "$dir" >> "$GITHUB_PATH"; fi
done

echo "Using persistent $profile cache on $RUNNER_NAME"
