// "Open work" is one list (lib/company/words.ts OPEN_STATUSES: queued, running, waiting,
// in_review). Every reader that asks for a task's open statuses uses it, so a new status can't be
// left out of one count and not another (Slice 3a-2). This reads the source.
import { readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { repoRel } from '../repo-rel'
import { OPEN_STATUSES, isOpen } from '@/lib/company/words'
import { readSource } from '../source'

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

describe('one list of open statuses', () => {
  it('is queued, running, waiting and in_review', () => {
    expect([...OPEN_STATUSES]).toEqual(['queued', 'running', 'waiting', 'in_review'])
    expect(isOpen('waiting')).toBe(true)
    expect(isOpen('done')).toBe(false)
    expect(isOpen('cannot_do')).toBe(false)
  })

  it('every tasks query over a list of statuses spreads OPEN_STATUSES', () => {
    const bad: string[] = []
    for (const f of sourceFiles('lib', 'app', 'components')) {
      const where = repoRel(repo, f)
      // work.ts moves between exact statuses (setStatus's from-list, boot recovery): not a reader.
      if (where === 'lib/company/work.ts') continue
      const src = readSource(f)
      const re = /from\('tasks'\)/g
      let m: RegExpExecArray | null
      while ((m = re.exec(src))) {
        const chain = src.slice(m.index, m.index + 400)
        const end = chain.search(/\n\s*\n|\n\s*(?:const|let|await|return)\b|\),\n/)
        const c = end > 0 ? chain.slice(0, end) : chain
        for (const list of c.matchAll(/\.in\('status',\s*\[([^\]]*)\]/g)) {
          // The seat breaker (4b-4) moves exactly the queued and waiting work of a tripped seat to
          // Couldn't do it (running work finishes): a mover over exact statuses, like work.ts.
          if (where === 'lib/company/breaker.ts' && list[1] === "'queued', 'waiting'") continue
          if (!list[1].includes('...OPEN_STATUSES')) bad.push(`${where}: ${list[0]}`)
        }
      }
    }
    expect(bad).toEqual([])
  })

  it('the asks list and the team status read the same list', () => {
    for (const f of ['lib/ui/asks.ts', 'lib/engine/execs/team-status.ts']) {
      const src = readSource(join(repo, f))
      expect(src, f).toMatch(/\b(?:isOpen|OPEN_STATUSES)\b/)
      expect(src, f).not.toMatch(/\[\s*'queued',\s*'running'/)
    }
  })
})
