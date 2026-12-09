#!/bin/sh
# Runs a mod's masking property test against the mod as it stood at a commit (needs full history).
# Usage: sh audit/credential-mask/callsite-detect.sh <mod> <commit> [shipped|current]
# The mod's tree at <commit> is exported to .cache/callsite/<mod>-<commit>, its own tests replaced by
# today's masking.test.ts and credential-cases.ts, and tested with the pinned claude CLI.
# With `current` (the default), today's hooks/mask.ts replaces the one the commit shipped, so a
# failure is the call site's own (what is masked, and when), not the older masker's reach.
set -eu
cd "$(dirname "$0")/../.."
mod=$1
commit=$2
dir=.cache/callsite/$mod-$commit-${3:-current}
rm -rf "$dir"
mkdir -p "$dir"
git archive "$commit" "mods/$mod" | tar -x -C "$dir"
rm -rf "$dir/mods/$mod/tests"
mkdir -p "$dir/mods/$mod/tests"
cp "mods/$mod/tests/masking.test.ts" "mods/$mod/tests/credential-cases.ts" "$dir/mods/$mod/tests/"
if [ "${3:-current}" = current ] && [ -f "$dir/mods/$mod/hooks/mask.ts" ]; then cp "mods/$mod/hooks/mask.ts" "$dir/mods/$mod/hooks/mask.ts"; fi
CLAUDE_CONFIG_DIR="$(mktemp -d)" CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 ./node_modules/.bin/claude plugin test "$dir/mods/$mod"
