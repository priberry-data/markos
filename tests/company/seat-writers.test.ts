import { describe, expect, it } from 'vitest'
import { read, rel, sourceFiles } from '../ui/source'

// Gap E's guard (Slice 3a-1): no code path adds a seat, and the setters that change one sit
// behind a founder click (the settings routes, which the local guard's nonce covers).

const files = sourceFiles('lib', 'app', 'components').map(f => ({ path: rel(f), src: read(f).replace(/\r\n/g, '\n') }))

/** Each `from('seats')` chain: from the call to the end of its statement. */
function chains(src: string): string[] {
  const out: string[] = []
  let i = src.indexOf("from('seats')")
  while (i >= 0) {
    out.push(src.slice(i, i + 400).split(/\n\s*\n|;\n|\)\n\s*(?:const|let|if|for|return|await)\b/)[0])
    i = src.indexOf("from('seats')", i + 1)
  }
  return out
}

describe('who writes the seats table', () => {
  it('only lib/company/seats.ts changes seats rows, and nothing inserts one', () => {
    const writers = files.filter(f => chains(f.src).some(c => /\.(insert|update|upsert|delete)\(/.test(c))).map(f => f.path)
    expect(writers).toEqual(['lib/company/seats.ts'])
    const inserts = files.filter(f => chains(f.src).some(c => /\.(insert|upsert)\(/.test(c))).map(f => f.path)
    expect(inserts).toEqual([])
  })

  it('setSeatModel and setSeatStatus are called only from the founder\'s settings route', () => {
    for (const fn of ['setSeatModel(', 'setSeatStatus(']) {
      const callers = files.filter(f => f.path !== 'lib/company/seats.ts' && f.src.includes(fn)).map(f => f.path)
      expect(callers.every(p => p === 'app/api/settings/models/route.ts'), `${fn} ${callers.join(', ')}`).toBe(true)
    }
    // Slice 5a-5: inside seats.ts, setSeatStatus is called only by the two founder-click handlers.
    const seatsSrc = files.find(f => f.path === 'lib/company/seats.ts')!.src
    const callsIn = (name: string) => { const i = seatsSrc.indexOf(`export async function ${name}(`); return seatsSrc.slice(i, seatsSrc.indexOf('\n}\n', i)).split('setSeatStatus(').length - 1 }
    expect(seatsSrc.split('setSeatStatus(').length - 1).toBe(1 + callsIn('turnSeatOff') + callsIn('turnSeatOn'))
    expect([callsIn('turnSeatOff'), callsIn('turnSeatOn')]).toEqual([1, 1])
    const clear = files.filter(f => f.path !== 'lib/company/seats.ts' && f.src.includes('clearSeatModels(')).map(f => f.path)
    expect(clear).toEqual(['app/api/settings/ai/route.ts'])
  })

  it('the night limit (5b-4): setSeatLimit is called only from the seat room\'s route, and writes night_calls only', () => {
    const callers = files.filter(f => f.path !== 'lib/company/seats.ts' && f.src.includes('setSeatLimit(')).map(f => f.path)
    expect(callers).toEqual(['app/api/team/[seat]/route.ts'])
    const seats = files.find(f => f.path === 'lib/company/seats.ts')!.src
    const i = seats.indexOf('export async function setSeatLimit(')
    const body = seats.slice(i, seats.indexOf('\n}\n', i))
    expect(body).toMatch(/from\('seats'\)\.update\(\{ night_calls: calls \}\)/)
    expect(body).not.toMatch(/\bstatus\b\s*:/)
    // No other app code writes night_calls.
    expect(files.filter(f => /\.(update|upsert|insert)\(\{[^}]*night_calls/.test(f.src) && f.path !== 'lib/company/seats.ts').map(f => f.path)).toEqual([])
  })

  it('the seat breaker (4b-4): tripSeat only from lib/company/breaker.ts, clearTrip only from the settings route, and tripSeat never writes status', () => {
    const callers = (fn: string) => files.filter(f => f.path !== 'lib/company/seats.ts' && f.src.includes(fn)).map(f => f.path)
    expect(callers('tripSeat(')).toEqual(['lib/company/breaker.ts'])
    expect(callers('clearTrip(')).toEqual(['app/api/settings/models/route.ts'])
    const seats = files.find(f => f.path === 'lib/company/seats.ts')!.src
    const body = (name: string) => { const i = seats.indexOf(`export async function ${name}(`); return seats.slice(i, seats.indexOf('\n}\n', i)) }
    for (const fn of ['tripSeat', 'clearTrip']) {
      expect(body(fn), fn).toMatch(/from\('seats'\)\.update\(/)
      expect(body(fn), fn).not.toMatch(/\bstatus\b\s*:/)
    }
    // One-way: only from null.
    expect(body('tripSeat')).toMatch(/\.is\('tripped_at', null\)/)
    // Turn it back on runs the full-size Test first.
    expect(body('clearTrip').indexOf('fullSizeTest(')).toBeLessThan(body('clearTrip').indexOf("from('seats').update("))
  })
})
