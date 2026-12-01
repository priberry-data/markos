import { readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { repoRel, toPosix } from '../repo-rel'
import { readSource } from '../source'

// Source-scanning tests compare paths with 'lib/llm/' and the like. On Windows (the CI matrix
// runs windows-latest) node:path gives back slashes, so every such path goes through repoRel.
describe('repo-relative paths in tests', () => {
  it('always use forward slashes', () => {
    expect(toPosix('lib\\llm\\index.ts', '\\')).toBe('lib/llm/index.ts')
    expect(toPosix('lib/utils/clock.ts', '/')).toBe('lib/utils/clock.ts')
    expect(repoRel('/r', '/r/lib/llm/index.ts')).toBe('lib/llm/index.ts')
  })

  it('no test compares a raw node:path relative() result with a slash path', () => {
    const dir = path.resolve(__dirname, '..')
    const hits: string[] = []
    const walk = (d: string) => readdirSync(d, { withFileTypes: true }).forEach(e => {
      const p = path.join(d, e.name)
      if (e.isDirectory()) return walk(p)
      if (!e.name.endsWith('.ts')) return
      const src = readSource(p)
      if (/\brelative\(repo,/.test(src) && /startsWith\('(lib|app|components)\/|=== '(lib|app|components)\/|\.has\(r\)/.test(src)) hits.push(path.relative(dir, p))
    })
    walk(dir)
    expect(hits).toEqual([])
  })
})
