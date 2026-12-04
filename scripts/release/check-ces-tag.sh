#!/usr/bin/env bash
set -euo pipefail
fail() { echo "CES release: $*" >&2; exit 1; }
tag=$1
[[ $tag =~ ^ces-([1-9][0-9]*)$ ]] || fail "invalid CES tag $tag"
version=1.2.3-ces.${BASH_REMATCH[1]}
sha=$(git rev-parse HEAD)
[[ $sha == "$(git rev-parse "refs/tags/$tag^{commit}")" ]] || fail 'checkout does not match the tag'
git merge-base --is-ancestor "$sha" refs/remotes/origin/ces || fail 'tag is not on ces'
cargo=$(awk '/^\[workspace.package\]/{p=1;next} /^\[/{p=0} p && /^version *=/{split($0,x,"\"");print x[2]}' Cargo.toml)
npm=$(jq -er .version npm/package.json)
[[ $cargo == "$version" && $npm == "$version" ]] || fail "tag $version disagrees with Cargo $cargo or npm $npm"
[[ -n ${RELEASE_DEPS_TOKEN:-} ]] || fail 'missing RELEASE_DEPS_TOKEN for historical sources'
printf 'version=%s\nsha=%s\ntag=%s\n' "$version" "$sha" "$tag" >> "$GITHUB_OUTPUT"
