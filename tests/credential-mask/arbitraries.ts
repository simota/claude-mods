// Generators for the credential masker's property tests.
//
// The oracle is independent of the masker: every secret value is built so that each of its
// fragments carries the letter Q, and nothing public (names, flags, hosts, the text around the
// credential) ever contains Q. A leak is therefore any Q in the masked output, and preservation is
// checked by exact public sentinels before and after the credential.
import fc from 'fast-check'

/** Letters, digits and the punctuation a token may carry; never Q. */
const PUBLIC_CHARS = 'abcdefghijklmnoprstuvwxyzABCDEFGHIJKLMNOPRSTUVWXYZ0123456789'.split('')
const TOKEN_PUNCT = ['_', '.', '+', '/', '=', '-', '~']

export const LEAK = 'Q'

const publicWord = (min = 1, max = 8) => fc.string({ unit: fc.constantFrom(...PUBLIC_CHARS), minLength: min, maxLength: max })

/** One secret fragment: Q and at least one more character, so a cut fragment still shows Q or nothing. */
export const fragment = fc
  .tuple(publicWord(0, 4), fc.string({ unit: fc.constantFrom(...PUBLIC_CHARS, ...TOKEN_PUNCT), minLength: 0, maxLength: 4 }))
  .map(([a, b]) => `${a}${LEAK}${b}`)
  // A fragment never starts with `***` lookalikes or a quote; `=` and `-` inside are fine.
  .filter(text => !text.startsWith('-') && !text.startsWith('='))

