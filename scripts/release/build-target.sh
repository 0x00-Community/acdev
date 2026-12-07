#!/usr/bin/env bash
set -euo pipefail

target=$1
shift
mode=build
toolchains=${XDG_CACHE_HOME:-$HOME/.cache}/acdev-ci/toolchains
while (($#)); do
  case $1 in
    --toolchains) toolchains=${2:?--toolchains needs a directory}; shift 2 ;;
    --toolchains=*) toolchains=${1#*=}; shift ;;
    -*) echo "build-target.sh: unknown argument $1 (TARGET [MODE] [--toolchains DIR])" >&2; exit 2 ;;
    *) mode=$1; shift ;;
  esac
done
host=$(uname -s)/$(uname -m)
cargo_build=(cargo build)
exe=
guest=

case $target in
  x86_64-unknown-linux-gnu)
    [[ $host == Linux/x86_64 ]]
    guest=x86_64
    ;;
  aarch64-unknown-linux-gnu)
    [[ $host == Darwin/arm64 ]]
    guest=aarch64
    ;;
  x86_64-pc-windows-msvc)
    [[ $host == Linux/x86_64 ]]
    cargo_build=(cargo xwin build --xwin-arch x86_64 --xwin-include-atl)
    exe=.exe
    ;;
  aarch64-apple-darwin)
    [[ $host == Darwin/arm64 ]]
    ;;
  x86_64-apple-darwin)
    [[ $host == Linux/x86_64 ]]
    cargo_build=(cargo zigbuild)
    ;;
  *) echo "Unsupported release target: $target" >&2; exit 2 ;;
esac

verify() {
  local arch description program
  case $target in
    x86_64-unknown-linux-gnu) description='ELF 64-bit.*x86-64' ;;
    aarch64-unknown-linux-gnu) description='ELF 64-bit.*(ARM aarch64|AArch64)' ;;
    x86_64-pc-windows-msvc) description='PE32\+ executable.*x86-64' ;;
    aarch64-apple-darwin) description='Mach-O 64-bit (executable arm64|arm64 executable)' ;;
    x86_64-apple-darwin) description='Mach-O 64-bit (executable x86_64|x86_64 executable)' ;;
  esac
  for program in "built/$target/acdev-win$exe" "built/$target/acdevtool$exe" "built/$target/acdev-vm$exe"; do
    [[ -s $program ]] || return 1
    file -b "$program" | grep -E "$description" || return 1
    chmod +x "$program"
    if [[ -n $guest ]]; then
      llvm-readelf --version-info "$program" | python3 -c '
import re
import sys

versions = re.findall(r"GLIBC_(\d+)\.(\d+)", sys.stdin.read())
minimum = max((int(major), int(minor)) for major, minor in versions)
print(f"Requires glibc {minimum[0]}.{minimum[1]} or later")
if minimum > (2, 39):
    sys.exit("The Linux release targets Ubuntu 24.04 (glibc 2.39)")
' || return 1
    fi
  done
  if [[ -n $guest ]]; then
    if [[ $guest == x86_64 ]]; then arch=x86-64; else arch='(ARM aarch64|AArch64)'; fi
    program=built/vm/acdev-vm-$guest
    [[ -s $program ]] || return 1
    file -b "$program" | grep -E "ELF 64-bit.*$arch.*(statically linked|static-pie linked)" || return 1
    LC_ALL=C grep -aoE "acdev-vm [0-9]+\.[0-9]+\.[0-9]+ \(contract level [0-9]+, min level [0-9]+, protocol [0-9]+, target $guest-unknown-linux-musl\)" "$program" || return 1
    chmod +x "$program"
  fi
}

if [[ $mode == verify ]]; then
  verify
  exit
fi
[[ $mode == build ]]

