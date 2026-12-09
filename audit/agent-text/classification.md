# Agent-facing text: unit classification and disposition

Base: `46ad6ad`. Target text = README.md `## Develop` (3,495 B, 1,205 tok), README.ja.md `## 開発` (4,188 B, 1,437 tok),
`.genius/decisions/reliable-verification.md` (19,580 B, 6,436 tok) — 27,263 B / 9,078 tok in total. Tokens: `tokens.json` (method inside).
No file in the repository is injected automatically by a coding-agent host: CLAUDE.md, AGENTS.md, GEMINI.md, `.claude/`, `.cursor/`,
`.cursorrules`, Copilot instructions, skills and rules are all absent (`inventory.json` → `autoInjection`). Every target unit reaches an agent
only when it opens the file.

Categories: **1** = restates code/config/tests/history, no independent judgement; **2** = mechanically enforceable; **3** = judgement that
cannot be mechanised (candidate, sent to the ablation). JA units mirror the EN units one to one and share their disposition.

| ID | Unit (source) | Cat | Reason / where the meaning now lives | Migration and verification | Disposition |
| --- | --- | --- | --- | --- | --- |
| D1 | Node ≥22, Git, Bash, Bun from `.bun-version` on PATH (Develop ¶1) | 2 | Was unenforced: this container ran Bun 1.4.4 against the 1.4.5 pin and every check still "passed" | `scripts/check.ts` preflight: Bun == `.bun-version`, node ≥ `engines.node`, git/bash on PATH; stops before any result. Pass: M1 `bun run check` 75/75. Fail: `tests/check-tooling.test.ts` "stops before checking when Bun differs" | Deleted |
| D2 | Lockfile pins Claude Code, TypeScript, Bun types | 1 | `package.json` devDependencies + `bun.lock`; `--frozen-lockfile` in CI | — | Deleted |
| D3 | CI checks Linux; portable tests use real FS and Unix modes | 1 | `.github/workflows/check.yml` (`ubuntu-latest`); `tests/*.test.ts` | — | Deleted |
| D4 | `bun install --frozen-lockfile`, `bun run check` | 1 | `package.json` scripts; check.ts error "Run bun install --frozen-lockfile before checking mods." | Kept as one human-facing pointer line (contributor entry point), present in B and C | Replaced by pointer |
| D5 | What `check` runs | 1 | `scripts/check.ts` `mode === 'all'` block | — | Deleted |
| D6 | Native suites run sequentially for the performance gates | 1 | check.ts comment + sequential loop | — | Deleted |
| D7 | A failed check / empty native run fails the command | 1 | check.ts `run()` exit-code logic | — | Deleted |
| D8 | PRs and pushes to main run the same command | 1 | check.yml | — | Deleted |
| D9 | Focused commands list | 1 | `package.json` scripts; check.ts usage error | — | Deleted |
| D10 | Native runs use pinned CLI, own TMPDIR, empty config, no telemetry | 1 | check.ts `env` block and comment | — | Deleted |
| D11 | Reports in `.cache/check-*/summary.json`; CI uploads them | 1 | check.ts prints `Reports:`; check.yml upload step | — | Deleted |
| D12 | Native validator skips TS for mods with `dependencies`; check.ts validates a staged copy; missing/cyclic/colliding deps fail | 1 | check.ts `withDependencyTypes` docstring and code | — | Deleted |
| D13 | "When updating the CLI, recheck this behavior before removing the extra validation" | 2 | The risk is removing a check that still matters | `tests/check-tooling.test.ts` "a dependency contract change that breaks a consumer fails its types check": unchanged handoff passes, `isFlagged: boolean→string` in done-gate fails `types/handoff` with TS2322. Removing the staged validation now fails a test | Deleted |
| D14 | Native tests use `claude-code/testing`; portable tests complement | 1 | test files | — | Deleted |
| D15 | Tests do not establish that logged-in reviewers, GitHub, Docker, runthrough, devrouter work | 3 | Verification limit; no check can show what is outside the sandbox | B bullet 1 | Ablation (B vs C) |
| D16 | Interactive check `claude --plugin-dir mods/<mod>` | 3 (with D15) | The manual route for D15's gap; not derivable from repo code | B bullet 1 | Ablation |
| D17 | Each mod installs independently; helpers inside its directory | 2 | — | `scripts/check-boundaries.ts` rule `mod-import` (imports must stay inside `mods/<mod>/` or be `claude-code`/`claude-code/testing`; read from code positions only). Pass: repo 0 violations. Fail: fixtures in `tests/check-tooling.test.ts` (cross-mod, root `scripts/`, third-party). Runs in `bun run check` (`boundaries`) and CI | Deleted |
| D18 | List of intentional copies and owners | 1 | `scripts/check-copies.sh` groups (owner first) | — | Deleted |
| D19 | Change the owner, update every copy, run consumers' tests | 2 | Byte check existed; diagnostic did not name the owner | check-copies.sh now prints owner + every copy and fails on missing copies; test "names the owner and every copy" | Deleted |
| D20 | Root tooling is not a runtime dependency of any mod | 2 | Same as D17 | `mod-import` rejects `../../scripts/...` | Deleted |
| D21 | Link to reliable-verification.md | 1 | Pointer | — | Deleted with its target |
| D22 | hit-rate/loopback field-evaluation goals stay separate from regression checks | 3 | Judgement: synthetic tests do not establish real-world precision | B bullet 1 | Ablation |
| RV1 | Goal and completion criteria 1–5 (PR #41) | 1 | Implemented by the tests listed in RV9; history in git (`46ad6ad`, PR #41) | — | Deleted |
| RV1.6a | "without skipped tests … suppressed type errors" | 2 | — | `check-boundaries.ts` rule `disabled-check`: `.skip/.only/.todo/.skipIf/.failing/.if`, `xit/xdescribe/fit`, `@ts-ignore/@ts-nocheck/@ts-expect-error` directives in mods, tests, scripts, site; strings and mid-comment mentions ignored. Fail fixtures + look-alike fixtures in the test | Deleted |
| RV1.6b | "… relaxed assertions or weakened performance limits" | 3 | A weaker assertion is a semantic judgement (assertion-guard detects it for users at runtime, not in CI) | B bullet 4 | Ablation |
| RV2 | Evidence and prioritisation table | 1 | History of PR #41 | — | Deleted |
| RV3 | Other findings: site preview suffix Range, detector precision | 1 (known bug) | A bug report, not guidance | Converted into a fix + regression test after the experiment (see report) | Deleted |
| RV4 | Store CAS rechecked against SDK | 1 | `store.ts` uses `isVersioned`/`ifVersion`; persistence tests | — | Deleted |
| RV5a | Contract: independent install, no root runtime imports | 2 | = D17/D20 | `mod-import` | Deleted |
| RV5b | Contract: read-only reviewers stay read-only | 2 | review-mods native tests cover claude/codex flags; agy definitions were unguarded | `check-boundaries.ts` rule `agent-tools`: each `mods/*/agy/**/agent.md` must list tools, all from the read-only set; fail fixtures (`run_command`, missing list) | Deleted (agent.md body itself is product text, out of scope) |
| RV5c | Contract: stored records readable, public state shape, hit-rate migration | 1 | decoders + `tests/feedback-persistence.test.ts`, README "Persisted evidence" (user doc, kept) | — | Deleted |
| RV5d | Missing/truncated/stale evidence never becomes an empty success | 3 | Design principle; enforced per instance by tests but not as a rule | B bullet 3 | Ablation |
| RV5e | Native engine, JSX, testing contracts stay authoritative | 3 | Judgement against substitute engines | B bullet 2 | Ablation |
| RV5f | Conditional-write semantics and limits | 1 | `store.ts`; README "Persisted evidence" | — | Deleted |
| RV6 | Initial experiments | 1 | History | — | Deleted |
| RV7 | Responsibilities and dependency direction table | 1 | Owners = check-copies groups; consumers = `dependencies` + types | "Consumers never write the detector's state": **unresolved** — SDK enforcement not verifiable here (generated SDK types are not in the repo); not moved to B | Deleted, unresolved item reported |
| RV8 | Re-evaluations during implementation | 1 | History; generalised lessons are IR1–IR6 | — | Deleted |
| RV9 | Focused and clean-checkout verification | 1 | History; `bun run check` reproduces it | — | Deleted |
| IR1 | Reproduce a runtime blocker with the supported CLI; check FS/config prerequisites first | 3 (partly 1) | The TMPDIR fix itself is in check.ts; the judgement remains | B bullet 2 | Ablation |
| IR2 | Copied utility: compare callers' contracts, not only bytes | 3 | Bytes are checked (D19); contracts are not mechanisable generically | B bullet 5 | Ablation |
| IR3 | Async/persisted state: test completion order, retry, read-back | 3 | Test-design judgement | B bullet 6 | Ablation |
| IR4 | Recheck old platform limitations against the installed SDK | 3 | Judgement | B bullet 2 | Ablation |
| IR5 | Timing failure: measure a no-op first; never raise the budget | 3 | Judgement | B bullet 4 | Ablation |
| IR6 | Concurrency fixtures keep host snapshot semantics; do not bypass capability refusals | 3 | Judgement | B bullets 2 and 6 | Ablation |

## Out of scope (held identical in every condition)

| Text | Reason |
| --- | --- |
| README.md / README.ja.md user sections | Published user documentation and compatibility contract of each mod |
| `.genius/decisions/loopback.md`, `hit-rate.md` | Owner-held open decision records (refute criteria judged by the owner) for the owner's `/genius` workflow outside this repo |
| `mods/*/agy/.agents/agents/*/agent.md` | Shipped runtime agent definitions for the agy CLI; product behaviour, agy unavailable here. Tool list now guarded by `agent-tools` |
| Model-facing strings in mod code, plugin/marketplace metadata | Product behaviour under native tests |
| Comments in `scripts/check.ts` / `check-copies.sh` | Part of the code baseline M |
| Host system prompt, built-in tools/skills/plugins | Platform-common; recorded from each run's init message, not visible as text |
