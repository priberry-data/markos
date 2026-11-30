// One composer: the Ask bar is the only place that gives the team new work.
import { describe, expect, it } from 'vitest'
import { read, rel, sourceFiles } from './source'

// The two older composers stay until the team room and AI meetings go.
const KNOWN = {
  'components/execs/room-client.tsx': 'removed in Slice 3',
  'components/execs/office-client.tsx': 'removed in Slice 3',
} as const

const files = sourceFiles('app', 'components').filter(f => !rel(f).startsWith('app/api/'))

describe('one composer', () => {
  it('posts to /api/directives from exactly one file, the Ask bar', () => {
    const posting = files.filter(f => /['"`]\/api\/directives['"`]/.test(read(f))).map(rel)
    expect(posting).toEqual(['components/shell/ask-bar.tsx'])
  })

  it('allows only the known older composers, each due to go', () => {
    const composers = files
      .filter(f => /['"`]\/api\/(room|meetings)['"`$]/.test(read(f)) && /\bPOST\b/.test(read(f)))
      .map(rel)
      .sort()
    expect(composers).toEqual(Object.keys(KNOWN).sort())
    for (const why of Object.values(KNOWN)) expect(why).toBe('removed in Slice 3')
  })

  it('makes no AI call while you type', () => {
    for (const f of files) expect(read(f), rel(f)).not.toMatch(/\/api\/directives\/preview/)
    const bar = read(files.find(f => rel(f) === 'components/shell/ask-bar.tsx')!)
    // The bar makes requests only when you send: the ask itself, and then, for an edited
    // Needs-you decision, the mark that takes that decision off Today.
    const calls = [...bar.matchAll(/\bfetch\(\s*(['"`])([^'"`]+)\1/g)].map(m => m[2])
    expect(bar.match(/\bfetch\(/g)).toHaveLength(2)
    expect(calls).toEqual(['/api/directives', '/api/needs-you'])
    expect(bar.indexOf("'/api/needs-you'")).toBeGreaterThan(bar.indexOf("'/api/directives'"))
    expect(bar).not.toMatch(/setTimeout|setInterval/)
    // Both live inside send(): not in a paste handler, an effect, or while the price line shows.
    const start = bar.indexOf('async function send()')
    expect(start).toBeGreaterThan(0)
    let depth = 0, end = -1
    for (let i = bar.indexOf('{', start); i < bar.length; i++) {
      if (bar[i] === '{') depth++
      else if (bar[i] === '}' && --depth === 0) { end = i; break }
    }
    for (const m of bar.matchAll(/\bfetch\(/g)) expect(m.index! > start && m.index! < end).toBe(true)
    expect(bar).not.toMatch(/\bnew\s+(EventSource|WebSocket)\b|sendBeacon|XMLHttpRequest/)
  })
})
