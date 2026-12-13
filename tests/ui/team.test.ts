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
  agentsFor, callsBySeat, chartFrom, chartList, rosterFrom, seatForAgent, seatForItem, seatWord, teamView, todayCallsLabel,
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
  it('seats count their own; the marketing team counts toward Marketing, ARIA toward the Checker; fundraising toward Money', () => {
    for (const s of SEATS) expect(seatForAgent(s)).toBe(s)
    for (const a of ['research', 'strategy', 'content', 'search', 'distribution', 'creative', 'pr', 'ads', 'review']) expect(seatForAgent(a), a).toBe('cmo')
    // Slice 5a-2 (D37): ARIA's key runs the Checker, a seat of its own.
    expect(seatForAgent('director')).toBe('gate')
    expect(seatForAgent('investor')).toBe('cfo')
  })

  it('product intake, the assistant and unknown names are nobody’s', () => {
    for (const a of ['intake', 'assistant', 'founder', 'system', '']) expect(seatForAgent(a), a).toBeNull()
  })

  it('agentsFor is the same table read backwards', () => {
    expect(agentsFor('cmo').sort()).toEqual(['ads', 'cmo', 'content', 'creative', 'distribution', 'pr', 'research', 'review', 'search', 'strategy'])
    expect(agentsFor('cfo').sort()).toEqual(['cfo', 'investor'])
    expect(agentsFor('chief_of_staff')).toEqual(['chief_of_staff'])
  })

  it('callsBySeat tallies and leaves out what is nobody’s', () => {
    expect(callsBySeat(['content', 'director', 'cmo', 'investor', 'intake', 'chief_of_staff', 'chief_of_staff'].map(agent => ({ seat: null, agent }))))
      .toEqual({ cmo: 2, gate: 1, cfo: 1, chief_of_staff: 2 })
  })

  it('callsBySeat (3b-3): a call in a seat run counts toward that seat, whatever agent made it', () => {
    expect(callsBySeat([
      { seat: 'cto', agent: 'research', n: 2 }, // a nested call inside an Engineering task
      { seat: 'cto', agent: 'cto', n: 1 },
      { seat: null, agent: 'content', n: 3 }, // no seat run: by its agent
      { seat: 'founder', agent: 'intake', n: 1 }, // not a seat, and nobody's agent
    ])).toEqual({ cto: 3, cmo: 3 })
  })

  it('Needs-you items belong to the seat that owns them', () => {
    expect(seatForItem({ kind: 'posts' })).toBe('cmo')
    expect(seatForItem({ kind: 'outreach' })).toBe('cmo')
    expect(seatForItem({ kind: 'strategy' })).toBe('cmo')
    expect(seatForItem({ kind: 'pitches' })).toBe('sales')
    expect(seatForItem({ kind: 'customer_emails' })).toBe('cx')
    expect(seatForItem({ kind: 'bug' })).toBe('cto')
    expect(seatForItem({ kind: 'decision', exec: 'cfo' })).toBe('cfo')
    expect(seatForItem({ kind: 'decision', exec: 'nobody' })).toBeNull()
    for (const k of ['goals', 'profile', 'todo', 'setup'] as const) expect(seatForItem({ kind: k })).toBeNull()
  })
})

