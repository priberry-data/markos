import { describe, expect, it } from 'vitest'
import { ITEM_STATUSES, OPEN_STATUSES, SEAT_STATES, isOpen, statusWord } from '@/lib/company/words'
import { askState } from '@/lib/ui/asks'
import { seatWord } from '@/lib/ui/team'

// The five words (Slice 3a-1): every status maps to exactly one word, and Asks and Team agree.

const TABLE: Record<string, string> = {
  queued: 'Working', running: 'Working', in_review: 'Working', waiting: 'Needs you',
  done: 'Done', cancelled: 'Done',
  cannot_do: "Couldn't do it", rejected: "Couldn't do it", failed: "Couldn't do it",
  off: 'Off', retired: 'Off', paused: 'Off',
}

describe('statusWord', () => {
  it('maps all nine item statuses and the three seat states to one word each', () => {
    const all = [...ITEM_STATUSES, ...SEAT_STATES]
    expect(all).toHaveLength(12)
    for (const s of all) expect(statusWord({ status: s }).word, s).toBe(TABLE[s])
  })

  it('keeps the reason as subtext, with a plain default where there is one', () => {
    expect(statusWord({ status: 'failed', reason: 'The AI was signed out' })).toEqual({ word: "Couldn't do it", reason: 'The AI was signed out' })
    expect(statusWord({ status: 'paused' }).reason).toBe('everything is paused')
    expect(statusWord({ status: 'done' }).reason).toBeNull()
  })

  it('refuses a status it doesn\'t know', () => {
    expect(() => statusWord({ status: 'working' as never })).toThrow()
  })

  it('the open statuses are exactly the Working and Needs you ones', () => {
    for (const s of ITEM_STATUSES) expect(isOpen(s), s).toBe(['Working', 'Needs you'].includes(TABLE[s]))
    expect([...OPEN_STATUSES].sort()).toEqual(['in_review', 'queued', 'running', 'waiting'])
  })
})

describe('Asks and Team agree with it', () => {
  const routed = { status: 'routed', clarify: null, error_message: null }
  it('one task in each status gives the ask that word', () => {
    for (const s of ITEM_STATUSES) {
      const ask = askState(routed, [{ status: s, error_message: null }])
      expect(ask.word, s).toBe(TABLE[s])
    }
  })

  const seat = { paused: false, needs: 0, running: false, queued: 0, failed: 0, doneToday: 0 }
  it('a paused company, an off seat and a retired seat read Off on Team', () => {
    expect(seatWord({ ...seat, paused: true })).toEqual({ word: 'Off', detail: statusWord({ status: 'paused' }).reason })
    expect(seatWord({ ...seat, seatState: 'off' }).word).toBe(statusWord({ status: 'off' }).word)
    expect(seatWord({ ...seat, seatState: 'retired' }).word).toBe(statusWord({ status: 'retired' }).word)
  })

  it('running, failed and done seats use the same words as their tasks', () => {
    expect(seatWord({ ...seat, running: true }).word).toBe(statusWord({ status: 'running' }).word)
    expect(seatWord({ ...seat, failed: 1 }).word).toBe(statusWord({ status: 'failed' }).word)
    expect(seatWord({ ...seat, doneToday: 2 }).word).toBe(statusWord({ status: 'done' }).word)
  })
})
