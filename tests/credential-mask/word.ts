// Where a credential value ends, in the masker's `word` reading (NAME=value, --token value, -u user:value,
// Authorization: value): checked three ways, each kept apart from the masker's own code.
//
// 1. An oracle: the shell word, as a regular expression written from the POSIX quoting rules (an
//    unquoted backslash escapes any one character, single quotes take everything up to the next
//    single quote, double quotes take everything but an unescaped double quote, a word ends at an
//    unquoted blank or ; & |).
// 2. A bounded exhaustive check: every value up to n characters over an alphabet holding each
//    character class the scanner tells apart, put in each word context, through maskedOf itself.
// 3. A proof over the model: valueEnd's word mode transcribed as a finite machine, run as a
//    product with the oracle's automaton over every reachable state pair, for inputs of any length.
//    It proves the model, not the code: (2) is what ties the model to the code, up to n.

/** The shell word at the start of a text (POSIX quoting; ; & | end a word). */
export const WORD = /^(?:[^\s'"\\;&|]|\\[\s\S]|'[^']*'|"(?:[^"\\]|\\[\s\S])*")*/
/** A text whose quotes all close and which does not end inside an escape. */
export const BALANCED = /^(?:[^'"\\]|\\[\s\S]|'[^']*'|"(?:[^"\\]|\\[\s\S])*")*$/
/** The word read blind to quotes: what a stray quote must never shorten the mask to less than. */
export const BLIND = /^(?:[^\s\\;&|]|\\[\s\S])*/

/** One character from each class valueEnd distinguishes, and Q, the secret marker. */
export const ALPHABET = ['a', 'Q', ' ', '"', "'", '\\', ';', '|'] as const
export const CONTEXTS = ['TOKEN=', 'curl --token ', 'tool --password=', 'curl -u me:', 'Authorization: '] as const
const TAIL = ' next=VISIBLE'

export function* values(n: number): Generator<string> {
  if (n === 0) {
    yield ''
    return
  }
  for (const shorter of values(n - 1)) for (const c of ALPHABET) yield shorter + c
}

export type WordReport = {
  n: number
  inContract: number
  mismatches: { line: string; out: string; expected: string }[]
  stray: number
  strayLeaks: { line: string; out: string }[]
  mismatchCount: number
  strayLeakCount: number
}

/** Every value up to n characters in every context: exact output in contract, no blind-word leak outside it. */
export function checkWords(mask: (text: string) => string, n: number, keep = 5): WordReport {
  const report: WordReport = { n, inContract: 0, mismatches: [], stray: 0, strayLeaks: [], mismatchCount: 0, strayLeakCount: 0 }
  let mismatches = 0
  let strayLeaks = 0
  for (let length = 0; length <= n; length++) {
    for (const value of values(length)) {
      for (const context of CONTEXTS) {
        const line = `${context}${value}${TAIL}`
        const out = mask(line)
        const tail = `${value}${TAIL}`
        if (!BALANCED.test(line)) {
          report.stray++
          // Out of contract the masker promises only that a stray quote never narrows the mask:
          // every secret in the quote-blind word must still go.
          const blind = (BLIND.exec(tail) as RegExpExecArray)[0]
          if (blind.includes('Q') && (BLIND.exec(out.slice(context.length).trimStart()) as RegExpExecArray)[0].includes('Q')) {
            if (strayLeaks++ < keep) report.strayLeaks.push({ line, out })
          }
          continue
        }
        report.inContract++
        // After a blank (--token value, Authorization: value) further blanks still separate the
        // name from its value, which is the next word.
        const lead = context.endsWith(' ') ? (/^\s*/.exec(tail) as RegExpExecArray)[0] : ''
        const word = tail.slice(lead.length)
        const end = (WORD.exec(word) as RegExpExecArray)[0].length
        const expected = end === 0 ? line : `${context}${lead}***${word.slice(end)}`
        if (out !== expected && mismatches++ < keep) report.mismatches.push({ line, out, expected })
      }
    }
  }
  report.mismatchCount = mismatches
  report.strayLeakCount = strayLeaks
  return report
}

// ---- The proof over the model -------------------------------------------------------------------

type Class = 'backslash' | 'single' | 'double' | 'blank' | 'separator' | 'other'
export const CLASSES: readonly Class[] = ['backslash', 'single', 'double', 'blank', 'separator', 'other']

/** valueEnd, mode 'word', not in JSON, not in a URL, starting outside quotes: one state per position. */
type Model = { quote: '' | '"' | "'"; skip: boolean; hasValue: boolean; ended: boolean }
function modelStep(s: Model, c: Class): Model {
  if (s.ended) return s
  // `end + 2` after a backslash outside single quotes: the next character is taken whatever it is.
  if (s.skip) return { ...s, skip: false }
  if (c === 'backslash' && s.quote !== "'") return { ...s, skip: true, hasValue: true }
  if (s.quote !== '') {
    const closes = (c === 'double' && s.quote === '"') || (c === 'single' && s.quote === "'")
    return closes ? { ...s, quote: '' } : { ...s, hasValue: true }
  }
  if (c === 'double') return { ...s, quote: '"', hasValue: true }
  if (c === 'single') return { ...s, quote: "'", hasValue: true }
  if (c === 'blank' || c === 'separator') return { ...s, ended: true }
  return { ...s, hasValue: true }
}

/** The oracle's automaton, derived from WORD: where the word is, and whether it has taken a character. */
type Oracle = { at: 'out' | 'out-escape' | 'single' | 'double' | 'double-escape' | 'done'; taken: boolean }
function oracleStep(s: Oracle, c: Class): Oracle {
  const take = (at: Oracle['at']): Oracle => ({ at, taken: true })
  switch (s.at) {
    case 'done': return s
    case 'out-escape': return take('out')
    case 'double-escape': return take('double')
    case 'single': return c === 'single' ? take('out') : take('single')
    case 'double': return c === 'double' ? take('out') : c === 'backslash' ? take('double-escape') : take('double')
    case 'out':
      if (c === 'backslash') return take('out-escape')
      if (c === 'single') return take('single')
      if (c === 'double') return take('double')
      if (c === 'blank' || c === 'separator') return { ...s, at: 'done' }
      return take('out')
  }
}

export type Proof = { pairs: number; holds: boolean; counterexample?: Class[]; why?: string }

/**
 * Breadth-first over every reachable (model, oracle) pair. At each step the two must agree on
 * whether the character ends the value; at the end of input (on balanced input: the oracle outside
 * quotes and escapes) they must agree on whether anything was taken. The one difference allowed and
 * checked: a backslash as the last character is masked by the model and left by the word (a
 * continuation), which widens the mask. Finite states, so a closed search covers every length.
 */
export function proveModel(step: (s: Model, c: Class) => Model = modelStep): Proof {
  const start: [Model, Oracle] = [{ quote: '', skip: false, hasValue: false, ended: false }, { at: 'out', taken: false }]
  const key = ([m, o]: [Model, Oracle]) => JSON.stringify([m, o])
  const seen = new Map<string, Class[]>([[key(start), []]])
  const queue: [Model, Oracle][] = [start]
  while (queue.length > 0) {
    const pair = queue.shift() as [Model, Oracle]
    const [m, o] = pair
    const path = seen.get(key(pair)) as Class[]
    // End of input.
    if (o.at === 'out' || o.at === 'done') {
      if (!m.ended && o.at === 'done') return { pairs: seen.size, holds: false, counterexample: path, why: 'model reads past the end of the word' }
      if (m.hasValue !== o.taken) return { pairs: seen.size, holds: false, counterexample: path, why: 'masked iff the word took a character fails' }
      if (m.quote !== '' || m.skip) return { pairs: seen.size, holds: false, counterexample: path, why: 'model inside a quote where the word is not' }
    }
    if (o.at === 'out-escape' && !(m.skip && m.hasValue)) return { pairs: seen.size, holds: false, counterexample: path, why: 'trailing backslash not masked' }
    for (const c of CLASSES) {
      const next: [Model, Oracle] = [step(m, c), oracleStep(o, c)]
      if (next[0].ended !== (next[1].at === 'done')) return { pairs: seen.size, holds: false, counterexample: [...path, c], why: 'the value ends at a different character' }
      if (!seen.has(key(next))) {
        seen.set(key(next), [...path, c])
        queue.push(next)
      }
    }
  }
  return { pairs: seen.size, holds: true }
}

/** The same machine, mutated: used to show the proof can fail. */
export const MUTANTS = {
  /** A blank inside double quotes ends the value (the pre-4ef2ec7 reading). */
  blankEndsDouble: (s: Model, c: Class) => (s.quote === '"' && c === 'blank' && !s.skip ? { ...s, ended: true } : modelStep(s, c)),
  /** A backslash inside single quotes escapes. */
  escapeInSingle: (s: Model, c: Class) => (s.quote === "'" && c === 'backslash' && !s.skip ? { ...s, skip: true, hasValue: true } : modelStep(s, c)),
}
