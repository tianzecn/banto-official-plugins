#!/usr/bin/env bash
# Commits the lock file $1 as community-companions.json on main with the message $2, retrying on a moved main.
set -euo pipefail
lock="$1"
message="$2"
git config user.name 'github-actions[bot]'
git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
for attempt in 1 2 3; do
  cp "$lock" community-companions.json
  if git diff --quiet -- community-companions.json; then
    echo "community-companions.json is already up to date"
    exit 0
  fi
  git commit -q -s -m "$message" -- community-companions.json
  if git push origin HEAD:main; then
    exit 0
  fi
  git fetch -q origin main
  git reset -q --hard origin/main
done
echo "::error::Could not push community-companions.json"
exit 1
