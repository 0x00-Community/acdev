#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

cargo generate-lockfile
# libacde 1.2.1 was built with the j8 0.6.2 family. The j8 root's
# semver ranges also admit 0.6.3 internals with incompatible Rust APIs.
# Pin dependents before the packages they depend on.
for package in j8executor j8napi j8platform j8binding j8builtins j8compiler \
    j8bytecode j8framework j8taskqueue j8lockfree j8macros; do
  cargo update -p "$package" --precise 0.6.2
done
cargo generate-lockfile --manifest-path crates/cli/Cargo.toml
