// Every credential-masker defect the history records as fixed, each raised from the commit's own
// repro to a property over the defect's whole input class. Population, sources and verdicts:
// `git show 6469373:audit/credential-mask/REPORT.md`.
//
// fixedIn is the version that fixed it (versions.ts: v1 8c4db4d … v6 4ef2ec7, v7 this change), so
// v(fixedIn-1) is the code that had the defect. `examples` are the commit's own repro inputs with the
// output its test expected; each fails on v(fixedIn-1).
import fc from 'fast-check'

import * as A from './arbitraries'

export type Check =
  /** No secret character (Q) survives, and the public text after the credential is kept. */
  | { kind: 'no-leak'; arb: fc.Arbitrary<string> }
  /** Text with no credential comes back exactly as it went in. */
  | { kind: 'unchanged'; arb: fc.Arbitrary<string> }
  /** JSON stays JSON: the credential field is "***", every other field is kept. */
  | { kind: 'json'; arb: fc.Arbitrary<{ text: string; secretField: string }> }
  /** Masking time grows linearly: 4x the input takes well under 16x (quadratic) the time. */
  | { kind: 'linear'; arb: fc.Arbitrary<string> }

export type Bug = {
  id: string
  fixedIn: number
  commit: string
  summary: string
  examples: [input: string, expected: string][]
  /** commit: the fix commit's own test or message; derived: shrunk from the property, the commit names the class. */
  exampleSource: 'commit' | 'derived'
  check: Check
}

const S = A.SUFFIX

/** Names the first masker (8c4db4d) already recognized: they contain token/password/secret/api_key. */
const firstMaskerName = fc.constantFrom('API_TOKEN', 'DB_PASSWORD', 'CLIENT_SECRET', 'ANTHROPIC_API_KEY', 'GITHUB_TOKEN', 'my-secret', 'access_key')
/** Names with a credential segment the first masker did not know (pass, pwd, auth, cookie, session). */
const segmentOnlyName = fc.tuple(fc.constantFrom('DB', 'MARIA', 'X', 'APP', 'REDIS'), fc.constantFrom('PASS', 'PWD', 'AUTH', 'COOKIE', 'SESSION'), fc.constantFrom('_', '-'))
  .chain(([a, w, sep]) => fc.constantFrom(`${a}${sep}${w}`, `${a}${sep}${w}`.toLowerCase()))
/** Run-together and camelCase names (PGPASSWORD, accessToken, APIKey). */
const runTogetherName = fc.oneof(
  fc.tuple(fc.constantFrom('PG', 'MY', 'DB', 'REDIS'), fc.constantFrom('PASSWORD', 'PASSWD', 'TOKEN', 'SECRET', 'APIKEY')).map(([a, b]) => `${a}${b}`),
  fc.tuple(fc.constantFrom('access', 'client', 'refresh', 'github', 'my'), fc.constantFrom('Token', 'Secret', 'Password', 'Passwd', 'Credential')).map(([a, b]) => `${a}${b}`),
  fc.constantFrom('APIKey', 'apiKey', 'ApiKey'),
)
/** A value quoted whole, with nothing inside that ends a word: what 102d2fc read. */
const quoted = fc.tuple(fc.constantFrom('"', "'"), A.bareValue).map(([q, v]) => `${q}${v}${q}`)
const plain = A.bareValue

/** Text with a credential-looking word that is not a credential: these must come back unchanged. */
const pathArg = fc.constantFrom('src/', 'config.yml', 'settings.py', '.env.example', 'app/models.rb', '-n')
const word = fc.constantFrom('password', 'secret', 'token', 'api_key', 'passwd', 'secret_key', 'private_key')

const jsonWith = (name: fc.Arbitrary<string>, value: fc.Arbitrary<string>) => fc.tuple(name, value, fc.constantFrom('compact', 'spaced'))
  .map(([n, v, form]) => ({
    text: form === 'compact' ? JSON.stringify({ [n]: v, public: 'VISIBLE' }) : `{"${n}": ${JSON.stringify(v)}, "public": "VISIBLE"}`,
    secretField: n,
  }))
const qString = (chars: string[]) => fc.tuple(fc.string({ unit: fc.constantFrom(...chars), maxLength: 4 }), fc.string({ unit: fc.constantFrom(...chars), maxLength: 4 }))
  .map(([a, b]) => `${a}${A.LEAK}${b}`)
