#!/usr/bin/env bash
# Tells every app in .github/apps.txt of a new Singular: a repository_dispatch <event> with { "version": <version> }.
# Usage: scripts/tell-apps.sh singular-released|singular-next <version>
# TOKEN is a fine-grained token that reaches the apps' repos with Contents: read and write (what repository_dispatch
# asks). Without one it warns and stops. DRY_RUN=1 prints what it would send. Every app is tried; one that refuses
# fails the run at the end, after the others were told.
set -uo pipefail
event=${1:?event}
version=${2:?version}
list="$(dirname "$0")/../.github/apps.txt"
apps=$(grep -v '^\s*#' "$list" | tr -d ' \t\r' | grep -v '^$')
if [ -z "${TOKEN:-}" ] && [ "${DRY_RUN:-}" != 1 ]; then
  echo "::warning::No APPS_DISPATCH_TOKEN secret: no app was told of $event $version."
  exit 0
fi
failed=0
for repo in $apps; do
  body="{\"event_type\":\"$event\",\"client_payload\":{\"version\":\"$version\"}}"
  if [ "${DRY_RUN:-}" = 1 ]; then echo "would tell $repo: $body"; continue; fi
  if curl -fsS -X POST "${GITHUB_API_URL:-https://api.github.com}/repos/$repo/dispatches" \
    -H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github+json" -H "X-GitHub-Api-Version: 2022-11-28" \
    -d "$body"; then
    echo "told $repo: $event $version"
  else
    echo "::error::Could not tell $repo of $event $version (does APPS_DISPATCH_TOKEN reach it?)"
    failed=1
  fi
done
exit $failed
