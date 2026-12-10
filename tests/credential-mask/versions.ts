// Every version of the credential masker the repository shipped, loadable side by side.
//
// v0..v6 are tests/fixtures/mask-history (rebuilt from git by tests/credential-mask/extract-history.sh,
// checked against MANIFEST below); v7 is the masker as it stands (mods/zukan/hooks/mask.ts, the owner
// of every copy). Versions before c716291 export only exampleOf, which also cuts the text to a line;
// for them the cut is lifted (EXAMPLE_CHARS = Infinity) so a property sees the whole masked text.
// The masking logic itself is loaded unchanged.
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export type Masker = (text: string) => string
export type Version = { name: string; index: number; commit: string; mask: Masker }

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../..')
const fixtures = join(root, 'tests/fixtures/mask-history')

/** Lines of MANIFEST: version, commit, source path, sha256 of the fixture bytes. */
export function manifest(): { version: string; commit: string; source: string; sha256: string }[] {
  return readFileSync(join(fixtures, 'MANIFEST'), 'utf8').trim().split('\n').map(line => {
    const [version = '', commit = '', source = '', sha256 = ''] = line.split(' ')
    return { version, commit, source, sha256 }
  })
}

export const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')

async function load(version: string): Promise<Masker> {
  const source = readFileSync(join(fixtures, `${version}.ts`), 'utf8')
  const uncut = source.replace(/const EXAMPLE_CHARS = \d+/, 'const EXAMPLE_CHARS = Infinity')
  const dir = join(root, '.cache/mask-history')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${version}-${sha256(uncut).slice(0, 12)}.ts`)
  writeFileSync(file, uncut)
  const module = (await import(file)) as { maskedOf?: Masker; exampleOf?: Masker }
  const mask = module.maskedOf ?? module.exampleOf
  if (mask === undefined) throw new Error(`${version} exports no masker`)
  return mask
}

export async function versions(): Promise<Version[]> {
  const loaded: Version[] = []
  for (const [index, entry] of manifest().entries()) loaded.push({ name: entry.version, index, commit: entry.commit, mask: await load(entry.version) })
  const { maskedOf } = await import('../../mods/zukan/hooks/mask')
  loaded.push({ name: 'v7', index: loaded.length, commit: 'HEAD', mask: maskedOf })
  return loaded
}
