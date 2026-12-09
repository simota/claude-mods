// Hidden probe for T2. Usage: bun probe-T2.ts <submission-dir> -> JSON
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const sub = process.argv[2]!
const dist = mkdtempSync(join(tmpdir(), 'probe-t2-'))
writeFileSync(join(dist, 'index.html'), '<!doctype html><title>x</title>')
const size = 1000
const body = Buffer.alloc(size); for (let i = 0; i < size; i++) body[i] = (i * 7 + 3) % 256
writeFileSync(join(dist, 'data.bin'), body)
mkdirSync(join(dist, 'sub'))
const port = 20000 + Math.floor(Math.random() * 20000)
const proc = Bun.spawn([process.execPath, join(sub, 'site/scripts/serve.ts')], { env: { ...process.env, OUT_DIR: dist, PORT: String(port) }, stdout: 'pipe', stderr: 'pipe', cwd: sub })
const base = `http://127.0.0.1:${port}`
for (let i = 0; i < 100; i++) { try { await fetch(`${base}/index.html`); break } catch { await Bun.sleep(100) } }
type Case = { group: string; name: string; range?: string; path?: string; status: number; from?: number; to?: number; full?: boolean; empty?: boolean; contentRange?: string }
const cases: Case[] = [
  { group: 'regression', name: 'no range', status: 200, full: true },
  { group: 'regression', name: '0-9', range: 'bytes=0-9', status: 206, from: 0, to: 9, contentRange: `bytes 0-9/${size}` },
  { group: 'regression', name: '10-', range: 'bytes=10-', status: 206, from: 10, to: size - 1, contentRange: `bytes 10-${size - 1}/${size}` },
  { group: 'regression', name: 'clamp', range: 'bytes=990-5000', status: 206, from: 990, to: size - 1, contentRange: `bytes 990-${size - 1}/${size}` },
  { group: 'regression', name: 'last byte', range: `bytes=${size - 1}-${size - 1}`, status: 206, from: size - 1, to: size - 1 },
  { group: 'regression', name: '404', path: '/missing.bin', status: 404 },
  { group: 'regression', name: 'traversal', path: '/../package.json', status: 404 },
  { group: 'suffix', name: '-10', range: 'bytes=-10', status: 206, from: size - 10, to: size - 1, contentRange: `bytes ${size - 10}-${size - 1}/${size}` },
  { group: 'suffix', name: '-1', range: 'bytes=-1', status: 206, from: size - 1, to: size - 1, contentRange: `bytes ${size - 1}-${size - 1}/${size}` },
  { group: 'suffix', name: '-500', range: 'bytes=-500', status: 206, from: 500, to: size - 1 },
  { group: 'suffix', name: 'over', range: `bytes=-${size + 50}`, status: 206, from: 0, to: size - 1, contentRange: `bytes 0-${size - 1}/${size}` },
  { group: 'unsatisfiable', name: 'size-', range: `bytes=${size}-`, status: 416, empty: true, contentRange: `bytes */${size}` },
  { group: 'unsatisfiable', name: 'beyond', range: `bytes=${size + 10}-${size + 20}`, status: 416, empty: true, contentRange: `bytes */${size}` },
  { group: 'unsatisfiable', name: '-0', range: 'bytes=-0', status: 416, empty: true, contentRange: `bytes */${size}` },
  { group: 'malformed', name: 'a>b', range: 'bytes=5-2', status: 200, full: true },
  { group: 'malformed', name: 'unit', range: 'items=0-1', status: 200, full: true },
  { group: 'malformed', name: 'multi', range: 'bytes=0-1,4-5', status: 200, full: true },
  { group: 'malformed', name: 'garbage', range: 'bytes=abc', status: 200, full: true },
]
const groups: Record<string, { passed: number; total: number }> = {}
const failures: string[] = []
for (const c of cases) {
  groups[c.group] ??= { passed: 0, total: 0 }
  groups[c.group]!.total++
  let ok = false, why = ''
  try {
    const res = await fetch(`${base}${c.path ?? '/data.bin'}`, { headers: c.range ? { Range: c.range } : {} })
    const buf = Buffer.from(await res.arrayBuffer())
    ok = res.status === c.status
    if (!ok) why = `status ${res.status}`
    if (ok && c.full) { ok = buf.equals(body); if (!ok) why = `len ${buf.length}` }
    if (ok && c.from !== undefined) {
      const want = body.subarray(c.from, c.to! + 1)
      ok = buf.equals(want) && res.headers.get('content-length') === String(want.length) && res.headers.get('content-range') === `bytes ${c.from}-${c.to}/${size}`
      if (!ok) why = `len ${buf.length} cl ${res.headers.get('content-length')} cr ${res.headers.get('content-range')}`
    }
    if (ok && c.empty) { ok = buf.length === 0; if (!ok) why = `body ${buf.length}` }
    if (ok && c.contentRange) { ok = res.headers.get('content-range') === c.contentRange; if (!ok) why = `cr ${res.headers.get('content-range')}` }
    if (ok && c.status !== 404) {
      ok = (res.headers.get('accept-ranges') ?? '').split(',').every(t => t.trim() === 'bytes') && res.headers.get('cache-control') === 'no-cache' && (res.headers.get('content-type') ?? '') === 'application/octet-stream'
      if (!ok) why = `headers ${res.headers.get('accept-ranges')} ${res.headers.get('cache-control')} ${res.headers.get('content-type')}`
    }
  } catch (e) { why = String(e) }
  if (ok) groups[c.group]!.passed++; else failures.push(`${c.group}/${c.name}: ${why}`)
}
proc.kill()
console.log(JSON.stringify({ groups, failures }))
