import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { db } from '@/lib/db'
import { BY_CODE, readWeek, showsOnToday, weekReady, weekView, type WeekInput } from '@/lib/company/week'
import { Overnight } from '@/components/today/overnight'
import { WeekSummary } from '@/components/week/week'
import { readSource } from '../source'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {}, back: () => {}, prefetch: () => {} }),
  usePathname: () => '/',
}))

// Slice 5b-5, part 1 (D51): the Monday page, built by code. No AI call reads or writes it, and no
// customer's words appear on it.

const DAY = 86400_000
// A Monday, 09:00 local time.
const monday = (() => { const d = new Date(2026, 11, 14, 9, 0, 0); return d.getTime() })()
const call = (agent: string, provider = 'claude-code') => ({ agent, provider, model: 'm', cost_usd: 0, status: 'ok', created_at: new Date(monday - DAY).toISOString(), local: false, unknown: false })
const base = (over: Partial<WeekInput> = {}): WeekInput => ({
  now: monday,
  firstNightAt: new Date(monday - 8 * DAY).toISOString(),
  asks: { done: 4, couldnt: 1 },
  drafts: { approved: 3, rejected: 2 },
  calls: [call('data'), call('data'), call('research'), call('director'), call('intake')],
  minutes: Array.from({ length: 7 }, (_, i) => ({ day: `d${i}`, minutes: 20 })),
  goals: [
    { title: 'First 100 users', owner: 'cmo', current: null, target: 100, unit: 'users', due: '2027-01-31' },
    { title: 'Ten design partners', owner: 'sales', current: 3, target: 10, unit: null, due: null },
  ],
  nights: [
    { id: 'n1', started_at: new Date(monday - 3 * DAY).toISOString(), log: [
      { at: 'x', step: 'Data · A', seat: 'data', status: 'failed', fault: 'model' },
      { at: 'x', step: 'Product · thing', seat: 'cpo', status: 'failed', fault: 'provider' },
      { at: 'x', step: 'Night shift', status: 'failed', fault: 'provider' },
    ] },
    { id: 'n2', started_at: new Date(monday - 2 * DAY).toISOString(), log: [
      { at: 'x', step: 'Repeat · R', seat: 'data', status: 'failed', fault: 'seat' },
      { at: 'x', step: 'Repeat · S', seat: 'cto', status: 'skipped', detail: 'stopped', fault: 'stopped' },
    ] },
  ],
  trips: ['qa'],
  couldnt: ['cpo', 'cpo'],
  flags: ['cmo'],
  customers: { notes: 2, pains: 3, requests: 1, bugs: 0 },
  toSolve: [
    { text: 'newer', href: '/', at: new Date(monday - DAY).toISOString() },
    { text: 'oldest', href: '/', at: new Date(monday - 5 * DAY).toISOString() },
    { text: 'middle', href: '/', at: new Date(monday - 3 * DAY).toISOString() },
    { text: 'fourth', href: '/', at: new Date(monday - 2 * DAY).toISOString() },
  ],
  repeats: [], seatDrafts: [], products: [],
  ...over,
})

