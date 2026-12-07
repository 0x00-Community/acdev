#!/usr/bin/env bash
set -euo pipefail

sudo -n apt-get update -q
sudo -n apt-get install -y -q --no-install-recommends \
  clang libclang-dev llvm pkg-config libglib2.0-dev libgstreamer1.0-dev \
  libgstreamer-plugins-base1.0-dev libpipewire-0.3-dev libspa-0.2-dev \
  libfontconfig-dev zstd
