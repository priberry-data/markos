// lib/company/work.ts is the only writer of tasks.status (Slice 3a-2). This reads the source: any
// other tasks update, upsert or insert that names a status, or a dynamic table that could be
// tasks, fails here.
import { readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { repoRel } from '../repo-rel'
import { readSource } from '../source'

const repo = resolve(__dirname, '../..')
function sourceFiles(...dirs: string[]): string[] {
  const out: string[] = []
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f)
      if (statSync(p).isDirectory()) { if (f !== 'node_modules') walk(p) }
      else if (/\.(ts|tsx|mjs)$/.test(f)) out.push(p)
    }
  }
  for (const d of dirs) walk(join(repo, d))
  return out
}

/** Each from('tasks') chain that writes, cut at the next statement-ish boundary. */
function taskWrites(src: string): string[] {
  const out: string[] = []
  const re = /from\('tasks'\)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) {
    const rest = src.slice(m.index, m.index + 600)
    const end = rest.search(/\n\s*\n|\n\s*(?:const|let|await|return|if|for)\b/)
    const chain = end > 0 ? rest.slice(0, end) : rest
    if (/\.(update|insert|upsert)\(/.test(chain)) out.push(chain)
  }
  return out
}

describe('the one writer of a task\'s status', () => {
  const files = sourceFiles('lib', 'app', 'components', 'scripts')

  it('only lib/company/work.ts writes tasks.status', () => {
    const bad: string[] = []
    for (const f of files) {
      const where = repoRel(repo, f)
      if (where === 'lib/company/work.ts') continue
      for (const chain of taskWrites(readSource(f))) {
        if (/\bstatus\s*:/.test(chain)) bad.push(`${where}: ${chain.split('\n')[0]}`)
      }
    }
    expect(bad).toEqual([])
  })

  it('the writers that remain are the known ones (a new one is looked at here)', () => {
    const writers = files.flatMap(f => taskWrites(readSource(f)).map(() => repoRel(repo, f))).sort()
    expect([...new Set(writers)]).toEqual([
      'lib/company/work.ts', 'lib/engine/execs/night.ts', 'lib/engine/execs/tasks.ts',
    ])
  })

  it('no generic table writer can be pointed at tasks', () => {
    for (const f of files) {
      const src = readSource(f)
      expect(src, repoRel(repo, f)).not.toMatch(/insertRows\(\s*['"]tasks['"]/)
      if (!/from\((?:table|t)\)[\s\S]{0,80}\.(?:update|insert|upsert)\(/.test(src)) continue
      expect(src, repoRel(repo, f)).not.toMatch(/['"]tasks['"]\s*(?:as|:|\||,|\])/)
    }
  })
})

describe('the one applier (Slice 5a-1)', () => {
  const src = readSource(join(repo, 'lib/engine/execs/tasks.ts'))
  const fn = (name: string) => {
    const i = src.search(new RegExp(`\\n(export )?async function ${name}\\(`))
    expect(i, name).toBeGreaterThan(-1)
    return { start: i, end: src.indexOf('\n}\n', i) }
  }

  it('a task\'s drafts and pipeline rows are written only inside applyActions', () => {
    const apply = fn('applyActions')
    for (const table of ['content_items', 'pipeline']) {
      const at = [...src.matchAll(new RegExp(`from\\('${table}'\\)\\.(upsert|insert)\\(`, 'g'))].map(m => m.index!)
      expect(at.length, table).toBeGreaterThan(0)
      expect(at.every(i => i > apply.start && i < apply.end), table).toBe(true)
    }
  })

  it('a task\'s hand-offs are made only by applyActions (through queueHandoffs); doTask calls the applier, never a writer', () => {
    const apply = fn('applyActions')
    const calls = [...src.matchAll(/await queueHandoffs\(/g)].map(m => m.index!)
    expect(calls.length).toBe(1)
    expect(calls[0] > apply.start && calls[0] < apply.end).toBe(true)
    const doTask = src.slice(fn('doTask').start, fn('doTask').end)
    // outTask is the task itself, flagged in memory when it read your notes, never marked: the
    // children it makes are marked 'notes' (review 6b round 2).
    expect(doTask).toMatch(/const outTask: TaskRow = notesUsed && !tainted \? \{ \.\.\.task, notes_used: true \} : task/)
    expect(doTask).toMatch(/applyActions\(outTask, toActions\(result\)/)
    expect(doTask).not.toMatch(/from\('(content_items|pipeline)'\)|createTasks/)
    expect(src).not.toMatch(/async function persist\(/)
  })
})