describe('weekView over a scripted week (pure)', () => {
  it('the week in numbers, spend by team member, goals with "no number yet", and To solve oldest first (3 at most)', () => {
    const w = weekView(base())
    expect(w.ready).toBe(true)
    expect(w.numbers).toEqual([
      'Your asks: 4 parts done, 1 couldn’t be done',
      'Drafts: 3 approved, 2 rejected',
      'AI calls: 5 · uses your Claude plan',
    ])
    expect(w.spend).toEqual([
      { name: 'Analytics', line: '2 AI calls · uses your Claude plan' },
      { name: 'Marketing', line: '1 AI call · uses your Claude plan' },
      { name: 'Checker', line: '1 AI call · uses your Claude plan' },
      { name: 'Setup and intake', line: '1 AI call · uses your Claude plan' },
    ])
    expect(w.minutes.perDay).toBe(20)
    expect(w.goals).toEqual(['First 100 users · Marketing · no number yet · due 2027-01-31', 'Ten design partners · Sales · 3 of 10'])
    expect(w.toSolve.map(t => t.text)).toEqual(['oldest', 'middle', 'fourth'])
  })

  it('team health: faults by kind per seat, trips, Couldn’t do it and flags; provider faults go under "Your AI", never under a seat', () => {
    const w = weekView(base())
    expect(w.yourAi).toBe('Your AI: 2 steps failed through it, on 1 night. That counts against no team member.')
    expect(w.health).toEqual([
      { seat: 'data', name: 'Analytics', line: '2 nights with faults (1 answers it couldn’t use, 1 nothing usable)' },
      { seat: 'cmo', name: 'Marketing', line: '1 draft flagged by the Checker' },
      { seat: 'cpo', name: 'Product', line: '2 couldn’t be done' },
      { seat: 'qa', name: 'Quality checks', line: 'turned off by the seat breaker' },
    ])
    // Product's provider fault isn't Product's; your Stop isn't anyone's.
    expect(w.health.find(h => h.seat === 'cpo')?.line).not.toMatch(/fault/)
    expect(w.health.find(h => h.seat === 'cto')).toBeUndefined()
  })

  it('customers’ words come as counts, with no text', () => {
    expect(weekView(base()).customers).toBe('From 2 customer notes: 3 pains, 1 feature request, 0 bugs')
    expect(weekView(base({ customers: { notes: 0, pains: 0, requests: 0, bugs: 0 } })).customers).toBeNull()
  })

  it('hidden before 7 days after the first finished night; on Today only on Mondays; any day at the route', () => {
    expect(weekReady(null, monday)).toBe(false)
    expect(weekReady(new Date(monday - 6 * DAY).toISOString(), monday)).toBe(false)
    expect(weekReady(new Date(monday - 7 * DAY).toISOString(), monday)).toBe(true)
    expect(showsOnToday(new Date(monday - 7 * DAY).toISOString(), monday)).toBe(true)
    expect(showsOnToday(new Date(monday - 7 * DAY).toISOString(), monday + DAY)).toBe(false)
    expect(showsOnToday(new Date(monday - 6 * DAY).toISOString(), monday)).toBe(false)
    expect(weekView(base({ firstNightAt: new Date(monday - 2 * DAY).toISOString() })).ready).toBe(false)
    // The route is there any day.
    expect(readSource('app/(dashboard)/what-happened/week/page.tsx')).toContain('readWeek()')
  })

  it('Mondays inline: inside the Overnight region, no new region; nothing when the week isn’t ready', () => {
    const view = { nightId: 'n', headline: 'Night done', lines: [] } as never
    const week = weekView(base())
    const html = renderToStaticMarkup(createElement(Overnight, { view, tz: 'UTC', week }))
    expect(html).toContain('data-week-summary')
    expect(html.match(/data-surface=/g)).toHaveLength(1)
    const notYet = renderToStaticMarkup(createElement(Overnight, { view, tz: 'UTC', week: { ...week, ready: false } }))
    expect(notYet).not.toContain('data-week-summary')
    expect(renderToStaticMarkup(createElement(Overnight, { view, tz: 'UTC' }))).not.toContain('data-week-summary')
  })

  it('the full page says its numbers are counted by MarkOS, and links Marketing’s weekly review', () => {
    const html = renderToStaticMarkup(createElement(WeekSummary, { week: weekView(base()) }))
    expect(html).toContain(BY_CODE)
    expect(html).toContain('/team/cmo/weekly')
  })

  it('no AI on the page: week.ts and its screens import nothing that calls one', () => {
    for (const f of ['lib/company/week.ts', 'components/week/week.tsx', 'components/week/cut-button.tsx', 'app/(dashboard)/what-happened/week/page.tsx']) {
      const src = readSource(f)
      expect(src, f).not.toMatch(/@\/lib\/llm['/]|guarded\(|generateObject|generateText|from '@\/lib\/company\/llm'/)
    }
  })
})

describe.skipIf(!process.env.MARKOS_TEST_DB_URL)('readWeek (test database)', () => {
  const ids: string[] = []
  let productId = ''
  afterAll(async () => {
    if (ids.length) await db().from('customer_notes').delete().in('id', ids)
    if (productId) await db().from('products').delete().eq('id', productId)
  })

  it('makes no AI call and writes nothing, and a customer note is counted with none of its words', async () => {
    const { data: p } = await db().from('products').insert({ name: 'TEST week', night_enabled: false, intake_status: 'confirmed', url: '' }).select('id').single()
    productId = p!.id
    const QUOTE = 'TEST-QUOTE the export button never works for me'
    const { data: n } = await db().from('customer_notes').insert({
      product_id: productId, content: QUOTE,
      synthesis: { summary: QUOTE, quotes: [QUOTE], pains: [QUOTE, 'TEST-PAIN slow'], feature_requests: ['TEST-REQ dark mode'], bugs: [{ title: 'TEST-BUG', severity: 'low', evidence: QUOTE }], for_marketing: [], follow_up: null },
    }).select('id').single()
    ids.push(n!.id)
    const count = async () => (await db().from('llm_calls').select('id', { count: 'exact', head: true })).count
    const before = await count()
    const w = await readWeek()
    expect(await count()).toBe(before)
    const text = JSON.stringify(w)
    expect(text).not.toContain('TEST-QUOTE')
    expect(text).not.toContain('TEST-PAIN')
    expect(text).not.toContain('TEST-BUG')
    expect(w.customers).toMatch(/pains/)
  })
})
