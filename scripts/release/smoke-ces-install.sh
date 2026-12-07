#!/usr/bin/env bash
set -euo pipefail

release=$(cd "$1" && pwd)
tag=$2
[[ $tag =~ ^ces-[1-9][0-9]*$ ]]
version=1.2.3-ces.${tag#ces-}
scratch=$(mktemp -d)
server=
trap 'if [[ -n $server ]]; then kill "$server" 2>/dev/null || true; fi; rm -rf "$scratch"' EXIT
mkdir -p "$scratch/serve" "$scratch/home"
ln -s "$release/$version" "$scratch/serve/$tag"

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
