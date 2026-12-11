#!/usr/bin/env bash
# Commits the lock file $1 as community-companions.json on main with the message $2, but only over the copy whose
# sha256 is $3 (the one this run read or reserved); retries when main moved for another reason.
set -euo pipefail
lock="$1"
message="$2"
expected="$3"
target="$(sha256sum "$lock" | cut -d' ' -f1)"
git config user.name 'github-actions[bot]'
git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
for attempt in 1 2 3; do
  current="$(sha256sum community-companions.json | cut -d' ' -f1)"
  if [[ "$current" == "$target" ]]; then
    echo "community-companions.json is already up to date"
    exit 0
  fi
  if [[ "$current" != "$expected" ]]; then
    echo "::error::community-companions.json on main moved on since this run read it; the next run starts from it"
    exit 1
  fi
  cp "$lock" community-companions.json
  git commit -q -s -m "$message" -- community-companions.json
  if git push origin HEAD:main; then
    exit 0
  fi
  git fetch -q origin main
  git reset -q --hard origin/main
done
echo "::error::Could not push community-companions.json"
exit 1
