#!/bin/sh
# Mods share no code, so a few files are copies of another mod's; each copy must stay identical to its owner.
# Each group is: owner, then every copy. On a mismatch, edit the owner, copy it over every listed copy,
# then run `bun run check` (or `bun run test:mods <each mod in the group>`).
set -eu
cd "$(dirname "$0")/.."
status=0
for group in \
  'mods/done-gate/hooks/shell.ts mods/zukan/hooks/shell.ts mods/hit-rate/hooks/shell.ts mods/kachi/hooks/shell.ts' \
  'mods/done-gate/hooks/execution.ts mods/hit-rate/hooks/execution.ts mods/kachi/hooks/execution.ts' \
  'mods/zukan/hooks/mask.ts mods/sandbox-lens/hooks/mask.ts mods/side-effect-ledger/hooks/mask.ts mods/artifact-shelf/hooks/mask.ts mods/browser-cam/hooks/mask.ts mods/stack-dock/hooks/mask.ts mods/rule-promote/hooks/mask.ts mods/handoff/hooks/mask.ts mods/hit-rate/hooks/mask.ts' \
  'mods/zukan/tests/credential-cases.ts mods/artifact-shelf/tests/credential-cases.ts mods/stack-dock/tests/credential-cases.ts mods/journey-trace/tests/credential-cases.ts' \
  'mods/review-mods/hooks/fingerprint.ts mods/ci-rehearsal/hooks/fingerprint.ts' \
  'mods/rule-promote/hooks/store.ts mods/hit-rate/hooks/store.ts mods/loopback/hooks/store.ts mods/todo-agent/hooks/store.ts'; do
  set -- $group
  owner=$1
  shift
  if [ ! -f "$owner" ]; then
    echo "check-copies: owner $owner is missing" >&2
    status=1
    continue
  fi
  for copy in "$@"; do
    if [ ! -f "$copy" ]; then
      echo "check-copies: $copy (a copy of $owner) is missing" >&2
      status=1
    elif ! cmp -s "$owner" "$copy"; then
      echo "check-copies: $copy differs from its owner $owner; edit the owner, then copy it to: $*" >&2
      status=1
    fi
  done
done
exit $status
