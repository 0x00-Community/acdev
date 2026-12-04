#!/usr/bin/env bash
set -euo pipefail

known_hosts=$(mktemp "$RUNNER_TEMP/acdev-known-hosts.XXXXXX")
gh api meta --jq '.ssh_keys[] | "github.com " + .' > "$known_hosts"
test -s "$known_hosts"
printf 'GIT_SSH_COMMAND=ssh -o StrictHostKeyChecking=yes -o UserKnownHostsFile=%q\n' "$known_hosts" >> "$GITHUB_ENV"
