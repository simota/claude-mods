// Preloaded by `bun test` (bunfig.toml). Mod tests import the engine's 'claude-code' modules, which only
// `claude plugin test` provides; under bun test they would fail with a bare "Cannot find module".
import { plugin } from 'bun'

const message = (specifier: string) => `'${specifier}' is provided only by the Claude Code engine: mods/<mod>/tests run with ` +
  '`bun run test:mods <mod>` (or `bun run check <mod>` to validate too), not bun test. bun test runs tests/: `bun run test:portable`.'

plugin({
  name: 'mod-tests-need-the-engine',
  setup(build) {
    for (const specifier of ['claude-code', 'claude-code/testing']) build.module(specifier, () => { throw new Error(message(specifier)) })
  },
})
