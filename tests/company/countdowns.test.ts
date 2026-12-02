import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { setClockForTests } from '@/lib/utils/clock'
import { inboxItems } from '@/lib/engine/execs/inbox'
import { answer, nightCountdowns, recordClarify, recordQuestion, withdrawLabel, CAP_OPEN, WITHDRAWN_TEXT, DecisionError } from '@/lib/company/decisions'
import { askState } from '@/lib/ui/asks'
import { POST as presencePOST } from '@/app/api/presence/route'
import { POST as needsYouPOST } from '@/app/api/needs-you/route'
import { startNight } from '@/lib/engine/execs/night'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import { ProviderError } from '@/lib/llm/types'
import { endAway, setAway } from '@/lib/company/controls'
import { resetControls } from './controls-helpers'
import { newProduct } from './work-helpers'
import { readSource } from '../source'

// Slice 4b-5 (D7, F4): countdowns you can see. An unanswered clarify, question or gap card is
// withdrawn after 7 days, only after its chip was shown during a visit, a later visit came, and a
// full night ran. The clock is pinned (2101), so these decisions are the newest in the database.

const DAY = 86400_000
const T0 = new Date(2101, 0, 5, 10, 0, 0).getTime()
const at = (days: number) => setClockForTests(T0 + days * DAY)
const asks: string[] = []
const nights: string[] = []
let productId = ''

async function newAsk(text: string, status = 'needs_clarity') {
  const { data, error } = await db().from('directives').insert({ text, status, origin: 'founder', clarify: status === 'needs_clarity' ? 'Which one?' : null }).select('id').single()
  if (error) throw error
  asks.push(data.id)
  return data.id as string
}
async function clarify(text: string) {
  at(0)
  const ask = await newAsk(text)
  const id = (await recordClarify(ask, { question: `${text}: which one?`, options: ['A', 'B'], tainted: false }))!
  return { ask, id }
}
const row = async (id: string) => (await db().from('decisions').select('state, withdraw_at, countdown_shown_at, kept_at').eq('id', id).single()).data!
const presence = (body: unknown) => presencePOST(new NextRequest('http://localhost/api/presence', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
const keep = (id: string) => needsYouPOST(new NextRequest('http://localhost/api/needs-you', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: `decision:${id}`, verb: 'keep' }) }))
const itemOf = async (id: string) => (await inboxItems()).find(i => i.decisionId === id)

beforeAll(async () => {
  await resetControls()
  productId = await newProduct('TEST countdowns')
})
afterEach(async () => { await resetControls() })
afterAll(async () => {
  await db().from('decisions').delete().like('question', 'TEST: countdowns%')
  if (asks.length) await db().from('directives').delete().in('id', asks)
  if (nights.length) await db().from('nights').delete().in('id', nights)
  await db().from('products').delete().eq('id', productId)
  await resetControls()
})

