import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { CUTS_MAX, cutsFor, productNightDays, seatDraftsOf, weekView, type WeekInput } from '@/lib/company/week'
import { ATTENTION_LINE } from '@/lib/company/attention'
import { Cuts } from '@/components/week/week'
import { turnOffConfirm } from '@/lib/ui/seats'
import { readSource } from '../source'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }))

// Slice 5b-5 (D52): Myra's proposal of cuts. Only above the 30-minute line, at most 3, and each
// one is an existing founder click through its existing route. Nothing applies by itself.

const busy = {
  repeats: [{ id: 'r1', name: 'Weekly numbers', items: 6 }, { id: 'r2', name: 'Quiet one', items: 0 }],
  seatDrafts: [
    { seat: 'content', made: 9, rejected: 1, working: true },
    { seat: 'sales', made: 8, rejected: 5, working: true },
    { seat: 'cto', made: 4, rejected: 3, working: false },
    { seat: 'gate', made: 9, rejected: 9, working: true },
    { seat: 'cpo', made: 3, rejected: 2, working: true },
  ],
  products: [{ id: 'p1', name: 'Side project', nightEnabled: true, nights: 7, approved: 0 }, { id: 'p2', name: 'Main', nightEnabled: true, nights: 7, approved: 4 }],
} satisfies Pick<WeekInput, 'repeats' | 'seatDrafts' | 'products'>

describe('cutsFor (pure)', () => {
  it('no cuts at or under 30 minutes a day, or with no minutes counted', () => {
    expect(cutsFor(busy, ATTENTION_LINE)).toEqual([])
    expect(cutsFor(busy, 12)).toEqual([])
    expect(cutsFor(busy, null)).toEqual([])
  })

  it('above it: at most 3, the ones that brought you the most first, in plain words', () => {
    const cuts = cutsFor(busy, 45)
    expect(cuts.length).toBeLessThanOrEqual(CUTS_MAX)
    expect(cuts.map(c => c.text)).toEqual([
      'Turn off Sales: you rejected 5 of its 8 drafts',
      'Stop nights for Side project: nothing approved in 7 nights',
      'Pause the repeat ‘Weekly numbers’: it brought you 6 items this week',
    ])
    // Never the Checker or Myra, never a seat already off, never a repeat that brought nothing.
    expect(cuts.some(c => c.kind === 'seat' && (c.seat === 'gate' || c.seat === 'cto'))).toBe(false)
  })

  it('weekView carries the cuts only above the line', () => {
    const input = (minutes: number): WeekInput => ({
      now: Date.now(), firstNightAt: new Date(Date.now() - 8 * 86400_000).toISOString(), asks: { done: 0, couldnt: 0 }, drafts: { approved: 0, rejected: 0 },
      calls: [], minutes: Array.from({ length: 7 }, (_, i) => ({ day: `d${i}`, minutes })), goals: [], nights: [], trips: [], couldnt: [], flags: [],
      customers: { notes: 0, pains: 0, requests: 0, bugs: 0 }, toSolve: [], ...busy,
    })
    expect(weekView(input(30)).cuts).toEqual([])
    expect(weekView(input(31)).cuts).toHaveLength(3)
  })
})

