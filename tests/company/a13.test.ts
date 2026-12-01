import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import type { ProviderRequest } from '@/lib/llm/types'
import { setClockForTests } from '@/lib/utils/clock'
import { writeBrief } from '@/lib/engine/execs/chief-of-staff'
import { BRIEF_PER_DAY, recordBriefDecisions } from '@/lib/company/decisions'
import { parseSourceId, type SourceRef } from '@/lib/company/brief-sources'
import { countMarked } from '../../scripts/dev/count-marked-decisions.mjs'
import { inboxItems } from '@/lib/engine/execs/inbox'

// Slice 5a-3 (A13, D36): each brief decision says which input it follows from, and on a night a
// customer's words fed the brief, one more call made only from clean inputs can bring decisions
// that are not marked. The clock is pinned in 2099 so only this file's rows count for the day.

const T0 = Date.parse('2099-07-01T08:00:00Z')
const at = (minutesAgo: number) => new Date(T0 - minutesAgo * 60_000).toISOString()
const MARKED_WORDS = 'TEST-A13 marked: the customer says invoices arrive twice and wants a refund'
const CX_REPORT = 'TEST-A13 cx report: customers complain about the invoice page'
const CLEAN_REPORT = 'TEST-A13 clean report: sign-ups grew from 40 to 52 this week'
let productId = ''
const nights: string[] = []

const brief = (decisions: Array<Record<string, unknown>>) => ({
  headline: 'TEST-A13 brief', the_one_thing: { product: null, focus: 'x', why: 'y' }, moves: [], top_decisions: decisions,
  overnight: [], per_product: [], risks: [], today_focus: [],
})
const props = (r: ProviderRequest) => Object.keys((r.jsonSchema?.properties ?? {}) as object)
const isClean = (r: ProviderRequest) => props(r).includes('decisions') && !props(r).includes('headline')
const isBrief = (r: ProviderRequest) => props(r).includes('top_decisions')

async function newNight(minutesAgo: number): Promise<string> {
  const { data, error } = await db().from('nights').insert({ status: 'completed', trigger: 'schedule', started_at: at(minutesAgo + 60), finished_at: at(minutesAgo) }).select('id').single()
  if (error) throw error
  nights.push(data.id as string)
  return data.id as string
}
async function reports(nightId: string, withCx: boolean) {
  const rows = [{ night_id: nightId, exec: 'data', product_id: productId, report: { headline: CLEAN_REPORT, insights: [] }, created_at: at(30) }]
  if (withCx) rows.push({ night_id: nightId, exec: 'cx', product_id: productId, report: { headline: CX_REPORT, insights: [] }, created_at: at(30) })
  const { error } = await db().from('exec_reports').insert(rows)
  if (error) throw error
}
const rowsOf = async (nightId: string) => (await db().from('decisions').select('key, question, tainted, source, options, recommendation').eq('night_id', nightId).order('key')).data!

beforeAll(async () => {
  const { data, error } = await db().from('products').insert({ name: 'TEST: a13', url: '', intake_status: 'none', night_enabled: false }).select('id').single()
  if (error) throw error
  productId = data.id as string
})
afterEach(() => {
  setClockForTests(null)
  setFakeHandler(() => ({ text: '{}' }))
})
afterAll(async () => {
  await db().from('decisions').delete().in('night_id', nights)
  await db().from('exec_reports').delete().in('night_id', nights)
  await db().from('tasks').delete().like('task', 'TEST-A13%')
  await db().from('team_messages').delete().eq('content', 'Morning brief is ready: TEST-A13 brief')
  await db().from('nights').delete().in('id', nights)
  await db().from('products').delete().eq('id', productId)
})

describe('source ids (pure)', () => {
  it('reads "[R1]", "R1" and "r1"; anything else is null', () => {
    expect(parseSourceId('[R1]')).toBe('R1')
    expect(parseSourceId(' t2 ')).toBe('T2')
    expect(parseSourceId('G10')).toBe('G10')
    expect(parseSourceId('F1')).toBe('F1')
    for (const x of [null, '', 'none', 'X1', 'R', 'R1 and T2']) expect(parseSourceId(x as string | null)).toBeNull()
  })
})

