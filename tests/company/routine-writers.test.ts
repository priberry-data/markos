import { describe, expect, it } from 'vitest'
import { read, rel, sourceFiles } from '../ui/source'

// Your repeats (Slice 4a-5): lib/company/routines.ts is the only code that writes the routines
// and routine_runs tables (migrations aside), so no other path can make, resume or run one.
const files = sourceFiles('lib', 'app', 'components').map(f => ({ path: rel(f), src: read(f).replace(/\r\n/g, '\n') }))

/** Each `from('<table>')` chain: from the call to the end of its statement. */
function chains(src: string, table: string): string[] {
  const out: string[] = []
  const needle = `from('${table}')`
  let i = src.indexOf(needle)
  while (i >= 0) {
    out.push(src.slice(i, i + 400).split(/\n\s*\n|;\n|\)\n\s*(?:const|let|if|for|return|await)\b/)[0])
    i = src.indexOf(needle, i + 1)
  }
  return out
}

describe('who writes the repeats', () => {
  for (const table of ['routines', 'routine_runs']) {
    it(`only lib/company/routines.ts writes ${table}`, () => {
      const writers = files.filter(f => chains(f.src, table).some(c => /\.(insert|update|upsert|delete)\(/.test(c))).map(f => f.path)
      expect(writers).toEqual(['lib/company/routines.ts'])
    })
  }

  it('makeRoutine, resumeRoutine and deleteRoutine are called only from the founder’s route', () => {
    for (const fn of ['makeRoutine(', 'resumeRoutine(', 'deleteRoutine(', 'pauseRoutine(']) {
      const callers = files.filter(f => f.path !== 'lib/company/routines.ts' && f.src.includes(fn)).map(f => f.path)
      expect(callers, fn).toEqual(['app/api/routines/route.ts'])
    }
  })

  it('runRoutine is called only by the night shift', () => {
    const callers = files.filter(f => f.path !== 'lib/company/routines.ts' && f.src.includes('runRoutine(')).map(f => f.path)
    expect(callers).toEqual(['lib/engine/execs/night.ts'])
  })
})
