import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { readSource } from '../source'

// Slice 7b-2 (D102, D113): code_changes text reaches no context assembler. Only lib/engineer reads
// or writes the table; outside it, only the named files import its readers (lib/engineer/changes,
// or actions' "See the change"), and none of them builds an AI's context. Engineering's review is
// the one AI call that sees a change, as a marked block (lib/engineer/review.ts). Paths use '/' on
// every OS, and readSource turns CRLF into LF, so Windows checks the same text.

const repo = path.resolve(__dirname, '../..')
function files(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(repo, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, e.name)
    if (e.isDirectory()) out.push(...files(rel))
    else if (/\.(ts|tsx|mjs|js)$/.test(e.name)) out.push(rel)
  }
  return out
}
const all = ['lib', 'app', 'components', 'scripts'].filter(d => fs.existsSync(path.join(repo, d))).flatMap(files)

/** Outside lib/engineer: who may import code_changes' readers. */
const READERS: Record<string, string[]> = {
  'lib/engine/execs/inbox.ts': ['@/lib/engineer/changes'],
  'lib/engine/execs/night.ts': ['@/lib/engineer/changes'],
  'lib/company/leases.ts': ['@/lib/engineer/changes'],
  'app/(dashboard)/team/[seat]/page.tsx': ['@/lib/engineer/changes'],
  'app/(dashboard)/team/ai_engineer/change/[id]/page.tsx': ['@/lib/engineer/actions'],
  'app/api/engineer/[id]/route.ts': ['@/lib/engineer/actions'],
}

describe('code_changes is read and written only where it should be (D102, D113)', () => {
  it('only lib/engineer names the table in code; elsewhere it appears in comments at most', () => {
    const named = all.filter(f => !f.startsWith('lib/engineer/'))
      .filter(f => /from\(\s*['"]code_changes['"]\s*\)/.test(readSource(path.join(repo, f))))
    expect(named).toEqual([])
  })

  it('only lib/engineer/changes.ts writes it (insert, update, delete or upsert)', () => {
    const writers = all.filter(f => /from\(\s*['"]code_changes['"]\s*\)\s*\.(insert|update|delete|upsert)\(/.test(readSource(path.join(repo, f))))
    expect(writers).toEqual(['lib/engineer/changes.ts'])
  })

  it('outside lib/engineer, only the named files import its readers', () => {
    const re = /(?:from\s+|import\(\s*)['"](@\/lib\/engineer\/(?:changes|actions))['"]/g
    const seen: Record<string, string[]> = {}
    for (const f of all.filter(f => !f.startsWith('lib/engineer/'))) {
      const specs = [...readSource(path.join(repo, f)).matchAll(re)].map(m => m[1])
      if (specs.length) seen[f] = [...new Set(specs)].sort()
    }
    expect(seen).toEqual(READERS)
  })

  it('no context assembler reads it: context.ts, exec-facts.ts and brief-sources.ts import nothing of lib/engineer', () => {
    for (const f of ['lib/engine/execs/context.ts', 'lib/engine/execs/exec-facts.ts', 'lib/company/brief-sources.ts']) {
      const p = path.join(repo, f)
      if (!fs.existsSync(p)) continue
      const src = readSource(p)
      expect(src, f).not.toMatch(/lib\/engineer|code_changes/)
    }
    // Each one exists, so the check above checks something.
    expect(['lib/engine/execs/context.ts', 'lib/company/brief-sources.ts'].filter(f => fs.existsSync(path.join(repo, f)))).not.toHaveLength(0)
  })

  it('the night’s Engineer step logs code’s own line from the outcome, never a run’s reason (review 7b-2, B3)', () => {
    const night = readSource(path.join(repo, 'lib/engine/execs/night.ts'))
    expect(night).toMatch(/\.runNextForNight\(/)
    expect(night).not.toMatch(/\.runNext\(/)
  })

  it('the issue form notes a paste or drop and the route hands it to fromIssue (review 7b-2, S7)', () => {
    const form = readSource(path.join(repo, 'components/engineer/change-card.tsx'))
    expect(form).toMatch(/onPaste: \(\) => setPasted\(true\)/)
    expect(form).toMatch(/onDrop: \(\) => setPasted\(true\)/)
    expect(form).toMatch(/PASTED_INPUTS\.has\(t\)/)
    expect(form).toMatch(/expected: form\.get\('expected'\), pasted \}/)
    expect(readSource(path.join(repo, 'app/api/engineer/start/route.ts'))).toMatch(/fromIssue\(str\('issueId'\), \{[^}]*pasted: body\.pasted \}\)/)
  })

  it('Stop on the card says so when there was no run left to stop (review 7b-2 nit)', () => {
    const card = readSource(path.join(repo, 'components/engineer/change-card.tsx'))
    expect(card).toMatch(/b === 'stop' && r\.stopped === false/)
    expect(card).toMatch(/ok: true, stopped: json\.stopped/)
  })

  it('the one AI call that sees a change is Engineering’s review, with the change as a marked block', () => {
    const callers = all.filter(f => f.startsWith('lib/engineer/') && /generate(Object|Text)\(/.test(readSource(path.join(repo, f))))
    expect(callers).toEqual(['lib/engineer/review.ts'])
    expect(readSource(path.join(repo, 'lib/engineer/review.ts'))).toMatch(/OUTSIDE_HEADING\}:\\n\$\{quoted\(/)
  })
})
