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

if [[ ${RUNNER_ENVIRONMENT:-} == self-hosted ]]; then exit 0; fi

name="release-cache-v1-$T"
gh api "repos/$GITHUB_REPOSITORY/actions/workflows/release.yaml/runs?event=push&status=success&per_page=8" \
  --jq '.workflow_runs[] | select(.head_repository.full_name == .repository.full_name) | select((.head_branch // "") | test("^v[0-9]+\\.[0-9]+\\.[0-9]+$")) | .id' |
  while read -r run; do
    id=$(artifact "$run" "$name")
    if [[ -n $id ]]; then
      printf 'cache-id=%s\ncache-run=%s\n' "$id" "$run" >> "$GITHUB_OUTPUT"
      echo "Using $name from release run $run"
      break
    fi
  done
