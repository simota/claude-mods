# Reliable evidence and repeatable verification

## Goal and completion criteria

Started from `7d279ba7d03bea51919e7a0d5201c721bc3e764b` on 2026-12-06 (JST), with a clean working tree.

The goal is to let maintainers change how mods acquire, interpret and retain evidence without silently changing which edits were checked, which files were reviewed, or which findings become standing rules. This is a correctness and development-workflow change, not a new plugin framework.

Completion requires:

1. Completed checks, incomplete executions and unrelated shell failures have distinct outcomes in done-gate, hit-rate and kachi; an older check cannot verify newer edits.
2. Review inputs and review/CI freshness cover the repository from any session directory, independent of presentation-oriented Git configuration, including binary and untracked content.
3. rule-promote rejects unsupported rule names. rule-promote, hit-rate and loopback retain observations on a failed save, do not double-count a previously applied batch after an uncertain response, and do not overwrite a concurrent writer's accepted counts.
4. Regression tests exercise actual production entry points, real shell/Git behavior where relevant, and both terminal and desktop hooks through the official test engine.
5. A clean checkout has pinned tools and documented commands for native validation/tests, copy consistency, portable boundary tests, site typechecking and the site build; CI runs the same checks.
6. All required checks pass without skipped tests, relaxed assertions, suppressed type errors or weakened performance limits. Environmental limitations and any remaining failures must be reported as incomplete criteria.

## Evidence and prioritization

| Barrier | Observed evidence | Value and scope | Verification and risk |
| --- | --- | --- | --- |
| Execution results are interpreted differently by consumers | done-gate/hit-rate equate a non-error tool return with a completed check; kachi already excludes background/interrupted results. PR #39 records unrelated shell failure attribution as O04. | Prevent false verification and false precision/learning records. | Native hook tests plus real-shell cases; retain public state and normal foreground behavior. |
| Git snapshot policy is scattered across callers | PR #38 fixed nested untracked files only in review; CI still enumerates from cwd. PR #39 O01 records diff.relative/external diff interference. | Ensure the reviewed/checked tree is the tree displayed as current. | Real temporary Git repositories, including nested cwd, Git config and binary edits; retain base-selection policy and independent installs. |
| Persistent decisions accept invalid identity and replay non-idempotent updates | RULES inherits Object.prototype; `toString` is accepted and crashes sectionText. A read-back repair reapplies increments to a concurrent write that may already contain those increments. Independent review reproduced this in hit-rate and loopback too; hit-rate can incorrectly mute a rule. | Keep standing-rule, precision and recurrence evidence reliable. | Invalid-name, failed-save, uncertain-response and controlled-concurrency regressions; existing stored records remain readable. |
| Verification knowledge is kept outside the repository | Develop lists individual native commands; only Pages deployment is in CI. PRs #38/#39 report pre-test runtime failures and temporary probes. | Make subsequent important changes independently reproducible. | Run the documented command from a clean checkout; keep native checks, rather than treating a substitute engine as equivalent. |

Other findings are recorded rather than used to justify an unbounded rewrite: site preview suffix Range handling and real-world detector precision. The existing loopback/hit-rate field-evaluation goals remain open; synthetic regressions cannot establish their real-world precision.

The original code's assumption that the store had no compare-and-swap was rechecked rather than retained. With the pinned Claude Code 2.1.337, `store.get(key, { isVersioned: true })` and `store.set(key, value, { ifVersion })` pass strict SDK validation. A native probe proved that two writes using the same version have one winner, and stale writes/deletes leave the winner intact. This new evidence expands the persistence fix from idempotent read-back repair to bounded conditional writes. Receipts still protect retries after a successful write whose response was lost.

## Contracts to retain

- Each mod installs independently. Shared source stays inside each distributable mod and intentional copies are checked; no root runtime imports.
- Read-only reviewers, explicit user-triggered prompt filling, branch-base selection and user configuration names remain compatible. Existing stored records remain readable, and public state retains its shape; the private hit-rate store migrates to a versioned envelope.
- Missing, truncated, incomplete or stale evidence never becomes an empty successful result.
- Native Engine, JSX and testing contracts remain authoritative. Portable tests complement them.
- Persistent book changes use the SDK's conditional write on one key. They are not transactions across detector state, session state and disk. Retries are bounded; an I/O failure or exhausted conflict budget remains a failure and keeps pending observations for retry.

