// Team (Slice 2 step 3): the word on each seat, whose AI calls are whose, the roster a fresh
// install shows, and which seat pages answer.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { db } from '@/lib/db'
import { setClockForTests } from '@/lib/utils/clock'
import { SEATS } from '@/lib/engine/execs/team-status'
import { TeamScreen } from '@/components/team/roster'
import { surfacesIn, WEEK_ONE } from '@/lib/ui/surfaces'
import { problems, textOf } from './plain-words'
import {
  agentsFor, callsBySeat, rosterFrom, seatForAgent, seatForItem, seatWord, teamView, todayCallsLabel,
  type RosterInput, type SeatWordInput,
} from '@/lib/ui/team'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {}, back: () => {}, prefetch: () => {} }),
  usePathname: () => '/team',
  useSearchParams: () => new URLSearchParams(),
  redirect: () => { throw new Error('redirect') },
  notFound: () => { throw new Error('NEXT_NOT_FOUND') },
}))

const idle: SeatWordInput = { paused: false, needs: 0, running: false, queued: 0, failed: 0, doneToday: 0 }
const EMPTY: RosterInput = { paused: false, status: {}, failed: {}, callsToday: {}, activeThisWeek: [], needs: {} }

describe('the word on a seat', () => {
  it.each<[string, Partial<SeatWordInput>, string | null, string | null]>([
    ['nothing to do', {}, null, 'Nothing to do yet'],
    ['paused beats everything', { paused: true, needs: 2, running: true, failed: 1, doneToday: 3 }, 'Off', 'everything is paused'],
    ['needs you beats working', { needs: 2, running: true }, 'Needs you', '2 waiting'],
    ['running', { running: true }, 'Working', null],
    ['running with more queued', { running: true, queued: 2 }, 'Working', '2 queued'],
    ['queued only', { queued: 3 }, 'Working', '3 queued'],
    ['working beats couldn’t do it', { queued: 1, failed: 2 }, 'Working', '1 queued'],
    ['failed once', { failed: 1, doneToday: 4 }, "Couldn't do it", 'once in the last day'],
    ['failed twice', { failed: 2 }, "Couldn't do it", '2 times in the last day'],
    ['done today', { doneToday: 4 }, 'Done', '4 today'],
  ])('%s', (_, over, word, detail) => {
    expect(seatWord({ ...idle, ...over })).toEqual({ word, detail })
  })

  it('today’s calls', () => {
    expect(todayCallsLabel(0)).toBe('today: 0 AI calls')
    expect(todayCallsLabel(1)).toBe('today: 1 AI call')
    expect(todayCallsLabel(4)).toBe('today: 4 AI calls')
  })
})

describe('whose AI calls are whose', () => {
  it('seats count their own; the marketing team and ARIA count toward Marketing; fundraising toward Money', () => {
    for (const s of SEATS) expect(seatForAgent(s)).toBe(s)
    for (const a of ['research', 'strategy', 'content', 'search', 'distribution', 'creative', 'pr', 'ads', 'review', 'director']) expect(seatForAgent(a), a).toBe('cmo')
    expect(seatForAgent('investor')).toBe('cfo')
  })

  it('product intake, the assistant and unknown names are nobody’s', () => {
    for (const a of ['intake', 'assistant', 'founder', 'system', '']) expect(seatForAgent(a), a).toBeNull()
  })

  it('agentsFor is the same table read backwards', () => {
    expect(agentsFor('cmo').sort()).toEqual(['ads', 'cmo', 'content', 'creative', 'director', 'distribution', 'pr', 'research', 'review', 'search', 'strategy'])
    expect(agentsFor('cfo').sort()).toEqual(['cfo', 'investor'])
    expect(agentsFor('chief_of_staff')).toEqual(['chief_of_staff'])
  })

  it('callsBySeat tallies and leaves out what is nobody’s', () => {
    expect(callsBySeat(['content', 'director', 'cmo', 'investor', 'intake', 'chief_of_staff', 'chief_of_staff']))
      .toEqual({ cmo: 3, cfo: 1, chief_of_staff: 2 })
  })

  it('Needs-you items belong to the seat that owns them', () => {
    expect(seatForItem({ kind: 'posts' })).toBe('cmo')
    expect(seatForItem({ kind: 'outreach' })).toBe('cmo')
    expect(seatForItem({ kind: 'strategy' })).toBe('cmo')
    expect(seatForItem({ kind: 'pitches' })).toBe('sales')
    expect(seatForItem({ kind: 'customer_emails' })).toBe('cx')
    expect(seatForItem({ kind: 'bug' })).toBe('qa')
    expect(seatForItem({ kind: 'decision', exec: 'cfo' })).toBe('cfo')
    expect(seatForItem({ kind: 'decision', exec: 'nobody' })).toBeNull()
    for (const k of ['goals', 'profile', 'todo', 'setup'] as const) expect(seatForItem({ kind: k })).toBeNull()
  })
})

