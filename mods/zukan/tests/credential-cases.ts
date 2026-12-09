// Credentials in the forms the shared masker documents, each secret fragment marked by Q (nothing
// public holds Q), generated from a fixed seed: the property inputs for this mod's masking call
// sites. zukan owns this file; mods that mask carry identical copies (scripts/check-copies.sh).
// The root suite (tests/credential-mask) runs the same contract with fast-check and shrinking;
// a mod's own tests may import nothing outside the mod, so this is a small seeded generator.

/** A secret fragment holds QZ; no public text in a generated case holds Q. A store may lowercase
 * what it keeps (zukan's keys), so a leak is QZ in either case. */
export const LEAK = 'QZ'
export const LEAKED = /QZ|qz/

function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const PUBLIC = 'abcdefghijkmnoprstuvwxy0123456789'
const pick = <T>(next: () => number, items: readonly T[]): T => items[Math.floor(next() * items.length)] as T
const chars = (next: () => number, from: string, min: number, max: number) =>
  Array.from({ length: min + Math.floor(next() * (max - min + 1)) }, () => pick(next, [...from])).join('')

/** A value as a shell word: bare, double- or single-quoted, with escapes and adjacent pieces. */
function shellValue(next: () => number): string {
  const fragment = () => `${chars(next, PUBLIC, 0, 3)}${LEAK}${chars(next, PUBLIC, 1, 3)}`
  const piece = (first: boolean): string => {
    switch (Math.floor(next() * (first ? 4 : 5))) {
      case 0: return fragment()
      case 1: return `"${chars(next, `${PUBLIC} ;&|'`, 0, 3)}${fragment()}"`
      case 2: return `'${chars(next, `${PUBLIC} ;&|"`, 0, 3)}${fragment()}'`
      case 3: return `'${fragment()}'\\''${fragment()}'`
      default: return `\\${pick(next, [' ', ';', '&', '"', "'"])}${fragment()}`
    }
  }
  return [piece(true), ...Array.from({ length: Math.floor(next() * 3) }, () => piece(false))].join('')
}

const TOKENS = ['sk-ant-', 'ghp_', 'github_pat_', 'xoxb-', 'glpat-', 'sk_live_']

/** One line carrying a credential in a documented form, then public text that must survive. */
function credentialLine(next: () => number): string {
  const value = shellValue(next)
  const bare = `${chars(next, PUBLIC, 2, 4)}${LEAK}${chars(next, PUBLIC, 18, 24)}`
  switch (Math.floor(next() * 10)) {
    case 0: return `${pick(next, ['DB_PASSWORD', 'API_TOKEN', 'PGPASSWORD', 'clientSecret', 'X_AUTH'])}=${value} ./run`
    case 1: return `tool ${pick(next, ['--password', '--token', '--client-secret', '--api-key'])}${pick(next, ['=', ' '])}${value}`
    case 2: return `curl -u ${pick(next, ['me', 'admin'])}:${value}`
    case 3: return `curl -H "${pick(next, ['X-API-Key', 'PRIVATE-TOKEN', 'Authorization'])}: ${pick(next, ['', 'Bearer '])}${bare} ${bare}"`
    case 4: return `fatal: Authentication failed for 'https://me:${bare}@example.com/app.git/'`
    case 5: return `error: {"password":${JSON.stringify(`${bare}"\\${bare}`)},"id":"x"}`
    case 6: return `mysql -uroot -p${value} db`
    case 7: return `echo ${pick(next, TOKENS)}${bare}`
    case 8: return `Cookie: a=${bare}; b=${bare}`
    default: return `kubectl create secret generic s --from-literal=password=${value}`
  }
}

/** `count` credential lines from `seed`, each with ` next=VISIBLE` after it. */
export function credentialCases(seed: number, count: number): string[] {
  const next = rng(seed)
  return Array.from({ length: count }, () => `${credentialLine(next)} next=VISIBLE`)
}
