import { describe, expect, it } from 'vitest'
import { FROM_CUSTOMER } from '@/lib/company/marks'
import type { LogEntry } from '@/lib/engine/execs/night'
import { callsLabel, runTimeLabel, type CallRow, type EventCall } from '@/lib/ui/calls'
import { nightRows, overnightLines, type NightInfo, type NightTask } from '@/lib/ui/what-happened'

const T = (min: number) => new Date(Date.UTC(2099, 0, 1, 2, min)).toISOString()
const call = (min: number, over: Partial<CallRow> = {}): CallRow => ({
  provider: 'claude-code', model: 'sonnet', cost_usd: 0.01, status: 'ok', created_at: T(min), local: false, unknown: false, ...over,
})
const night = (log: LogEntry[]): NightInfo => ({ id: 'n1', status: 'completed', trigger: 'schedule', started_at: T(0), finished_at: T(60), log })

describe('What happened: one night as rows', () => {
  const log: LogEntry[] = [
    { startedAt: T(0), at: T(5), seat: 'gate', step: 'Live page checks · Acme', status: 'done', detail: '4 pages checked, all up' },
    { startedAt: T(5), at: T(15), seat: 'data', step: 'Data · Acme', status: 'done', detail: 'Core numbers computed from the database' },
    { startedAt: T(15), at: T(30), seat: 'cmo', step: 'Marketing · Acme', status: 'done', detail: 'content completed' },
    { startedAt: T(30), at: T(40), seat: 'sales', step: 'Sales · find 8 new organisations worth approaching', status: 'failed', detail: 'No source found' },
    { startedAt: T(40), at: T(50), seat: 'cmo', step: 'CMO report · Acme', status: 'done', detail: 'Two drafts are ready' },
  ]
  // Calls per window: 0, 1, 3, 2, 1 — plus one before the night and one after it.
  const calls = [call(-5), call(8), call(16), call(20), call(29), call(31), call(39), call(45), call(55)]
  const tasks: NightTask[] = [
    { id: 't1', exec: 'data', directive_id: null, task: 'Compute this week’s core numbers', tainted: false, started_at: T(6) },
    { id: 't2', exec: 'sales', directive_id: 'd-1', task: 'Find 8 new organisations worth approaching', tainted: false, started_at: T(31) },
  ]

  it('gives one row per step, in order, each with the calls made in its window', () => {
    const rows = nightRows(night(log), calls, tasks, [{ exec: 'cmo', created_at: T(49) }], [{ run_type: 'content', started_at: T(16) }])
    expect(rows.map(r => r.step)).toEqual(log.map(l => l.step))
    expect(rows.map(r => r.calls)).toEqual([0, 1, 3, 2, 1])
    expect(rows.map(r => r.word)).toEqual(['Done', 'Done', 'Done', "Couldn't do it", 'Done'])
    expect(rows.map(r => r.seatLabel)).toEqual(['Checker', 'Analytics', 'Marketing', 'Sales', 'Marketing'])
    expect(rows[0].cost).toBeNull()
    expect(rows[2].cost).toBe('uses your Claude plan')
    // Where each step's output is.
    expect(rows.map(r => r.href)).toEqual([null, '/team/data', '/team/cmo/content', '/asks/d-1', '/team/cmo'])
  })

  it('Slice 3b-3: a night with call events counts each step from them, exactly, with AI time and no "≈"', () => {
    const ev = (min: number, seat: string | null, runMs: number, over: Partial<EventCall> = {}): EventCall => ({ ...call(min), seat, runMs, ...over })
    // Two calls in the Marketing window but one is Sales' (seats differ): counted by seat.
    const events = [ev(8, 'data', 4000), ev(16, 'cmo', 30_000), ev(20, 'cmo', 30_000), ev(22, 'sales', 1000), ev(31, 'sales', 2000), ev(45, 'cmo', 5000), ev(46, null, 1000)]
    const rows = nightRows(night(log), [call(16), call(16), call(16)], tasks, [], [], events)
    expect(rows).toHaveLength(5)
    expect(rows.map(r => r.calls)).toEqual([0, 1, 2, 1, 2])
    expect(rows.every(r => r.exact)).toBe(true)
    expect(rows.map(r => r.runMs)).toEqual([0, 4000, 60_000, 2000, 6000])
    expect(callsLabel(rows[2].calls, rows[2].exact)).toBe('2 AI calls')
    expect(runTimeLabel(rows[2].runMs)).toBe('1 min of AI time')
    expect(runTimeLabel(rows[1].runMs)).toBe('4 s of AI time')
    // An older night (no events): by window, with "≈".
    const old = nightRows(night(log), calls, tasks, [], [])
    expect(old.every(r => !r.exact)).toBe(true)
    expect(callsLabel(old[2].calls, old[2].exact)).toBe('≈ 3 AI calls')
  })

  it('a night from before Slice 2 (no startedAt) uses the previous line’s end', () => {
    const old: LogEntry[] = log.map(e => ({ at: e.at, step: e.step, status: e.status, detail: e.detail }))
    const rows = nightRows(night(old), calls, [], [], [])
    expect(rows.map(r => r.calls)).toEqual([0, 1, 3, 2, 1])
    expect(rows[0].at).toBe(T(0))
    expect(rows[3].at).toBe(T(30))
  })

  it('a step from a customer’s words shows the placeholder, not the words', () => {
    const secret = 'Refund Jane Doe at jane@example.com for order 4411 right away'
    const tainted: NightTask = { id: 't3', exec: 'cx', directive_id: null, task: secret, tainted: true, started_at: T(2) }
    const l: LogEntry[] = [{ startedAt: T(1), at: T(4), seat: 'cx', step: `Customer team · ${secret.slice(0, 60)}`, status: 'done', detail: `Replied: ${secret}` }]
    const [row] = nightRows(night(l), [], [tainted], [], [])
    expect(row.step).not.toContain('Jane')
    expect(row.step).toContain(FROM_CUSTOMER)
    expect(row.detail).toBe(FROM_CUSTOMER)
  })

  it('review 6b round 3: the Customer team\'s work stays hidden even when it was stored as notes-marked', () => {
    const secret = 'Refund Jane Doe at jane@example.com for order 4411 right away'
    const l: LogEntry[] = [{ startedAt: T(1), at: T(4), seat: 'cx', step: `Customer team · ${secret.slice(0, 60)}`, status: 'done', detail: `Replied: ${secret}` }]
    const cx: NightTask = { id: 't4', exec: 'cx', directive_id: null, task: secret, tainted: true, taint_kind: 'notes', origin: 'cx', started_at: T(2) }
    const [row] = nightRows(night(l), [], [cx], [], [])
    expect(row.step).not.toContain('Jane')
    expect(row.detail).toBe(FROM_CUSTOMER)
    // Work marked only because a run read your notes still shows its words to you.
    const own: NightTask = { ...cx, exec: 'cpo', origin: 'cpo', task: 'Check the annual price' }
    const [mine] = nightRows(night([{ ...l[0], seat: 'cpo', step: 'Product team · Check the annual price', detail: 'Checked' }]), [], [own], [], [])
    expect(mine.step).toContain('Check the annual price')
  })

  it('never shows something shaped like a key', () => {
    const key = `sk-ant-api03-${'x'.repeat(40)}`
    const l: LogEntry[] = [{ startedAt: T(1), at: T(4), seat: 'cto', step: 'CTO report · Acme', status: 'done', detail: `Found ${key} in the config` }]
    const [row] = nightRows(night(l), [], [], [], [])
    expect(row.detail).not.toContain(key)
    expect(row.detail).toMatch(/^Found .* in the config$/)
  })

  it('Today’s overnight keeps failures and the latest work, at most five', () => {
    const many: LogEntry[] = Array.from({ length: 8 }, (_, i) => ({ startedAt: T(i * 5), at: T(i * 5 + 4), seat: 'cmo', step: `Step ${i}`, status: i === 1 ? 'failed' as const : 'done' as const, detail: i === 2 ? 'Nothing new since the last report' : `did ${i}` }))
    many.push({ at: T(59), step: 'AI spend tonight', status: 'done', detail: '$1' })
    const lines = overnightLines(nightRows(night(many), [], [], [], []))
    expect(lines.map(r => r.step)).toEqual(['Step 1', 'Step 4', 'Step 5', 'Step 6', 'Step 7'])
    // A night from before seats were logged still has lines; the night's own notes don't.
    const old: LogEntry[] = many.map(e => ({ at: e.at, step: e.step, status: e.status, detail: e.detail }))
    expect(overnightLines(nightRows(night(old), [], [], [], [])).map(r => r.step)).toEqual(['Step 1', 'Step 4', 'Step 5', 'Step 6', 'Step 7'])
  })
})
