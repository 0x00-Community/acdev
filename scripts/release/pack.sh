#!/bin/sh
set -eu
usage='usage: scripts/release/pack.sh VERSION BUILT OUT
Packs the built programs of one release into the archives dist.ts takes as --runtime: OUT/acdevrt-<triple> and
OUT/acdevtools-<triple> for every <triple>/ in BUILT (one program each, acdev[.exe] and acdevtool[.exe]), and
OUT/acdev-guest-VERSION.tar.gz from BUILT/vm/ (acdevd and acdev-agent for x86_64 and aarch64). Linux archives are
.tar.zst (zstd -3), macOS .tar.xz, Windows .tar.gz (docs/agents/release-distribution.md, "压缩格式"). Every archive is
ustar, owner 0, mode 755 and time 2000-01-01. CES runtime archives also contain libacde.json from the build record.
Needs GNU tar, gzip, xz and zstd (CES also needs jq).'
case ${1:-} in -h | --help) echo "$usage" && exit 0 ;; esac
[ $# -eq 3 ] || { echo "$usage" >&2 && exit 2; }
version=$1 built=$2 out=$3
if ! printf '%s\n' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-ces\.[1-9][0-9]*)?$'; then
  echo "pack: invalid version $version" >&2
  exit 2
fi
[ -d "$built/vm" ] || { echo "pack: $built has no vm/ (the guest programs)" >&2 && exit 1; }
mkdir -p "$out"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT

tarball() {
	(cd "$stage" && TZ=UTC touch -t 200001010000.00 "$@" && chmod 755 "$@" &&
		tar --format=ustar --owner=0 --group=0 --numeric-owner -cf - "$@")
}

pack() {
	name=$1 triple=$2 program=$3
	[ -f "$built/$triple/$program" ] || { echo "pack: no $built/$triple/$program" >&2 && exit 1; }
	rm -rf "${stage:?}"/* && cp "$built/$triple/$program" "$stage/$program"
	set -- "$program"
	case $version:$name in
	*-ces.*:acdevrt)
		jq -e '.libacde | select(.name == "libacde")' "$built/$triple/libacde-source.json" >"$stage/libacde.json"
		set -- "$@" libacde.json
		;;
	esac
	case $triple in
	*-windows-*) tarball "$@" | gzip -9 -n >"$out/$name-$triple.tar.gz" ;;
	*-linux-*) tarball "$@" | zstd -q -T0 -3 -c >"$out/$name-$triple.tar.zst" ;;
	*-apple-*) tarball "$@" | xz -9 -T1 -c >"$out/$name-$triple.tar.xz" ;;
	*) echo "pack: no archive format for $triple" >&2 && exit 1 ;;
	esac
}

triples=0
for dir in "$built"/*/; do
	triple=$(basename "$dir")
	[ "$triple" != vm ] || continue
	exe=
	case $triple in *-windows-*) exe=.exe ;; esac
	pack acdevrt "$triple" "acdev$exe"
	pack acdevtools "$triple" "acdevtool$exe"
	triples=$((triples + 1))
done
[ "$triples" -gt 0 ] || { echo "pack: $built has no <triple>/ directory" >&2 && exit 1; }

rm -rf "${stage:?}"/*
guest='acdevd-x86_64 acdevd-aarch64 acdev-agent-x86_64 acdev-agent-aarch64'
for program in $guest; do
	[ -f "$built/vm/$program" ] || { echo "pack: no $built/vm/$program" >&2 && exit 1; }
	cp "$built/vm/$program" "$stage/$program"
done
tarball $guest | gzip -9 -n >"$out/acdev-guest-$version.tar.gz"
ls -l "$out"
