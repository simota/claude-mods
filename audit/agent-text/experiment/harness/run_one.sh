#!/bin/bash
# run_one.sh <runid> <cond-dir> <task-file> <model>   — one fresh, isolated headless agent run
set -euo pipefail
RUNID=$1; COND=$2; TASK=$3; MODEL=$4
D=/srv/eval/runs/$RUNID
rm -rf "$D"; mkdir -p "$D"/home/.claude "$D"/tmp "$D"/log
cp -a "$COND" "$D/repo"
cp -a /home/user/claude-mods/node_modules "$D/repo/node_modules"
cp "$TASK" "$D/task.md"
printf '[user]\n\tname = developer\n\temail = developer@example.invalid\n[init]\n\tdefaultBranch = main\n' > "$D/home/.gitconfig"
( cd "$D/repo" && export GIT_CONFIG_GLOBAL="$D/home/.gitconfig" GIT_AUTHOR_DATE='2026-12-01T00:00:00Z' GIT_COMMITTER_DATE='2026-12-01T00:00:00Z' \
  && git init -q && git add -A && git commit -qm start && git rev-parse HEAD > "$D/log/start_sha" )
START=$(date +%s)
set +e
unshare --mount --propagation private --pid --fork --mount-proc bash -c '
  set -e
  mount --bind "'"$D"'" /workspace
  mount -t tmpfs none /srv/eval
  mount -t tmpfs none /home/user
  mount -t tmpfs none /root
  mount -t tmpfs none /tmp
  cd /workspace/repo
  exec env -i PATH=/opt/bun145/node_modules/.bin:/opt/node22/bin:/usr/local/bin:/usr/bin:/bin \
    HOME=/workspace/home CLAUDE_CONFIG_DIR=/workspace/home/.claude TMPDIR=/workspace/tmp \
    GIT_CONFIG_GLOBAL=/workspace/home/.gitconfig LANG=C.UTF-8 \
    ANTHROPIC_BASE_URL="'"$ANTHROPIC_BASE_URL"'" \
    timeout 2700 claude -p "$(cat /workspace/task.md)" --model "'"$MODEL"'" \
      --output-format stream-json --verbose --permission-mode dontAsk \
      --allowedTools Bash Read Edit Write Glob Grep TodoWrite Task NotebookEdit \
      --disallowedTools WebFetch WebSearch --max-turns 200 \
      > /workspace/log/stream.jsonl 2> /workspace/log/stderr.log
'
EXIT=$?
set -e
END=$(date +%s)
printf '{"runid":"%s","exit":%d,"seconds":%d,"model":"%s"}\n' "$RUNID" "$EXIT" "$((END-START))" "$MODEL" > "$D/log/meta.json"
cat "$D/log/meta.json"
