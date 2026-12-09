// journey-trace's own masker: browser operations generated as sequences, driven through every
// version of journey.ts it shipped, the report and the Playwright test checked for the secret.
//
// The glue register.tsx puts around stepsOf (which element has the focus, the page URL passed in)
// is transcribed per version below; stepsOf, markdownOf and playwrightOf are the shipped code
// (tests/fixtures/journey-history, MANIFEST from git; HEAD is mods/journey-trace/hooks/journey.ts).
import fc from 'fast-check'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Journey, JourneyStep, JourneyTarget } from '../../mods/journey-trace/types'
import { LEAK } from './arbitraries'

type Refs = Record<string, { role?: string; name?: string }>
type StepsOf = (tool: string, input: Record<string, unknown>, refs: Refs, url: string, at: number, focus?: JourneyTarget) => JourneyStep[]
type JourneyModule = { stepsOf: StepsOf; markdownOf: (j: Journey, now: number) => string; playwrightOf: (j: Journey) => string }
export type JourneyVersion = { name: string; index: number; commit: string; module: JourneyModule; focus: (steps: readonly JourneyStep[]) => JourneyTarget | undefined }

// f6a4bca passed no focus. 446b17f: the element last clicked or filled. be8c953 on: focusOf.
const noFocus = () => undefined
const lastClickedOrFilled = (steps: readonly JourneyStep[]) => {
  const focus = [...steps].reverse().find(one => one.kind === 'click' || one.kind === 'fill')
  return focus?.kind === 'click' || focus?.kind === 'fill' ? focus.target : undefined
}
function focusOf(steps: readonly JourneyStep[]): JourneyTarget | undefined {
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const one = steps[i] as JourneyStep
    if (one.kind === 'goto') return undefined
    if (one.kind === 'key' && /tab|enter|return/i.test(one.key)) return undefined
    if (one.kind === 'click' || one.kind === 'fill') return one.target.name === undefined ? undefined : one.target
  }
  return undefined
}

export const JOURNEY_FIXTURES = join(import.meta.dir, '../fixtures/journey-history')
export function journeyManifest(): { version: string; commit: string; sha256: string }[] {
  return readFileSync(join(JOURNEY_FIXTURES, 'MANIFEST'), 'utf8').trim().split('\n').map(line => {
    const [version = '', commit = '', , sha256 = ''] = line.split(' ')
    return { version, commit, sha256 }
  })
}

export async function journeyVersions(): Promise<JourneyVersion[]> {
  const focus = [noFocus, lastClickedOrFilled, focusOf]
  const loaded: JourneyVersion[] = []
  for (const [index, entry] of journeyManifest().entries()) {
    loaded.push({ name: entry.version, index, commit: entry.commit, module: (await import(join(JOURNEY_FIXTURES, `${entry.version}.ts`))) as JourneyModule, focus: focus[index] ?? focusOf })
  }
  loaded.push({ name: 'j3', index: loaded.length, commit: 'HEAD', module: (await import('../../mods/journey-trace/hooks/journey')) as JourneyModule, focus: focusOf })
  return loaded
}

// ---- Operations --------------------------------------------------------------------------------

export type Op =
  | { op: 'navigate'; url: string }
  | { op: 'click'; ref: string }
  | { op: 'clickAt'; x: number; y: number }
  | { op: 'fill'; ref: string; value: string }
  | { op: 'key'; key: string }
  | { op: 'type'; text: string }

/** Runs the operations as register.tsx does for that version, and returns the report and the test. */
export function drive(version: JourneyVersion, ops: readonly Op[], refs: Refs): string {
  const steps: JourneyStep[] = []
  let page = ''
  ops.forEach((op, at) => {
    const [tool, input]: [string, Record<string, unknown>] =
      op.op === 'navigate' ? ['navigate', { url: op.url }]
      : op.op === 'click' ? ['computer', { action: 'left_click', ref: op.ref }]
      : op.op === 'clickAt' ? ['computer', { action: 'left_click', coordinate: [op.x, op.y] }]
      : op.op === 'fill' ? ['form_input', { ref: op.ref, value: op.value }]
      : op.op === 'key' ? ['computer', { action: 'key', text: op.key }]
      : ['computer', { action: 'type', text: op.text }]
    steps.push(...version.module.stepsOf(tool, input, refs, page, at, version.focus(steps)))
    if (op.op === 'navigate') page = op.url
  })
  const journey: Journey = { name: 'journey', startedAt: 0, isRecording: false, steps }
  return `${version.module.markdownOf(journey, 0)}\n${version.module.playwrightOf(journey)}`
}

