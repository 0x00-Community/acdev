#!/bin/sh
set -eu
[ "$#" -eq 2 ] || { echo 'usage: publish-ces.sh RELEASE TAG' >&2; exit 2; }
release=$1
tag=$2
fail() { echo "CES publish: $*" >&2; exit 1; }
printf '%s\n' "$tag" | grep -Eq '^ces-[1-9][0-9]*$' || fail 'expected a CES tag'
version=1.2.3-ces.${tag#ces-}
[ "${R2_BUCKET:-}" = dl-0x00 ] || fail 'expected the dl-0x00 bucket'
: "${R2_ACCOUNT_ID:?}" "${R2_ACCESS_KEY_ID:?}" "${R2_SECRET_ACCESS_KEY:?}"
dir=$release/$version
base=https://dl.0x00.community/ces/acdev/$tag
endpoint=https://$R2_ACCOUNT_ID.r2.cloudflarestorage.com/$R2_BUCKET/ces/acdev/$tag
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT

manifest=$release/latest.json
jq -e --arg version "$version" --arg tag "$tag" --arg base "$base/" --rawfile sums "$dir/SHA256SUMS" '
  .version == $version and .tag == $tag and
  .base == $base and (.commit | test("^[a-f0-9]{40}$")) and
  (.libacde | .name == "libacde" and
    (.version | test("^1\\.1\\.1-ces\\.[1-9][0-9]*$")) and
    .source == "registry+https://github.com/rust-lang/crates.io-index" and
    (.checksum | test("^[a-f0-9]{64}$")) and (.sdkCommit | test("^[a-f0-9]{40}$")) and
    (.artifacts | type == "object" and length > 0 and all(.[]; test("^[a-f0-9]{64}$")))) and
  .libacde.artifacts == ($sums | split("\n") | map(
    capture("^(?<value>[a-f0-9]{64}) [ *](?<key>acdevrt-[A-Za-z0-9._-]+)$")
  ) | from_entries)
' "$manifest" >/dev/null || fail 'invalid CES manifest'
(cd "$dir" && sha256sum -c SHA256SUMS) || fail 'local checksum mismatch'
for file in install.sh install.ps1; do
  [ "$(jq -r --arg file "$file" '.installers[$file] // ""' "$manifest")" = "$(sha256sum "$release/$file" | cut -d' ' -f1)" ] ||
    fail "the manifest's installers checksum does not match $file"
done

r2() {
  printf 'user = "%s:%s"\n' "$R2_ACCESS_KEY_ID" "$R2_SECRET_ACCESS_KEY" |
    curl -K - --aws-sigv4 'aws:amz:auto:s3' --retry 3 --connect-timeout 20 "$@"
}

publish() {
  name=$1 path=$2 content_type=$3
  code=$(r2 -sS -o "$scratch/response" -w '%{http_code}' -T "$path" \
    -H "Content-Type: $content_type" -H 'Cache-Control: public, max-age=31536000, immutable' \
    -H 'If-None-Match: *' "$endpoint/$name") || fail "PUT $name failed"
  case $code in 200 | 201 | 204 | 412) ;; *) fail "PUT $name returned HTTP $code" ;; esac
  digest=$(sha256sum "$path" | cut -d' ' -f1)
  curl -fsSL --retry 3 --connect-timeout 20 --max-time 180 "$base/$name?sha256=$digest" -o "$scratch/public" ||
    fail "GET $name failed"
  cmp -s "$path" "$scratch/public" || fail "$name already exists with different bytes or failed verification"
}

while read -r checksum file; do
  case $file in '' | .* | *[!A-Za-z0-9._-]*) fail "invalid filename $file" ;; esac
  case $file in
    *.tar.gz) type=application/gzip ;;
    *.tar.xz) type=application/x-xz ;;
    *.tar.zst) type=application/zstd ;;
    *) fail "unexpected CES archive $file" ;;
  esac
  publish "$file" "$dir/$file" "$type"
done < "$dir/SHA256SUMS"
publish install.sh "$release/install.sh" text/plain
publish install.ps1 "$release/install.ps1" text/plain
publish SHA256SUMS "$dir/SHA256SUMS" text/plain
publish release.json "$manifest" application/json
echo "Published and verified $base/release.json"

# The channel's own installers, ces/acdev/install.sh and install.ps1: copies of the newest CES release's, which install
# that release, so one command always installs the newest. They are the only objects ever replaced (no-cache, like the
# download site's root files), and only by a newer release: rerunning an older tag leaves them. The release the root
# installs is the version= line of its install.sh, the file written last.
root=https://dl.0x00.community/ces/acdev
root_endpoint=https://$R2_ACCOUNT_ID.r2.cloudflarestorage.com/$R2_BUCKET/ces/acdev
code=$(curl -sS --retry 3 --connect-timeout 20 --max-time 60 -o "$scratch/root.sh" -w '%{http_code}' \
  "$root/install.sh?release=$tag") || fail "GET $root/install.sh failed"
case $code in
  404) current=0 ;;
  200)
    current=$(sed -n 's/^  version=1\.2\.3-ces\.\([1-9][0-9]*\)$/\1/p' "$scratch/root.sh" | head -n 1)
    [ -n "$current" ] || fail "$root/install.sh names no CES release"
    ;;
  *) fail "GET $root/install.sh returned HTTP $code" ;;
esac
if [ "$current" -gt "${tag#ces-}" ]; then
  echo "$root/install.sh stays at ces-$current, newer than $tag"
  exit 0
fi
replace() {
  name=$1 path=$2
  code=$(r2 -sS -o "$scratch/response" -w '%{http_code}' -T "$path" \
    -H 'Content-Type: text/plain' -H 'Cache-Control: no-cache' "$root_endpoint/$name") || fail "PUT root $name failed"
  case $code in 200 | 201 | 204) ;; *) fail "PUT root $name returned HTTP $code" ;; esac
  digest=$(sha256sum "$path" | cut -d' ' -f1)
  curl -fsSL --retry 3 --connect-timeout 20 --max-time 60 "$root/$name?sha256=$digest" -o "$scratch/public" ||
    fail "GET root $name failed"
  cmp -s "$path" "$scratch/public" || fail "root $name is not the one just written"
}
replace install.ps1 "$release/install.ps1"
replace install.sh "$release/install.sh"
echo "Published and verified $root/install.sh, now $tag"