describe('what the cuts count (pure, 5b review)', () => {
  const key = (seat: string, i: number) => `task:00000000-0000-0000-0000-${String(i).padStart(12, '0')}:${seat}:draft:${i}`

  it('Turn off counts only the drafts made this week that you rejected; none made means no suggestion', () => {
    // Sales made 3 this week and you rejected 2 of them; Product made none this week (its 4 rejections
    // this week were of older drafts, so they aren't in the week's drafts at all).
    const made = [
      { source_key: key('sales', 1), status: 'rejected' }, { source_key: key('sales', 2), status: 'rejected' }, { source_key: key('sales', 3), status: 'draft' },
      { source_key: key('cto', 4), status: 'approved' },
    ]
    const seats = seatDraftsOf(made)
    expect(seats).toEqual([{ seat: 'sales', made: 3, rejected: 2 }, { seat: 'cto', made: 1, rejected: 0 }])
    expect(seats.find(s => s.seat === 'cpo')).toBeUndefined()
    const cuts = cutsFor({ repeats: [], products: [], seatDrafts: seats.map(s => ({ ...s, working: true })) }, 45)
    expect(cuts.map(c => c.text)).toEqual(['Turn off Sales: you rejected 2 of its 3 drafts'])
  })

  it('Stop nights counts the days with a full night: Away, Paused and a second Run now the same day add none', () => {
    // Local time, as the night's date is: day d of a week in December 2026 at hh:mm.
    const at = (d: number, hh: number, mm = 0) => new Date(2026, 11, d, hh, mm).toISOString()
    const ran = (name: string) => [{ at: at(1, 3), step: `Marketing · ${name}`, status: 'done' as const }]
    const short = (step: string, name: string) => [{ at: at(1, 3), step: `Live page checks · ${name}`, status: 'done' as const }, { at: at(1, 3), step, status: 'done' as const }]
    const nights = [
      { started_at: at(7, 2), log: ran('Side') },
      { started_at: at(7, 14), log: ran('Side') }, // Run now in the afternoon: the night of the 8th
      { started_at: at(7, 15), log: ran('Side') }, // and again: still the 8th
      { started_at: at(8, 2), log: short('Away', 'Side') },
      { started_at: at(9, 2), log: short('Paused', 'Side') },
      { started_at: at(10, 2), log: ran('Side') },
      { started_at: at(10, 3), log: ran('Other') },
    ]
    expect(productNightDays(nights, 'Side')).toBe(3)
    expect(productNightDays(nights, 'Other')).toBe(1)
    // Seven nights in one day are one day, never "nights all week".
    const oneDay = Array.from({ length: 7 }, (_, i) => ({ started_at: at(10, 9 + i), log: ran('Busy') }))
    expect(productNightDays(oneDay, 'Busy')).toBe(1)
    const cuts = cutsFor({ repeats: [], seatDrafts: [], products: [{ id: 'p', name: 'Busy', nightEnabled: true, nights: productNightDays(oneDay, 'Busy'), approved: 0 }] }, 45)
    expect(cuts).toEqual([])
  })
})

describe('each cut is one existing click', () => {
  const src = readSource('components/week/cut-button.tsx')

  it('each button calls only its existing route, and nothing else (a source check)', () => {
    const fetches = [...src.matchAll(/fetch\(([^,]+),/g)].map(m => m[1].trim())
    expect(fetches).toEqual(["'/api/routines'", '`/api/team/${cut.seat}`', '`/api/products/${cut.id}`'])
    expect(src).toContain(`JSON.stringify({ action: 'pause', id: cut.id })`)
    expect(src).toContain(`JSON.stringify({ action: 'off' })`)
    expect(src).toContain(`JSON.stringify({ night_enabled: false })`)
    // No approve, send, post, schedule or resume of any kind.
    expect(src).not.toMatch(/\b(approve|resume|schedule)\b|action: 'on'|\/send|\/publish/i)
    // No new route was added for cuts.
    expect(() => readSource('app/api/week/route.ts')).toThrow()
    expect(() => readSource('app/api/cuts/route.ts')).toThrow()
  })

  it('Turn off goes through its confirm, the same words as the seat room’s', () => {
    expect(src).toMatch(/cut\.kind === 'seat' && !confirm\(turnOffConfirm\(cut\.name\)\)\) return/)
    expect(readSource('components/team/seat-switch.tsx')).toContain('confirm(turnOffConfirm(name))')
    expect(turnOffConfirm('Sales')).toMatch(/^Turn Sales off\? Its open work is cancelled now/)
  })

  it('nothing applies while rendering: the buttons are plain buttons until pressed', () => {
    const html = renderToStaticMarkup(createElement(Cuts, { cuts: cutsFor(busy, 45), perDay: 45 }))
    expect(html).toContain('Myra suggests cutting')
    expect(html).toContain('nothing changes until you press one')
    expect((html.match(/<button/g) ?? []).length).toBe(3)
    expect(renderToStaticMarkup(createElement(Cuts, { cuts: [], perDay: 45 }))).toBe('')
  })
})