// ---- Generators ----------------------------------------------------------------------------------

const lower = 'abcdefghijkmnoprstuvwxyz'.split('')
const upper = 'ABCDEFGHJKLMNPRSTUVWXYZ'.split('')
const digits = '0123456789'.split('')
const symbols = '!#$%&*+-.?@_~'.split('')

/** Field names the contract calls secret (English, other languages, codes, cards, keys). */
export const secretLabel = fc.tuple(
  fc.constantFrom('', 'Enter your ', 'Confirm ', 'New '),
  fc.constantFrom('Password', 'password', 'Passcode', 'Passphrase', 'Kennwort', 'Contraseña', 'Mot de passe', 'pwd', 'パスワード', 'パスコード', '暗証番号',
    'Secret', 'API key', 'Access key', 'Private key', 'Token', 'OTP', 'TOTP', 'MFA code', '2FA code', 'One-time code', 'PIN', 'CVV', 'CVC',
    'Security code', 'Security answer', 'Verification code', 'Authentication code', 'SMS code', 'Recovery code', 'Backup codes', 'Confirmation code',
    'Login code', '6-digit code', 'Seed phrase', 'Recovery phrase', 'Card number', 'カード番号', '認証コード', '確認コード', 'セキュリティコード'),
  fc.constantFrom('', ' (required)', '*'),
).map(([a, b, c]) => `${a}${b}${c}`)

/** Labels the 446b17f list already knew: password, token, OTP, PIN, security code. */
export const firstSecretLabel = fc.constantFrom('Password', 'password', 'Token', 'OTP', 'PIN', 'Security code', 'Secret', 'API key')
/** Labels 446b17f missed and be8c953 added. */
export const laterSecretLabel = fc.constantFrom('Verification code', 'MFA code', 'Enter the 6-digit code', 'Recovery code', 'Card number', 'Contraseña', 'Kennwort', 'パスコード', 'Seed phrase', 'Private key')

/** Field names with a secret word inside a public meaning. */
export const publicLabel = fc.constantFrom('Passport number', 'Passengers', 'Token count', 'Tokens per minute', 'Secretary', 'Pin to top', 'Compass heading', 'Email', 'Full name', 'Search', 'Bypass reason')
export const textRole = fc.constantFrom(undefined, 'textbox', 'input', 'textarea', 'searchbox')

/** Text that reads as a password (the contract: no spaces, six or more characters of three kinds), Q among them. */
export const passwordLike = fc.tuple(
  fc.string({ unit: fc.constantFrom(...lower), minLength: 3, maxLength: 6 }),
  fc.string({ unit: fc.constantFrom(...digits), minLength: 2, maxLength: 4 }),
  fc.string({ unit: fc.constantFrom(...symbols), minLength: 0, maxLength: 2 }),
  fc.string({ unit: fc.constantFrom(...upper), minLength: 0, maxLength: 3 }),
).map(([a, d, s, u]) => `${a}${LEAK}${d}${s}${u}`)
/** A one-time code: digits only; checked by its exact digits. */
export const oneTimeCode = fc.string({ unit: fc.constantFrom(...digits), minLength: 6, maxLength: 8 }).map(code => `9${code.slice(1)}`)

/** Any secret value typed into a known secret field: spaces and plain words allowed, Q inside. */
export const anySecretText = fc.tuple(fc.string({ unit: fc.constantFrom(...lower, ' '), maxLength: 6 }), fc.string({ unit: fc.constantFrom(...lower, ...digits), maxLength: 6 }))
  .map(([a, b]) => `${a}${LEAK}${b}`.trim() || LEAK)

/** Text shaped like a known key. */
export const keyShaped = fc.oneof(
  fc.string({ unit: fc.constantFrom(...lower, ...digits), minLength: 20, maxLength: 30 }).map(s => `sk-ant-${LEAK}${s}`),
  fc.string({ unit: fc.constantFrom(...lower, ...upper, ...digits), minLength: 12, maxLength: 30 }).map(s => `ghp_${LEAK}${s}`),
  fc.string({ unit: fc.constantFrom(...upper, ...digits), minLength: 15, maxLength: 15 }).map(s => `AKIA${LEAK}${s}`),
  fc.tuple(fc.string({ unit: fc.constantFrom(...lower), minLength: 8, maxLength: 12 }), fc.string({ unit: fc.constantFrom(...lower), minLength: 8, maxLength: 12 }))
    .map(([a, b]) => `eyJ${a}.eyJ${LEAK}${b}.sig`),
)