const JSON_PLAIN = 'abcdefghijk0123456789-_. '.split('')
const JSON_HARD = [...JSON_PLAIN, '"', '\\', '\n', "'", ';']

/** A long run of one adversarial piece, possibly with public text around it. */
const run = (pieces: string[]) => fc.constantFrom(...pieces)

export const BUGS: Bug[] = [
  // ---- 8c4db4d: sandbox-lens kept the example command as typed --------------------------------
  {
    id: 'M01', fixedIn: 1, commit: '8c4db4d',
    summary: 'The example command was kept verbatim: Authorization, URL user:password and -u user:password reached the store.',
    examples: [
      ['curl -H "Authorization: Bearer sk-abc123" https://x.io', 'curl -H "Authorization: Bearer ***" https://x.io'],
      ['curl https://me:hunter2@x.io/a', 'curl https://me:***@x.io/a'],
      ['curl -u me:hunter2 https://x.io', 'curl -u me:*** https://x.io'],
    ],
    exampleSource: 'commit',
    check: {
      kind: 'no-leak', arb: fc.oneof(
        fc.tuple(fc.constantFrom('Bearer ', 'Basic ', 'Token '), A.bareValue).map(([s, v]) => `curl -H "Authorization: ${s}${v}"${S}`),
        fc.tuple(fc.constantFrom('https', 'postgres'), A.urlValue).map(([s, v]) => `curl ${s}://me:${v}@x.io/a${S}`),
        A.bareValue.map(v => `curl -u me:${v}${S}`),
      ),
    },
  },
  // ---- 102d2fc: the re-review's leaks in the first masker ---------------------------------------
  {
    id: 'M02', fixedIn: 2, commit: '102d2fc',
    summary: 'A quoted NAME="value" kept its value: the value pattern could not start at a quote.',
    examples: [['ANTHROPIC_API_KEY="sk-ant-xyz" claude', 'ANTHROPIC_API_KEY=*** claude']],
    exampleSource: 'commit',
    check: { kind: 'no-leak', arb: fc.tuple(firstMaskerName, quoted).map(([n, v]) => `${n}=${v} ./run${S}`) },
  },
  {
    id: 'M03', fixedIn: 2, commit: '102d2fc',
    summary: 'Names whose credential segment is pass, pwd, auth, cookie or session (DB_PASS) were not credentials.',
    examples: [["DB_PASS='hunter2' ./run", 'DB_PASS=*** ./run']],
    exampleSource: 'commit',
    check: { kind: 'no-leak', arb: fc.tuple(segmentOnlyName, plain).map(([n, v]) => `${n}=${v} ./run${S}`) },
  },
  {
    id: 'M04', fixedIn: 2, commit: '102d2fc',
    summary: '-u attached (-uadmin:x), --user=, and -u "user:x" kept the password.',
    examples: [
      ['curl -uadmin:hunter2 https://x', 'curl -uadmin:*** https://x'],
      ['curl --user=admin:hunter2 x', 'curl --user=admin:*** x'],
      ['curl -u "admin:hunter2" x', 'curl -u "admin:***" x'],
    ],
    exampleSource: 'commit',
    check: {
      kind: 'no-leak', arb: fc.oneof(
        fc.tuple(fc.constantFrom('-u', '--user='), plain).map(([f, v]) => `curl ${f}admin:${v}${S}`),
        fc.tuple(fc.constantFrom('"', "'"), plain).map(([q, v]) => `curl -u ${q}admin:${v}${q}${S}`),
      ),
    },
  },
  {
    id: 'M05', fixedIn: 2, commit: '102d2fc',
    summary: 'A password given to -p (mysql -pX, docker login -p X, sshpass -p X) was kept.',
    examples: [
      ['mysql -phunter2 db', 'mysql -p*** db'],
      ['docker login -p hunter2 reg', 'docker login -p *** reg'],
      ['sshpass -p hunter2 ssh h', 'sshpass -p *** ssh h'],
    ],
    exampleSource: 'commit',
    check: { kind: 'no-leak', arb: A.passwordP(plain) },
  },
  {
    id: 'M06', fixedIn: 2, commit: '102d2fc',
    summary: 'A Cookie header kept its pairs.',
    examples: [['curl -H "Cookie: session=abc; id=2" https://x', 'curl -H "Cookie: ***" https://x']],
    exampleSource: 'commit',
    check: { kind: 'no-leak', arb: A.cookie },
  },
  {
    id: 'M07', fixedIn: 2, commit: '102d2fc',
    summary: 'A token alone as URL userinfo (https://ghp_x@github.com) was kept.',
    examples: [['git push https://ghp_abcdefghijklmnop@github.com/a/b', 'git push https://***@github.com/a/b']],
    exampleSource: 'commit',
    check: { kind: 'no-leak', arb: fc.tuple(fc.constantFrom('https', 'git+ssh', 'redis'), A.urlValue).map(([s, v]) => `git push ${s}://${v}@github.com/a/b${S}`) },
  },
  {
    id: 'M08', fixedIn: 2, commit: '102d2fc',
    summary: '--client-secret, --apikey, --auth-token and --access-token kept their value.',
    examples: [['tool --client-secret s3cret --apikey k2', 'tool --client-secret *** --apikey ***']],
    exampleSource: 'commit',
    check: { kind: 'no-leak', arb: fc.tuple(fc.constantFrom('--client-secret', '--apikey', '--auth-token', '--access-token'), fc.constantFrom('=', ' '), plain).map(([o, s, v]) => `tool ${o}${s}${v}${S}`) },
  },
  {
    id: 'M09', fixedIn: 2, commit: '102d2fc',
    summary: 'Bare tokens of a known shape (sk-ant-, ghp_, github_pat_, xox?-, AKIA) were kept.',
    examples: [
      ['echo sk-ant-api03-abcdefghijklmnopqrstu', 'echo sk-ant-***'],
      ['aws s3 ls AKIAABCDEFGHIJKLMNOP', 'aws s3 ls AKIA***'],
    ],
    exampleSource: 'commit',
    check: {
      kind: 'no-leak', arb: A.tokenShape.filter(text => /\b(?:sk-|gh[pousr]_|github_pat_|xox[abprs]-|AKIA)/.test(text) && !/https:\/\//.test(text)),
    },
  },
  {
    id: 'M10', fixedIn: 2, commit: '102d2fc',
    summary: 'Over-masking: `name: value` outside a header (grep -r password: src/) lost its argument.',
    examples: [['grep -r password: src/', 'grep -r password: src/']],
    exampleSource: 'commit',
    check: { kind: 'unchanged', arb: fc.tuple(fc.constantFrom('grep -r', 'grep -rn', 'rg'), word, pathArg).map(([c, w, p]) => `${c} ${w}: ${p}`) },
  },
  {
    id: 'M11', fixedIn: 2, commit: '102d2fc',
    summary: 'Over-masking: a name that only contains a credential word (tokenizer=, MAX_TOKENS=) lost its value.',
    examples: [['MAX_TOKENS=100 keyboardLayout=us tokenizer=bert', 'MAX_TOKENS=100 keyboardLayout=us tokenizer=bert']],
    exampleSource: 'commit',
    check: {
      kind: 'unchanged',
      arb: fc.tuple(fc.constantFrom('tokenizer', 'MAX_TOKENS', 'secretary', 'tokens', 'passwordless', 'TOKENIZERS_PARALLELISM'), fc.constantFrom('bert', '100', 'false', 'us', 'x1'))
        .map(([n, v]) => `${n}=${v} make`),
    },
  },
  // ---- 7e20bbe: let through by 102d2fc, and quadratic runs --------------------------------------
  {
    id: 'M12', fixedIn: 3, commit: '7e20bbe',
    summary: 'Credential headers other than Authorization and Cookie (-H "X-API-Key: …", PRIVATE-TOKEN) were kept.',
    examples: [
      ['curl -H "X-API-Key: abcdef1234567890" https://api.x', 'curl -H "X-API-Key: ***" https://api.x'],
      ["curl --header 'PRIVATE-TOKEN: glpat-abcdefghij1234567890' https://gl", "curl --header 'PRIVATE-TOKEN: ***' https://gl"],
    ],
    exampleSource: 'commit',
    check: {
      kind: 'no-leak',
      arb: fc.tuple(fc.constantFrom('-H ', '--header '), fc.constantFrom('"', "'"), A.secretHeader, plain).map(([f, q, n, v]) => `curl ${f}${q}${n}: ${v}${q}${S}`),
    },
  },
  {
    id: 'M13', fixedIn: 3, commit: '7e20bbe',
    summary: 'Names run together or in camelCase (PGPASSWORD, accessToken, APIKey) were not credentials.',
    examples: [
      ['PGPASSWORD=hunter2 psql -h db', 'PGPASSWORD=*** psql -h db'],
      ['node app.js --accessToken=abc123 clientSecret=zzz9 APIKey=k1', 'node app.js --accessToken=*** clientSecret=*** APIKey=***'],
    ],
    exampleSource: 'commit',
    check: { kind: 'no-leak', arb: fc.tuple(fc.constantFrom('', '--'), runTogetherName, plain).map(([d, n, v]) => `node app.js ${d}${n}=${v}${S}`) },
  },
  {
    id: 'M14', fixedIn: 3, commit: '7e20bbe',
    summary: 'A JSON credential field in an output line ("api_key": "…") was kept.',
    examples: [['error: {"api_key": "abcd1234efgh", "id": "x"}', 'error: {"api_key": "***", "id": "x"}']],
    exampleSource: 'commit',
    check: { kind: 'json', arb: jsonWith(fc.constantFrom('api_key', 'password', 'client_secret', 'auth_token', 'accessToken'), qString(JSON_PLAIN)) },
  },
  {
    id: 'M15', fixedIn: 3, commit: '7e20bbe',
    summary: 'Tokens shaped as glpat-, npm_, sk_live_/rk_live_, AIza and JWTs were kept.',
    examples: [
      ['stripe login sk_live_abcdefghijklmnop1234', 'stripe login sk_live_***'],
      ['echo npm_abcdefghijklmnopqrstuvwxyz0123456789', 'echo npm_***'],
      ['echo glpat-abcdefghij1234567890', 'echo glpat-***'],
      ['curl -d eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJl', 'curl -d eyJ***'],
    ],
    exampleSource: 'commit',
    check: {
      kind: 'no-leak',
      // AIza keys ending in `-` are M32, fixed later; this class is the shapes 7e20bbe added.
      arb: A.tokenShape.filter(text => /\b(?:glpat-|npm_|[sr]k_(?:live|test)_|AIza|eyJ)/.test(text) && !/AIza\S*-(?:\s|$)/.test(text) && !/https:\/\//.test(text)),
    },
  },
  {
    id: 'M16', fixedIn: 3, commit: '7e20bbe',
    summary: 'Quadratic time on a long hyphenated run (a-a-a-…, sk-sk-…): unbounded name and scheme patterns.',
    examples: [],
    exampleSource: 'commit',
    check: { kind: 'linear', arb: run(['a-', 'sk-', 'x-y-']) },
  },
  // ---- 908e3b2: review of 7e20bbe -----------------------------------------------------------------
  {
    id: 'M17', fixedIn: 4, commit: '908e3b2',
    summary: 'A quoted header value with a space (X-Auth: Token abc) kept everything after the space.',
    examples: [['curl -H "X-Auth: Token abc123" x', 'curl -H "X-Auth: ***" x']],
    exampleSource: 'commit',
    check: {
      kind: 'no-leak',
      arb: fc.tuple(fc.constantFrom('"', "'"), A.secretHeader, fc.array(plain, { minLength: 2, maxLength: 3 })).map(([q, n, words]) => `curl -H ${q}${n}: ${words.join(' ')}${q}${S}`),
    },
  },
  {
    id: 'M18', fixedIn: 4, commit: '908e3b2',
    summary: 'A header attached to -H (-H"X-API-Key: v", -HX-API-Key:v) was kept.',
    examples: [['curl -H"X-API-Key: abc" x', 'curl -H"X-API-Key: ***" x'], ['curl -HX-API-Key:abc x', 'curl -HX-API-Key:*** x']],
    exampleSource: 'commit',
    check: {
      kind: 'no-leak',
      arb: fc.oneof(
        fc.tuple(A.secretHeader, plain).map(([n, v]) => `curl -H"${n}: ${v}"${S}`),
        fc.tuple(A.secretHeader, plain).map(([n, v]) => `curl -H${n}:${v}${S}`),
      ),
    },
  },
  {
    id: 'M19', fixedIn: 4, commit: '908e3b2',
    summary: 'A credential NAME=value inside an option value (--from-literal=password=x) was kept.',
    examples: [['kubectl create secret generic s --from-literal=password=hunter2', 'kubectl create secret generic s --from-literal=password=***']],
    exampleSource: 'commit',
    check: { kind: 'no-leak', arb: A.nestedLiteral(plain) },
  },
  {
    id: 'M20', fixedIn: 4, commit: '908e3b2',
    summary: 'Over-masking from 7e20bbe: camelCase ids (primaryKey=, sessionId=) and a JSON "key" lost their value.',
    examples: [['primaryKey=id sessionId=3', 'primaryKey=id sessionId=3'], ['{"key": "src/a.ts"}', '{"key": "src/a.ts"}']],
    exampleSource: 'commit',
    check: {
      kind: 'unchanged',
      arb: fc.oneof(
        fc.tuple(fc.constantFrom('primaryKey', 'sessionId', 'foreignKey', 'cacheKey', 'sessionName', 'sortKey'), fc.constantFrom('id', '3', 'users', 'abc')).map(([n, v]) => `rails g ${n}=${v}`),
        fc.tuple(fc.constantFrom('key', 'session'), fc.constantFrom('src/a.ts', 'uploads/1.png', 'abc')).map(([n, v]) => `{"${n}": "${v}"}`),
      ),
    },
  },
  {
    id: 'M21', fixedIn: 4, commit: '908e3b2',
    summary: 'Quadratic time on `eyJ-eyJ-…` (JWT rescanned after each hyphen) and `docker docker … login`.',
    examples: [],
    exampleSource: 'commit',
    check: { kind: 'linear', arb: run(['eyJ-', 'docker ', 'podman ']) },
  },
  // ---- 3bdad73: re-review of 908e3b2 --------------------------------------------------------------
  {
    id: 'M22', fixedIn: 5, commit: '3bdad73',
    summary: "A quoted header value ran only to the first quote of either kind (X-Api-Key: abc'def kept def).",
    examples: [[`curl -H "X-Api-Key: abc'def" x`, 'curl -H "X-Api-Key: ***" x']],
    exampleSource: 'commit',
    check: {
      kind: 'no-leak',
      arb: fc.tuple(fc.constantFrom('"', "'"), A.secretHeader, plain, plain).map(([q, n, a, b]) => `curl -H ${q}${n}: ${a}${q === '"' ? "'" : '"'}${b}${q}${S}`),
    },
  },
  {
    id: 'M23', fixedIn: 5, commit: '3bdad73',
    summary: 'JSON credentials named with separators only (private_key, access_key, pwd) were kept after 908e3b2.',
    examples: [['{"private_key": "-----BEGIN", "access_key": "AK", "pwd": "p"}', '{"private_key": "***", "access_key": "***", "pwd": "***"}']],
    exampleSource: 'commit',
    check: { kind: 'json', arb: jsonWith(fc.constantFrom('private_key', 'access_key', 'pwd', 'db_pass', 'auth', 'session_cookie'), qString(JSON_PLAIN)) },
  },
  {
    id: 'M24', fixedIn: 5, commit: '3bdad73',
    summary: 'Over-masking: grep -H password: config.yml lost its file name; grep -H "secret_key:" lost its quote.',
    examples: [['grep -H password: config.yml', 'grep -H password: config.yml'], ['grep -H "secret_key:" settings.py', 'grep -H "secret_key:" settings.py']],
    exampleSource: 'commit',
    check: {
      kind: 'unchanged',
      arb: fc.oneof(
        fc.tuple(word, pathArg).map(([w, p]) => `grep -H ${w}: ${p}`),
        fc.tuple(fc.constantFrom('"', "'"), word, pathArg).map(([q, w, p]) => `grep -H ${q}${w}:${q} ${p}`),
      ),
    },
  },
  // ---- 4ef2ec7 (#39): values consumed as shell words and JSON strings ----------------------------
  {
    id: 'M25', fixedIn: 6, commit: '4ef2ec7',
    summary: 'A value with escaped quotes, adjacent quoted pieces or escaped separators kept its tail (NAME=, --token, --password=, --from-literal).',
    examples: [
      [String.raw`PASSWORD="prefix\"SENTINEL_SUFFIX" next=VISIBLE`, 'PASSWORD=*** next=VISIBLE'],
      [String.raw`tool --token 'prefix'\''SENTINEL_SUFFIX' next=VISIBLE`, 'tool --token *** next=VISIBLE'],
      [String.raw`PASSWORD=prefix\ SENTINEL_SUFFIX next=VISIBLE`, 'PASSWORD=*** next=VISIBLE'],
    ],
    exampleSource: 'commit',
    check: {
      kind: 'no-leak',
      arb: fc.oneof(A.envAssignment(A.shellValue(A.ALL_PIECES, 3)), A.secretOption(A.shellValue(A.ALL_PIECES, 3)), A.nestedLiteral(A.shellValue(A.ALL_PIECES, 3))),
    },
  },
  {
    id: 'M26', fixedIn: 6, commit: '4ef2ec7',
    summary: 'Header and -u values with escaped quotes, quote pieces or escaped spaces kept their tail.',
    examples: [
      [String.raw`curl -H "X-Api-Key: prefix\"SENTINEL_SUFFIX" next=VISIBLE`, 'curl -H "X-Api-Key: ***" next=VISIBLE'],
      [String.raw`curl -u user:prefix\ SENTINEL_SUFFIX next=VISIBLE`, 'curl -u user:*** next=VISIBLE'],
    ],
    exampleSource: 'commit',
    check: { kind: 'no-leak', arb: fc.oneof(A.headerArg(A.shellValue(A.ALL_PIECES, 3)), A.userOption(A.shellValue(A.ALL_PIECES, 3))) },
  },
  {
    id: 'M27', fixedIn: 6, commit: '4ef2ec7',
    summary: 'A JSON credential string with escapes (\\", \\\\) kept its tail and broke the next field.',
    examples: [[JSON.stringify({ password: 'prefix"SENTINEL_SUFFIX', public: 'VISIBLE' }), JSON.stringify({ password: '***', public: 'VISIBLE' })]],
    exampleSource: 'commit',
    check: { kind: 'json', arb: jsonWith(A.jsonSecretName, qString(JSON_HARD)) },
  },
  {
    id: 'M28', fixedIn: 6, commit: '4ef2ec7',
    summary: 'An unfinished JSON credential string (a clipped line), even ending in a lone backslash, was kept.',
    examples: [['{"password":"SENTINEL_SUFFIX', '{"password":"***"'], ['{"password":"SENTINEL_SUFFIX\\', '{"password":"***"']],
    exampleSource: 'commit',
    check: { kind: 'no-leak', arb: fc.tuple(A.jsonSecretName, qString(JSON_HARD), fc.constantFrom('', '\\')).map(([n, v, end]) => `error: {"${n}":${JSON.stringify(v).slice(0, -1)}${end}`) },
  },
  {
    id: 'M29', fixedIn: 6, commit: '4ef2ec7',
    summary: "URL userinfo with an apostrophe, a quoted fragment or a quote closing inside it kept part of the password.",
    examples: [
      [String.raw`curl "https://user:prefix'SENTINEL_SUFFIX@x.io/p" next=VISIBLE`, 'curl "https://user:***@x.io/p" next=VISIBLE'],
      [String.raw`curl 'https://prefixSENTINEL_SUFFIX'@x.io/p next=VISIBLE`, "curl 'https://***'@x.io/p next=VISIBLE"],
    ],
    exampleSource: 'commit',
    check: {
      kind: 'no-leak',
      arb: fc.oneof(
        fc.tuple(fc.option(fc.constantFrom('user:', 'me:'), { nil: '' }), A.urlFragment, A.urlFragment).map(([u, a, b]) => `curl "https://${u}${a}'${b}@x.io/p"${S}`),
        fc.tuple(fc.option(fc.constantFrom('user:', 'me:'), { nil: '' }), A.urlFragment, A.urlFragment).map(([u, a, b]) => `curl 'https://${u}${a}'"${b}"'@x.io/p'${S}`),
        fc.tuple(fc.option(fc.constantFrom('user:', 'me:'), { nil: '' }), A.urlFragment).map(([u, a]) => `curl 'https://${u}${a}'@x.io/p${S}`),
      ),
    },
  },
  {
    id: 'M30', fixedIn: 6, commit: '4ef2ec7',
    summary: "A quoted Authorization value (Bearer 'x') kept its value: the value pattern took the scheme and stopped at the quote, in a header or a JSON message.",
    examples: [
      [`{"message":"Authorization: Bearer 'abc'","public":"VISIBLE"}`, '{"message":"Authorization: Bearer ***","public":"VISIBLE"}'],
      [`curl -H 'Authorization: Bearer "abc"' x`, "curl -H 'Authorization: Bearer ***' x"],
    ],
    exampleSource: 'derived',
    check: {
      kind: 'json',
      arb: fc.tuple(fc.constantFrom('PASSWORD=', 'Authorization: Bearer ', 'https://x PASSWORD=', 'token='), fc.constantFrom('', "'"), A.fragment, fc.constantFrom('', ';x'))
        .map(([head, q, v, tail]) => ({ text: JSON.stringify({ message: `${head}${q}${v}${tail}${q}`, public: 'VISIBLE' }), secretField: '' })),
    },
  },
  // ---- this change: found by the properties above, at HEAD --------------------------------------
  {
    id: 'M31', fixedIn: 7, commit: 'this change',
    summary: 'A token alone as URL userinfo was kept whole when it held `*` (legal in userinfo): the pattern skipped any `*` to avoid `***@`.',
    examples: [['git clone https://a*b@x.io/p next=VISIBLE', 'git clone https://***@x.io/p next=VISIBLE']],
    exampleSource: 'derived',
    check: { kind: 'no-leak', arb: fc.tuple(A.urlFragment, A.urlFragment).map(([a, b]) => `git clone https://${a}*${b}@x.io/p${S}`) },
  },
  {
    id: 'M32', fixedIn: 7, commit: 'this change',
    summary: 'A Google API key (AIza + 35) ending in `-` was kept: no word boundary follows a hyphen.',
    examples: [['echo AIzaSyA1234567890abcdefghijklmnopqrstu- next=VISIBLE', 'echo AIza*** next=VISIBLE']],
    exampleSource: 'derived',
    check: {
      kind: 'no-leak',
      arb: fc.string({ unit: fc.constantFrom(...'abcdefghijklmnopABCDEF0123456789_-Q'.split('')), minLength: 34, maxLength: 34 }).map(s => `echo AIza${A.LEAK}${s.slice(1)}-${S}`),
    },
  },
  {
    id: 'M33', fixedIn: 7, commit: 'this change',
    summary: "A header, -u or Authorization value after a stray quote (can't, a cut log line) was read with the wrong quote and kept its tail.",
    examples: [
      [`can't curl -H 'X-Token: ab cd' next=VISIBLE`, `can't curl -H 'X-Token: ***' next=VISIBLE`],
      [`say "hi curl -H "X-API-Key: ab cd" next=VISIBLE`, `say "hi curl -H "X-API-Key: ***" next=VISIBLE`],
    ],
    exampleSource: 'derived',
    check: {
      kind: 'no-leak',
      arb: fc.tuple(fc.constantFrom("can't", 'say "hi', '"', "'"), fc.constantFrom('-H ', '--header=', '-H'), fc.constantFrom('"', "'"), A.secretHeader, fc.array(A.fragment, { minLength: 2, maxLength: 3 }))
        .map(([lead, f, q, n, words]) => `${lead} curl ${f}${q}${n}: ${words.join(' ')}${q}${S}`),
    },
  },
  {
    id: 'M34', fixedIn: 7, commit: 'this change',
    summary: 'In text whose quotes do not balance, a value opening with a quote the scan took as closing was kept (dbApikey=x\'|y\').',
    examples: [[`can't dbApikey=ab'|cd' ./run next=VISIBLE`, `can't dbApikey=*** ./run next=VISIBLE`]],
    exampleSource: 'derived',
    check: {
      kind: 'no-leak',
      arb: fc.tuple(fc.constantFrom("can't", 'say "hi'), A.secretName, A.fragment, fc.constantFrom('|', '&', ';', ' '), A.fragment)
        .map(([lead, n, a, sep, b]) => {
          const q = lead.includes('"') ? '"' : "'"
          return `${lead} ${n}=${a}${q}${sep}${b}${q} ./run${S}`
        }),
    },
  },
]
