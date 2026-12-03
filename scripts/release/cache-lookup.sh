#!/usr/bin/env bash
set -euo pipefail

artifact() {
  gh api "repos/$GITHUB_REPOSITORY/actions/runs/$1/artifacts?name=$2" \
    --jq '.artifacts[] | select(.expired == false) | .id' | head -n1
}

built=$(artifact "$GITHUB_RUN_ID" "built-$T")
if [[ -n $built ]]; then
  echo "build-id=$built" >> "$GITHUB_OUTPUT"
  exit 0
fi
