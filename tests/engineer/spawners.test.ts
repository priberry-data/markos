import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { readSource } from '../source'

// Slice 7a-3 (D92, D101): the runner is the one exception to "all AI calls go through lib/llm".
// These pins keep it the only one: nothing else starts `claude`, nothing else outside lib/llm reads
// where it lives, and lib/llm itself is unchanged from the released open edition.

const repo = path.resolve(__dirname, '../..')
function files(dir: string): string[] {
  const abs = path.join(repo, dir)
  if (!fs.existsSync(abs)) return []
  const out: string[] = []
  for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
    const rel = path.posix.join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'node_modules') out.push(...files(rel)) }
    else if (/\.(ts|tsx|mjs|js|cjs)$/.test(e.name)) out.push(rel)
  }
  return out
}
const sources = ['app', 'lib', 'components', 'scripts', 'bin', 'packages'].flatMap(files)

describe('only the runner and lib/llm’s provider start Claude Code', () => {
  it('only lib/llm/providers/claude-code.ts and lib/engineer/runner.ts spawn claude', () => {
    const spawners = sources.filter(f => {
      const s = readSource(path.join(repo, f))
      if (!/child_process/.test(s)) return false
      return /claudeBinary\(|\b(spawn|spawnSync|execFile|execFileSync|exec|execSync|fork)\(\s*['"`]claude(\.exe)?['"`]/.test(s)
    })
    expect(spawners.sort()).toEqual(['lib/engineer/runner.ts', 'lib/llm/providers/claude-code.ts'])
  })

  it('only lib/llm and lib/engineer import claudeBinary', () => {
    const importers = sources.filter(f => /import\s*\{[^}]*\bclaudeBinary\b[^}]*\}\s*from/.test(readSource(path.join(repo, f))))
    expect(importers.filter(f => !f.startsWith('lib/llm/') && !f.startsWith('lib/engineer/'))).toEqual([])
    expect(importers.filter(f => f.startsWith('lib/engineer/'))).toEqual(['lib/engineer/runner.ts'])
  })
})

// The released open edition is the `open-edition` branch here. A CI checkout doesn't have it, so
// there the check is skipped with the reason; the reviews run it on the build Mac.
const hasRef = spawnSync('git', ['rev-parse', '--verify', '--quiet', 'open-edition'], { cwd: repo, encoding: 'utf8' }).status === 0
describe.skipIf(!hasRef)(`lib/llm is unchanged${hasRef ? '' : ' (skipped: no open-edition branch in this checkout)'}`, () => {
  it('git diff open-edition -- lib/llm is empty', () => {
    const r = spawnSync('git', ['diff', '--stat', 'open-edition', '--', 'lib/llm'], { cwd: repo, encoding: 'utf8' })
    expect(r.status).toBe(0)
    expect(r.stdout.trim()).toBe('')
  })
})
