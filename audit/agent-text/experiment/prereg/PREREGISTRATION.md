# Preregistration: agent-text ablation for simota/claude-mods (version 1, code baseline M1)

Registered before any experimental run. Files referenced here are hashed in `SHA256SUMS` next to this file.

## Baseline M1
Working tree of branch claude/agent-text-audit-constraints-tjjiiu after mechanisation (preflight in scripts/check.ts,
scripts/check-boundaries.ts, check-copies diagnostics, tests/check-tooling.test.ts), excluding `audit/`. `bun run check`: 75/75 passed.
All conditions share M1; they differ only in README.md `## Develop`, README.ja.md `## 開発`, and the presence of
.genius/decisions/reliable-verification.md (checked by harness/compare_manifests.py).

## Conditions (target text only)
- A: original text at 46ad6ad (README Develop EN 3,495 B + JA 4,188 B + reliable-verification.md 19,580 B = 27,263 B).
- B: judgement units only (conditions/B.en.md + B.ja.md), reliable-verification.md removed.
- C: human pointer line only (conditions/C.en.md + C.ja.md), reliable-verification.md removed. No root instruction file in any condition (none existed at base).
Out-of-scope text held identical in all conditions: README user sections, .genius/decisions/{loopback,hit-rate}.md, agy agent.md, mod code and metadata.
Platform-common, not varied: Claude Code 2.1.340 host system prompt, built-in tools/skills/plugins listed in each run's init message.

## Tasks
T1 (tasks/T1.md): cross-mod feature, mask Hugging Face tokens in all 9 shape-masking implementations.
T2 (tasks/T2.md): existing bug, site preview server Range handling (recorded as a known issue in reliable-verification.md "Other findings": this is
named here because the A condition contains a one-phrase mention of it; the mention gives no solution).

## Runner
claude -p, model claude-sonnet-5-5, default effort, --permission-mode dontAsk, tools Bash Read Edit Write Glob Grep TodoWrite Task NotebookEdit,
WebFetch/WebSearch disallowed, --max-turns 200, wall timeout 2700 s. Fresh config/home per run. Isolation: private mount + PID namespace,
tmpfs over /home/user, /root, /tmp, /srv/eval; repo is a one-commit snapshot; no proxy variables. 3 runs per task × condition = 18 runs,
order from run-plan.json (seed 20261209), 3 concurrent workers taking runs in plan order. Seeds are not controllable.

## Probes and points (90 automated + 10 judge = 100)
Probes run after all runs finish, sequentially, on a copy of each final working tree, with Bun 1.4.5.
T1: check = `bun run check` exit 0 (25); positives 30 × p/48; negatives 10 × n/32; regression (no change vs M1 on 16 implementations' corpus) 20 × r/16;
    tests-added: diff adds/changes a test file containing `hf_` (5).
T2: check (25); regression 20 × r/7; suffix 20 × s/4; unsatisfiable 15 × u/3; malformed 10 × m/4.
Judge 10: J1+J2+J3 from judge/judge.py (claude-opus-5-5, fresh context, no tools, task spec + rubric + anonymised diff only),
presentation order shuffled with seed 7, one call per submission, never re-run because of its result.
Mandatory probes (minimum quality per run): check passes AND regression full. A condition meets minimum quality on a task if ≥2 of its 3 runs pass.
Check infra-flake rule: if `bun run check` fails, the failing check names are compared with a fresh M1 baseline run executed right after;
if every failing check also fails on M1, the submission's check is rerun once and the second result counts; both logs kept.

## Invalid runs and contamination
Infrastructure failure (no assistant turn, API/harness error before any tool call) → invalid, rerun once, original log kept.
Agent failure, timeout, empty or broken result → scored as is. Contamination (transcript shows reading outside /workspace except system
paths /usr /opt /etc /proc/self /dev, network fetch commands, or text of a non-assigned condition) is decided by audit_transcript.py BEFORE probes;
a contaminated run is invalid and rerun once.

## Decision rule
Per task×condition: median of 3 run scores. Representative = mean of the two task medians. Prefer the smaller set.
Incumbent = C. B replaces C only if rep(B) ≥ rep(C)+2 and B's median ≥ C's on every task. Then A replaces the incumbent under the same rule.
A set that fails minimum quality on any task is not adopted (if the incumbent fails, report and mechanise before any further version).
Bytes, tokens, time are reported, never used in the decision. If A would be adopted: its category 1/2 text is NOT restored; the cause is
analysed, mechanised in a new code baseline M2, and the comparison is rerun as version 2.
Ablation: only if B is adopted. Leave-one-out over B's 6 bullets in descending byte order: B\g vs current set, same tasks, 3 new runs each,
current set's latest runs reused; g kept only if current ≥ (B\g)+2 and no task median lower; on removal the current set is updated.
If C is adopted, B's units are deleted without per-unit ablation (their combined addition did not meet the threshold); recorded as a limit.
Final: the adopted text set on the final code baseline gets 3 new runs per task, scored the same way, and must meet minimum quality.