describe('the roster', () => {
  const render = (input: RosterInput) => renderToStaticMarkup(createElement(TeamScreen, { view: rosterFrom(input) }))

  it('a fresh install: 0 active seats, the Chief of Staff, and 11 more join when there’s work', () => {
    const v = rosterFrom(EMPTY)
    expect(v.activeCount).toBe(0)
    expect(v.tiles.map(t => t.seat)).toEqual(['chief_of_staff'])
    expect(v.resting).toHaveLength(11)
    const html = render(EMPTY)
    expect(html).toContain('11 more join when there’s work')
    expect(html).toContain('Chief of Staff')
    expect(html).toContain('today: 0 AI calls')
    // No open-roles row: hiring comes later.
    expect(html).not.toMatch(/open roles|add a role/i)
  })

  it('seats active this week become tiles, in roster order; the rest wait', () => {
    const v = rosterFrom({
      ...EMPTY,
      status: { sales: { state: 'queued', queued: 2, doneToday: 0 } },
      activeThisWeek: ['data'],
      callsToday: { cmo: 4 },
      needs: { cfo: 1 },
      failed: { qa: 1 },
    })
    expect(v.tiles.map(t => t.seat)).toEqual(['chief_of_staff', 'cmo', 'sales', 'cfo', 'data', 'qa'])
    expect(v.activeCount).toBe(5)
    expect(v.resting).toHaveLength(6)
    expect(v.bySeat.cmo).toMatchObject({ name: 'Marketing', role: 'CMO', callsToday: 4, word: null })
    expect(v.bySeat.sales).toMatchObject({ word: 'Working', detail: '2 queued' })
    expect(v.bySeat.cfo).toMatchObject({ name: 'Money', word: 'Needs you', detail: '1 waiting' })
    expect(v.bySeat.qa.word).toBe("Couldn't do it")
    expect(v.bySeat.ea.name).toBe('Myra · your calendar')
  })

  it('every status word shows as text next to its dot, never colour alone', () => {
    const html = render({ ...EMPTY, needs: { cfo: 1 }, status: { cmo: { state: 'working', queued: 0, doneToday: 0 } }, failed: { qa: 1 } })
    for (const w of ['Needs you', 'Working', 'Couldn’t do it']) expect(html).toContain(w)
  })

  it('paused: every seat is Off', () => {
    const v = rosterFrom({ ...EMPTY, paused: true, activeThisWeek: ['cmo'] })
    for (const s of SEATS) expect(v.bySeat[s].word).toBe('Off')
    expect(render({ ...EMPTY, paused: true })).toContain('Everything is paused')
  })

  it('shows only week-one regions, with both of Team’s', () => {
    const got = surfacesIn(render(EMPTY))
    for (const s of got) expect(WEEK_ONE as readonly string[], s).toContain(s)
    expect(got).toEqual(expect.arrayContaining(['team-working', 'team-more']))
  })
})

describe('which seat pages answer', () => {
  it('an unknown seat is not found', async () => {
    const { default: Desk } = await import('@/app/(dashboard)/team/[seat]/page')
    await expect(Desk({ params: Promise.resolve({ seat: 'nobody' }) })).rejects.toThrow('NEXT_NOT_FOUND')
    const { default: Layout } = await import('@/app/(dashboard)/team/[seat]/layout')
    await expect(Layout({ children: null, params: Promise.resolve({ seat: 'nobody' }) })).rejects.toThrow('NEXT_NOT_FOUND')
  })

  it('a view under the wrong seat is not found: /team/sales/strategy', async () => {
    const { default: Strategy } = await import('@/app/(dashboard)/team/[seat]/strategy/page')
    await expect(Strategy({ params: Promise.resolve({ seat: 'sales' }) })).rejects.toThrow('NEXT_NOT_FOUND')
  })
})

describe('today’s calls are counted per seat (database)', () => {
  const ids: string[] = []
  afterEach(() => setClockForTests(null))
  afterAll(async () => { if (ids.length) await db().from('llm_calls').delete().in('id', ids) })

  it('counts today’s calls since local midnight, by the table above', async () => {
    setClockForTests(new Date('2099-06-15T13:00:00Z'))
    const row = (agent: string, at: string) => ({ agent, purpose: 'test', provider: 'claude-code', model: 'sonnet', status: 'ok', cost_usd: 0, created_at: at })
    const today = '2099-06-15T12:30:00Z'
    const { data, error } = await db().from('llm_calls').insert([
      row('content', today), row('director', today), row('cmo', today), row('strategy', today),
      row('investor', today), row('intake', today),
      row('content', '2099-06-14T00:00:00Z'), // yesterday in every time zone
    ]).select('id')
    if (error) throw error
    ids.push(...data!.map(r => r.id as string))

    const v = await teamView()
    expect(v.bySeat.cmo.callsToday).toBe(4)
    expect(v.bySeat.cfo.callsToday).toBe(1)
    expect(v.bySeat.cmo.active).toBe(true)
    expect(v.tiles.map(t => t.seat)).toContain('cmo')
  })
})

describe('the desk and Team › More render, in plain words', () => {
  const banned = (html: string) => textOf(html).flatMap(t => problems(t).map(p => `"${t}" (${p})`))

  it('Team › More: how we work, the team room and calendar links, no org chart', async () => {
    const { default: More } = await import('@/app/(dashboard)/team/more/page')
    const html = renderToStaticMarkup(More())
    expect(html).toContain('How we work together')
    expect(html).toContain('href="/room"')
    expect(html).toContain('href="/meetings"')
    expect(html).not.toMatch(/Org chart/i)
    expect(html).not.toMatch(/\bInbox\b|on Home/)
    expect(banned(html)).toEqual([])
  })

  it.each(['cmo', 'chief_of_staff', 'qa'])('the %s desk', async seat => {
    const { default: Desk } = await import('@/app/(dashboard)/team/[seat]/page')
    const html = renderToStaticMarkup(await Desk({ params: Promise.resolve({ seat }) }))
    expect(html).toContain('On the desk')
    expect(html).toMatch(/today: \d+ AI calls?/)
    expect(html).toMatch(/>Ask (Marketing|your Chief of Staff|Quality checks)</)
    // The old desk sent you to the team room; the Ask bar replaces it.
    expect(html).not.toContain('/room')
    expect(banned(html)).toEqual([])
  })
})

