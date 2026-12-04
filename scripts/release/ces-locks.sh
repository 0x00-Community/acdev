#!/usr/bin/env bash
set -euo pipefail
: "${RELEASE_DEPS_TOKEN:?missing read-only historical dependency token}"
base="https://x-access-token:$RELEASE_DEPS_TOKEN@github.com/"
export GIT_CONFIG_COUNT=2
export GIT_CONFIG_KEY_0="url.$base.insteadOf" GIT_CONFIG_VALUE_0='ssh://git@github.com/'
export GIT_CONFIG_KEY_1="url.$base.insteadOf" GIT_CONFIG_VALUE_1='git@github.com:'
cargo generate-lockfile
for crate in acdevd acdev-agent acdevtool; do
  cargo generate-lockfile --manifest-path "crates/$crate/Cargo.toml"
done