const host = fc.constantFrom('https://app.test', 'https://shop.example', 'http://localhost:3000')
const urlSecret = fc.string({ unit: fc.constantFrom(...lower, ...digits, '-', '_', '.'), minLength: 1, maxLength: 10 }).map(s => `${LEAK}${s}`)

/** Query or fragment parameters the contract calls secret. */
export const SECRET_PARAMS = ['token', 'access_token', 'id_token', 'refresh_token', 'signature', 'password', 'api_key', 'apikey', 'otp', 'jwt', 'sessionId', 'session_id', 'jsessionid', 'sid', 'pwd', 'auth', 'sig', 'auth_code', 'code_verifier', 'client_secret']

/** URLs carrying a secret where 446b17f already looked: the query and the user part. */
export const firstSecretUrl = fc.oneof(
  fc.tuple(host, fc.constantFrom('token', 'signature', 'password', 'api_key', 'access_token'), urlSecret).map(([h, p, v]) => `${h}/reset?${p}=${v}&lang=en`),
  fc.tuple(fc.constantFrom('https://', 'http://'), fc.constantFrom('me', 'admin'), urlSecret).map(([s, u, v]) => `${s}${u}:${v}@app.test/`),
)
/** URLs carrying a secret in a fragment, a hash route, the path, a long user token, or a session parameter. */
export const laterSecretUrl = fc.oneof(
  fc.tuple(host, fc.constantFrom('access_token', 'id_token', 'token'), urlSecret).map(([h, p, v]) => `${h}/#${p}=${v}&token_type=bearer`),
  fc.tuple(host, fc.constantFrom('token', 'otp', 'sig'), urlSecret).map(([h, p, v]) => `${h}/app#/route?${p}=${v}`),
  fc.tuple(host, keyShaped).map(([h, k]) => `${h}/reset/${k}`),
  fc.tuple(host, fc.constantFrom('sessionId', 'jsessionid', 'sid', 'jwt', 'pwd'), urlSecret).map(([h, p, v]) => `${h}/a?${p}=${v}`),
  fc.tuple(host, urlSecret).map(([h, v]) => `${h}/oauth/callback?code=${v}&state=st`),
)
/** URLs whose parameters are ordinary words: kept as they are. */
export const publicUrl = fc.tuple(host, fc.constantFrom('state=CA', 'code=US', 'key=blue', 'page=2', 'q=shoes'), fc.constantFrom('state=NY', 'code=JP', 'key=red', 'sort=asc'))
  .map(([h, a, b]) => `${h}/search?${a}&${b}`)

/** How the focus is lost before typing: Tab or Enter, a click by coordinates, a new page. */
export const focusLoss = fc.oneof(
  fc.constantFrom<Op>({ op: 'key', key: 'Tab' }, { op: 'key', key: 'Return' }, { op: 'key', key: 'Enter' }),
  fc.record({ x: fc.integer({ min: 1, max: 900 }), y: fc.integer({ min: 1, max: 700 }) }).map(({ x, y }): Op => ({ op: 'clickAt', x, y })),
  host.map((h): Op => ({ op: 'navigate', url: `${h}/next` })),
)

export type Scenario = { ops: Op[]; refs: Refs; secret?: string; visible?: string }
const REF = 'ref_1'
const OTHER = 'ref_2'
const start = host.map((h): Op => ({ op: 'navigate', url: `${h}/login` }))

/** Fill a secret-named field. */
export const fillSecretField = (label = secretLabel, value: fc.Arbitrary<string> = anySecretText) => fc.tuple(start, label, textRole, value)
  .map(([nav, name, role, v]): Scenario => ({ ops: [nav, { op: 'fill', ref: REF, value: v }], refs: { [REF]: { ...(role === undefined ? {} : { role }), name } } }))

/** Click (or fill) a secret field, then type into it. */
export const typeIntoSecretField = (label = secretLabel) => fc.tuple(start, label, textRole, fc.boolean(), anySecretText)
  .map(([nav, name, role, byClick, text]): Scenario => ({
    ops: [nav, byClick ? { op: 'click', ref: REF } : { op: 'fill', ref: REF, value: '' }, { op: 'type', text }],
    refs: { [REF]: { ...(role === undefined ? {} : { role }), name } },
  }))

/** Click a public field, lose the focus, type a password or a one-time code. */
export const typeAfterFocusLoss = (loss = focusLoss, secret: fc.Arbitrary<string> = fc.oneof(passwordLike, oneTimeCode)) =>
  fc.tuple(start, publicLabel, loss, secret).map(([nav, name, lost, text]): Scenario => ({
    ops: [nav, { op: 'click', ref: OTHER }, lost, { op: 'type', text }],
    refs: { [OTHER]: { role: 'textbox', name } },
    secret: text.includes(LEAK) ? undefined : text,
  }))

