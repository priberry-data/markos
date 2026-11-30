// Phase 0 safety checks that need no database: they read the source.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { repoRel } from '../repo-rel'
import { afterEach, describe, expect, it } from 'vitest'
import { CHARTER, PRIORITIES } from '@/lib/engine/charter'
import { systemFor } from '@/lib/engine/execs/roster'
import { EXEC_KEYS } from '@/lib/engine/schemas'
import { now, nowMs, setClockForTests } from '@/lib/utils/clock'

const repo = resolve(__dirname, '../..')
function sourceFiles(...dirs: string[]): string[] {
  const out: string[] = []
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f)
      if (statSync(p).isDirectory()) { if (f !== 'node_modules') walk(p) }
      else if (/\.(ts|tsx)$/.test(f)) out.push(p)
    }
  }
  for (const d of dirs) walk(join(repo, d))
  return out
}
const rel = (p: string) => repoRel(repo, p)

describe('one priority block', () => {
  it('every exec prompt carries it exactly once', () => {
    for (const e of EXEC_KEYS) {
      const s = systemFor(e)
      expect(s.split('PRIORITIES —').length - 1, e).toBe(1)
    }
  })

  it('lists the six priorities in order, safety and truth above the founder', () => {
    const order = ['1. Safety and law', '2. Truth', "3. The founder's typed instructions", '4. The top goal', "5. Your seat's playbook", '6. Brevity']
    const at = order.map(h => PRIORITIES.indexOf(h))
    expect(at.every(i => i >= 0)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
    expect(CHARTER).toContain(PRIORITIES)
  })

  it('stays short enough for a Windows command line', () => {
    expect(PRIORITIES.length).toBeLessThan(1200)
  })

  it('no prompt claims to override everything', () => {
    const hits = sourceFiles('lib').filter(f => !rel(f).startsWith('lib/llm/'))
      .filter(f => /overrides? everything/i.test(readFileSync(f, 'utf8')))
    expect(hits.map(rel)).toEqual([])
  })
})

describe('the clock', () => {
  afterEach(() => setClockForTests(null))

  it('can be pinned in tests and released', () => {
    setClockForTests(new Date('2030-01-01T00:00:00Z'))
    expect(now().toISOString()).toBe('2030-01-01T00:00:00.000Z')
    setClockForTests(null)
    expect(Math.abs(nowMs() - Date.now())).toBeLessThan(1000)
  })

  // A ratchet: direct clock reads outside the clock module may only go down.
  // Every file in lib, app and components now reads lib/utils/clock (lib/llm is frozen), so 0.
  const BASELINE = 0
  it(`direct clock reads stay at or below ${BASELINE}`, () => {
    let n = 0
    for (const f of sourceFiles('lib', 'app', 'components')) {
      const r = rel(f)
      if (r.startsWith('lib/llm/') || r === 'lib/utils/clock.ts') continue
      n += (readFileSync(f, 'utf8').match(/new Date\(\)|Date\.now\(\)/g) || []).length
    }
    expect(n).toBeLessThanOrEqual(BASELINE)
  })
})

describe('agent_runs queries say which runs they mean', () => {
  // A query that reads runs by product or status must filter out seat runs
  // (marketingRuns(), seatRuns() or a run_type condition). Reads by id and inserts are fine.
  it('no unmarked from(agent_runs) chain', () => {
    const offenders: string[] = []
    for (const f of sourceFiles('lib', 'app', 'components')) {
      // A Windows checkout (core.autocrlf) has CRLF: the splitter below expects LF.
      const src = readFileSync(f, 'utf8').replace(/\r\n/g, '\n')
      let i = src.indexOf("from('agent_runs')")
      while (i >= 0) {
        const chain = src.slice(Math.max(0, i - 40), i + 400).split(/\n\s*\n|;\n|\)\n\s*(?:const|let|if|for|return|await)\b/)[0]
        const ok = /(?:marketingRuns|seatRuns)\(/.test(src.slice(Math.max(0, i - 40), i)) || /\.eq\('id'|\.insert\(|\.(?:not|neq|eq|in)\('run_type'/.test(chain)
        if (!ok) offenders.push(`${rel(f)}:${src.slice(0, i).split('\n').length}`)
        i = src.indexOf("from('agent_runs')", i + 1)
      }
    }
    expect(offenders).toEqual([])
  })
})
