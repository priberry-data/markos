import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import type { ProviderRequest } from '@/lib/llm/types'
import { dataEnvVar } from '@/lib/engine/execs/data'
import { MARKER_DAYS, asOfDay, draftScorecard, errorText, firstNumber, pastWatchOut, rerunScorecards, scorecardExceptions, scorecardRows, scorecardStatus } from '@/lib/company/scorecard'
import postgres from 'postgres'
import { answerNeedsYou } from '@/lib/company/needs-you'
import { inboxItems } from '@/lib/engine/execs/inbox'
import { WeekSummary } from '@/components/week/week'
import { readWeek, weekView } from '@/lib/company/week'
import { readSource } from '../source'
import { clearLeftovers, markLeftovers, type Mark } from '../leftovers'
import path from 'node:path'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {}, back: () => {}, prefetch: () => {} }),
  usePathname: () => '/what-happened/week',
  useSearchParams: () => new URLSearchParams(),
  redirect: () => { throw new Error('redirect') },
  notFound: () => { throw new Error('notFound') },
}))

// The scorecard (Slice 6a-5, D84; SLICE5 D53). The "founder's database" here is the test database
// itself, reached read only through data.ts, exactly as a real connection is.

const repo = path.resolve(__dirname, '../..')
const NAME = 'TEST scorecard'
const OTHER = 'TEST scorecard other'
const THIRD = 'TEST scorecard third'
const started = new Date(Date.now() - 1000).toISOString()
let productId = ''
let otherId = ''
let thirdId = ''
let calls = 0
let draft: unknown = { rows: [] }

function fake(req: ProviderRequest) {
  calls++
  const props = Object.keys((req.jsonSchema?.properties ?? {}) as object)
  if (props.includes('rows')) return { text: JSON.stringify(draft) }
  return { text: '{}' }
}

beforeAll(async () => {
  setFakeHandler(fake)
  for (const name of [NAME, OTHER, THIRD]) {
    const { data, error } = await db().from('products').insert({ name, status: 'active', url: '', intake_status: 'none', night_enabled: false }).select('id').single()
    if (error) throw error
    if (name === NAME) productId = data.id as string
    else if (name === OTHER) otherId = data.id as string
    else thirdId = data.id as string
    process.env[dataEnvVar(name)] = process.env.MARKOS_TEST_DB_URL
  }
})

afterAll(async () => {
  for (const name of [NAME, OTHER, THIRD]) delete process.env[dataEnvVar(name)]
  await db().from('llm_calls').delete().eq('purpose', 'scorecard draft').gte('created_at', started)
  await db().from('products').delete().in('id', [productId, otherId, thirdId])
})

