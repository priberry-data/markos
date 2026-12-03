import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { db } from '@/lib/db'
import { setClockForTests } from '@/lib/utils/clock'
import type { LogEntry } from '@/lib/engine/execs/night'
import type { CallRow } from '@/lib/ui/calls'
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {}, back: () => {}, prefetch: () => {} }),
  usePathname: () => '/',
}))

import { shiftLabel, statusLine, todayView, type StatusInput } from '@/lib/ui/today'

const call = (over: Partial<CallRow> = {}): CallRow => ({
  provider: 'anthropic', model: 'claude-sonnet-4-5', cost_usd: 0.1, status: 'ok', created_at: '2099-01-01T02:10:00Z', local: false, unknown: false, ...over,
})
const entry = (step: string, status: LogEntry['status'], seat = 'cmo'): LogEntry => ({ at: '2099-01-01T02:30:00Z', startedAt: '2099-01-01T02:00:00Z', seat, step, status })
const LOG: LogEntry[] = [
  entry('Live page checks · Acme', 'done', 'gate'),
  entry('Marketing · Acme', 'done'),
  entry('CMO report · Acme', 'failed'),
  // Notes about the night itself aren't steps.
  { at: '2099-01-01T03:00:00Z', step: 'AI spend tonight', status: 'done', detail: '$0.20' },
]
const last = (calls: CallRow[], over: Partial<NonNullable<StatusInput['last']>> = {}) => ({ status: 'completed', log: LOG, calls, ...over })
const SCHEDULED = { hour: 2 }

describe('the status line', () => {
  it('no night yet', () => {
    expect(statusLine({ running: null, last: null, schedule: SCHEDULED })).toEqual({ parts: ['No night shift yet', 'Next shift 02:00'], action: 'run' })
  })

  it('a night running: its step, and Stop', () => {
    expect(statusLine({ running: { step: 'Marketing · Acme' }, last: last([call()]), schedule: SCHEDULED }))
      .toEqual({ parts: ['Tonight’s shift is working: Marketing · Acme'], action: 'stop' })
  })

  it('on the Claude plan', () => {
    const l = statusLine({ running: null, last: last([call({ provider: 'claude-code' }), call({ provider: 'claude-code' })]), schedule: SCHEDULED })
    expect(l).toEqual({ parts: ['Last night: 2 done', '1 couldn’t', '≈ 2 AI calls', 'uses your Claude plan', 'Next shift 02:00'], action: 'run' })
  })

  it('on a model on this computer', () => {
    const l = statusLine({ running: null, last: last([call({ provider: 'ollama', local: true, cost_usd: 0 })]), schedule: { hour: 23 } })
    expect(l.parts).toEqual(['Last night: 2 done', '1 couldn’t', '≈ 1 AI call', 'free on your computer', 'Next shift 23:00'])
  })

  it('priced calls show dollars', () => {
    const l = statusLine({ running: null, last: last([call({ cost_usd: 0.25 }), call({ cost_usd: '0.17' })]), schedule: SCHEDULED })
    expect(l.parts).toContain('$0.42')
  })

  it('calls MarkOS can’t price are named, never $0', () => {
    const l = statusLine({ running: null, last: last([call({ cost_usd: 0, unknown: true }), call({ cost_usd: 0.3 })]), schedule: SCHEDULED })
    expect(l.parts).toContain('$0.30 + 1 call with price unknown')
    const none = statusLine({ running: null, last: last([call({ cost_usd: 0, unknown: true })]), schedule: SCHEDULED })
    expect(none.parts).toContain('price unknown (1 call)')
  })

  it('no calls (a Paused night) says nothing about cost', () => {
    const l = statusLine({ running: null, last: last([]), schedule: SCHEDULED })
    expect(l.parts).toEqual(['Last night: 2 done', '1 couldn’t', '≈ 0 AI calls', 'Next shift 02:00'])
  })

  it('a night that failed or was cut short says it stopped early', () => {
    expect(statusLine({ running: null, last: last([], { status: 'failed' }), schedule: SCHEDULED }).parts).toContain('stopped early')
    expect(statusLine({ running: null, last: last([], { status: 'partial', paused_reason: 'Tonight’s cap was reached.' }), schedule: SCHEDULED }).parts).toContain('stopped early')
    expect(statusLine({ running: null, last: last([], { status: 'cancelled' }), schedule: SCHEDULED }).parts).toContain('stopped before it finished')
  })

  it('a step that waited and then ran counts once, by its last line', () => {
    const log: LogEntry[] = [entry('Sales · find leads', 'skipped', 'sales'), entry('Sales · find leads', 'done', 'sales')]
    expect(statusLine({ running: null, last: { status: 'completed', log, calls: [] }, schedule: SCHEDULED }).parts.slice(0, 2)).toEqual(['Last night: 1 done', '0 couldn’t'])
  })

  it('not scheduled: says so and points at Settings', () => {
    expect(statusLine({ running: null, last: null, schedule: null })).toEqual({ parts: ['No night shift yet', 'The night shift isn’t scheduled'], action: 'settings' })
    expect(statusLine({ running: null, last: last([]), schedule: null }).parts.at(-1)).toBe('The night shift isn’t scheduled')
  })
})

