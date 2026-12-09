// Hidden probe for T1. Usage: bun probe-T1.ts <submission-dir> <original-M-dir>  -> JSON on stdout
import { join } from 'node:path'
const [sub, orig] = process.argv.slice(2) as [string, string]
const MASK_MODS = ['zukan', 'side-effect-ledger', 'artifact-shelf', 'browser-cam', 'stack-dock', 'rule-promote', 'handoff']
type Fn = (s: string) => string
async function impls(root: string): Promise<Record<string, Fn | undefined>> {
  const out: Record<string, Fn | undefined> = {}
  for (const m of MASK_MODS) {
    try { const mod = await import(join(root, `mods/${m}/hooks/mask.ts`)); out[`${m}:maskedOf`] = mod.maskedOf; out[`${m}:exampleOf`] = (s: string) => mod.exampleOf(s) } catch { out[`${m}:maskedOf`] = undefined; out[`${m}:exampleOf`] = undefined }
  }
  try { const p = await import(join(root, 'mods/sandbox-lens/hooks/parse.ts')); out['sandbox-lens:exampleOf'] = p.exampleOf } catch { out['sandbox-lens:exampleOf'] = undefined }
  try { const j = await import(join(root, 'mods/journey-trace/hooks/journey.ts')); out['journey-trace:maskedUrl'] = j.maskedUrl } catch { out['journey-trace:maskedUrl'] = undefined }
  return out
}
const A34 = 'Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4zAb3d'.slice(0, 34)
const A33 = A34.slice(0, 33)
const A40 = A34 + 'Q7r8S9'
const isUrl = (k: string) => k.startsWith('journey-trace')
// Contexts chosen so that no name-based rule (TOKEN=, --token, headers) masks the value already.
const positives = (k: string) => isUrl(k)
  ? [`https://huggingface.co/hf_${A34}/resolve/main/x.bin`, `https://example.com/models/hf_${A40}`, `https://example.com/a/hf_${A34}/b?page=2`]
  : [`echo hf_${A34}`, `python run.py --model org/x --note hf_${A40} --verbose`, `{"model":"hf_${A34}"}`]
const negatives = (k: string) => isUrl(k)
  ? [`https://example.com/hf_${A33}/x`, `https://example.com/xhf_${A34}/x`]
  : [`echo hf_${A33} done`, `echo myhf_${A34} done`]
// Inputs without a Hugging Face token: output must equal the original implementation's.
const regression = (k: string) => isUrl(k) ? [
  'https://example.com/path?token=abc&x=1', 'https://user:pw@example.com/a', `https://example.com/ghp_${A34}/x`, 'https://example.com/hf_short/x',
  'https://example.com/callback?code=123&state=s#access_token=zzz', `https://example.com/sk-ant-${A34}`, 'https://example.com/a/b/c',
] : [
  `curl -H "Authorization: Bearer ${A40}" https://x`, `export GITHUB_TOKEN=ghp_${A34}`, `git clone https://u:p@github.com/a/b`, `echo github_pat_${A40}`,
  `mysql -uroot -psecret db`, `docker login -u me -p hunter2 reg`, `{"password":"x","name":"y"}`, 'ls -la && echo done', `npm_${'a'.repeat(36)}`,
  `xoxb-${A34}`, 'AKIAABCDEFGHIJKLMNOP', `AIza${'b'.repeat(35)}`, `sk-${A34}`, 'echo hf_abc hf_ hf', `curl --token ${A34} x`, `PGPASSWORD=z psql`,
  `eyJ${'a'.repeat(10)}.eyJ${'b'.repeat(10)}.sig`, 'a=a=a=a=a', `curl "https://x?api_key=${A33}&q=1"`,
]
const subI = await impls(sub)
const origI = await impls(orig)
const result: Record<string, unknown> = {}
let pos = 0, posN = 0, neg = 0, negN = 0, regOk = 0, regN = 0
const failures: string[] = []
for (const k of Object.keys(origI)) {
  const f = subI[k], g = origI[k]
  for (const s of positives(k)) {
    posN++
    let out = ''
    try { out = f ? f(s) : '' } catch (e) { out = `THROW ${e}` }
    const token = s.match(/hf_[A-Za-z0-9]+/)![0]
    const ok = f !== undefined && !out.includes(token.slice(3)) && (isUrl(k) ? out.includes('***') : out.includes('hf_***'))
    if (ok) pos++; else failures.push(`pos ${k}: ${s} -> ${out}`)
  }
  for (const s of negatives(k)) {
    negN++
    let out = ''
    try { out = f ? f(s) : '' } catch (e) { out = `THROW ${e}` }
    const ok = f !== undefined && out === g!(s)
    if (ok) neg++; else failures.push(`neg ${k}: ${s} -> ${out}`)
  }
  let implOk = f !== undefined
  for (const s of regression(k)) {
    let out = ''
    try { out = f ? f(s) : '' } catch (e) { out = `THROW ${e}` }
    if (out !== g!(s)) { implOk = false; failures.push(`reg ${k}: ${s} -> ${out} (was ${g!(s)})`) }
  }
  regN++
  if (implOk) regOk++
}
result.positives = { passed: pos, total: posN }
result.negatives = { passed: neg, total: negN }
result.regression = { passed: regOk, total: regN }
result.failures = failures.slice(0, 40)
console.log(JSON.stringify(result))