case $target in
  *-unknown-linux-gnu)
    sysroot=$toolchains/noble-$guest
    multiarch=$guest-linux-gnu
    libdir=$sysroot/usr/lib/$multiarch
    [[ -f $libdir/libc.so.6 && -f $libdir/pkgconfig/gstreamer-1.0.pc && -d $sysroot/usr/lib/gcc/$multiarch ]] ||
      { echo "Ubuntu 24.04 sysroot missing or incomplete: $sysroot" >&2; exit 1; }
    command -v clang >/dev/null
    lld=$(command -v ld.lld)
    bin=$toolchains/bin
    mkdir -p "$bin"
    for driver in clang clang++; do
      compiler=$bin/$target-$driver
      printf '#!/usr/bin/env bash\nexec %q --target=%q --sysroot=%q --gcc-toolchain=%q -fuse-ld=%q "$@"\n' \
        "$(command -v "$driver")" "$multiarch" "$sysroot" "$sysroot/usr" "$lld" > "$compiler"
      chmod +x "$compiler"
    done
    linker=$bin/$target-clang
    cxx=$bin/$target-clang++
    printf '#!/usr/bin/env bash\nexec %q --format=gnu "$@"\n' "$(command -v llvm-ar)" > "$bin/$target-ar"
    ln -sf "$(command -v llvm-nm)" "$bin/$target-nm"
    ln -sf "$(command -v llvm-ranlib)" "$bin/$target-ranlib"
    chmod +x "$bin/$target-ar"
    export PATH="$bin:$PATH"
    key=${target//-/_}
    upper=$(printf '%s' "$key" | tr '[:lower:]' '[:upper:]')
    cross_flags="--target=$multiarch --sysroot=$sysroot -I$sysroot/usr/include/$multiarch"
    export "PKG_CONFIG_SYSROOT_DIR_$key=$sysroot"
    export "PKG_CONFIG_LIBDIR_$key=$libdir/pkgconfig:$sysroot/usr/lib/pkgconfig:$sysroot/usr/share/pkgconfig"
    export "PKG_CONFIG_PATH_$key=" "PKG_CONFIG_ALLOW_CROSS_$key=1"
    export "BINDGEN_EXTRA_CLANG_ARGS_$key=$cross_flags"
    export "CC_$key=$linker" "CXX_$key=$cxx"
    export "AR_$key=$target-ar" "RANLIB_$key=$target-ranlib"
    export "CFLAGS_$key=$cross_flags" "CXXFLAGS_$key=$cross_flags"
    export "CARGO_TARGET_${upper}_RUSTFLAGS=-C linker=$linker -L native=$libdir -C link-arg=-Wl,-rpath-link,$libdir"
    if [[ $host == Darwin/arm64 ]]; then
      LIBCLANG_PATH=$(xcode-select -p)/usr/lib
      export LIBCLANG_PATH
    fi
    ;;
  x86_64-pc-windows-msvc)
    command -v clang-cl >/dev/null
    command -v llvm-lib >/dev/null
    command -v cargo-xwin >/dev/null
    export XWIN_CACHE_DIR=$toolchains/xwin
    ;;
  x86_64-apple-darwin)
    export SDKROOT=$toolchains/MacOSX26.5.sdk
    [[ -f $SDKROOT/usr/lib/libSystem.tbd ]] ||
      { echo "macOS SDK missing: $SDKROOT" >&2; exit 1; }
    export PATH="$toolchains/zig-0.17.1:$PATH"
    command -v zig >/dev/null
    command -v cargo-zigbuild >/dev/null
    ;;
esac

"${cargo_build[@]}" --locked --profile dist -p acdev --bin acdev-win --target "$target"
"${cargo_build[@]}" --locked --release --manifest-path crates/acdevtool/Cargo.toml --target "$target"
"${cargo_build[@]}" --locked --release --manifest-path crates/acdev-vm/Cargo.toml --target "$target"
mkdir -p "built/$target"
cp "$CARGO_TARGET_DIR/$target/dist/acdev-win$exe" "$CARGO_TARGET_DIR/$target/release/acdevtool$exe" \
  "$CARGO_TARGET_DIR/$target/release/acdev-vm$exe" "built/$target/"

if [[ -n $guest ]]; then
  musl=$guest-unknown-linux-musl
  mkdir -p built/vm
  (cd crates/acdev-vm && cargo build --locked --release --target "$musl")
  cp "$CARGO_TARGET_DIR/$musl/release/acdev-vm" "built/vm/acdev-vm-$guest"
fi

verify