The persistence guarantee applies to cooperating conditional writers and to response-loss retries while the relevant receipt is retained (the most recent 100 sessions). An old pending retry after receipt eviction can no longer be deduplicated. Session state is not a durable outbox after the host discards it. Existing records are readable, but old and new writers must not share these stores: old writers neither understand every new envelope nor participate in conditional writes. Claude Code 2.1.337 is the verified SDK; compatibility with earlier hosts is not established.

## Initial experiments

- `scripts/check-copies.sh`: passed on the baseline.
- Tools obtained for the baseline: Claude Code 2.1.337, Bun 1.4.5, TypeScript 7.0.2, Node 24.22.3.
- Native validation now reaches the real source and reports existing test-fixture type errors (e.g. missing `AbovePrompt.isCollapsed`), instead of the older PRs' loader failure.
- Native tests initially failed creating `/tmp/claude-plugin-test-*` in this environment. Setting `TMPDIR` to an existing writable workspace directory makes the official engine execute. This is a temporary-directory configuration issue, not a reason to replace or skip native tests.
- Baseline suites are run from a detached worktree, so implementation work cannot contaminate before/after results.
- The full baseline ran 899 native tests: 896 passed and 3 failed (browser-cam's long-input timing, kachi's idle-render timing, and stack-dock's stream-error fixture). A separate done-gate run also exceeded its 300 ms parsing bound under parallel load, while the full baseline passed it. These are recorded separately from new functional regressions.
- The stack-dock fixture threw from an interception hook; the native engine skipped that failed hook, so it never delivered the intended failed-process result. Returning the official denial response now exercises the same masking assertions against the intended error path; no expected secret-redaction result was weakened.
- Native validation exposed stale `AbovePrompt`, `AgentInfo` and `CommandRunInput` fixtures, a missing argument and two source typing issues. It also showed that `/pr` is now a reserved host command, which would skip pr-lamp registration. The mod's public command moves to `/pr-lamp` in version 0.2.0, with both READMEs, the marketplace and the site updated.
- Dependency-bearing mods were not actually typechecked by the native validator. The extra validation target uses unchanged production source and the real dependency declarations with the official SDK. A deliberate temporary `DoneGate.isFlagged` boolean-to-string mismatch produced TS2322 at the actual consumer, proving that this check detects incompatible contracts.

## Implementation decisions and results

### Responsibilities and dependency direction

| Boundary | Owner and consumers | What a maintainer changes and tests |
| --- | --- | --- |
| Shell execution evidence | done-gate `shell.ts` / `execution.ts`, checked copies in hit-rate and kachi; zukan uses the shell category policy | Change completion/status proof once, synchronize the listed copies, run real Bash counterexamples and the consumers' native hooks. Candidate extraction stays distinct from proof that a candidate ran. |
| Repository changes | review-mods `fingerprint.ts`, checked copy in ci-rehearsal | Change Git acquisition/normalization once. Real repositories test cwd, configuration, filenames, binary/untracked content and modes; native callbacks prove the capture reaches reviewers and freshness state. |
| Conditional persistent writes | rule-promote `store.ts`, checked copies in hit-rate and loopback | The helper owns versioned read/compare/write and the bounded conflict budget. Each mod owns decoding, batch identity, domain counts and when its observations are acknowledged. |
| Hook/UI effects | each mod's `register` entrypoint | State, commands and effects stay with the mod that owns them. Consumers read declared public state and never write the detector's state. |
| Verification orchestration | root `scripts/check.ts`, pinned lockfile and CI | The root is development tooling, never a runtime import from a distributable plugin. Official native validation remains authoritative; real Git/Bash tests complement it. |

The purpose of the new helper boundaries is to make one evidence rule change testable without rewriting each consumer's unrelated UI or state machine. Intentional copies retain the existing independent-install contract, with byte consistency enforced in the same check command.

### Re-evaluations during implementation

- The first shared execution classifier still missed Bash writers in kachi's concurrent-edit clock. An independent reviewer reproduced an older successful check ringing for a new Bash edit. Its edit span now has to cover all of that call's observer writes; a check in the same writer command can use its own span, while concurrent writers invalidate it.
- Exit-status reasoning alone cannot show that a wrapper invoked its child. Actual Bash counterexamples (`bash -n -c tsc`, empty `xargs -r`, a `find -exec` predicate matching nothing) drove a separate execution proof. Likewise, a redirection or launcher's own failure cannot establish that a check failed. Program extraction still serves hook-bypass detection and cannot simply be made more restrictive everywhere.
- Moving a persistence claim after a save requires more than changing the store helper. Existing simultaneous-call tests are retained to check observation ownership, pending batches and acknowledgement together. Conditional writes protect the stored book; they do not by themselves make the session state machine correct.
- The first save-then-ack implementation introduced a hit-rate regression: simultaneous tools produced FP2 instead of FP1. The existing test was retained. The actual cause was the SDK's per-hook state snapshot, which does not refresh just because a Promise queue waited. hit-rate and loopback now claim observations and enqueue their batches in one canonical tracker update, acknowledge only the matching queue head and publish their existing public fields as version-checked mirrors. Detector source versions prevent a delayed old observation from rolling that tracker back. rule-promote reads its state only after entering its queue; native concurrent prompt/tool tests confirmed that it does not need the extra tracker.
- CI's final line is flushed even without a newline. A further review found that ignoring malformed JSON could reuse an earlier successful summary. The production parser now rejects malformed JSON, including at EOF. A new portable regression failed before this fix and passed after it; native button/pane tests passed on both surfaces. This follows runthrough's actual `--json` producer (`src/main.rs::print_curtain` and `src/runner.rs` JSON logger), not an invented output format.
- Native UI dispatch alone exceeded kachi's old idle-render measurement's 1 ms bound. The surrounding AC5 tests already subtract a pass-through call to measure hook work. The idle test is brought into that same measurement contract, retaining a 1 ms incremental budget and the 16 ms active-render budget. Raw and pass-through costs must remain visible; a slow baseline must not be selected to hide work. The implementation also avoids repeatedly reading an unchanged idle band.
- The first band cache could keep an old hook scope's stamp after a new prompt closed it. A native regression failed before the fix; the final cache retains its state version, all band writes use one conditional-update boundary, and a lower tier cannot replace a newly written higher tier. This was an intermediate implementation regression, not a pre-existing behavior to preserve. Prepacking the raster cells retains byte-for-byte output across 1,152 old/new frames while meeting the existing 4 ms/frame gate.
- browser-cam's 100 ms input-summary gate also failed when run alone (123.42 ms), so parallel load was not accepted as its explanation. Native profiling separated full redaction from display/counting costs. Full redaction remains unchanged; clipping grows a bounded prefix only as needed and keeps Unicode boundaries, while printable ASCII counting stops at the existing limit. The original 100 ms gate passed at 29.80 ms after the change. Old/new comparisons matched in 1,400 root cases, 2,340 independent Unicode/fallback cases and 28 count-boundary cases. These are observations on this host, not a general performance ratio.
- An independent real-Git test showed that an untracked script's 0644-to-0755 change altered execution from exit 126 to 0 without changing its fingerprint. Both Git consumers now include its executable mode, even under `core.fileMode=false`. The SDK stat API has no mode field, so raw no-index diffs provide bounded output without exposing file contents. With 100 untracked 4 KiB files, three local Bun/real-Git samples had median 11.22 ms before and 60.67 ms after (4 versus 104 Git calls, at most 32 mode reads outstanding). This is an explicit correctness cost; it is not a claim about native host latency.
- Final documentation review found that hit-rate and loopback did not explicitly log a failed flush before prompt submission, unlike their other persistence paths. Both entrypoints now record the cause and preserve the pending observation while forwarding the prompt once. The four native failure/response-loss cases check the diagnostic, the exact prompt count and one durable outcome after retry. Documentation also limits response-loss deduplication to the period in which its receipt is retained.

### Focused verification

- A new directory containing only `package.json`, `bun.lock` and `.bun-version` completed `bun install --frozen-lockfile` (8 packages), and its freshly installed `claude --version` reported 2.1.337. No symlink or package repair was needed.
- The root command ran native ci-rehearsal 41/41 and pr-lamp 30/30 after the malformed-EOF and command-migration changes (`.cache/check-Xg2fjB`).
- Final focused native results before the whole-repository run: review-mods 125/125, ci-rehearsal 43/43, hit-rate 28/28, loopback 20/20, rule-promote 30/30, done-gate 33/33, kachi 91/91, zukan 29/29 and browser-cam 30/30. Their strict checks passed, including actual dependency types where needed. The rule-promote focused all-mode run had a temporary copy mismatch after an error-message update; syncing the helper and rerunning the copy check resolved it. No failed check is represented as a successful run.

### Clean-checkout verification

A new detached worktree at `09de41cb6a5907713267b006a6c6234647fa993f`, with no `node_modules` or generated site output, ran the documented commands on 2026-12-06 (JST):

```sh
bun install --frozen-lockfile
bun run check
```

The install completed with eight packages and no manual repairs. `bun run check` completed **74/74 checks**, with no failed checks, skipped native suites or performance retries. Both the implementation worktree and verification worktree had no tracked or untracked changes afterward (ignored dependencies, build output and reports remain local).

| Check | Result |
| --- | --- |
| Official marketplace validation, including local sources | Passed |
| Intentional source copies | Passed |
| Root tooling and site strict TypeScript | Both passed |
| Real Git/Bash and portable persistence/stream tests | 49 passed, 0 failed, 878 assertions |
| Site build and required assets | Passed; all 15 assets verified |
| Official strict mod validation | 32 passed |
| Additional real dependency type validation | 4 passed: handoff, hit-rate, loopback, rule-promote |
| Official native tests | 32 suites; 943 passed, 0 failed |

The report is `.cache/check-o6WFdT/summary.json` in that worktree, with separate logs per check. The sum of individual check durations was 188.70 seconds. This is a reproducibility observation, not a benchmark. GitHub Actions runs the same frozen install and command and uploads only the per-check logs and summary; it does not upload the isolated Claude configuration.

This completes the local implementation and clean-checkout criteria. Real provider accounts, Docker workloads, macOS audio and real-world detector precision remain outside this automatic verification; terminal and desktop hook behavior was exercised through the official native engine. Remote CI results are recorded in the pull request.

## Improvement rules under trial

1. When a previous run reports a runtime blocker, reproduce it with the supported CLI before redesigning tests. Check concrete filesystem/configuration prerequisites first. Evidence: setting a writable TMPDIR restored native execution here; no engine substitute was needed.
2. When a copied utility is involved, compare its callers' contract as well as its bytes. Evidence: identical fingerprint files did not prevent review and CI from enumerating different files. Apply this to the new Git regression matrix and retain copy checks.
3. For asynchronous and persisted state, test completion order, retry and read-back containing our own write. Fixed detector-state mocks alone cannot establish these contracts.
4. Recheck an old platform limitation against the installed SDK's types and actual native behavior before designing around it. This changed the persistence approach from read-back repair to conditional writes. Keep response-loss and observation-ownership tests: the new primitive does not remove those failure modes.
5. For a timing failure, measure a no-op through the same boundary before changing code or a test. If the test's measurement includes unrelated host work, preserve the documented budget for the intended work and report both measurements. Otherwise improve the implementation; do not increase its allowed time.
6. A concurrency fixture must preserve the host's state snapshot semantics. Immediate mock replies can hide a stale read. Passing the relevant real state boundary through the official engine made loopback's 0/2 regression visible, and source-version tests exposed hit-rate's repeated TP. Do not bypass a capability refusal to make a fixture work; use the actual permitted entrypoint instead.
