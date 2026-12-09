#!/usr/bin/env bash
# The CES locks are committed: libacde 1.1.1-ces.7 pins serde =1.0.229, yanked on 2026-12-08, and a fresh resolve
# refuses a yanked version, so the release checks that each committed lock still matches its manifests instead.
set -euo pipefail
cargo metadata --locked --format-version 1 > /dev/null
for crate in acdevd acdev-agent acdevtool; do
  cargo metadata --locked --format-version 1 --manifest-path "crates/$crate/Cargo.toml" > /dev/null
done
