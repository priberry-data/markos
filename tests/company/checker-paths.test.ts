import { describe, expect, it } from 'vitest'
import { read, rel, sourceFiles } from '../ui/source'

// Slice 5a-2 (D39-D40): every path that writes a draft's words also calls into the Checker, or is
// listed here with why. A new writer that does neither fails this test.

const WRITES_DRAFT = [
  /\.from\(\s*['"](content_items|outreach_targets|pipeline)['"]\s*\)\s*\.(insert|upsert)\(/,
  /insertRows\(\s*['"](content_items|outreach_targets)['"]/,
  /\.from\(\s*['"]customers['"]\s*\)\s*\.update\(\s*\{[^}]*\bdraft_body\s*:/,
  /\.from\(\s*['"]pipeline['"]\s*\)\s*\.update\(\s*patch\b/,
  /\.from\(\s*['"]customers['"]\s*\)\s*\.update\(\s*patch\b/,
]
const CALLS_CHECKER = /@\/lib\/company\/checker['"]/

/** Writers that don't call the Checker themselves, each with why. */
const LISTED: Record<string, string> = {
  'lib/engine/agents/content.ts': 'a marketing run: the director\'s review of its output is the check (lib/engine/review.ts checkRunDrafts)',
  'lib/engine/agents/distribution.ts': 'a marketing run: the director\'s review of its output is the check (lib/engine/review.ts checkRunDrafts)',
}

describe('every draft writer reaches the Checker (source)', () => {
  const files = sourceFiles('lib', 'app')
  const writers = files.filter(f => WRITES_DRAFT.some(re => re.test(read(f)))).map(rel).sort()

  it('finds the writers it knows', () => {
    for (const f of ['lib/engine/execs/tasks.ts', 'lib/engine/execs/customers.ts', 'lib/engine/agents/content.ts', 'lib/engine/agents/distribution.ts']) expect(writers, f).toContain(f)
  })

  it('each writer calls into checker.ts, or is listed with its reason', () => {
    for (const f of writers) {
      if (LISTED[f]) continue
      expect(read(files.find(x => rel(x) === f)!), `${f} writes a draft but never calls the Checker`).toMatch(CALLS_CHECKER)
    }
  })

  it('every listed file still writes a draft (no stale entries)', () => {
    for (const f of Object.keys(LISTED)) expect(writers, f).toContain(f)
  })

  it('the founder\'s own edits re-run code checks, and the marketing review writes each draft\'s check', () => {
    expect(read(files.find(f => rel(f) === 'lib/engine/items.ts')!)).toMatch(/afterFounderEdit\('post'/)
    expect(read(files.find(f => rel(f) === 'lib/engine/items.ts')!)).toMatch(/afterFounderEdit\('outreach'/)
    expect(read(files.find(f => rel(f) === 'app/api/pipeline/[id]/route.ts')!)).toMatch(/afterFounderEdit\('pitch'/)
    expect(read(files.find(f => rel(f) === 'app/api/customers/[id]/route.ts')!)).toMatch(/afterFounderEdit\('customer'/)
    expect(read(files.find(f => rel(f) === 'lib/engine/review.ts')!)).toMatch(/checkRunDrafts\(/)
  })

  it('every send route and Approve refuse what code\'s blocking checks find', () => {
    for (const f of ['app/api/outreach/[id]/send/route.ts', 'app/api/customers/[id]/send/route.ts', 'app/api/pipeline/[id]/send/route.ts']) {
      expect(read(files.find(x => rel(x) === f)!), f).toMatch(/firstBlock\(/)
    }
    expect(read(files.find(f => rel(f) === 'lib/engine/items.ts')!)).toMatch(/firstBlock\('post'/)
  })
})
