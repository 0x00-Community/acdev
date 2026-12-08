#!/usr/bin/env bash
set -euo pipefail

release=$(cd "$1" && pwd)
tag=$2
[[ $tag =~ ^ces-[1-9][0-9]*$ ]]
version=1.2.3-ces.${tag#ces-}
scratch=$(mktemp -d)
server=
trap 'if [[ -n $server ]]; then kill "$server" 2>/dev/null || true; fi; rm -rf "$scratch"' EXIT
mkdir -p "$scratch/serve/$tag" "$scratch/home"
# the release as the CES channel serves it: ces-N/ with the archives, SHA256SUMS, the installers and release.json
for file in "$release/$version"/*; do ln -s "$file" "$scratch/serve/$tag/"; done
ln -s "$release/install.sh" "$release/install.ps1" "$scratch/serve/$tag/"
ln -s "$release/latest.json" "$scratch/serve/$tag/release.json"

python3 - "$scratch/serve" "$scratch/port" <<'PY' &
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import os
import sys

os.chdir(sys.argv[1])
with ThreadingHTTPServer(("127.0.0.1", 0), SimpleHTTPRequestHandler) as server:
    Path(sys.argv[2]).write_text(str(server.server_port))
    server.serve_forever()
PY
server=$!
for _ in {1..50}; do
  if [[ -s $scratch/port ]]; then break; fi
  sleep 0.1
done
port=$(cat "$scratch/port")
install=$scratch/install
HOME="$scratch/home" ACDEV_INSTALL="$install" ACDEV_DIST="http://127.0.0.1:$port" \
  sh "$release/install.sh" --no-modify-path
"$install/bin/acdev" --version | tee "$scratch/version"
test "$(head -n 1 "$scratch/version")" = "$version"
runtime="$install/versions/$version/libexec/acdev"
file -b "$runtime" | grep -E 'ELF 64-bit.*x86-64'
"$runtime" --version | grep -F "acdev $version (contract level "

printf '%s\n' 'acde_sys.stdout("CES runtime script executed\n")' > "$scratch/ok.mjs"
printf '%s\n' 'throw new Error("CES runtime script failure")' > "$scratch/throw.mjs"
HOME="$scratch/home" "$runtime" run "$scratch/ok.mjs" > "$scratch/script-ok" 2>&1
grep -F 'CES runtime script executed' "$scratch/script-ok"
code=0
HOME="$scratch/home" "$runtime" run "$scratch/throw.mjs" || code=$?
if [[ $code != 1 ]]; then
  printf 'CES runtime run: expected status 1 from an uncaught exception, got %s\n' "$code" >&2
  exit 1
fi

# acdev update, from the installed acdev, against the local CES channel: this release is the newest there
mirror="http://127.0.0.1:$port"
checked=0
HOME="$scratch/home" ACDEV_CES_DIST="$mirror" "$install/bin/acdev" update --check > "$scratch/check" || checked=$?
cat "$scratch/check"
[[ $checked == 0 ]] || { echo "acdev update --check: expected 0 (the newest), got $checked" >&2; exit 1; }
grep -Fx "acdev $version is the newest CES release" "$scratch/check"
HOME="$scratch/home" ACDEV_CES_DIST="$mirror" "$install/bin/acdev" update "$tag" --yes | grep -Fx "acdev $version is already $tag"

# and from the newest release published before it, installed from the download site, to this one (a release is
# published once its release.json is up, and a tag whose run never finished has none; releases before ces-9 have no
# acdev update)
previous=$(( ${tag#ces-} - 1 ))
while (( previous >= 9 )); do
  code=$(curl -sS --retry 3 -o /dev/null -w '%{http_code}' "https://dl.0x00.community/ces/acdev/ces-$previous/release.json")
  case $code in
    200) break ;;
    404) echo "ces-$previous: not published"; previous=$(( previous - 1 )) ;;
    *) echo "GET ces-$previous/release.json returned HTTP $code" >&2; exit 1 ;;
  esac
done
if (( previous < 9 )); then
  echo "acdev update from ces-$previous: skipped, ces-$previous has no acdev update"
  exit 0
fi
old=$scratch/previous
curl -fsSL --retry 3 "https://dl.0x00.community/ces/acdev/ces-$previous/install.sh" -o "$scratch/previous.sh"
HOME="$scratch/home" ACDEV_INSTALL="$old" sh "$scratch/previous.sh" --no-modify-path
test "$("$old/bin/acdev" --version | head -n 1)" = "1.2.3-ces.$previous"
outdated=0
HOME="$scratch/home" ACDEV_INSTALL="$old" ACDEV_CES_DIST="$mirror" "$old/bin/acdev" update --check || outdated=$?
[[ $outdated == 4 ]] || { echo "acdev update --check on ces-$previous: expected 4, got $outdated" >&2; exit 1; }
HOME="$scratch/home" ACDEV_INSTALL="$old" ACDEV_CES_DIST="$mirror" "$old/bin/acdev" update --yes
test "$("$old/bin/acdev" --version | head -n 1)" = "$version"
"$old/versions/$version/libexec/acdev" --version | grep -F "acdev $version (contract level "
echo "acdev update: ces-$previous -> $tag"
