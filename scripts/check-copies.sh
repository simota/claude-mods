#!/bin/sh
# Mods share no code, so a few files are copies of another mod's; each pair must stay identical.
set -eu
cd "$(dirname "$0")/.."
status=0
for pair in \
  'mods/done-gate/hooks/shell.ts mods/zukan/hooks/shell.ts' \
  'mods/done-gate/hooks/shell.ts mods/hit-rate/hooks/shell.ts' \
  'mods/done-gate/hooks/shell.ts mods/kachi/hooks/shell.ts' \
  'mods/done-gate/hooks/execution.ts mods/hit-rate/hooks/execution.ts' \
  'mods/done-gate/hooks/execution.ts mods/kachi/hooks/execution.ts' \
  'mods/zukan/hooks/mask.ts mods/side-effect-ledger/hooks/mask.ts' \
  'mods/zukan/hooks/mask.ts mods/artifact-shelf/hooks/mask.ts' \
  'mods/zukan/hooks/mask.ts mods/browser-cam/hooks/mask.ts' \
  'mods/zukan/hooks/mask.ts mods/stack-dock/hooks/mask.ts' \
  'mods/zukan/hooks/mask.ts mods/rule-promote/hooks/mask.ts' \
  'mods/zukan/hooks/mask.ts mods/handoff/hooks/mask.ts' \
  'mods/review-mods/hooks/fingerprint.ts mods/ci-rehearsal/hooks/fingerprint.ts' \
  'mods/rule-promote/hooks/store.ts mods/hit-rate/hooks/store.ts' \
  'mods/rule-promote/hooks/store.ts mods/loopback/hooks/store.ts' \
  'mods/rule-promote/hooks/store.ts mods/todo-agent/hooks/store.ts'; do
  set -- $pair
  if ! cmp -s "$1" "$2"; then
    echo "check-copies: $2 differs from $1" >&2
    status=1
  fi
done
exit $status
