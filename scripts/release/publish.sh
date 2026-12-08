#!/bin/sh
set -eu
usage='usage: scripts/release/publish.sh RELEASE
Uploads RELEASE, the --out directory of dist.ts that release-guard.ts passed (VERSION/, latest, latest.json, install.sh,
install.ps1, install.md), to the R2 bucket R2_BUCKET under agentcomputer/acdev/ through the S3 API (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID,
R2_SECRET_ACCESS_KEY; curl --aws-sigv4, the key on curl'"'"'s stdin):
  0. refuses, before any upload, a latest.json whose installers are not the SHA-256 of install.sh and install.ps1 here
     (acdev update runs the installer only when it matches);
  1. refuses a VERSION that is not newer than the version agentcomputer/acdev/latest names: a version latest points or
     pointed to is never overwritten; a newer one, never latest yet, is replaced as a whole;
  2. uploads every file SHA256SUMS lists, then SHA256SUMS, and deletes what else the version directory held;
  3. reads every release file back against SHA256SUMS;
  4. only then the root files, each read back: install.sh, install.ps1, install.md, latest.json, and latest last.'
case ${1:-} in -h | --help) echo "$usage" && exit 0 ;; esac
[ $# -eq 1 ] || { echo "$usage" >&2 && exit 2; }
release=$1
prefix=agentcomputer/acdev
fail() { echo "publish: $*" >&2 && exit 1; }
for name in R2_BUCKET R2_ACCOUNT_ID R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY; do
	eval "[ -n \"\${$name:-}\" ]" || fail "no $name"
done
version=$(cat "$release/latest")
dir=$release/$version
[ -f "$dir/SHA256SUMS" ] || fail "no $dir/SHA256SUMS"
python3 - "$release" <<'EOF' || fail "latest.json does not give the SHA-256 of install.sh and install.ps1 as they are in $release"
import hashlib, json, sys
from pathlib import Path
release = Path(sys.argv[1])
installers = json.loads((release / "latest.json").read_text()).get("installers") or {}
names = ["install.ps1", "install.sh"]
sys.exit(sorted(installers) != names or any(installers[n] != hashlib.sha256((release / n).read_bytes()).hexdigest() for n in names))
EOF
endpoint=https://$R2_ACCOUNT_ID.r2.cloudflarestorage.com/$R2_BUCKET
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT

r2() {
	printf 'user = "%s:%s"\n' "$R2_ACCESS_KEY_ID" "$R2_SECRET_ACCESS_KEY" |
		curl -K - --aws-sigv4 'aws:amz:auto:s3' --retry 3 --connect-timeout 20 "$@"
}
put() { r2 -fsS -T "$2" -o /dev/null -H "Content-Type: $3" -H "Cache-Control: $4" "$endpoint/$1"; }
get() {
	code=$(r2 -sS -o "$2" -w '%{http_code}' "$endpoint/$1") || code=000
	case $code in
	200) return 0 ;;
	404) rm -f "$2" && return 1 ;;
	*) fail "GET $1: HTTP $code" ;;
	esac
}
keys() {
	r2 -fsS -o "$scratch/list.xml" "$endpoint?list-type=2&prefix=$(printf '%s' "$1" | sed 's|/|%2F|g')"
	grep -q '<IsTruncated>false</IsTruncated>' "$scratch/list.xml" || fail "listing $1 is longer than one page"
	sed 's|<Key>|\n<Key>|g' "$scratch/list.xml" | sed -n 's|^<Key>\([^<]*\)</Key>.*|\1|p'
}
type_of() {
	case $1 in
	*.tar.gz) echo application/gzip ;;
	*.tar.xz) echo application/x-xz ;;
	*.tar.zst) echo application/zstd ;;
	*.json) echo application/json ;;
	*.md) echo 'text/markdown; charset=utf-8' ;;
	*) echo 'text/plain; charset=utf-8' ;;
	esac
}
newer() {
	awk -v a="$1" -v b="$2" 'BEGIN {
		split(a, x, "."); split(b, y, ".")
		for (i = 1; i <= 3; i++) if (x[i] + 0 != y[i] + 0) exit !(x[i] + 0 > y[i] + 0)
		exit 1
	}'
}

if get "$prefix/latest" "$scratch/latest"; then
	current=$(tr -d '[:space:]' <"$scratch/latest")
	newer "$version" "$current" ||
		fail "$version is not newer than $current, which $prefix/latest names: a version latest points or pointed to is never overwritten"
	echo "publish: $prefix/latest is $current; $version replaces whatever $prefix/$version/ holds"
fi

files=$(awk '{ sub(/^\*/, "", $2); print $2 }' "$dir/SHA256SUMS")
for file in $files; do
	case $file in *[!A-Za-z0-9._-]* | .*) fail "bad file name $file in SHA256SUMS" ;; esac
	[ -f "$dir/$file" ] || fail "SHA256SUMS lists $file, which $dir lacks"
done
for file in $files SHA256SUMS; do
	put "$prefix/$version/$file" "$dir/$file" "$(type_of "$file")" 'public, max-age=3600'
	echo "publish: put $prefix/$version/$file"
done
printf '%s\n' "$files" SHA256SUMS >"$scratch/keep"
existing=$(keys "$prefix/$version/")
for key in $existing; do
	if grep -Fxq -- "${key#"$prefix/$version/"}" "$scratch/keep"; then continue; fi
	r2 -fsS -X DELETE -o /dev/null "$endpoint/$key"
	echo "publish: deleted $key, which this release does not have"
done

for file in $files; do
	get "$prefix/$version/$file" "$scratch/back" || fail "$prefix/$version/$file is not there after the upload"
	wanted=$(awk -v f="$file" '{ n = $2; sub(/^\*/, "", n) } n == f { print $1 }' "$dir/SHA256SUMS")
	[ "$(sha256sum "$scratch/back" | cut -d' ' -f1)" = "$wanted" ] || fail "$prefix/$version/$file reads back with another SHA-256"
done
get "$prefix/$version/SHA256SUMS" "$scratch/back" || fail "$prefix/$version/SHA256SUMS is not there after the upload"
cmp -s "$scratch/back" "$dir/SHA256SUMS" || fail "$prefix/$version/SHA256SUMS does not read back as uploaded"
echo "publish: every file of $prefix/$version/ reads back as SHA256SUMS lists"

for file in install.sh install.ps1 install.md latest.json latest; do
	[ -f "$release/$file" ] || fail "no $release/$file"
	put "$prefix/$file" "$release/$file" "$(type_of "$file")" 'public, max-age=0, must-revalidate'
	get "$prefix/$file" "$scratch/back" || fail "$prefix/$file is not there after the upload"
	cmp -s "$scratch/back" "$release/$file" || fail "$prefix/$file does not read back as uploaded"
	echo "publish: put $prefix/$file"
done
echo "publish: $prefix/latest is $version"
