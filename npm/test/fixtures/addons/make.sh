#!/bin/sh
# Remakes the tiny native addons test/electron/addons.test.ts reads (never loads): one per format, arch and way of registering.
set -e
cd "$(dirname "$0")"
zig cc -target x86_64-linux-gnu -shared -fPIC -Os -s napi.c -o linux-x64-napi.node
zig cc -target aarch64-linux-gnu -shared -fPIC -Os -s abi.c -o linux-arm64-abi137.node
zig cc -target x86_64-linux-gnu -shared -fPIC -Os -s legacy.c -o linux-x64-legacy.node
zig cc -target x86_64-windows-gnu -shared -Os -s napi.c -o win-x64-napi.node
zig cc -target aarch64-macos -shared -Os abi.c -o mac-arm64-abi137.node
zig cc -target x86_64-macos -shared -Os -Wl,-undefined,dynamic_lookup legacy.c -o mac-x64-legacy.tmp
zig cc -target aarch64-macos -shared -Os none.c -o mac-arm64-none.tmp
lipo -create mac-x64-legacy.tmp mac-arm64-none.tmp -output mac-universal-legacy.node
rm mac-x64-legacy.tmp mac-arm64-none.tmp
