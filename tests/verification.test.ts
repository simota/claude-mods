import { describe, expect, test } from 'bun:test'
import { classify } from '../mods/kachi/hooks/win'
import { completionOf, editClock, verificationVerdict } from '../mods/done-gate/hooks/execution'
import { isFailedVerification, isVerification } from '../mods/done-gate/hooks/shell'

describe('completed Bash results', () => {
  test('launch, interruption, timeout, denial and failure before execution provide no verdict', () => {
    const pending = [
      { result: { interrupted: true } },
      { result: { backgroundTaskId: 'running' } },
      { result: { timedOutAfterMs: 120_000 } },
      { deny: 'not allowed' },
      { isError: true, text: '[Request interrupted by user for tool use]' },
      { isError: true, text: 'Exit code 126\npermission denied' },
      { isError: true, text: 'Exit code 127\ncommand not found' },
    ]
    for (const result of pending) {
      const completed = completionOf({}, result)
      expect(completed.kind).toBe('incomplete')
      expect(verificationVerdict('npm test', completed)).toBe('unknown')
    }
    expect(completionOf({ run_in_background: true }, { result: { interrupted: false } }).kind).toBe('incomplete')
  })

  test('completed success and failure are scored only when the shell proves a check result', () => {
    const passed = completionOf({}, { result: { stdout: '', stderr: '', interrupted: false } })
    const failed = completionOf({}, { isError: true, text: 'Exit code 1\n' })
    expect(verificationVerdict('tsc', passed)).toBe('passed')
    expect(verificationVerdict('tsc', failed)).toBe('failed')
    for (const command of ['false && tsc', 'tsc && false', "bash -c 'false && tsc'", "bash -c 'tsc && false'", '! tsc']) {
      expect(verificationVerdict(command, failed), command).toBe('unknown')
    }
    expect(verificationVerdict('true || tsc', passed)).toBe('unknown')
    expect(verificationVerdict('tsc || eslint', failed)).toBe('failed')
    for (const command of ['tsc < missing-input', 'tsc > unwritable-output', 'env -C missing-directory tsc', 'timeout 0.01 tsc', "bash -o invalid -c 'tsc'"]) {
      expect(verificationVerdict(command, failed), command).toBe('unknown')
      expect(classify({ command, cwd: '/repo', isError: true, text: 'Exit code 1\n', stdout: '', stderr: '', isInterrupted: false, isBackground: false }).kind, command).toBe('ignore')
    }
  })
})

test('a check covers only edits that finished before it started', () => {
  const edits = editClock()
  const before = edits.snapshot()
  expect(edits.isCurrent(before)).toBe(true)
  const first = edits.begin()
  const during = edits.snapshot()
  const second = edits.begin()
  first.finish()
  expect(edits.isCurrent(before)).toBe(false)
  expect(edits.isCurrent(during)).toBe(false)
  expect(edits.isCurrent(edits.snapshot())).toBe(false)
  second.finish()
  const after = edits.snapshot()
  expect(edits.isCurrent(after)).toBe(true)
  first.finish()
  expect(edits.isCurrent(after)).toBe(true)
})

test('a Bash edit-and-check can verify itself, while overlapping edits invalidate both checks', () => {
  const edits = editClock()
  const oldCheck = edits.snapshot()
  const writing = edits.begin()
  expect(writing.isCurrent()).toBe(true)
  expect(edits.isCurrent(oldCheck)).toBe(false)
  const concurrent = edits.begin()
  expect(writing.isCurrent()).toBe(false)
  expect(concurrent.isCurrent()).toBe(false)
  concurrent.finish()
  expect(writing.isCurrent()).toBe(false)
  writing.finish()
  expect(edits.isCurrent(oldCheck)).toBe(false)
})

test('verification proofs agree with real Bash exits and check execution across AND/OR/groups', () => {
  const expressions = [
    'tsc', 'setup && tsc', 'tsc && cleanup', 'setup || tsc', 'tsc || cleanup',
    'setup; tsc', 'tsc; cleanup', '! tsc', '(setup && tsc) || cleanup',
    'setup || (tsc && cleanup)', '(tsc && cleanup) | cat', 'cat /dev/null | tsc',
  ]
  for (const expression of expressions) {
    const provesPass = isVerification(expression)
    const provesFailure = isFailedVerification(expression)
    for (const check of [0, 1]) for (const setup of [0, 1]) for (const cleanup of [0, 1]) {
      const script = `setup() { return ${setup}; }; cleanup() { return ${cleanup}; }; tsc() { echo CHECK_${check === 0 ? 'PASS' : 'FAIL'}; return ${check}; }; ${expression}`
      const ran = Bun.spawnSync(['bash', '-c', script])
      const output = ran.stdout.toString()
      if (provesPass && ran.exitCode === 0) expect(output, script).toContain('CHECK_PASS')
      if (provesFailure && ran.exitCode !== 0) expect(output, script).toContain('CHECK_FAIL')
    }
  }
})

test('real redirection and wrapper failures do not become a check failure verdict', () => {
  for (const command of ['tsc < /definitely-missing-verification-input', 'env --invalid-verification-option tsc', "bash -o invalid-verification-option -c 'tsc'"]) {
    const script = `tsc() { echo CHECK_RAN; return 0; }; export -f tsc; ${command}`
    const ran = Bun.spawnSync(['bash', '-c', script])
    expect(ran.exitCode, command).not.toBe(0)
    expect(ran.stdout.toString(), command).not.toContain('CHECK_RAN')
    const completed = completionOf({}, { isError: true, text: `Exit code ${ran.exitCode}\n${ran.stderr.toString()}` })
    expect(verificationVerdict(command, completed), command).toBe('unknown')
  }
})

test('a successful launcher cannot verify a child check that never ran', () => {
  for (const command of ['bash -n -c tsc', 'bash -o noexec -c tsc', 'xargs -r tsc < /dev/null', 'find /dev/null -type d -exec tsc {} +']) {
    const script = `tsc() { echo CHECK_RAN; return 0; }; export -f tsc; ${command}`
    const ran = Bun.spawnSync(['bash', '-c', script])
    expect(ran.exitCode, command).toBe(0)
    expect(ran.stdout.toString(), command).not.toContain('CHECK_RAN')
    const completed = completionOf({}, { result: { stdout: ran.stdout.toString(), stderr: ran.stderr.toString(), interrupted: false } })
    expect(verificationVerdict(command, completed), command).toBe('unknown')
    expect(classify({ command, cwd: '/repo', isError: false, text: '', stdout: ran.stdout.toString(), stderr: ran.stderr.toString(), isInterrupted: false, isBackground: false }).kind, command).toBe('ignore')
  }
})

describe('a shell failure is not automatically a check failure', () => {
  for (const command of ['false && tsc', "bash -c 'false && tsc'"]) {
    test(`${command}: no evidence that the check ran`, () => {
      expect(classify({ command, cwd: '/repo', isError: true, text: 'Exit code 1\n', stdout: '', stderr: '', isInterrupted: false, isBackground: false }).kind).toBe('ignore')
    })
  }
  for (const command of ['tsc && false', "bash -c 'tsc && false'"]) {
    test(`${command}: a later command may have failed`, () => {
      expect(classify({ command, cwd: '/repo', isError: true, text: 'Exit code 1\n', stdout: '', stderr: '', isInterrupted: false, isBackground: false }).kind).toBe('unread')
    })
  }
})
