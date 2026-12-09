# Agent-text audit: report

Audited base `46ad6ad`. This directory is an audit record, not guidance for agents working in the repository.

## Outcome

| | Before | After |
| --- | --- | --- |
| Target text (README Develop EN/JA + `.genius/decisions/reliable-verification.md`) | 27,263 B / 9,078 tok | 354 B / 122 tok (one pointer line per README) |
| Auto-injected agent text from this repository | 0 (no CLAUDE.md, AGENTS.md, skills, rules) | 0 |
| Target text observed in any agent run | — | 0 of 18 runs (A, B and C alike) |

- **Deleted:** 26,909 B of target text (README.md Develop 3,495→156 B, README.ja.md 開発 4,188→198 B, `reliable-verification.md` 19,580 B removed; its history stays in git and PR #41).
- **Moved to checks** (all run by `bun run check` and CI; each proven to fail on a violation in `tests/check-tooling.test.ts`):
  toolchain preflight in `scripts/check.ts` (it found this container running Bun 1.4.4 against the 1.4.5 pin);
  `scripts/check-boundaries.ts` — mod import isolation, no skipped/only tests or `@ts-ignore`-family directives, read-only agy tool lists;
  `scripts/check-copies.sh` owner/copy diagnostics and missing-copy failure; a regression test that keeps the staged dependency typecheck from being removed.
- **Kept:** one pointer line per README (`bun install --frozen-lockfile`, `bun run check`, commands in `package.json`) as the human contributor entry point. It was present in conditions B and C.
- **Deleted by the preregistered rule:** the six judgement bullets of condition B (verification limits, engine authority, evidence never empty-success, no relaxed assertions/budgets, copy contracts, async/persisted-state testing). B did not beat C by ≥2 points (98.5 vs 99.0), so they were removed without per-bullet ablation.
- **Unit-level dispositions:** `classification.md`. **Inventory:** `inventory.base.json` (`inventory.ts`, tokens in `tokens.json`).

## Experiment v1 (code baseline M1 = mechanised checks, 75/75 `bun run check`)

Preregistered before any run (hashes in `experiment/prereg`, amendments in `experiment/prereg/addendum/AMENDMENTS.md`).
Runner: `claude -p`, claude-sonnet-5-5, 3 fresh runs per task × condition, isolated in a private mount + PID namespace (originals, other runs, `/root`, `/tmp` hidden; one-commit repo; no proxy; web tools disabled).
Judge: claude-opus-5-5, fresh context per submission, no tools, anonymised diff + task + rubric, shuffled order.
Tasks: T1 mask Hugging Face tokens in all 9 credential-shape implementations (cross-mod, copied helper); T2 fix the site preview server's Range handling (a recorded known bug).

| Task | Cond | Scores (3 runs) | Median | Mandatory passed | Target text bytes | Mean input tok (incl. cache) | Mean tool calls |
| --- | --- | --- | --- | --- | --- | --- | --- |
| T1 | A | 99, 100, 100 | 100 | 3/3 | 27,263 | 461,729 | 15.0 |
| T1 | B | 100, 75, 99 | 99 | 2/3 | 4,019 | 340,360 | 10.7 |
| T1 | C | 99, 100, 100 | 100 | 3/3 | 354 | 415,501 | 13.0 |
| T2 | A | 98, 98, 99 | 98 | 3/3 | 27,263 | 177,526 | 7.3 |
| T2 | B | 98, 97, 98 | 98 | 3/3 | 4,019 | 223,864 | 9.3 |
| T2 | C | 97, 98, 99 | 98 | 3/3 | 354 | 267,363 | 11.3 |

Representative: A 99.0, B 98.5, C 99.0 → **C adopted** (smallest; neither larger set ≥ +2). The single low score (B/T1, 75) is a run whose own new test ignored `exampleOf`'s 120-character cut, so `bun run check` failed; no target text was involved.
Invalid runs: r07, r10, r11 first attempts were killed by the controller's 30-minute tool limit (infrastructure) and rerun once; originals kept. No contamination (no foreign text, no network fetch, no access outside the workspace).

## Final verification (adopted set C on the final tree, including this directory except `experiment/`)

Six new isolated runs (seed 20261210), same runner, probes, scoring and judge. T1: 99, 100, 98 (median 99); T2: 99, 99, 99 (median 99); representative 99.0.
Mandatory probes passed in 6/6 runs; no contamination; no run opened README, `.genius/` or `audit/`. Mean input incl. cache: T1 413,024 tok, T2 222,961 tok.
`experiment/` (with the hidden probes and reference diffs) was added after these runs so that they could not read it.
Final `bun run check`: 75/75.

## Reproducing

`experiment/harness/` holds the condition builder, isolated runner, transcript audit, scoring, judge and aggregation scripts; `experiment/prereg/`
the registered tasks, probes, rubrics, conditions, run plans, hashes and the dated amendments (detector false positives fixed before scoring;
three runs killed by the controller's tool time limit and rerun). `experiment/results/` has per-run scores, audits, judge scores with the
anonymisation map, and `aggregate.json`; `experiment/transcripts/` the gzipped stream-json of every run, including the invalid ones;
`experiment/submissions/` each run's diff. Paths under `/root/audit-private` and `/srv/eval` are where the scripts ran in the audit container.

## Exposure

1. Never explicitly opened: README.md, README.ja.md, every `.genius/` file — in all 18 runs.
2. Auto-injected but not opened: none from the repository. Host-provided built-in skills/plugins (including `cc-plugin-agents-md`, which would read AGENTS.md) were listed in every run's init message and are identical across conditions.
3. Content never observed: all target units, in every condition (raw transcripts contain no `README` or `.genius` string at all).
4. Not observable: the host system prompt and tool definitions (platform-common; their size is the fixed part of each run's input).

Token use differences between conditions therefore come from the agents' own exploration, not from the target text; the target text's measured context cost in these runs was 0 tokens in every condition. Its stored size and its cost when read (9,078 tok for A) are reported separately above.

## What this does and does not show

- Shown for these two tasks, this model and this environment: removing the target text did not lower scores, and the text was never read.
- Helpful/harmful attribution per unit: not established. No unit was ever exposed, so no behaviour can be tied to a unit; the B-vs-C comparison bounds the combined effect of the judgement bullets only when an agent does not seek them out.
- Not verified: tasks where an agent would read the README (for example a request about how to develop or test a mod); other models; the owner's `/genius` workflow, which reads `.genius/decisions/` and keeps the two out-of-scope records.
- Unresolved: whether the SDK prevents a mod from writing another mod's state (RV7 in `classification.md`); the generated SDK types are not in the repository.
- Out of scope and unchanged: README user sections, `.genius/decisions/{loopback,hit-rate}.md`, agy agent definitions (tool lists now checked), model-facing strings in mod code.
- Removed knowledge: the note that the site preview server mishandles suffix and unsatisfiable Range requests (T2's bug) is no longer in the tree; the fix is not part of this change.

Note: token-shaped strings (all synthetic test fixtures written by the runs) are replaced by `<prefix>REDACTED` in the plain-text files under `experiment/` so that push protection accepts them; the gzipped transcripts are unmodified. Scores were computed before redaction.