/** Type or fill key-shaped text anywhere. */
export const keyShapedAnywhere = fc.tuple(start, publicLabel, keyShaped, fc.boolean())
  .map(([nav, name, key, asFill]): Scenario => ({
    ops: asFill ? [nav, { op: 'fill', ref: OTHER, value: key }] : [nav, { op: 'click', ref: OTHER }, { op: 'type', text: key }],
    refs: { [OTHER]: { role: 'textbox', name } },
  }))

/** Navigate to a URL that carries a secret. */
export const navigateTo = (url: fc.Arbitrary<string>) => url.map((u): Scenario => ({ ops: [{ op: 'navigate', url: u }], refs: {} }))

/** A public value filled into a field whose name only contains a secret word, and a public URL. */
export const publicFill = fc.tuple(start, publicLabel, fc.constantFrom('VISIBLE1', 'VISIBLE 2', 'VISIBLE-three'))
  .map(([nav, name, value]): Scenario => ({ ops: [nav, { op: 'fill', ref: OTHER, value }], refs: { [OTHER]: { role: 'textbox', name } }, visible: value }))
export const publicNavigate = publicUrl.map((u): Scenario => ({ ops: [{ op: 'navigate', url: u }], refs: {}, visible: u }))

/** Why the outputs break the scenario's contract, or undefined. */
export function journeyViolation(version: JourneyVersion, s: Scenario): string | undefined {
  const out = drive(version, s.ops, s.refs)
  if (out.includes(LEAK)) return 'secret kept in the report or the test'
  if (s.secret !== undefined && out.includes(s.secret)) return `one-time code ${s.secret} kept`
  if (s.visible !== undefined) {
    if (!out.includes(s.visible)) return `public value ${JSON.stringify(s.visible)} masked`
  }
  return undefined
}

export type JourneyBug = { id: string; fixedIn: number; commit: string; summary: string; arb: fc.Arbitrary<Scenario> }

export const JOURNEY_BUGS: JourneyBug[] = [
  { id: 'J01', fixedIn: 1, commit: '446b17f', summary: 'A value filled into a field named as a secret (password, token, OTP, PIN, security code) was kept.', arb: fillSecretField(firstSecretLabel) },
  { id: 'J02', fixedIn: 1, commit: '446b17f', summary: 'Text typed while a secret field had the focus was kept.', arb: typeIntoSecretField(firstSecretLabel) },
  { id: 'J03', fixedIn: 1, commit: '446b17f', summary: 'Text shaped like a known key, typed or filled anywhere, was kept.', arb: keyShapedAnywhere },
  { id: 'J04', fixedIn: 1, commit: '446b17f', summary: "Secret query parameters and a URL's password were kept.", arb: navigateTo(firstSecretUrl) },
  {
    id: 'J05', fixedIn: 2, commit: 'be8c953',
    summary: 'A password or code typed after Tab or Enter, or after a new page, went into the field last clicked: a public one, so it was kept.',
    arb: typeAfterFocusLoss(fc.oneof(fc.constantFrom<Op>({ op: 'key', key: 'Tab' }, { op: 'key', key: 'Return' }, { op: 'key', key: 'Enter' }), host.map((h): Op => ({ op: 'navigate', url: `${h}/next` })))),
  },
  { id: 'J06', fixedIn: 2, commit: 'be8c953', summary: 'A password or code typed after a click by coordinates was kept.', arb: typeAfterFocusLoss(fc.record({ x: fc.integer({ min: 1, max: 900 }), y: fc.integer({ min: 1, max: 700 }) }).map(({ x, y }): Op => ({ op: 'clickAt', x, y }))) },
  { id: 'J07', fixedIn: 2, commit: 'be8c953', summary: 'Secret fields under labels the list missed (Verification code, Card number, Contraseña, パスコード, Seed phrase…) were kept.', arb: fc.oneof(fillSecretField(laterSecretLabel), typeIntoSecretField(laterSecretLabel)) },
  { id: 'J08', fixedIn: 2, commit: 'be8c953', summary: 'Secrets in a URL fragment (#access_token=), a hash route, the path, a long user token or session parameters were kept.', arb: navigateTo(laterSecretUrl) },
  { id: 'J09', fixedIn: 2, commit: 'be8c953', summary: 'Over-masking: "Passport number", "Token count", "Secretary", "Pin to top" fields lost their value.', arb: publicFill },
  { id: 'J10', fixedIn: 2, commit: 'be8c953', summary: 'Over-masking: state, code and key as ordinary query words lost their value.', arb: publicNavigate },
]
