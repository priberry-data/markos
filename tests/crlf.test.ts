import { readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readSource } from './source'

// Windows CI checks out with \r\n, so a test that reads a file as text and matches it against a
// pattern must read it through readSource(), which gives back \n. This scan fails on any text
// read in tests/ that doesn't, except the helper itself and a read passed straight to JSON.parse.

const root = __dirname
const repo = join(root, '..')

/** The index of the ')' that closes the '(' at `open`, skipping strings. */
function closeOf(s: string, open: number): number {
  let depth = 0
  let quote: string | null = null
  for (let j = open; j < s.length; j++) {
    const c = s[j]
    if (quote) { if (c === '\\') j++; else if (c === quote) quote = null; continue }
    if (c === "'" || c === '"' || c === '`') { quote = c; continue }
    if (c === '(') depth++
    else if (c === ')' && --depth === 0) return j
  }
  return -1
}

/** Every text read in `src` that isn't normalised: `readFileSync(…, 'utf8')` not inside JSON.parse(. */
export function rawReads(src: string): string[] {
  const out: string[] = []
  const re = /\breadFileSync\(/g
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) {
    const open = m.index + m[0].length - 1
    const end = closeOf(src, open)
    if (end < 0) continue
    const args = src.slice(open + 1, end)
    if (!/,\s*(\{[^}]*encoding:\s*)?['"]utf-?8['"]/i.test(args)) continue
    const before = src.slice(0, m.index).replace(/(\bfs\.)$/, '')
    if (/JSON\.parse\(\s*$/.test(before)) continue
    out.push(src.slice(m.index, end + 1))
  }
  return out
}

function testFiles(d: string, out: string[] = []): string[] {
  for (const f of readdirSync(d)) {
    const p = join(d, f)
    if (statSync(p).isDirectory()) testFiles(p, out)
    else if (/\.ts$/.test(f)) out.push(p)
  }
  return out
}

describe('line endings in tests', () => {
  it('readSource gives back \\n for \\r\\n', () => {
    expect(rawReads("const a = readFileSync('x', 'utf8')")).toHaveLength(1)
    expect(rawReads("const a = fs.readFileSync(join(a, 'b'), 'utf8').split('\\n')")).toHaveLength(1)
    expect(rawReads("const a = readFileSync('x', { encoding: 'utf8' })")).toHaveLength(1)
    expect(rawReads("const a = JSON.parse(readFileSync('x', 'utf8'))")).toHaveLength(0)
    expect(rawReads("const a = JSON.parse(fs.readFileSync(join(d, 'x.json'), 'utf8'))")).toHaveLength(0)
    expect(rawReads("const a = gunzipSync(readFileSync(full)).toString('utf8')")).toHaveLength(0)
    expect(rawReads("const a = readSource('x')")).toHaveLength(0)
  })

  it('no test reads a text file without readSource (tests/source.ts is the one place)', () => {
    const hits: string[] = []
    for (const f of testFiles(root)) {
      const r = relative(repo, f).split('\\').join('/')
      if (r === 'tests/source.ts' || r === 'tests/crlf.test.ts') continue
      for (const read of rawReads(readSource(f))) hits.push(`${r}: ${read}`)
    }
    expect(hits).toEqual([])
  })
})