describe('the scorecard', () => {
  it('pure parts: the first number, and which side of the watch-out line is worse', () => {
    expect(firstNumber([{ value: 12 }])).toBe(12)
    expect(firstNumber([{ n: '7' }])).toBe(7)
    expect(firstNumber([{ n: BigInt(3) }])).toBe(3)
    expect(firstNumber([{ s: 'abc' }])).toBeNull()
    expect(firstNumber([])).toBeNull()
    expect(pastWatchOut(10, 100, 20)).toBe(true) // higher is better: below the line
    expect(pastWatchOut(30, 100, 20)).toBe(false)
    expect(pastWatchOut(12, 5, 10)).toBe(true) // the target under the line: lower is better
    expect(pastWatchOut(7, 5, 10)).toBe(false)
    expect(pastWatchOut(null, 5, 10)).toBe(false)
    expect(pastWatchOut(1, null, null)).toBe(false)
  })

  it('drafting makes one AI call and saves only read-only queries that give a number; nothing reruns before Approve', async () => {
    draft = { rows: [
      { label: 'TEST products', sql: 'select count(*) from products', weekly_target: 100000, watch_out: 50000 },
      { label: 'TEST a write', sql: 'delete from products', weekly_target: null, watch_out: null },
      { label: 'TEST two statements', sql: 'select 1; select 2', weekly_target: null, watch_out: null },
      { label: 'TEST not a number', sql: "select 'abc'::text as x", weekly_target: null, watch_out: null },
      { label: 'TEST seven', sql: 'select 7 as n', weekly_target: 5, watch_out: 10 },
      { label: 'TEST sixth', sql: 'select 6', weekly_target: null, watch_out: null },
    ] }
    calls = 0
    expect(await draftScorecard(productId)).toBe(2)
    expect(calls).toBe(1)
    const { data: rows } = await db().from('scorecard_rows').select('label, sql, owner, kind, approved_at, last_run_at').eq('product_id', productId).order('label')
    expect(rows!.map(r => r.label)).toEqual(['TEST products', 'TEST seven'])
    expect(rows!.every(r => r.approved_at === null && r.owner === 'data' && r.kind === 'sql')).toBe(true)
    // Once a product has rows, no second draft (and no call).
    calls = 0
    expect(await draftScorecard(productId)).toBe(0)
    expect(calls).toBe(0)
    // Nothing reruns before your click.
    await rerunScorecards()
    const { data: after } = await db().from('scorecard_rows').select('last_run_at').eq('product_id', productId)
    expect(after!.every(r => r.last_run_at === null)).toBe(true)
    // One card in Needs you, labels and lines only.
    const card = (await inboxItems()).find(i => i.key === `scorecard-${productId}`)!
    expect(card.kind).toBe('scorecard')
    expect(card.title).toBe('Analytics suggests 2 numbers to watch each week')
    expect(card.lines).toEqual(['TEST products · target 100000 · watch-out line 50000', 'TEST seven · target 5 · watch-out line 10'])
  })

  it('Approve starts the nightly rerun, which makes no AI call; a number past its line is on the Monday page', async () => {
    expect(await answerNeedsYou({ key: `scorecard-${productId}`, verb: 'not_now' }).catch(e => e.message)).toBe('This item can’t take that answer')
    expect(await answerNeedsYou({ key: `scorecard-${productId}`, verb: 'approve' })).toEqual({ ok: true })
    expect((await inboxItems()).some(i => i.key === `scorecard-${productId}`)).toBe(false)
    calls = 0
    const { count: before } = await db().from('llm_calls').select('id', { count: 'exact', head: true }).gte('created_at', started)
    expect(await rerunScorecards()).toBeGreaterThanOrEqual(2)
    expect(calls).toBe(0)
    const { count: afterCalls } = await db().from('llm_calls').select('id', { count: 'exact', head: true }).gte('created_at', started)
    expect(afterCalls).toBe(before)
    const { data: rows } = await db().from('scorecard_rows').select('label, last_value, last_error').eq('product_id', productId).order('label')
    expect(rows!.map(r => r.last_error)).toEqual([null, null])
    expect(Number(rows![1].last_value)).toBe(7)
    const products = Number(rows![0].last_value)
    expect(products).toBeGreaterThan(0)

    const mine = (await scorecardRows()).filter(r => r.product === NAME)
    const lines = scorecardExceptions(mine)
    const ran = mine.find(r => r.label === 'TEST products')!.at!
    expect(lines).toEqual([`${NAME} · TEST products: ${products} (watch-out line 50000, target 100000) · as of ${asOfDay(ran)}`])
    // On the page, from the view (numbers only).
    const base = weekView({
      now: Date.now(), firstNightAt: null, asks: { done: 0, couldnt: 0 }, drafts: { approved: 0, rejected: 0 }, calls: [], minutes: [], goals: [], nights: [],
      trips: [], couldnt: [], flags: [], customers: { notes: 0, pains: 0, requests: 0, bugs: 0 }, toSolve: [], repeats: [], seatDrafts: [], products: [], scorecard: mine,
    })
    expect(base.exceptions).toEqual(lines)
    const html = renderToStaticMarkup(createElement(WeekSummary, { week: base }))
    expect(html).toContain('Numbers past their watch-out line')
    expect(html).toContain(lines[0])
    expect(renderToStaticMarkup(createElement(WeekSummary, { week: base, compact: true }))).toContain(lines[0])
    // The Monday page shows only numbers read this week: one last read 10 days ago isn't current.
    const named = (w: { exceptions: string[] }) => w.exceptions.filter(l => l.startsWith(`${NAME} ·`))
    expect(named(await readWeek())).toEqual(lines)
    await db().from('scorecard_rows').update({ last_run_at: new Date(Date.now() - 10 * 86400_000).toISOString() }).eq('product_id', productId)
    expect(named(await readWeek())).toEqual([])
    expect((await scorecardRows({ since: new Date(Date.now() - 7 * 86400_000).toISOString(), until: new Date().toISOString() })).some(r => r.product === NAME)).toBe(false)
    // An unconnected database says so instead of a number.
    delete process.env[dataEnvVar(NAME)]
    await rerunScorecards()
    process.env[dataEnvVar(NAME)] = process.env.MARKOS_TEST_DB_URL
    const { data: gone } = await db().from('scorecard_rows').select('last_value, last_error').eq('product_id', productId)
    expect(gone!.every(r => r.last_value === null && r.last_error === 'The database isn’t connected')).toBe(true)
  })

  it('No keeps the drafts out of sight and stops a new draft', async () => {
    draft = { rows: [{ label: 'TEST other', sql: 'select 1', weekly_target: null, watch_out: null }] }
    expect(await draftScorecard(otherId)).toBe(1)
    expect(await answerNeedsYou({ key: `scorecard-${otherId}`, verb: 'no' })).toEqual({ ok: true })
    expect((await inboxItems()).some(i => i.key === `scorecard-${otherId}`)).toBe(false)
    calls = 0
    expect(await draftScorecard(otherId)).toBe(0)
    expect(calls).toBe(0)
    expect((await scorecardRows()).some(r => r.product === OTHER)).toBe(false)
  })

  it('the table refuses a write statement even past the code check, and only data.ts reruns saved SQL', async () => {
    const bad = await db().from('scorecard_rows').insert({ product_id: productId, label: 'TEST bad', sql: 'delete from products', owner: 'data', created_at: new Date().toISOString() })
    expect(bad.error).not.toBeNull()
    const two = await db().from('scorecard_rows').insert({ product_id: productId, label: 'TEST bad', sql: 'select 1; delete from products', owner: 'data', created_at: new Date().toISOString() })
    expect(two.error).not.toBeNull()
    const src = readSource(path.join(repo, 'lib/company/scorecard.ts'))
    expect(src).not.toMatch(/\.unsafe\(|postgres\(/)
    // The night: the draft inside the Data step's scope; the rerun only on a full night, never Paused or Away.
    const night = readSource(path.join(repo, 'lib/engine/execs/night.ts'))
    expect(night).toMatch(/draftScorecard\(c\.id, signal\)[\s\S]{0,400}\}, 'data'\)/)
    // Its one call is Analytics' (agent 'data'), so that seat's limit and turn-off cover it.
    expect(src).toMatch(/generateObject\(\{ agent: 'data' as const, productId, signal \}/)
    expect(night).toMatch(/if \(\(!scoped \|\| opts\.scorecard\) && !signal\.aborted && !opts\.small\) \{\s*const \{ fullNight \} = await import\('@\/lib\/company\/breaker'\)\s*if \(fullNight\(log\)\) \{\s*const \{ rerunScorecards \}/)
  })

  describe('review fixes (6a review)', () => {
    const clear = () => db().from('scorecard_rows').delete().eq('product_id', thirdId)
    let leftovers: Mark
    beforeAll(async () => { leftovers = await markLeftovers() })
    afterEach(async () => { await clear() })
    afterAll(async () => { await clearLeftovers(leftovers) })

    it('a draft whose queries are all unusable leaves one marker, so the next night makes no AI call; no card, and Approve finds nothing', async () => {
      draft = { rows: [{ label: 'TEST a write', sql: 'delete from products', weekly_target: null, watch_out: null }, { label: 'TEST text', sql: "select 'abc'::text", weekly_target: null, watch_out: null }] }
      calls = 0
      expect(await draftScorecard(thirdId)).toBe(0)
      expect(calls).toBe(1)
      const { data: rows } = await db().from('scorecard_rows').select('kind, label, sql, approved_at').eq('product_id', thirdId)
      expect(rows).toEqual([{ kind: 'none', label: 'Drafted, nothing usable', sql: null, approved_at: null }])
      calls = 0
      expect(await draftScorecard(thirdId)).toBe(0)
      expect(calls).toBe(0)
      expect((await inboxItems()).some(i => i.key === `scorecard-${thirdId}`)).toBe(false)
      expect(await answerNeedsYou({ key: `scorecard-${thirdId}`, verb: 'approve' }).catch(e => e.message)).toBe('Those numbers are gone')
      await rerunScorecards()
      expect((await db().from('scorecard_rows').select('last_run_at').eq('product_id', thirdId)).data).toEqual([{ last_run_at: null }])
    })

    it('W2: a marker older than 14 days is removed and the night drafts again; a younger one still holds', async () => {
      const at = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()
      await db().from('scorecard_rows').insert({ product_id: thirdId, kind: 'none', label: 'Drafted, nothing usable', owner: 'data', created_at: at(MARKER_DAYS - 1) })
      draft = { rows: [{ label: 'TEST fresh', sql: 'select 5 as n', weekly_target: null, watch_out: null }] }
      calls = 0
      expect(await draftScorecard(thirdId)).toBe(0)
      expect(calls).toBe(0)
      await clear()
      await db().from('scorecard_rows').insert({ product_id: thirdId, kind: 'none', label: 'Drafted, nothing usable', owner: 'data', created_at: at(MARKER_DAYS + 1) })
      expect(await draftScorecard(thirdId)).toBe(1)
      expect(calls).toBe(1)
      const { data: rows } = await db().from('scorecard_rows').select('kind, label').eq('product_id', thirdId)
      expect(rows).toEqual([{ kind: 'sql', label: 'TEST fresh' }])
    })

    it('"select(1)" fails checkQuery as it fails the table, so it never loses the rest of the draft', async () => {
      draft = { rows: [{ label: 'TEST paren', sql: 'select(1)', weekly_target: null, watch_out: null }, { label: 'TEST three', sql: 'select 3 as n', weekly_target: null, watch_out: null }] }
      expect(await draftScorecard(thirdId)).toBe(1)
      const { data: rows } = await db().from('scorecard_rows').select('label').eq('product_id', thirdId)
      expect(rows!.map(r => r.label)).toEqual(['TEST three'])
    })

    it('a row the table refuses is skipped, never the whole draft', async () => {
      const sql = postgres(process.env.MARKOS_TEST_DB_URL!, { max: 1, onnotice: () => {} })
      await sql`alter table scorecard_rows add constraint test_refuse_label check (label <> 'TEST refused')`
      try {
        draft = { rows: [{ label: 'TEST refused', sql: 'select 1 as n', weekly_target: null, watch_out: null }, { label: 'TEST kept', sql: 'select 2 as n', weekly_target: null, watch_out: null }] }
        expect(await draftScorecard(thirdId)).toBe(1)
        const { data: rows } = await db().from('scorecard_rows').select('label').eq('product_id', thirdId)
        expect(rows!.map(r => r.label)).toEqual(['TEST kept'])
      } finally {
        await sql`alter table scorecard_rows drop constraint if exists test_refuse_label`
        await sql.end()
      }
    })

    it('Approve twice: the second click is already answered, not a 404', async () => {
      draft = { rows: [{ label: 'TEST four', sql: 'select 4 as n', weekly_target: null, watch_out: null }] }
      expect(await draftScorecard(thirdId)).toBe(1)
      expect(await answerNeedsYou({ key: `scorecard-${thirdId}`, verb: 'approve' })).toEqual({ ok: true })
      expect(await answerNeedsYou({ key: `scorecard-${thirdId}`, verb: 'approve' })).toEqual({ ok: true, already: true })
      expect(await answerNeedsYou({ key: `scorecard-${thirdId}`, verb: 'no' })).toEqual({ ok: true, already: true })
    })

    it('Watch, then draft, then Approve: a watched GitHub or Stripe number never stops Analytics’ draft or answers it (review 6b)', async () => {
      const { watchMetric } = await import('@/lib/company/connectors/snapshots')
      await db().from('scorecard_rows').delete().eq('product_id', otherId)
      await watchMetric(otherId, 'stripe_mrr_usd')
      draft = { rows: [{ label: 'TEST eight', sql: 'select 8 as n', weekly_target: null, watch_out: null }] }
      calls = 0
      expect(await draftScorecard(otherId)).toBe(1)
      expect(calls).toBe(1)
      // A No on the card before Approve is not "already": the watched row is no answer.
      const { scorecardAnswered } = await import('@/lib/company/scorecard')
      expect(await scorecardAnswered(otherId)).toBe(false)
      expect(await answerNeedsYou({ key: `scorecard-${otherId}`, verb: 'approve' })).toEqual({ ok: true })
      const { data } = await db().from('scorecard_rows').select('kind, approved_at').eq('product_id', otherId).order('kind')
      expect(data!.map(r => [r.kind, r.approved_at !== null])).toEqual([['connector', true], ['sql', true]])
    })

    it('Analytics’ room shows each approved number’s last error, with no login from a connection string', async () => {
      draft = { rows: [{ label: 'TEST five', sql: 'select 5 as n', weekly_target: null, watch_out: null }] }
      expect(await draftScorecard(thirdId)).toBe(1)
      await answerNeedsYou({ key: `scorecard-${thirdId}`, verb: 'approve' })
      await db().from('scorecard_rows').update({ last_error: 'could not connect to postgres://reader:TESTpw123@db.example.test/app', last_run_at: new Date().toISOString() }).eq('product_id', thirdId)
      const mine = (await scorecardStatus()).find(r => r.product === THIRD)!
      expect(mine.label).toBe('TEST five')
      expect(mine.error).toBe('could not connect to postgres://[hidden]@db.example.test/app')
      expect(errorText('plain failure')).toBe('plain failure')
      const page = readSource(path.join(repo, 'app/(dashboard)/team/[seat]/page.tsx'))
      expect(page).toMatch(/const numbers = seat === 'data' \? await scorecardStatus\(\) : \[\]/)
      expect(page).toMatch(/What went wrong: \{n\.error\}/)
    })
  })
})