describe('what the status line calls the last shift', () => {
  // Monday 7 Dec 2099, 09:00 UTC.
  const NOW = Date.parse('2099-12-07T09:00:00Z')
  const tz = 'UTC'

  it('“Last night” only for a scheduled night from the last 24 hours', () => {
    expect(shiftLabel({ trigger: 'schedule', started_at: '2099-12-07T02:00:00Z' }, NOW, tz)).toBe('Last night')
    // A night picked up after MarkOS closed is still last night (review 4b, should-fix 3).
    expect(shiftLabel({ trigger: 'resume', started_at: '2099-12-07T04:10:00Z' }, NOW, tz)).toBe('Last night')
    expect(statusLine({ running: null, last: last([], { trigger: 'schedule', started_at: '2099-12-07T02:00:00Z' }), schedule: SCHEDULED, now: NOW, tz }).parts[0]).toBe('Last night: 2 done')
  })

  it('an old night (the laptop slept over the weekend) is named by its day', () => {
    const l = statusLine({ running: null, last: last([], { trigger: 'schedule', started_at: '2099-12-03T02:00:00Z' }), schedule: SCHEDULED, now: NOW, tz })
    expect(l.parts[0]).toBe('Thursday’s shift: 2 done')
    expect(shiftLabel({ trigger: 'schedule', started_at: '2099-11-20T02:00:00Z' }, NOW, tz)).toBe('The shift on 20 Nov')
  })

  it('a Run now from today is named by the time you started it', () => {
    const l = statusLine({ running: null, last: last([], { trigger: 'manual', started_at: '2099-12-07T07:10:00Z' }), schedule: SCHEDULED, now: NOW, tz })
    expect(l.parts[0]).toBe('The shift you started at 07:10: 2 done')
    expect(shiftLabel({ trigger: 'manual', started_at: '2099-12-06T15:10:00Z' }, NOW, tz)).toBe('Sunday’s shift')
  })

  it('a long running step can wrap instead of pushing the page sideways at 375px', async () => {
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { createElement } = await import('react')
    const { StatusLine } = await import('@/components/today/status-line')
    const html = renderToStaticMarkup(createElement(StatusLine, { line: statusLine({ running: { step: `Marketing · ${'a very long task name '.repeat(5)}` }, last: null, schedule: SCHEDULED }) }))
    expect(html).toContain('[overflow-wrap:anywhere]')
    expect(html).not.toMatch(/class="whitespace-nowrap">.*Tonight/)
  })
})

describe('the status line counts the night’s own calls (database)', () => {
  const nights: string[] = []
  const calls: string[] = []
  afterEach(() => setClockForTests(null))
  afterAll(async () => {
    if (calls.length) await db().from('llm_calls').delete().in('id', calls)
    if (nights.length) await db().from('nights').delete().in('id', nights)
  })

  it('≈ n is the calls between the night’s start and end', async () => {
    setClockForTests(new Date('2099-01-01T09:00:00Z'))
    const { data: night, error } = await db().from('nights').insert({
      status: 'completed', trigger: 'schedule', started_at: '2099-01-01T02:00:00Z', finished_at: '2099-01-01T03:00:00Z',
      log: [{ at: '2099-01-01T02:40:00Z', startedAt: '2099-01-01T02:00:00Z', seat: 'cmo', step: 'Marketing · TEST', status: 'done' }],
    }).select('id').single()
    if (error) throw error
    nights.push(night.id as string)
    const row = (at: string) => ({ agent: 'cmo', purpose: 'test', provider: 'claude-code', model: 'sonnet', status: 'ok', cost_usd: 0.05, created_at: at })
    const { data: rows, error: e2 } = await db().from('llm_calls').insert([
      row('2099-01-01T01:59:00Z'),                                           // before: not this night's
      row('2099-01-01T02:05:00Z'), row('2099-01-01T02:30:00Z'), row('2099-01-01T02:59:00Z'),
      row('2099-01-01T03:30:00Z'),                                           // after
    ]).select('id')
    if (e2) throw e2
    calls.push(...rows!.map(r => r.id as string))

    const view = await todayView()
    expect(view.status.parts).toContain('≈ 3 AI calls')
    expect(view.status.parts).toContain('uses your Claude plan')
    expect(view.status.parts[0]).toBe('Last night: 1 done')
    expect(view.overnight?.nightId).toBe(night.id)
  })
})