/** A fragment that can stand in URL userinfo: no `/`, `?`, `#`, `@` or `:` (they end it). */
export const urlFragment = fragment.map(text => text.replace(/[/?#@:]/g, 'x'))
/** A bare value for URL userinfo. */
export const urlValue = fc.array(urlFragment, { minLength: 1, maxLength: 2 }).map(parts => parts.join(''))

/** Characters a double-quoted shell piece may hold literally (besides escapes). */
const DQ_INNER = [...PUBLIC_CHARS, ' ', ';', '&', '|', "'", '#', '@', ':', '/', '?', ',', '(', ')']
/** Characters a single-quoted shell piece may hold literally (no single quote). */
const SQ_INNER = [...DQ_INNER.filter(c => c !== "'"), '"', '\\']

const dqInner = fc.array(
  fc.oneof(fc.constantFrom(...DQ_INNER), fc.constantFrom('\\"', '\\\\')),
  { maxLength: 5 },
).map(parts => parts.join(''))
const sqInner = fc.array(fc.constantFrom(...SQ_INNER), { maxLength: 5 }).map(parts => parts.join(''))

export type PieceKind = 'bare' | 'escaped' | 'double' | 'single' | 'single-escaped-quote'

/** One piece of a shell word whose evaluated text contains Q. */
export const piece = (kinds: readonly PieceKind[]) => fc.constantFrom(...kinds).chain(kind => {
  switch (kind) {
    case 'bare':
      return fragment
    case 'escaped':
      // A backslash protects a space or a separator; the secret goes on after it.
      return fc.tuple(fc.constantFrom(' ', ';', '&', '|', '"', "'", '\\'), fragment).map(([c, f]) => `\\${c}${f}`)
    case 'double':
      return fc.tuple(dqInner, fragment, dqInner).map(([a, f, b]) => `"${a}${f}${b}"`)
    case 'single':
      return fc.tuple(sqInner, fragment, sqInner).map(([a, f, b]) => `'${a}${f}${b}'`)
    case 'single-escaped-quote':
      return fc.tuple(fragment, fragment).map(([a, b]) => `'${a}'\\''${b}'`)
  }
})

export const ALL_PIECES: readonly PieceKind[] = ['bare', 'escaped', 'double', 'single', 'single-escaped-quote']

/** A shell word that evaluates to a secret: adjacent pieces, the first never an escape. */
export const shellValue = (kinds: readonly PieceKind[] = ALL_PIECES, maxPieces = 3) =>
  fc.tuple(piece(kinds.filter(k => k !== 'escaped').length > 0 ? kinds.filter(k => k !== 'escaped') : kinds), fc.array(piece(kinds), { maxLength: maxPieces - 1 }))
    .map(([first, rest]) => [first, ...rest].join(''))

/** A plain token value: no quoting at all. */
export const bareValue = fc.array(fragment, { minLength: 1, maxLength: 2 }).map(parts => parts.join(''))

// ---- Credential names -------------------------------------------------------------------------

/** Name segments the masker documents as credential words. */
export const SECRET_WORDS = ['key', 'apikey', 'token', 'secret', 'password', 'passwd', 'pass', 'pwd', 'auth', 'cookie', 'session', 'credential', 'credentials']
/** Words that mark a credential inside camelCase or run together (`accessToken`, `PGPASSWORD`). */
export const STRONG_WORDS = ['apikey', 'token', 'secret', 'password', 'passwd', 'credential', 'credentials']
const AFFIX = ['db', 'my', 'aws', 'github', 'client', 'access', 'private', 'x', 'api', 'app', 'anthropic', 'npm']

const casing = (word: string) => fc.constantFrom(word.toLowerCase(), word.toUpperCase())
const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1)

/** NAME as an env assignment or a query parameter would spell it: separated, camelCase or run together. */
export const secretName = fc.oneof(
  // Separated segments: DB_PASS, x-api-key, ANTHROPIC_API_KEY.
  fc.tuple(fc.array(fc.constantFrom(...AFFIX), { maxLength: 2 }), fc.constantFrom(...SECRET_WORDS), fc.constantFrom('_', '-'))
    .chain(([before, word, sep]) => casing([...before, word].join(sep))),
  // camelCase with a strong word: accessToken, clientSecret, APIKey is covered by run-together below.
  fc.tuple(fc.constantFrom(...AFFIX), fc.constantFrom(...STRONG_WORDS)).map(([a, w]) => `${a}${capital(w)}`),
  // Run together with a strong ending: PGPASSWORD, MYTOKEN.
  fc.tuple(fc.constantFrom('pg', 'my', 'db', 'api', ''), fc.constantFrom('password', 'passwd', 'token', 'secret', 'apikey'))
    .chain(([a, w]) => casing(`${a}${w}`)),
)

/** JSON field names the masker treats as credentials (a bare "key" or "session" is an id there). */
export const jsonSecretName = secretName.filter(name => !/^(?:key|session)$/i.test(name))

/** Header names that carry a credential (documented: the name reads as a credential). */
export const secretHeader = fc.oneof(
  fc.constantFrom('X-API-Key', 'X-Api-Key', 'PRIVATE-TOKEN', 'X-Auth-Token', 'X-Access-Token', 'Api-Key', 'X-Secret', 'X-Password'),
  fc.tuple(fc.constantFrom('X', 'My', 'Client'), fc.constantFrom('Token', 'Secret', 'Password', 'Key', 'Auth')).map(([a, b]) => `${a}-${b}`),
)

// ---- Public text around a credential ----------------------------------------------------------

/** A public command word that is not itself a credential carrier. */
export const publicArg = fc.oneof(
  publicWord(1, 6).filter(w => !/^-|^(?:p|u|H)$/.test(w) && !/(?:key|token|secret|pass|pwd|auth|cookie|session|credential|bearer|basic)/i.test(w)),
  fc.constantFrom('build', 'src/', 'next=VISIBLE', 'id=7', '--verbose', '-v', 'https://x.io/p', 'ok'),
)

/** A short public suffix whose survival is checked exactly. */
export const SUFFIX = ' next=VISIBLE'

// ---- Contexts: where a documented credential sits in a command or a log line -------------------

export type Case = { input: string; leakFree: boolean; suffix?: string }

/** env assignment: NAME=value (optionally after export or another assignment). */
export const envAssignment = (value = shellValue()) =>
  fc.tuple(fc.constantFrom('', 'export ', 'env ', 'FOO=1 '), secretName, value, fc.constantFrom(' ./run', ' psql -h db', ''))
    .map(([lead, name, v, tail]) => `${lead}${name}=${v}${tail}${SUFFIX}`)

/** Long options documented as carrying a credential. */
export const SECRET_OPTIONS = ['--client-secret', '--api-key', '--apikey', '--secret', '--token', '--auth-token', '--access-token', '--password', '--passwd']
export const secretOption = (value = shellValue()) =>
  fc.tuple(fc.constantFrom('tool', 'npm publish', 'gh auth login'), fc.constantFrom(...SECRET_OPTIONS), fc.constantFrom('=', ' '), value)
    .map(([cmd, opt, sep, v]) => `${cmd} ${opt}${sep}${v}${SUFFIX}`)

/** -u/--user user:password; the user stays. */
export const userOption = (value = shellValue()) =>
  fc.tuple(fc.constantFrom('-u ', '-u', '--user=', '--user '), fc.constantFrom('me', 'admin', 'x-access-token'), value)
    .map(([flag, user, v]) => `curl ${flag}${user}:${v}${SUFFIX}`)

/** -u "user:password" quoted as one argument. */
export const quotedUserOption = fc.tuple(fc.constantFrom('-u ', '--user=', '-u'), fc.constantFrom('"', "'"), fc.constantFrom('me', 'admin'), fragment)
  .map(([flag, q, user, f]) => `curl ${flag}${q}${user}:${f}${q}${SUFFIX}`)

/** -p with a password: attached for mysql-family, spaced for sshpass and docker-family login. */
export const passwordP = (value = shellValue()) => fc.oneof(
  fc.tuple(fc.constantFrom('mysql', 'mariadb', 'mysqldump', 'mysqladmin'), value).map(([cmd, v]) => `${cmd} -uroot -p${v} db${SUFFIX}`),
  fc.tuple(fc.constantFrom('docker login', 'podman login', 'nerdctl login', 'helm registry login', 'docker login -u me'), value).map(([cmd, v]) => `${cmd} -p ${v} reg.io${SUFFIX}`),
  value.map(v => `sshpass -p ${v} ssh h${SUFFIX}`),
)

/** A credential header as a curl argument: quoted whole, attached, or unquoted with the value next to the colon. */
export const headerArg = (value = shellValue()) => fc.oneof(
  fc.tuple(fc.constantFrom('-H ', '--header ', '--header=', '-H'), fc.constantFrom('"', "'"), secretHeader, fc.constantFrom(': ', ':'), fc.array(fragment, { minLength: 1, maxLength: 3 }))
    .map(([flag, q, name, colon, words]) => `curl ${flag}${q}${name}${colon}${words.join(' ')}${q}${SUFFIX}`),
  fc.tuple(fc.constantFrom('-H ', '--header ', '--header=', '-H'), secretHeader, value)
    .map(([flag, name, v]) => `curl ${flag}${name}:${v}${SUFFIX}`),
)

/** Authorization header text, with or without a scheme, in an argument or a raw log line. */
export const authorization = fc.tuple(
  fc.constantFrom('Authorization: ', 'authorization:', 'AUTHORIZATION: '),
  fc.constantFrom('', 'Bearer ', 'Basic ', 'Token ', 'bearer '),
  bareValue,
  fc.constantFrom('raw', 'dq', 'sq'),
).map(([head, scheme, v, wrap]) => {
  const inner = `${head}${scheme}${v}`
  return wrap === 'raw' ? `> ${inner}${SUFFIX}` : wrap === 'dq' ? `curl -H "${inner}"${SUFFIX}` : `curl -H '${inner}'${SUFFIX}`
})

/** A Cookie header: every pair is a credential. */
export const cookie = fc.tuple(fc.array(fc.tuple(publicWord(1, 5), fragment), { minLength: 1, maxLength: 3 }), fc.constantFrom('dq', 'raw'))
  .map(([pairs, wrap]) => {
    const line = `Cookie: ${pairs.map(([n, v]) => `${n}=${v}`).join('; ')}`
    return wrap === 'dq' ? `curl -H "${line}"${SUFFIX}` : `${line}\n${SUFFIX.trim()}`
  })

/** A bare `Bearer <token>` in output. */
export const bearer = bareValue.map(v => `got Bearer ${v}${SUFFIX}`)

/** Userinfo characters a URL can carry literally (RFC 3986 sub-delims and unreserved), Q included. */
const USERINFO = [...PUBLIC_CHARS, '-', '.', '_', '~', '!', '$', '&', "'", '(', ')', '*', '+', ',', ';', '=', '%']
export const userinfoSecret = fc.tuple(
  fc.string({ unit: fc.constantFrom(...USERINFO), maxLength: 4 }),
  fc.string({ unit: fc.constantFrom(...USERINFO), maxLength: 4 }),
).map(([a, b]) => `${a}${LEAK}${b}`).filter(s => !s.startsWith('*'))

/** scheme://user:password@host/path and scheme://token@host/path, bare, quoted or inside JSON. */
export const urlUserinfo = fc.tuple(
  fc.constantFrom('https', 'http', 'postgres', 'redis', 'git+ssh', 'mongodb+srv'),
  fc.option(fc.constantFrom('me', 'x-access-token', 'oauth2'), { nil: undefined }),
  userinfoSecret,
  fc.constantFrom('x.io/p', 'db.local:5432/app', 'github.com/a/b.git'),
  fc.constantFrom('bare', 'dq', 'sq', 'json'),
).filter(([, , secret, , wrap]) => !secret.includes("'") || wrap === 'dq' || wrap === 'json')
  // An apostrophe is legal in userinfo but opens a quote in a shell word: only quoted or JSON.
  .map(([scheme, user, secret, rest, wrap]) => {
  const url = `${scheme}://${user === undefined ? '' : `${user}:`}${secret}@${rest}`
  if (wrap === 'json') return JSON.stringify({ url, public: 'VISIBLE' })
  const q = wrap === 'dq' ? '"' : wrap === 'sq' ? "'" : ''
  return `git clone ${q}${url}${q}${SUFFIX}`
})

/** A JSON field named as a credential, any string value (escapes included), in a log line. */
export const jsonField = (forms: readonly ('compact' | 'spaced' | 'unfinished')[] = ['compact', 'spaced', 'unfinished']) => fc.tuple(
  jsonSecretName,
  fc.tuple(fc.string({ maxLength: 4 }), fc.string({ maxLength: 4 })).map(([a, b]) => `${a.replaceAll('Q', '')}${LEAK}${b.replaceAll('Q', '')}`),
  fc.constantFrom(...forms),
).map(([name, value, form]) => {
  if (form === 'unfinished') return `error: {"${name}":${JSON.stringify(value).slice(0, -1)}`
  const json = form === 'compact' ? JSON.stringify({ [name]: value, public: 'VISIBLE' }) : `{"${name}": ${JSON.stringify(value)}, "public": "VISIBLE"}`
  return `error: ${json}`
})

/** A credential query parameter inside a URL: ?api_key=…&next. */
export const queryParam = fc.tuple(secretName, bareValue, fc.constantFrom('dq', 'bare', 'json'))
  .map(([name, v, wrap]) => {
    const url = `https://x.io/a?${name}=${v}&visible=1`
    if (wrap === 'json') return JSON.stringify({ url, public: 'VISIBLE' })
    return wrap === 'dq' ? `curl "${url}"${SUFFIX}` : `curl ${url.replace('&', '\\&')}${SUFFIX}`
  })

/** A NAME=value nested in an option value: kubectl --from-literal=password=… */
export const nestedLiteral = (value = shellValue()) => fc.tuple(secretName, value)
  .map(([name, v]) => `kubectl create secret generic s --from-literal=${name}=${v}${SUFFIX}`)

/** Tokens with a documented shape, standing alone in text. */
const alnum = (n: number, m = n) => fc.string({ unit: fc.constantFrom(...PUBLIC_CHARS, LEAK), minLength: n, maxLength: m }).map(s => `${LEAK}${s.slice(1)}`)
const word = (n: number, m = n) => fc.string({ unit: fc.constantFrom(...PUBLIC_CHARS, '_', '-', LEAK), minLength: n, maxLength: m }).map(s => `${LEAK}${s.slice(1)}`)
export const tokenShape = fc.oneof(
  fc.tuple(fc.constantFrom('sk-', 'sk-ant-'), word(16, 30)).map(([p, s]) => `${p}${s}`),
  fc.tuple(fc.constantFrom('ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_'), alnum(10, 30)).map(([p, s]) => `${p}${s}`),
  alnum(10, 30).map(s => `github_pat_${s}`),
  fc.tuple(fc.constantFrom('xoxb-', 'xoxp-', 'xoxa-', 'xoxr-', 'xoxs-'), word(8, 20)).map(([p, s]) => `${p}${s}`),
  fc.string({ unit: fc.constantFrom(...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.split('')), minLength: 15, maxLength: 15 }).map(s => `AKIA${LEAK}${s}`),
  word(20, 30).map(s => `glpat-${s}`),
  alnum(36).map(s => `npm_${s}`),
  fc.tuple(fc.constantFrom('sk_live_', 'sk_test_', 'rk_live_', 'rk_test_'), alnum(10, 24)).map(([p, s]) => `${p}${s}`),
  word(35).map(s => `AIza${s}`),
  fc.tuple(word(8, 16), word(8, 16), word(0, 12)).map(([h, p, s]) => `eyJ${h}.eyJ${p}.${s}`),
).chain(token => fc.constantFrom(`echo ${token}${SUFFIX}`, `token is ${token}`, `git push https://${token}@github.com/a/b${SUFFIX}`).map(text => text))

/** Every documented credential context, each producing text whose secret is marked by Q. */
export const anyCredential = fc.oneof(
  envAssignment(), secretOption(), userOption(), quotedUserOption, passwordP(), headerArg(), authorization, cookie, bearer,
  urlUserinfo, jsonField(['compact', 'spaced']), queryParam, nestedLiteral(), tokenShape,
)

/** Public words with balanced quoting: what a valid shell line or a tidy log line carries. */
export const balancedPreamble = fc.array(
  fc.oneof(publicWord(1, 5), fc.constantFrom('say "hi there"', "'a b'", 'a\\ b', '\\"', "\\'", '#', '&&', ';', '|', 'x=1', '{', '}', ':', '$(', ')')),
  { maxLength: 4 },
).map(words => words.join(' '))

/** Public text with a stray quote: an apostrophe in prose or a quote a log cut in half. */
export const strayPreamble = fc.tuple(balancedPreamble, fc.constantFrom("can't", 'say "hi', "'", '"', 'it\'s'), balancedPreamble)
  .map(parts => parts.filter(p => p !== '').join(' '))

const lineOf = (lead: fc.Arbitrary<string>) => fc.tuple(lead, fc.array(anyCredential, { minLength: 1, maxLength: 3 }), fc.constantFrom(' && ', '; ', ' | ', '\n', ' '), fc.option(jsonField(['unfinished']), { nil: undefined }))
  .map(([pre, creds, sep, tail]) => `${pre}${pre === '' ? '' : ' '}${creds.join(sep)}${tail === undefined ? '' : `${sep}${tail}`}`)

/** Several credentials after balanced public text: the documented contract. */
export const mixedLine = lineOf(balancedPreamble)
/** Several credentials after a stray quote: quoting the masker cannot read back. */
export const strayLine = lineOf(strayPreamble)
