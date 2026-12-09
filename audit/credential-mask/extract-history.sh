#!/bin/sh
# Rebuilds tests/fixtures/mask-history from git history (needs the full history: git fetch --unshallow).
# Each fixture is the masker exactly as a commit shipped it; MANIFEST records commit, source path and sha256.
# v0 is the one transcription: before 8c4db4d sandbox-lens kept the example command unmasked
# (d60ed70 mods/sandbox-lens/hooks/parse.ts line 41), so v0 reproduces that line alone.
set -eu
cd "$(dirname "$0")/../.."
out=tests/fixtures/mask-history
mkdir -p "$out"
: > "$out/MANIFEST"
emit() { # version commit path
  git show "$2:$3" > "$out/$1.ts"
  printf '%s %s %s %s\n' "$1" "$2" "$3" "$(sha256sum "$out/$1.ts" | cut -c1-64)" >> "$out/MANIFEST"
}
cat > "$out/v0.ts" <<'TS'
// Transcribed from d60ed70 mods/sandbox-lens/hooks/parse.ts:41 (no masking existed yet).
const EXAMPLE_CHARS = 80
export function exampleOf(command: string): string {
  return command.length > EXAMPLE_CHARS ? `${command.slice(0, EXAMPLE_CHARS)}…` : command
}
TS
printf 'v0 d60ed70 transcription:mods/sandbox-lens/hooks/parse.ts:41 %s\n' "$(sha256sum "$out/v0.ts" | cut -c1-64)" >> "$out/MANIFEST"
emit v1 8c4db4d mods/sandbox-lens/hooks/parse.ts
emit v2 6869acd mods/zukan/hooks/mask.ts
emit v3 7e20bbe mods/zukan/hooks/mask.ts
emit v4 908e3b2 mods/zukan/hooks/mask.ts
emit v5 3bdad73 mods/zukan/hooks/mask.ts
emit v6 4ef2ec7 mods/zukan/hooks/mask.ts

# journey-trace keeps its own masker (form fills, typed text, URLs): every version it shipped.
jout=tests/fixtures/journey-history
mkdir -p "$jout"
: > "$jout/MANIFEST"
jemit() { # version commit
  git show "$2:mods/journey-trace/hooks/journey.ts" > "$jout/$1.ts"
  printf '%s %s %s %s\n' "$1" "$2" mods/journey-trace/hooks/journey.ts "$(sha256sum "$jout/$1.ts" | cut -c1-64)" >> "$jout/MANIFEST"
}
jemit j0 f6a4bca
jemit j1 446b17f
jemit j2 be8c953

# browser-cam's pane before it masked (ae5ef65 masked typed text and URLs).
bout=tests/fixtures/browser-cam-history
mkdir -p "$bout"
git show ae5ef65^:mods/browser-cam/hooks/cam.ts > "$bout/c0.ts"
printf 'c0 %s mods/browser-cam/hooks/cam.ts %s\n' "$(git rev-parse --short ae5ef65^)" "$(sha256sum "$bout/c0.ts" | cut -c1-64)" > "$bout/MANIFEST"