describe('the countdown', () => {
  it('a new question gets 7 days; brief decisions and health cards get none', async () => {
    const { id } = await clarify('TEST: countdowns seven days')
    expect(Date.parse((await row(id)).withdraw_at as string)).toBe(T0 + 7 * DAY)
    const { data: h } = await db().from('decisions').insert({ key: 'health:model:TEST-countdowns', kind: 'health', question: 'TEST: countdowns health', options: [], created_at: new Date(T0).toISOString() }).select('withdraw_at').single()
    expect(h!.withdraw_at).toBeNull()
    await db().from('decisions').delete().eq('key', 'health:model:TEST-countdowns')
  })

  it('the chip appears on day 4, not before', async () => {
    const { id } = await clarify('TEST: countdowns chip')
    at(3.9)
    expect((await itemOf(id))?.countdown).toBeUndefined()
    at(4)
    expect((await itemOf(id))?.countdown).toEqual({ label: withdrawLabel(new Date(T0 + 7 * DAY).toISOString()), kept: false })
    expect(withdrawLabel(new Date(2101, 0, 12, 10).toISOString())).toBe('Withdraws Wed 12 Jan')
    // Rendering never stamps it.
    expect((await row(id)).countdown_shown_at).toBeNull()
  })

  it('the night after day 7 withdraws it only when the chip was shown during a visit and a later visit came', async () => {
    const { ask, id } = await clarify('TEST: countdowns withdraw')
    // Never shown: day 8's night leaves it.
    at(8)
    await nightCountdowns()
    expect((await row(id)).state).toBe('open')
    // Shown on day 8's visit: the visit that showed it isn't the later one.
    await presence({ path: '/today', countdowns: [id] })
    expect((await row(id)).countdown_shown_at).not.toBeNull()
    at(8.5)
    await nightCountdowns()
    expect((await row(id)).state).toBe('open')
    // A later visit, then a night: withdrawn, and its ask reads Couldn't do it.
    at(9)
    await presence({ path: '/asks' })
    at(9.5)
    expect(await nightCountdowns()).toMatchObject({ withdrawn: 1 })
    expect((await row(id)).state).toBe('withdrawn')
    const { data: d } = await db().from('directives').select('status, clarify, error_message').eq('id', ask).single()
    expect(askState(d as never, []).word).toBe("Couldn't do it")
    expect(askState(d as never, []).reason).toBe(WITHDRAWN_TEXT)
    expect(await itemOf(id)).toBeUndefined()
  })

  it('a chip id in the visit is stamped only when its chip is due', async () => {
    const { id } = await clarify('TEST: countdowns early stamp')
    at(1)
    await presence({ path: '/today', countdowns: [id, 'not-an-id'] })
    expect((await row(id)).countdown_shown_at).toBeNull()
  })

  it('Keep it moves the date 7 days on, clears the seen mark, and works once', async () => {
    const { id } = await clarify('TEST: countdowns keep')
    at(5)
    await presence({ path: '/today', countdowns: [id] })
    const res = await keep(id)
    expect(res.status).toBe(200)
    const r = await row(id)
    expect(Date.parse(r.withdraw_at as string)).toBe(T0 + 12 * DAY)
    expect(r.countdown_shown_at).toBeNull()
    expect(r.kept_at).not.toBeNull()
    expect((await itemOf(id))?.countdown).toBeUndefined()
    at(9)
    expect((await itemOf(id))?.countdown).toEqual({ label: withdrawLabel(new Date(T0 + 12 * DAY).toISOString()), kept: true })
    expect((await keep(id)).status).toBe(400)
    await expect(answer(id, 'keep')).rejects.toBeInstanceOf(DecisionError)
  })

  it('past 9 open decisions, the lowest-ranked one that isn’t a gap card gets 3 days', async () => {
    at(0)
    const { count } = await db().from('decisions').select('id', { count: 'exact', head: true }).in('state', ['open', 'not_now']).not('kind', 'in', '(hire,trial)')
    const made: string[] = []
    for (let i = 0; i < Math.max(1, CAP_OPEN + 1 - (count ?? 0)); i++) {
      at(i / 1000)
      const ask = await newAsk(`TEST: countdowns cap ${i}`, 'routed')
      made.push((await recordQuestion(ask, `TEST: countdowns cap question ${i}?`, 'cmo'))!)
    }
    at(1)
    await nightCountdowns()
    const last = await row(made[made.length - 1])
    expect(Date.parse(last.withdraw_at as string)).toBe(T0 + 4 * DAY)
    // The chip is due at once.
    expect((await itemOf(made[made.length - 1]))?.countdown).toBeDefined()
    if (made.length > 1) expect(Date.parse((await row(made[0])).withdraw_at as string)).toBe(T0 + 7 * DAY)
    for (const m of made) await db().from('decisions').update({ state: 'declined' }).eq('id', m)
  })

  it('the cap never cuts short one you pressed Keep it on; the next lowest gets the 3 days (review 4b)', async () => {
    at(0)
    const { count } = await db().from('decisions').select('id', { count: 'exact', head: true }).in('state', ['open', 'not_now']).not('kind', 'in', '(hire,trial)')
    const made: string[] = []
    for (let i = 0; i < Math.max(2, CAP_OPEN + 1 - (count ?? 0)); i++) {
      at(i / 1000)
      const ask = await newAsk(`TEST: countdowns kept cap ${i}`, 'routed')
      made.push((await recordQuestion(ask, `TEST: countdowns kept cap question ${i}?`, 'cmo'))!)
    }
    // The lowest-ranked (the newest) was kept: 7 more days from day 0.5.
    at(0.5)
    const kept = made[made.length - 1]
    await db().from('decisions').update({ kept_at: new Date(T0 + 0.5 * DAY).toISOString(), withdraw_at: new Date(T0 + 7.5 * DAY).toISOString() }).eq('id', kept)
    at(1)
    await nightCountdowns()
    expect(Date.parse((await row(kept)).withdraw_at as string)).toBe(T0 + 7.5 * DAY)
    expect(Date.parse((await row(made[made.length - 2])).withdraw_at as string)).toBe(T0 + 4 * DAY)
    for (const m of made) await db().from('decisions').update({ state: 'declined' }).eq('id', m)
  })
})

