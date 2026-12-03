import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { readSource } from '../source'

// Slice 7a (D99): the Engineer is dark. Nothing the app runs imports lib/engineer: no page, no API
// route, nothing in lib/engine or lib/company. 7b-1 wires it in behind the seat.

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

describe('the Engineer stays dark in 7a', () => {
  it('nothing the app runs imports lib/engineer: all of lib/ (lib/ui and lib/utils included), app/, components/, scripts/, site/ and the root files', () => {
    const all = appFiles()
    // Round 1 of the 7a review: the scan once skipped lib/ui and lib/utils.
    for (const must of ['lib/ui', 'lib/utils', 'lib/llm', 'lib/engine', 'lib/company', 'app', 'proxy.ts']) expect(all.some(f => f === must || f.startsWith(`${must}/`)), must).toBe(true)
    const offenders = all.filter(f => /(from\s+|import\(\s*|require\(\s*)['"](@\/lib\/engineer|[./]+(lib\/)?engineer)(\/|['"])/.test(readSource(path.join(repo, f))))
    expect(offenders).toEqual([])
  })

  it('lib/engineer exists, so the check above has something to keep out', () => {
    expect(files('lib/engineer').length).toBeGreaterThan(0)
  })
})
