#!/usr/bin/env bash
set -euo pipefail

js=$(cd "${1:-$(dirname "$0")/esbuild}" && pwd -P)
case $(uname -s) in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  MINGW*|MSYS*) os=win32 ;;
  *) echo "unsupported build host OS" >&2; exit 1 ;;
esac
case $(uname -m) in
  x86_64|amd64) arch=x64 ;;
  aarch64|arm64) arch=arm64 ;;
  *) echo "unsupported build host architecture" >&2; exit 1 ;;
esac
platform=$os-$arch
package=@esbuild/$platform
member=bin/esbuild
if [[ $os == win32 ]]; then member=esbuild.exe; fi

if [[ -z ${ACDEV_ESBUILD_ARCHIVE_DIR:-} ]] && command -v acdev >/dev/null && acdev pm --help 2>&1 | grep 'pm .*install' >/dev/null; then
  acdev pm install "$js" --target "$platform" >&2
  tool=$js/.acde/packages/$package/$member
else
  pin=$(jq -er --arg pkg "$package" '
    select(.version == 1 and .registry == "https://registry.npmjs.org")
    | .packages[$pkg]
    | select((.version | test("^[0-9]+\\.[0-9]+\\.[0-9]+$"))
        and (.integrity | test("^sha512-[A-Za-z0-9+/]{86}==$")))
    | [.version, .integrity] | @tsv' "$js/acde.lock")
  IFS=$'\t' read -r version integrity <<< "${pin%$'\r'}"
  temp=${RUNNER_TEMP:-${TMPDIR:-/tmp}}
  if [[ $os == win32 ]]; then temp=$(cygpath -au "$temp"); fi
  stage=$(mktemp -d "$temp/acdev-esbuild.XXXXXXXX")
  trap 'rm -rf "$stage"' EXIT
  valid_archive() {
    [[ -f $1 ]] && [[ sha512-$(openssl dgst -sha512 -binary "$1" | openssl base64 -A) == "$integrity" ]]
  }
  cached=${ACDEV_ESBUILD_ARCHIVE_DIR:+$ACDEV_ESBUILD_ARCHIVE_DIR/$platform-$version.tgz}
  if [[ -n $cached ]] && valid_archive "$cached"; then
    archive=$cached
    echo "$package: using verified cached archive" >&2
  else
    archive=$stage/package.tgz
    curl --fail --silent --show-error --location --retry 3 --proto '=https' --proto-redir '=https' \
      "https://registry.npmjs.org/$package/-/$platform-$version.tgz" -o "$archive"
    valid_archive "$archive" || { echo "$package: SHA-512 mismatch" >&2; exit 1; }
    if [[ -n $cached ]]; then
      mkdir -p "$(dirname "$cached")"
      pending=$(mktemp "$cached.XXXXXXXX")
      cp "$archive" "$pending"
      mv -f "$pending" "$cached"
    fi
  fi
  tool=$stage/${member##*/}
  tar -xOzf "$archive" "package/$member" > "$tool"
  chmod +x "$tool"
  [[ $("$tool" --version) == "$version" ]] || { echo "$package: version mismatch" >&2; exit 1; }
  if [[ -n ${ACDEV_ESBUILD_ARCHIVE_DIR:-} ]]; then
    installed=$ACDEV_ESBUILD_ARCHIVE_DIR/bin/$platform-$version/${member##*/}
    mkdir -p "$(dirname "$installed")"
    if [[ ! -x $installed ]] || ! cmp -s "$tool" "$installed"; then
      pending=$(mktemp "$installed.XXXXXXXX")
      cp "$tool" "$pending"
      chmod +x "$pending"
      mv -f "$pending" "$installed"
    fi
    tool=$installed
  else
    if [[ $archive == "$stage/package.tgz" ]]; then rm "$archive"; fi
    trap - EXIT
  fi
fi
[[ -x $tool ]] || { echo "missing esbuild: $tool" >&2; exit 1; }
if [[ $os == win32 ]]; then cygpath -am "$tool"; else printf '%s\n' "$tool"; fi
