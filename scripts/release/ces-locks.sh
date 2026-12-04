#!/usr/bin/env bash
set -euo pipefail
cargo generate-lockfile
for crate in acdevd acdev-agent acdevtool; do
  cargo generate-lockfile --manifest-path "crates/$crate/Cargo.toml"
done
