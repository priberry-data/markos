import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { readSource } from '../source'

// Slice 7a (D99): the Engineer was dark. 7b-1 wires it in behind the seat, through exactly three
// named files, each importing only the runtime check or the preflight (lazily): the hire card
// (inbox.ts), the Approve click (decisions.ts) and the room's Try again (the team route). Nothing
// else the app runs imports lib/engineer, so no other page, route, night or job can start a round.

const repo = path.resolve(__dirname, '../..')
// Relative paths always use '/', on Windows too (path.join gave 'lib\\ui\\…' there, so the
// startsWith('lib/ui/') checks below failed on Windows CI); readSource takes either.
function files(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(repo, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, e.name)
    if (e.isDirectory()) out.push(...files(rel))
    else if (/\.(ts|tsx|mjs|js)$/.test(e.name)) out.push(rel)
  }
  return out
}

/** Everything the app can run: all of lib/ but lib/engineer itself, app/, components/, scripts/, site/ and the root files. */
function appFiles(): string[] {
  const libDirs = fs.readdirSync(path.join(repo, 'lib'), { withFileTypes: true })
    .flatMap(e => (e.isDirectory() ? (e.name === 'engineer' ? [] : files(path.posix.join('lib', e.name))) : /\.(ts|tsx|mjs|js)$/.test(e.name) ? [path.posix.join('lib', e.name)] : []))
  const top = fs.readdirSync(repo, { withFileTypes: true }).filter(e => e.isFile() && /\.(ts|tsx|mjs|js)$/.test(e.name)).map(e => e.name)
  const dirs = ['app', 'components', 'scripts', 'site'].filter(d => fs.existsSync(path.join(repo, d)))
  return [...libDirs, ...dirs.flatMap(files), ...top]
}

const IMPORTERS: Record<string, string[]> = {
  'lib/engine/execs/inbox.ts': ['@/lib/engineer/runtime-check'],
  'lib/company/decisions.ts': ['@/lib/engineer/preflight', '@/lib/engineer/runtime-check'],
  'app/api/team/[seat]/route.ts': ['@/lib/engineer/preflight'],
}

describe('the Engineer is reached only through its named importers (7b-1)', () => {
  it('only the named files the app runs import lib/engineer, and only what each is allowed: all of lib/ (lib/ui and lib/utils included), app/, components/, scripts/, site/ and the root files', () => {
    const all = appFiles()
    // Round 1 of the 7a review: the scan once skipped lib/ui and lib/utils.
    for (const must of ['lib/ui', 'lib/utils', 'lib/llm', 'lib/engine', 'lib/company', 'app', 'proxy.ts']) expect(all.some(f => f === must || f.startsWith(`${must}/`)), must).toBe(true)
    const re = /(?:from\s+|import\(\s*|require\(\s*)['"]((?:@\/lib\/engineer|[./]+(?:lib\/)?engineer)(?:\/[^'"]*)?)['"]/g
    const seen: Record<string, string[]> = {}
    for (const f of all) {
      const specs = [...readSource(path.join(repo, f)).matchAll(re)].map(m => m[1])
      if (specs.length) seen[f] = [...new Set(specs)].sort()
    }
    expect(seen).toEqual(IMPORTERS)
  })

  it('each named importer loads it lazily (await import), so a page that never needs it never loads it', () => {
    for (const f of Object.keys(IMPORTERS)) {
      const src = readSource(path.join(repo, f))
      expect(src, f).not.toMatch(/from\s+['"]@\/lib\/engineer/)
    }
  })

  it('lib/engineer exists, so the check above has something to keep out', () => {
    expect(files('lib/engineer').length).toBeGreaterThan(0)
  })
})