describe.skipIf(!process.env.MARKOS_TEST_DB_URL)('A13 on the test database', () => {
  it('a night with one marked task and one clean report: the clean decision is unmarked and cites the report; the brief\'s are marked', async () => {
    setClockForTests(T0)
    const nightId = await newNight(20)
    await reports(nightId, true)
    const t = await db().from('tasks').insert({ exec: 'cpo', product_id: productId, task: MARKED_WORDS, result_summary: `${MARKED_WORDS} (done)`, origin: 'cx', tainted: true, taint_kind: 'customer', status: 'done', created_at: at(10) })
    if (t.error) throw t.error
    const seen: ProviderRequest[] = []
    setFakeHandler(req => {
      seen.push(req)
      if (isClean(req)) return { text: JSON.stringify({ decisions: [
        { question: 'TEST-A13 clean: keep the sign-up change?', recommendation: 'Keep it', exec: 'data', product: 'TEST: a13', source: '[R1]' },
        { question: 'TEST-A13 clean: no source', recommendation: 'x', exec: 'data', product: null, source: null },
        { question: 'TEST-A13 clean: unknown source', recommendation: 'x', exec: 'data', product: null, source: 'T9' },
      ] }) }
      if (isBrief(req)) return { text: JSON.stringify(brief([{ question: 'TEST-A13 main: refund policy?', recommendation: 'Write one', exec: 'cpo', product: null, source: 'T1' }])) }
      return { text: '{}' }
    })
    await writeBrief(nightId)
    const rows = await rowsOf(nightId)
    const clean = rows.filter(r => r.question.startsWith('TEST-A13 clean'))
    expect(clean.map(r => r.question)).toEqual(['TEST-A13 clean: keep the sign-up change?'])
    expect(clean[0].tainted).toBe(false)
    expect(clean[0].options).toEqual(['Keep it'])
    expect(clean[0].recommendation).toBe(0)
    const src = clean[0].source as SourceRef
    expect(src).toMatchObject({ id: 'R1', kind: 'report' })
    expect(src.label).toMatch(/Analytics/)
    const main = rows.filter(r => r.question.startsWith('TEST-A13 main'))
    expect(main).toHaveLength(1)
    expect(main[0].tainted).toBe(true)
    // The card says where it came from, and links there.
    const card = (await inboxItems()).find(i => i.title === 'TEST-A13 clean: keep the sign-up change?')!
    expect(card.source).toEqual({ label: src.label, href: '/team/data' })
    expect(card.tainted).toBe(false)

    // The clean call saw no marked text: not the task's words, not its placeholder, not the cx report.
    const cleanReq = seen.filter(isClean)
    expect(cleanReq).toHaveLength(1)
    const text = `${cleanReq[0].system}\n${cleanReq[0].prompt}`
    expect(text).not.toContain('TEST-A13 marked')
    expect(text).not.toContain('invoices arrive twice')
    expect(text).not.toContain(CX_REPORT)
    expect(text).not.toMatch(/from a customer|customer’s words|marked/i)
    expect(text).toContain(CLEAN_REPORT)
    // The brief itself names every input by id.
    expect(seen.find(isBrief)!.prompt).toMatch(/\[R1\]/)
    expect(seen.find(isBrief)!.prompt).toMatch(/\[T1\]/)
  })

  it('a refused clean call leaves the night as it was; a clean night makes no clean call', async () => {
    setClockForTests(T0 + 86400_000)
    const marked = await newNight(20 - 1440)
    await reports(marked, true)
    setFakeHandler(req => {
      if (isClean(req)) throw new Error('refused')
      if (isBrief(req)) return { text: JSON.stringify(brief([{ question: 'TEST-A13 day2 main', recommendation: 'Do it', exec: 'data', product: null, source: 'R1' }])) }
      return { text: '{}' }
    })
    await writeBrief(marked)
    const rows = await rowsOf(marked)
    expect(rows.map(r => [r.question, r.tainted])).toEqual([['TEST-A13 day2 main', true]])
    expect((rows[0].source as SourceRef).kind).toBe('report')

    setClockForTests(T0 + 2 * 86400_000)
    const clean = await newNight(20 - 2880)
    await reports(clean, false)
    let cleanCalls = 0
    setFakeHandler(req => {
      if (isClean(req)) { cleanCalls++; return { text: JSON.stringify({ decisions: [] }) } }
      if (isBrief(req)) return { text: JSON.stringify(brief([{ question: 'TEST-A13 day3 main', recommendation: 'Do it', exec: 'data', product: null, source: 'R1' }])) }
      return { text: '{}' }
    })
    await writeBrief(clean)
    expect(cleanCalls).toBe(0)
    const r3 = await rowsOf(clean)
    expect(r3.map(r => [r.question, r.tainted])).toEqual([['TEST-A13 day3 main', false]])
    expect((r3[0].source as SourceRef).id).toBe('R1')
  })

  it('never more than 3 brief decisions in a day: clean ones first, the marked ones fill the rest', async () => {
    setClockForTests(T0 + 3 * 86400_000)
    const nightId = await newNight(20 - 4320)
    const sources = { R1: { id: 'R1', kind: 'report' as const, row: null, label: 'Analytics’ report', marked: false } }
    const n = await recordBriefDecisions(nightId, brief([1, 2, 3].map(i => ({ question: `TEST-A13 marked ${i}`, recommendation: 'x', exec: 'data', product: null, source: 'R1' }))) as never, {
      tainted: true, sources,
      clean: [1, 2].map(i => ({ question: `TEST-A13 clean ${i}`, recommendation: 'y', exec: 'data' as const, product: null, source: sources.R1 })),
    })
    expect(n).toBe(BRIEF_PER_DAY)
    const rows = await rowsOf(nightId)
    expect(rows.map(r => [r.question, r.tainted]).sort()).toEqual([['TEST-A13 clean 1', false], ['TEST-A13 clean 2', false], ['TEST-A13 marked 1', true]])
  })

  it('the A13 count, on a scripted marked week, shows clean decisions appearing', async () => {
    const week: string[] = []
    for (let d = 0; d < 7; d++) {
      setClockForTests(T0 + (10 + d) * 86400_000)
      const nightId = await newNight(20 - (10 + d) * 1440)
      week.push(nightId)
      const markedNight = d % 2 === 0
      const sources = { R1: { id: 'R1', kind: 'report' as const, row: null, label: 'Analytics’ report', marked: false } }
      await recordBriefDecisions(nightId, brief([{ question: `TEST-A13 week ${d} main`, recommendation: 'x', exec: 'data', product: null, source: 'R1' }]) as never, {
        tainted: markedNight, sources,
        clean: markedNight ? [{ question: `TEST-A13 week ${d} clean`, recommendation: 'y', exec: 'data', product: null, source: sources.R1 }] : [],
      })
    }
    const rows = (await db().from('decisions').select('night_id, tainted, source').eq('kind', 'brief').in('night_id', week)).data!
    const c = countMarked(rows)
    expect(c.nights).toBe(7)
    expect(c.markedNights).toBe(4)
    // Every marked night still brings a decision with one-click Approve.
    expect(c.allMarkedNights).toBe(0)
    expect(c.unmarked).toBe(7)
    expect(c.withSource).toBe(c.decisions)
    expect(c.cleanOnMarkedNights).toBe(4)
  })
})
