#!/usr/bin/env bash
set -euo pipefail
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
sha=$(git rev-parse HEAD)

digest() {
  curl -fsSL --retry 2 --connect-timeout 10 "https://index.crates.io/ac/de/$1" |
    jq -sr --arg version "$V" '.[] | select(.vers == $version) | if .yanked then error("existing release is yanked") else .cksum end'
}

for crate in acde-hostwin acdev; do
  cargo package --no-verify --list -p "$crate" > "$scratch/$crate.files"
  if grep -Ei '(^|/)(\.env|[^/]+\.(pem|key)|target|node_modules)(/|$)' "$scratch/$crate.files"; then
    echo "Unexpected files in $crate" >&2
    exit 1
  fi
  cargo package --no-verify -p "$crate"
  package="$CARGO_TARGET_DIR/package/$crate-$V.crate"
  expected=$(sha256sum "$package" | cut -d' ' -f1)
  registered=$(digest "$crate")
  if [[ -z $registered ]]; then
    cargo publish --dry-run -p "$crate"
    cargo publish -p "$crate"
    registered=$(digest "$crate")
  fi
  [[ $registered == "$expected" ]] || { echo "crates.io checksum mismatch for $crate $V" >&2; exit 1; }
  curl -fsSL --retry 2 --connect-timeout 10 -o "$scratch/registered.crate" \
    "https://static.crates.io/crates/$crate/$crate-$V.crate"
  [[ $(sha256sum "$scratch/registered.crate" | cut -d' ' -f1) == "$expected" ]]
  [[ $(tar -xOzf "$scratch/registered.crate" "$crate-$V/.cargo_vcs_info.json" | jq -er .git.sha1) == "$sha" ]]
  echo "Verified crates.io $crate $V at $sha ($expected)"
done
