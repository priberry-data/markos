import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { readSource } from '../source'
import { offReason } from '@/lib/engine/execs/night'
import { retiredText, turnedOffText, TRIPPED_TEXT } from '@/lib/company/seats'

// Items the 6a verifier carried to 6b (departures-6a, W1–W4). W1 lives in review-guard.test.ts,
// W2 in scorecard.test.ts; W3 needed no code (an unreleased migration edited in place).

describe('W4: a retired role’s steps read as retired, not turned off', () => {
  it('offReason: retired, tripped and off each say what happened', () => {
    expect(offReason({ key: 'designer', status: 'retired', tripped_at: null })).toBe(retiredText('Designer'))
    expect(offReason({ key: 'designer', status: 'retired', tripped_at: null })).not.toBe(turnedOffText('Designer'))
    expect(offReason({ key: 'cmo', status: 'off', tripped_at: null })).toBe(turnedOffText('Marketing'))
    expect(offReason({ key: 'cmo', status: 'active', tripped_at: new Date().toISOString() })).toBe(TRIPPED_TEXT)
  })

  it('the night’s off-seat list (which every step and repeat skips with) is built by offReason', () => {
    const night = readSource(path.join(__dirname, '../../lib/engine/execs/night.ts'))
    expect(night).toMatch(/rows\.filter\(s => !isWorking\(s\)\)\s*\.map\(s => \[s\.key, offReason\(s\)\]\)/)
  })
})