describe('the roster', () => {
  const render = (input: RosterInput) => renderToStaticMarkup(createElement(TeamScreen, { view: rosterFrom(input) }))

  it('a fresh install: 0 active seats, the Chief of Staff, and 8 more join when there’s work (3b-5: the COO is gone; 5a-2: the Checker; 7a-1: Quality checks and Platform retired)', () => {
    const v = rosterFrom(EMPTY)
    expect(v.activeCount).toBe(0)
    expect(v.tiles.map(t => t.seat)).toEqual(['chief_of_staff'])
    expect(v.resting).toHaveLength(8)
    const html = render(EMPTY)
    expect(html).toContain('8 more join when there’s work')
    expect(html).toContain('Chief of Staff')
    expect(html).toContain('today: 0 AI calls')
    // No open-roles row. Since 6a-3: "+ Add a role" and the count of roles you can add, and no
    // hired seat until you approve one.
    expect(html).not.toMatch(/open roles/i)
    expect(html).toContain('8 more join when there’s work</span><span class="text-mk-body"> · 6 roles you can add</span>')
    expect(html).toContain('href="/team/add"')
    expect(v.addable).toBe(6)
    expect(v.tiles.every(t => t.trial === null)).toBe(true)
  })

  it('a hired seat on trial (6a-3) is a tile with its trial line, and leaves the count of roles you can add', () => {
    const v = rosterFrom({ ...EMPTY, seats: [{ key: 'legal', name: 'Legal & Compliance', title: 'drafts terms', status: 'active', origin: 'founder',
      trial_started_at: '2026-12-01T00:00:00Z', trial_nights: ['n1', 'n2', 'n3'], trial_extended: false, trial_kept_at: null }] })
    expect(v.tiles.map(t => t.seat)).toEqual(['chief_of_staff', 'legal'])
    expect(v.bySeat.legal.trial).toBe('Trial · 3 of 14 full nights')
    expect(v.addable).toBe(5)
    const html = renderToStaticMarkup(createElement(TeamScreen, { view: v }))
    expect(html).toContain('Trial · 3 of 14 full nights')
    expect(html).toContain('5 roles you can add')
    // Kept: no trial line, and like any seat it shows as a tile only when it has work.
    const kept = rosterFrom({ ...EMPTY, seats: [{ key: 'legal', name: 'Legal & Compliance', title: 'drafts terms', status: 'active', origin: 'founder',
      trial_started_at: '2026-12-01T00:00:00Z', trial_nights: [], trial_extended: false, trial_kept_at: '2026-12-15T00:00:00Z' }] })
    expect(kept.bySeat.legal.trial).toBeNull()
    expect(kept.tiles.map(t => t.seat)).toEqual(['chief_of_staff'])
    // All six on the team (the AI Engineer since 7b-1): no "+ Add a role".
    const all = rosterFrom({ ...EMPTY, seats: ['designer', 'community', 'recruiter', 'legal', 'security', 'ai_engineer'].map(key => ({ key, name: key, title: key, status: 'active', origin: 'founder' })) })
    expect(all.addable).toBe(0)
    expect(renderToStaticMarkup(createElement(TeamScreen, { view: all }))).not.toContain('Add a role')
  })

  it('seats active this week become tiles, in roster order; the rest wait', () => {
    const v = rosterFrom({
      ...EMPTY,
      status: { sales: { state: 'queued', queued: 2, doneToday: 0 } },
      activeThisWeek: ['data'],
      callsToday: { cmo: 4 },
      needs: { cfo: 1 },
      failed: { cto: 1 },
    })
    expect(v.tiles.map(t => t.seat)).toEqual(['chief_of_staff', 'cmo', 'sales', 'cfo', 'data', 'cto'])
    expect(v.activeCount).toBe(5)
    // Quality checks and Platform retired (7a-1): no tile, at rest or otherwise.
    expect(v.resting).toHaveLength(3)
    expect(Object.keys(v.bySeat)).not.toContain('qa')
    expect(Object.keys(v.bySeat)).not.toContain('platform')
    expect(v.bySeat.cmo).toMatchObject({ name: 'Marketing', role: 'CMO', callsToday: 4, word: null })
    expect(v.bySeat.sales).toMatchObject({ word: 'Working', detail: '2 queued' })
    expect(v.bySeat.cfo).toMatchObject({ name: 'Money', word: 'Needs you', detail: '1 waiting' })
    expect(v.bySeat.cto.word).toBe("Couldn't do it")
    expect(v.bySeat.chief_of_staff.name).toBe('Myra · Chief of Staff')
    // Myra's calendar seat is retired (3b-4): no tile, at rest or otherwise.
    expect(Object.keys(v.bySeat)).not.toContain('ea')
  })

  it('every status word shows as text next to its dot, never colour alone', () => {
    const html = render({ ...EMPTY, needs: { cfo: 1 }, status: { cmo: { state: 'working', queued: 0, doneToday: 0 } }, failed: { cto: 1 } })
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

describe('the org chart (5a-6)', () => {
  const seats = [
    ['chief_of_staff', 'founder'], ['gate', 'founder'], ['cmo', 'founder'], ['sales', 'founder'], ['cfo', 'founder'], ['data', 'founder'],
    ['cpo', 'founder'], ['cto', 'founder'], ['qa', 'cto'], ['platform', 'cto'], ['cx', 'chief_of_staff'], ['ea', 'founder'],
  ].map(([key, reports_to]) => ({ key, reports_to, status: ['ea', 'qa', 'platform'].includes(key) ? 'retired' : key === 'data' ? 'off' : 'active' }))

  it('puts the Checker beside Myra and the Customer team under Myra; retired seats (Quality checks, Platform) are not drawn', () => {
    const rows = chartFrom(seats)
    expect(rows.map(r => r.nodes.map(n => n.key))).toEqual([
      ['founder'], ['chief_of_staff', 'gate'], ['cmo', 'sales', 'cfo', 'data', 'cpo', 'cto', 'cx'],
    ])
    expect(rows[2].nodes.find(n => n.key === 'cx')!.under).toBe('chief_of_staff')
  })

  it('below 1024px it is an indented list: each box, then the boxes under it', () => {
    expect(chartList(chartFrom(seats)).map(n => `${n.depth}:${n.key}`)).toEqual([
      '0:founder', '1:chief_of_staff', '2:cx', '1:gate', '1:cmo', '1:sales', '1:cfo', '1:data', '1:cpo', '1:cto',
    ])
  })

  it('Team draws it as boxes at 1024px and wider and as a list below; only /team/more reads ROLES.reportsTo', async () => {
    const html = renderToStaticMarkup(createElement(TeamScreen, { view: rosterFrom({ ...EMPTY, seats: seats.map(s => ({ ...s, name: '', title: '' })) }) }))
    expect(html).toContain('Who works for whom')
    expect(html).toMatch(/data-chart="boxes" class="hidden[^"]*lg:block/)
    expect(html).toMatch(/data-chart="list" class="[^"]*lg:hidden/)
    const { read, rel, sourceFiles } = await import('./source')
    const readers = sourceFiles('app', 'components', 'lib/ui').filter(f => /\.reportsTo\b/.test(read(f).replace(/\/\/.*$/gm, ''))).map(rel)
    expect(readers).toEqual(['app/(dashboard)/team/more/page.tsx'])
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
    expect(v.bySeat.cmo.callsToday).toBe(3)
    expect(v.bySeat.gate.callsToday).toBe(1)
    expect(v.bySeat.cfo.callsToday).toBe(1)
    expect(v.bySeat.cmo.active).toBe(true)
    expect(v.tiles.map(t => t.seat)).toContain('cmo')
  })

  it('a call made in a seat run counts toward that run\'s seat (llm_calls.run_id -> agent_runs.seat)', async () => {
    setClockForTests(new Date('2099-06-16T13:00:00Z'))
    const { data: run, error: re } = await db().from('agent_runs').insert({ run_type: 'seat:cto', seat: 'cto', status: 'completed', started_at: '2099-06-16T12:00:00Z' }).select('id').single()
    if (re) throw re
    try {
      const row = (agent: string, runId: string | null) => ({ agent, run_id: runId, purpose: 'test', provider: 'claude-code', model: 'sonnet', status: 'ok', cost_usd: 0, created_at: '2099-06-16T12:30:00Z' })
      const { data, error } = await db().from('llm_calls').insert([row('research', run.id), row('cto', run.id), row('content', null)]).select('id')
      if (error) throw error
      ids.push(...data!.map(r => r.id as string))
      const v = await teamView()
      expect(v.bySeat.cto.callsToday).toBe(2)
      expect(v.bySeat.cmo.callsToday).toBe(1)
    } finally {
      await db().from('llm_calls').delete().in('id', ids)
      await db().from('agent_runs').delete().eq('id', run.id)
    }
  })
})

describe('the desk and Team › More render, in plain words', () => {
  const banned = (html: string) => textOf(html).flatMap(t => problems(t).map(p => `"${t}" (${p})`))

  it('Team › More: how we work, no team room or calendar links (3b-4), no org chart', async () => {
    const { default: More } = await import('@/app/(dashboard)/team/more/page')
    const html = renderToStaticMarkup(More())
    expect(html).toContain('How we work together')
    expect(html).not.toContain('href="/room"')
    expect(html).not.toContain('href="/meetings"')
    expect(html).not.toMatch(/Team room/i)
    expect(html).toContain('Myra · Chief of Staff')
    expect(html).not.toContain('Myra · Chief of Staff <span class="text-sm font-normal text-mk-muted">· Chief of Staff')
    expect(html).not.toMatch(/Org chart/i)
    expect(html).not.toMatch(/\bInbox\b|on Home/)
    expect(banned(html)).toEqual([])
  })

  it.each(['cmo', 'chief_of_staff', 'cto'])('the %s desk', async seat => {
    const { default: Desk } = await import('@/app/(dashboard)/team/[seat]/page')
    const html = renderToStaticMarkup(await Desk({ params: Promise.resolve({ seat }) }))
    expect(html).toContain('On the desk')
    expect(html).toMatch(/today: \d+ AI calls?/)
    expect(html).toMatch(/>Ask (Marketing|Myra|Engineering)</)
    // The old desk sent you to the team room; the Ask bar replaces it.
    expect(html).not.toContain('/room')
    expect(banned(html)).toEqual([])
  })
})

