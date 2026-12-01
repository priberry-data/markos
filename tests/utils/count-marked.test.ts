import { describe, expect, it } from 'vitest'
import { countMarked, isTestDb } from '../../scripts/dev/count-marked-decisions.mjs'

// The A13 count (5a-0): a dev script over the test database only.
describe('count-marked-decisions', () => {
  it('counts marked nights, nights with nothing to approve in one click, and clean decisions on marked nights', () => {
    const c = countMarked([
      { night_id: 'a', tainted: true }, { night_id: 'a', tainted: true },
      { night_id: 'b', tainted: true }, { night_id: 'b', tainted: false, source: { id: 'R1' } },
      { night_id: 'c', tainted: false },
    ])
    expect(c).toEqual({ nights: 3, decisions: 5, marked: 3, unmarked: 2, withSource: 1, markedNights: 2, allMarkedNights: 1, cleanOnMarkedNights: 1 })
  })

  it('reads only the test database', () => {
    expect(isTestDb('http://127.0.0.1:56321')).toBe(true)
    expect(isTestDb('http://127.0.0.1:56331/rest')).toBe(true)
    expect(isTestDb('http://127.0.0.1:54321')).toBe(false)
    expect(isTestDb('https://x.supabase.co')).toBe(false)
    expect(isTestDb(undefined)).toBe(false)
  })
})
