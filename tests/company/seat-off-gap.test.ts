import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import type { ProviderRequest } from '@/lib/llm/types'
import type { RouterOutput } from '@/lib/engine/schemas'
import { decide } from '@/lib/company/router'
import { AS_DRAFT, OWN_IT, draftForGap, gapOptions, recordGap, seatOffKey, unownedText } from '@/lib/company/gaps'
import { newDirective } from './work-helpers'

// Slice 5a-5 (D44): work for a seat that is off becomes a card Myra can draft. The draft is text
// on the card; nothing else is applied.

const part = (seat: string): RouterOutput['parts'][number] => ({
  seat, product: null, task: `TEST seat off: work for ${seat}`, why: 'x', priority: 'normal', due: null, tier: 'standard', checks: ['It is done'], needs: [],
})
const out = (parts: RouterOutput['parts']): RouterOutput => ({ kind: 'route', understanding: 'TEST', record_question: false, parts, clarify: null, unowned: null })
const reg = [{ seat: 'data', owns: ['numbers'], capabilities: ['sql'] }, { seat: 'cmo', owns: ['marketing'], capabilities: ['web'] }]

describe('a part for a seat that is off (pure)', () => {
  it('becomes one seat_off gap; the other parts still run', () => {
    const r = decide(out([part('data')]), { tainted: false, reg, taskSeatKeys: ['cmo'], offSeats: ['data'] })
    expect(r).toMatchObject({ kind: 'unowned', parts: [], gaps: [{ capability: 'seat_off:data', why: 'TEST seat off: work for data' }] })
    expect(r.reason).toBe('Analytics is off. Turn it back on in its room on Team, or have Myra draft it.')
    const both = decide(out([part('data'), part('cmo')]), { tainted: false, reg, taskSeatKeys: ['cmo'], offSeats: ['data'] })
    expect(both.kind).toBe('route')
    expect(both.parts.map(p => p.seat)).toEqual(['cmo'])
    expect(both.gaps.map(g => g.capability)).toEqual(['seat_off:data'])
  })

  it('offers a draft by Myra or owning it; Turn it back on is the seat room\'s switch, named on the card', () => {
    expect(seatOffKey('seat_off:data')).toBe('data')
    expect(seatOffKey('payments')).toBeNull()
    expect(gapOptions('seat_off:data', false).map(o => o.label)).toEqual([AS_DRAFT, OWN_IT])
    expect(unownedText('seat_off:cmo')).toMatch(/^Marketing is off\. Turn it back on/)
  })
})

describe.skipIf(!process.env.MARKOS_TEST_DB_URL)('seat_off cards (test database)', () => {
  let sql: ReturnType<typeof postgres>
  const seen: ProviderRequest[] = []
  const gaps: string[] = []
  beforeAll(() => { sql = postgres(process.env.MARKOS_TEST_DB_URL!, { max: 1, onnotice: () => {} }) })
  afterEach(() => { seen.length = 0; setFakeHandler(() => ({ text: '{}' })) })
  afterAll(async () => {
    await db().from('decisions').delete().in('key', gaps.map(g => `gap:${g}`))
    await db().from('gaps').delete().in('id', gaps)
    await db().from('directives').delete().like('text', 'TEST seat off%')
    await sql.end()
  })

  it('the card\'s question says what unownedText says, for every seat (SQL and TypeScript agree)', async () => {
    // Quality checks and Platform were retired in 7a-1: a retired seat is never "off", so neither is named.
    for (const k of ['gate', 'cmo', 'sales', 'cfo', 'data', 'cpo', 'cto', 'cx', 'support', 'security']) {
      const [row] = await sql`select markos_gap_question(${`seat_off:${k}`}) as q`
      expect(row.q, k).toBe(unownedText(`seat_off:${k}`))
    }
    const [old] = await sql`select markos_gap_question('payments') as q`
    expect(old.q).toBe(unownedText('payments'))
  })

  it('Prepare it as a draft makes one call with no web and no files, and puts a draft on the card; nothing else is made', async () => {
    const ask = await newDirective('TEST seat off: how many sign-ups last week?')
    const gid = await recordGap({ directiveId: ask, capability: 'seat_off:data', why: 'TEST seat off', tainted: false })
    gaps.push(gid)
    setFakeHandler(req => { seen.push(req); return { text: JSON.stringify({ title: 'Sign-ups last week', body: 'Not confirmed: the numbers need the database.' }) } })
    const draft = await draftForGap(gid)
    expect(seen).toHaveLength(1)
    expect(seen[0].grounded).toBeFalsy()
    expect(seen[0].readPaths ?? []).toEqual([])
    expect(seen[0].system).toMatch(/^Analytics is off\. Write a first draft/)
    expect(draft).toContain('Not confirmed')
    expect((await db().from('gaps').select('state, draft').eq('id', gid).single()).data).toMatchObject({ state: 'owned_by_founder', draft })
    expect((await db().from('tasks').select('id').eq('directive_id', ask)).data).toEqual([])
  })

  it('a marked ask refuses one-click drafting', async () => {
    const ask = await newDirective('TEST seat off: a marked ask', { tainted: true })
    const gid = await recordGap({ directiveId: ask, capability: 'seat_off:data', why: 'TEST seat off', tainted: true })
    gaps.push(gid)
    await expect(draftForGap(gid)).rejects.toThrow(/marked/)
    expect(seen).toEqual([])
  })
})
