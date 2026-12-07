#!/usr/bin/env bash
set -euo pipefail
out=${1:?expected an output directory}
mkdir -p "$out"
out=$(cd "$out" && pwd)
cd "$(dirname "$0")/../.."
sdk=${2:?expected the SDK from the locked libacde package}
tool=${ACDEV_ESBUILD:?set ACDEV_ESBUILD to the pinned native esbuild}
stage=$(mktemp -d "$out/check-build.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
"$tool" scripts/cli/check-host.mjs --bundle --format=iife --global-name=checkHost --outfile="$stage/host.js"
"$tool" scripts/cli/check.ts --bundle --platform=node --packages=external --preserve-symlinks \
  --format=iife --global-name=acdevCheck --define:import.meta.dirname=CHECK_DIR \
  --define:ACDEV_API_LEVEL="$(cat "$sdk/api-level")" --define:ACDEV_MIN_API_LEVEL="$(cat "$sdk/min-api-level")" \
  --log-override:empty-import-meta=silent --outfile="$stage/validator.js"
{
  echo 'function validator(cliRoot) {'
  cat "$stage/host.js"
  echo 'const { require, process, Buffer, CHECK_DIR } = checkHost;'
  cat "$stage/validator.js"
  echo 'return acdevCheck; }'
  echo 'export function checkProject(dir, platform, cliRoot) { return validator(cliRoot).checkProject(dir, platform) }'
  echo 'export function runCheck(args, cliRoot) {'
  echo '  try { return validator(cliRoot).runCheck(args) }'
  echo '  catch (error) { globalThis.acde_sys.stderr("acdev: check: " + error.message + "\n"); return 1 }'
  echo '}'
} > "$stage/check.mjs"
mv "$stage/check.mjs" "$out/check.mjs"
