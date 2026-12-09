## Develop

Run `bun install --frozen-lockfile`, then `bun run check`. The development commands are the scripts in `package.json`; CI runs the same check.

Judgement the checks cannot make for you:

- The native tests drive the hooks and UI through the official engine and `tests/` covers shell, Git and persistence boundaries, but neither shows that a logged-in external reviewer, GitHub, Docker, runthrough or devrouter works on a real machine; try those with `./node_modules/.bin/claude --plugin-dir mods/<mod>` and say what was not checked. Synthetic regressions do not establish hit-rate's or loopback's real-world precision.
- Keep the official engine authoritative. Reproduce a runtime blocker with the pinned CLI and check filesystem and configuration prerequisites before redesigning a test; do not substitute an engine or bypass a capability refusal to make a fixture pass. Recheck an old platform limitation against the installed SDK's types and native behaviour before designing around it.
- Missing, truncated, incomplete or stale evidence never becomes an empty successful result.
- Fix the cause instead of relaxing an assertion or a performance budget. For a timing failure, first measure a no-op through the same boundary; if the measurement includes unrelated host work, keep the budget for the intended work and report both numbers, otherwise make the implementation faster.
- A byte-identical copy can still be called under a different contract: when changing a copied helper, compare how each consumer calls it.
- For asynchronous and persisted state, test completion order, retries and a read-back that contains your own write. A concurrency fixture must keep the host's per-hook state snapshot semantics; immediate mock replies can hide a stale read.

