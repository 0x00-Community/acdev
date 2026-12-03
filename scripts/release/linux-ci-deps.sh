#!/usr/bin/env bash
set -euo pipefail

packages=(clang lld libclang-dev pkg-config libglib2.0-dev libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev
  libpipewire-0.3-dev libspa-0.2-dev libfontconfig-dev zstd)
if [[ ${1:-} == test ]]; then packages+=(libvulkan1 mesa-vulkan-drivers); fi

missing=()
for package in "${packages[@]}"; do
  if ! dpkg-query -W -f='${Status}\n' "$package" 2>/dev/null | grep -qx 'install ok installed'; then
    missing+=("$package")
  fi
done
if [[ ${#missing[@]} -eq 0 ]]; then
  echo 'Linux CI dependencies already installed'
  exit 0
fi

sudo -n apt-get update -q
sudo -n apt-get install -y -q --no-install-recommends "${missing[@]}"
