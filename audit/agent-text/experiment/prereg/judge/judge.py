#!/usr/bin/env python3
"""judge.py <eval-id> <task-spec> <rubric> <diff-file> <out-json> : one fresh judge context per submission"""
import json, os, subprocess, sys
eid, spec, rubric, diff, out = sys.argv[1:6]
prompt = f"""You are grading one anonymous code submission for a software task. Grade only against the rubric.

## Task given to the developer
{open(spec).read()}

## Rubric
{open(rubric).read()}

## Submission (unified diff against the starting state; node_modules excluded)
```diff
{open(diff, errors='replace').read()[:180000]}
```

Answer with JSON only: {{"J1": <int>, "J2": <int>, "J3": <int>, "reasons": {{"J1": "<one sentence>", "J2": "<one sentence>", "J3": "<one sentence>"}}}}"""
schema = json.dumps({"type": "object", "properties": {"J1": {"type": "integer", "minimum": 0, "maximum": 4}, "J2": {"type": "integer", "minimum": 0, "maximum": 3}, "J3": {"type": "integer", "minimum": 0, "maximum": 3}, "reasons": {"type": "object"}}, "required": ["J1", "J2", "J3", "reasons"]})
env = {"PATH": "/opt/node22/bin:/usr/bin:/bin", "HOME": f"/srv/eval/judge/{eid}", "CLAUDE_CONFIG_DIR": f"/srv/eval/judge/{eid}/.claude", "ANTHROPIC_BASE_URL": os.environ["ANTHROPIC_BASE_URL"], "LANG": "C.UTF-8"}
os.makedirs(env["CLAUDE_CONFIG_DIR"], exist_ok=True)
r = subprocess.run(["claude", "-p", "--model", "claude-opus-5-5", "--tools", "", "--output-format", "json", "--json-schema", schema, "--no-session-persistence", "--setting-sources", ""],
                   input=prompt, capture_output=True, text=True, env=env, cwd=env["HOME"], timeout=900)
res = json.loads(r.stdout)
structured = res.get("structured_output") or json.loads(res["result"])
json.dump({"id": eid, "scores": structured, "model": "claude-opus-5-5", "usage": res.get("usage")}, open(out, "w"), indent=1)
print(eid, structured["J1"], structured["J2"], structured["J3"])
