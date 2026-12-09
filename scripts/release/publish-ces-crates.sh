#!/usr/bin/env bash
# verify: package both CES crates and build them as crates.io would (acdev against the acde-hostwin package beside it,
#   which need not be published yet); the release runs this beside the build, off the path to publishing.
# publish: publish the exact tagged crates without building them again, then check what crates.io holds.
set -euo pipefail
mode=${1:-}
[[ $mode == verify || $mode == publish ]] || { echo "usage: $0 verify|publish" >&2; exit 2; }
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
sha=$(git rev-parse HEAD)

digest() {
  curl -fsSL --retry 2 --connect-timeout 10 "https://index.crates.io/ac/de/$1" |
    jq -sr --arg version "$V" '.[] | select(.vers == $version) | if .yanked then error("existing release is yanked") else .cksum end'
}

for crate in acde-hostwin acdev; do
  cargo package --locked --no-verify --list -p "$crate" > "$scratch/$crate.files"
  if grep -Ei '(^|/)(\.env|[^/]+\.(pem|key)|target|node_modules)(/|$)' "$scratch/$crate.files"; then
    echo "Unexpected files in $crate" >&2
    exit 1
  fi
done
if [[ $mode == verify ]]; then
  cargo package --locked -p acde-hostwin -p acdev
  echo "Verified the acde-hostwin and acdev $V packages at $sha"
  exit 0
fi

for crate in acde-hostwin acdev; do
  cargo package --locked --no-verify -p "$crate"
  package="$CARGO_TARGET_DIR/package/$crate-$V.crate"
  expected=$(sha256sum "$package" | cut -d' ' -f1)
  registered=$(digest "$crate")
  if [[ -z $registered ]]; then
    cargo publish --locked --no-verify -p "$crate"
    registered=$(digest "$crate")
  fi
  [[ $registered == "$expected" ]] || { echo "crates.io checksum mismatch for $crate $V" >&2; exit 1; }
  curl -fsSL --retry 2 --connect-timeout 10 -o "$scratch/registered.crate" \
    "https://static.crates.io/crates/$crate/$crate-$V.crate"
  [[ $(sha256sum "$scratch/registered.crate" | cut -d' ' -f1) == "$expected" ]]
  [[ $(tar -xOzf "$scratch/registered.crate" "$crate-$V/.cargo_vcs_info.json" | jq -er .git.sha1) == "$sha" ]]
  echo "Verified crates.io $crate $V at $sha ($expected)"
done