describe('at upgrade', () => {
  it('a question already older than 7 days gets a real countdown: at least 3 days from now, never withdrawn at once', async () => {
    setClockForTests(null)
    const ask = await newAsk('TEST: countdowns old question')
    const { data, error } = await db().from('decisions').insert({
      key: `clarify:${ask}`, kind: 'clarify', directive_id: ask, question: 'TEST: countdowns old question?', options: ['A', 'B'],
      created_at: new Date(Date.now() - 20 * DAY).toISOString(),
    }).select('id').single()
    if (error) throw error
    // As the row was before this step: no countdown at all.
    await db().from('decisions').update({ withdraw_at: null }).eq('id', data.id)
    await db().rpc('markos_backfill_countdowns')
    const r = await row(data.id)
    expect(Date.parse(r.withdraw_at as string)).toBeGreaterThanOrEqual(Date.now() + 3 * DAY - 60_000)
    // Its chip shows at once, and a night now withdraws nothing.
    expect((await itemOf(data.id))?.countdown).toBeDefined()
    await nightCountdowns()
    expect((await row(data.id)).state).toBe('open')
    await db().from('decisions').delete().eq('id', data.id)
  })
})

describe('on real nights', () => {
  beforeAll(() => setFakeHandler(() => { throw new ProviderError('Ollama isn’t running at http://127.0.0.1:11434', 'bad_request') }))
  async function finished(id: string) {
    for (let i = 0; i < 600; i++) {
      const { data } = await db().from('nights').select('status').eq('id', id).single()
      if (data && data.status !== 'running') return
      await new Promise(r => setTimeout(r, 200))
    }
    throw new Error('the night never finished')
  }

  it('an Away week withdraws nothing; the full night after it does', async () => {
    const { id } = await clarify('TEST: countdowns away')
    at(5)
    await presence({ path: '/today', countdowns: [id] })
    at(6)
    await presence({ path: '/today' })
    await setAway(new Date(T0 + 14 * DAY).toISOString())
    for (const day of [8, 10, 12]) {
      at(day)
      const n = await startNight('schedule', { onlyProducts: [productId], countdowns: true })
      nights.push(n)
      await finished(n)
      expect((await row(id)).state).toBe('open')
    }
    // Back (the founder's visits stay recorded): a full night withdraws it.
    await endAway()
    at(15)
    const n = await startNight('manual', { onlyProducts: [productId], countdowns: true })
    nights.push(n)
    await finished(n)
    expect((await row(id)).state).toBe('withdrawn')
  }, 180_000)
})

describe('the source (F4)', () => {
  it('no default applies by itself: the withdrawal sets no answer and makes no ask', () => {
    const src = readSource('lib/company/decisions.ts')
    const body = (name: string) => { const i = src.indexOf(`export async function ${name}(`); return src.slice(i, src.indexOf('\n}\n', i)) }
    for (const fn of ['nightCountdowns', 'stampCountdowns']) {
      expect(body(fn), fn).not.toMatch(/answered_by|submitAsk|origin: 'decision'/)
    }
    // An ask with origin 'decision' is made only inside answer() (and answerGap), the founder's click.
    const asks = [...src.matchAll(/origin: 'decision'/g)].map(m => m.index!)
    const handler = src.indexOf('export async function answer(')
    expect(asks.every(i => i > handler)).toBe(true)
    const night = readSource('lib/engine/execs/night.ts')
    expect(night).toMatch(/nightCountdowns\(/)
  })
})
