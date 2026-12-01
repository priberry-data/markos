import { readFileSync } from 'node:fs'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { startNight } from '@/lib/engine/execs/night'
import { createTasks } from '@/lib/engine/execs/tasks'
import { inboxItems } from '@/lib/engine/execs/inbox'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import { ProviderError, type ProviderRequest } from '@/lib/llm/types'
import { setClockForTests } from '@/lib/utils/clock'
import { isWaking } from '@/lib/company/wakes'
import { isJobRunning } from '@/lib/utils/jobs'
import { submitAsk } from '@/lib/company/router'
import { registry } from '@/lib/company/registry'
import { TRIPPED_TEXT, isTaskSeat, listSeats, tripSeat } from '@/lib/company/seats'
import { modelQuestion, seatStreaks, tripQuestion, twoNightsLine, unusableModels } from '@/lib/company/breaker'
import { pause, resume } from '@/lib/company/controls'
import type { LogEntry } from '@/lib/engine/execs/night'
import { POST as modelsPOST } from '@/app/api/settings/models/route'
import { resetControls } from './controls-helpers'
import { TASK, newDirective, newProduct, taskIn } from './work-helpers'

// Slice 4b-4 (F8): the seat breaker and the model card, on real (scripted) nights. A seat whose
// work came back with nothing usable three nights running is turned off until the founder turns it
// back on (the full-size Test first). Faults that are the AI provider's never count, and unusable
// answers from one model bring one card that blames no seat. The nights are dated 2100, so they
// are the newest in the shared test database.

const NIGHT_PROMPT = 'TEST: breaker'
let productId = ''
let otherProduct = ''
const nights: string[] = []
const asks: string[] = []

/** The clock at 23:00 on 1, 2, 3 ... March 2100, running on from there. */
function atNight(day: number) {
  const base = new Date(2100, 2, day, 23, 0, 0, 0).getTime()
  const from = Date.now()
  setClockForTests(() => base + (Date.now() - from))
}

/**
 * The night's AI: a task named "TEST: breaker ..." answers per `tasks`; everything else (reports,
 * marketing, the brief) is a provider failure, which never counts against a seat.
 */
type TaskAnswer = 'empty' | 'invalid' | 'provider' | 'ok'
let tasks: TaskAnswer = 'empty'
let testAnswer: 'pass' | 'fail' = 'pass'
const props = (req: ProviderRequest) => Object.keys((req.jsonSchema?.properties ?? {}) as object)
function fake(req: ProviderRequest) {
  if (props(req).includes('record_question')) return { text: JSON.stringify(route) }
  if (req.prompt.includes('Lumen Notes')) {
    // The full-size Test (seats.ts clearTrip).
    if (testAnswer === 'fail') return { text: '{}' }
    return { text: JSON.stringify({ ...TASK, cannot_do: null }) }
  }
  if (req.prompt.includes(NIGHT_PROMPT) && props(req).includes('deliverable')) {
    if (tasks === 'empty') return { text: JSON.stringify({ ...TASK, summary: '', deliverable: '' }) }
    if (tasks === 'invalid') return { text: '{}' }
    if (tasks === 'ok') return { text: JSON.stringify(TASK) }
  }
  throw new ProviderError('Ollama isn’t running at http://127.0.0.1:11434', 'bad_request')
}
let route: Record<string, unknown> = {}

async function finished(id: string) {
  for (let i = 0; i < 600; i++) {
    const { data } = await db().from('nights').select('*').eq('id', id).single()
    if (data && data.status !== 'running') return data
    await new Promise(r => setTimeout(r, 200))
  }
  throw new Error('the night never finished')
}

/** One scripted night on `day`, with one task for each seat named. */
async function night(day: number, seats: string[], answer: TaskAnswer) {
  atNight(day)
  tasks = answer
  for (const exec of seats) {
    // Marked (pasted), so the Data team's task runs without a database and asks the AI.
    await createTasks([{ exec: exec as 'data', productId, task: `${NIGHT_PROMPT} ${exec} night ${day}`, origin: 'night', tainted: true, taintKind: 'pasted' }])
  }
  const id = await startNight('manual', { onlyProducts: [productId], breaker: true })
  nights.push(id)
  const row = await finished(id)
  // The row's start is the database's own clock: dated as the app clock had it, so the next night
  // reads this one as the night before.
  await db().from('nights').update({ started_at: new Date(2100, 2, day, 23, 0).toISOString() }).eq('id', id)
  return { id, log: row.log as LogEntry[], brief: row.brief as { risks: string[] } | null }
}

const seat = async (key: string) => (await db().from('seats').select('status, tripped_at, tripped_reason, trip_cleared_at').eq('key', key).single()).data!
const healthCards = async () => (await db().from('decisions').select('key, seat, question, state, night_id').eq('kind', 'health').order('created_at')).data ?? []
const post = (body: unknown) => modelsPOST(new Request('http://localhost/api/settings/models', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
const clearSeat = (key: string) => db().from('seats').update({ tripped_at: null, tripped_reason: null, trip_cleared_at: null }).eq('key', key)

async function idle(job: string) {
  for (let i = 0; i < 300 && (isWaking(job) || isJobRunning(job)); i++) await new Promise(r => setTimeout(r, 50))
}

beforeAll(async () => {
  await resetControls()
  productId = await newProduct('TEST breaker', { intake_status: 'confirmed' })
  otherProduct = await newProduct('TEST breaker other', { intake_status: 'confirmed' })
  setFakeHandler(fake)
})

afterEach(async () => {
  setFakeHandler(fake)
  testAnswer = 'pass'
  await resetControls()
})

afterAll(async () => {
  for (const k of ['data', 'cpo', 'cmo']) await clearSeat(k)
  await db().from('decisions').delete().eq('kind', 'health')
  for (const p of [productId, otherProduct]) await db().from('tasks').delete().eq('product_id', p)
  if (nights.length) await db().from('nights').delete().in('id', nights)
  if (asks.length) {
    await db().from('gaps').delete().in('directive_id', asks)
    await db().from('directives').delete().in('id', asks)
  }
  for (const p of [productId, otherProduct]) await db().from('products').delete().eq('id', p)
  await resetControls()
})

describe('counting nights (pure)', () => {
  const e = (seat: string, fault: LogEntry['fault'], step = `s-${seat}`, extra: Partial<LogEntry> = {}): LogEntry => ({ at: 'x', seat, step, status: 'failed', fault, ...extra })
  const n = (day: number, hour: number, log: LogEntry[]) => ({ id: `${day}-${hour}`, started_at: new Date(2100, 2, day, hour).toISOString(), log })

  it('counts nights in a row with a seat fault; a night without one ends the run; provider and model faults never count', () => {
    const s = seatStreaks([
      n(5, 23, [e('data', 'seat'), e('cpo', 'provider')]),
      n(4, 23, [e('data', 'seat'), e('data', 'seat', 'other'), e('cpo', 'model')]),
      n(3, 23, [e('data', 'seat')]),
      n(2, 23, []),
      n(1, 23, [e('data', 'seat')]),
    ])
    expect(s.get('data')).toEqual({ nights: 3, items: 4 })
    expect(s.has('cpo')).toBe(false)
  })

  it('a night run twice, or picked up after MarkOS closed, counts once', () => {
    const s = seatStreaks([
      // 02:00 on the 6th is the same night as 23:00 on the 5th (it ends at 07:00 on the 6th).
      n(6, 2, [e('data', 'seat'), e('data', 'seat', 's-data', { detail: 'x (before MarkOS closed)' })]),
      n(5, 23, [e('data', 'seat', 's-data', { detail: 'x' })]),
      n(4, 23, [e('data', 'seat')]),
    ])
    expect(s.get('data')?.nights).toBe(2)
  })

  it('nights before Turn it back on don\'t count again', () => {
    const s = seatStreaks([n(5, 23, [e('data', 'seat')]), n(4, 23, [e('data', 'seat')]), n(3, 23, [e('data', 'seat')])],
      { data: new Date(2100, 2, 4, 23, 30).toISOString() })
    expect(s.get('data')?.nights).toBe(1)
  })

  it('the model card: two seats on one model, or three unusable answers from one', () => {
    expect(unusableModels([e('cpo', 'model', 'a', { model: 'ollama:tiny' }), e('cmo', 'model', 'b', { model: 'ollama:tiny' })])).toEqual(['ollama:tiny'])
    expect(unusableModels([e('cpo', 'model', 'a', { model: 'x:y' }), e('cpo', 'model', 'b', { model: 'x:y' })])).toEqual([])
    expect(unusableModels([1, 2, 3].map(i => e('cpo', 'model', `s${i}`, { model: 'x:y' })))).toEqual(['x:y'])
    expect(unusableModels([e('cpo', 'seat'), e('cmo', 'provider')])).toEqual([])
  })
})

describe('the seat breaker on real nights', () => {
  it('three nights with a seat fault on Analytics turn it off: its open task is Couldn’t do it, its ask settles, one health card, and an ask for its words gets the gap card', async () => {
    // Open work for the seat that tonight's scoped night doesn't run: it is there when the seat trips.
    const ask = await newDirective('TEST: breaker an ask for the numbers')
    asks.push(ask)
    const open = await taskIn('queued', { exec: 'data', product_id: otherProduct, directive_id: ask, task: 'TEST: breaker open work for data' })

    const one = await night(1, ['data'], 'empty')
    // The task that came back with nothing usable is a seat fault in the night's log.
    expect(one.log.find(l => l.step.includes(`${NIGHT_PROMPT} data night 1`))).toMatchObject({ seat: 'data', status: 'failed', fault: 'seat' })
    expect(one.brief?.risks ?? []).not.toContain(twoNightsLine('Analytics'))

    const two = await night(2, ['data'], 'empty')
    // Night 2: one line in the brief, written by code, first among the risks.
    expect(two.brief!.risks[0]).toBe(twoNightsLine('Analytics'))
    expect((await seat('data')).tripped_at).toBeNull()

    await night(3, ['data'], 'empty')
    const s = await seat('data')
    expect(s.tripped_at).not.toBeNull()
    expect(s.status).toBe('active')
    expect(s.tripped_reason).toBe(tripQuestion('Analytics', 3))
    // Its open work is Couldn't do it, and the ask it belonged to settles.
    const { data: t } = await db().from('tasks').select('status, error_message').eq('id', open).single()
    expect(t).toEqual({ status: 'cannot_do', error_message: TRIPPED_TEXT })
    expect((await db().from('directives').select('outcome').eq('id', ask).single()).data!.outcome).not.toBeNull()
    // One health card, with its own buttons.
    const cards = (await healthCards()).filter(c => c.seat === 'data')
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({ question: tripQuestion('Analytics', 3), state: 'open' })
    const item = (await inboxItems()).find(i => i.kind === 'health' && i.healthSeat === 'data')
    expect(item).toMatchObject({ title: tripQuestion('Analytics', 3), href: '/settings#advanced' })

    // Its words are nobody's now, and it takes no work.
    const seats = await listSeats()
    expect(isTaskSeat(seats, 'data')).toBe(false)
    expect((await registry()).some(r => r.seat === 'data')).toBe(false)
    setClockForTests(null)
    route = { kind: 'route', understanding: 'TEST', record_question: false, clarify: null, unowned: null,
      parts: [{ seat: 'data', product: null, task: 'TEST: breaker count the sign-ups', why: 'x', priority: 'normal', due: null, tier: 'standard', checks: ['It is done'], needs: ['sql'] }] }
    const numbers = await submitAsk({ text: 'TEST: breaker how many sign-ups this week? (numbers)', origin: 'founder' })
    asks.push(numbers)
    await idle(`directive:${numbers}`)
    expect((await db().from('directives').select('status').eq('id', numbers).single()).data!.status).toBe('unowned')
    const { data: gaps } = await db().from('gaps').select('id').eq('directive_id', numbers)
    expect(gaps).toHaveLength(1)
    expect((await inboxItems()).some(i => i.kind === 'gap' && i.directiveId === numbers)).toBe(true)
    expect((await db().from('tasks').select('id', { count: 'exact', head: true }).eq('directive_id', numbers)).count).toBe(0)

  }, 240_000)

  it('Turn it back on: a failing Test is refused and the seat stays off; while Paused it is refused; a passing Test turns it on and answers the card', async () => {
    expect((await seat('data')).tripped_at).not.toBeNull()
    testAnswer = 'fail'
    const refused = await post({ clearTrip: 'data' })
    expect(refused.status).toBe(409)
    expect((await refused.json()).error).toMatch(/didn’t pass, so Analytics stays off/)
    expect((await seat('data')).tripped_at).not.toBeNull()

    testAnswer = 'pass'
    await pause()
    expect((await post({ clearTrip: 'data' })).status).toBe(423)
    expect((await seat('data')).tripped_at).not.toBeNull()
    await resume()

    const ok = await post({ clearTrip: 'data' })
    expect(ok.status).toBe(200)
    const s = await seat('data')
    expect(s.tripped_at).toBeNull()
    expect(s.trip_cleared_at).not.toBeNull()
    expect((await healthCards()).filter(c => c.seat === 'data').map(c => c.state)).toEqual(['answered'])
    expect(isTaskSeat(await listSeats(), 'data')).toBe(true)
  }, 120_000)

  it('one more bad night after Turn it back on doesn’t turn it off again at once: the nights before the click don’t count', async () => {
    // The click, on the 2100 timeline: after night 3, before night 5.
    await db().from('seats').update({ trip_cleared_at: new Date(2100, 2, 4, 12, 0).toISOString() }).eq('key', 'data')
    const five = await night(5, ['data'], 'empty')
    expect(five.log.find(l => l.step.includes(`${NIGHT_PROMPT} data night 5`))).toMatchObject({ fault: 'seat' })
    expect((await seat('data')).tripped_at).toBeNull()
    expect(five.brief?.risks ?? []).not.toContain(twoNightsLine('Analytics'))
    // A second one is the warning again, not a trip.
    const six = await night(6, ['data'], 'empty')
    expect(six.brief!.risks[0]).toBe(twoNightsLine('Analytics'))
    expect((await seat('data')).tripped_at).toBeNull()
    // A good night ends the run.
    const seven = await night(7, ['data'], 'ok')
    expect(seven.log.find(l => l.step.includes(`${NIGHT_PROMPT} data night 7`))).toMatchObject({ status: 'done' })
    await night(8, ['data'], 'empty')
    expect((await seat('data')).tripped_at).toBeNull()
  }, 240_000)

  it('three nights of provider faults trip nothing and make no card', async () => {
    await clearSeat('cpo')
    const before = (await healthCards()).length
    for (const day of [11, 12, 13]) {
      const n = await night(day, ['cpo'], 'provider')
      expect(n.log.find(l => l.step.includes(`${NIGHT_PROMPT} cpo night ${day}`))).toMatchObject({ fault: 'provider' })
    }
    expect((await seat('cpo')).tripped_at).toBeNull()
    expect((await healthCards()).length).toBe(before)
  }, 240_000)

  it('unusable answers from one model on two seats give one model card and no trip, once per model', async () => {
    const before = (await healthCards()).length
    const n = await night(14, ['cpo', 'cmo'], 'invalid')
    const faults = n.log.filter(l => l.fault === 'model')
    expect(faults.map(l => l.seat).sort()).toEqual(['cmo', 'cpo'])
    expect(faults.every(l => l.model === 'fake:fake')).toBe(true)
    const cards = (await healthCards()).slice(before)
    expect(cards).toEqual([expect.objectContaining({ seat: null, question: modelQuestion('fake'), state: 'open', night_id: n.id })])
    const item = (await inboxItems()).find(i => i.kind === 'health' && i.healthSeat === null)
    expect(item).toMatchObject({ href: '/settings#your-ai' })
    expect((await seat('cpo')).tripped_at).toBeNull()
    expect((await seat('cmo')).tripped_at).toBeNull()
    // The next night, with the card still waiting: no second card.
    await night(15, ['cpo', 'cmo'], 'invalid')
    expect((await healthCards()).length).toBe(before + 1)
  }, 240_000)

  it('Paused and Away nights never count: they aren’t full nights', async () => {
    const { fullNight } = await import('@/lib/company/breaker')
    expect(fullNight([{ at: 'x', step: 'Paused', status: 'done' }])).toBe(false)
    expect(fullNight([{ at: 'x', step: 'Away', status: 'done' }])).toBe(false)
    expect(fullNight([{ at: 'x', step: 'Late start', status: 'done' }])).toBe(false)
    expect(fullNight([{ at: 'x', step: 'QA checks · x', status: 'done' }])).toBe(true)
  })
})

describe('the trip itself', () => {
  it('is one-way and never writes status: a second trip changes nothing', async () => {
    await clearSeat('cmo')
    expect(await tripSeat('cmo', 'TEST: first')).toBe(true)
    const first = await seat('cmo')
    expect(await tripSeat('cmo', 'TEST: second')).toBe(false)
    expect(await seat('cmo')).toEqual(first)
    expect(first.status).toBe('active')
    expect(first.tripped_reason).toBe('TEST: first')
    await clearSeat('cmo')
  })

  it('a tripped seat’s night step is skipped, with no AI call', async () => {
    await clearSeat('cpo')
    await tripSeat('cpo', 'TEST: off')
    try {
      const n = await night(16, ['cpo'], 'empty')
      expect(n.log.find(l => l.step.includes(`${NIGHT_PROMPT} cpo night 16`))).toMatchObject({ status: 'skipped', detail: TRIPPED_TEXT })
    } finally {
      await clearSeat('cpo')
    }
  }, 120_000)

  it('a tripped seat does no task (no AI call)', async () => {
    await clearSeat('cpo')
    await tripSeat('cpo', 'TEST: off')
    try {
      const { executeTask } = await import('@/lib/engine/execs/tasks')
      const [id] = await createTasks([{ exec: 'cpo', productId, task: 'TEST: breaker work for an off seat', origin: 'night' }])
      let calls = 0
      setFakeHandler(req => { calls++; return fake(req) })
      expect(await executeTask(id)).toBe('cannot_do')
      expect(calls).toBe(0)
      expect((await db().from('tasks').select('error_message').eq('id', id).single()).data!.error_message).toBe(TRIPPED_TEXT)
    } finally {
      await clearSeat('cpo')
    }
  })
})

describe('the Customer team on another provider (FINAL A5)', () => {
  it('needs its own click: without it, nothing is saved and the words say where customer emails go', async () => {
    const before = (await db().from('seats').select('model').eq('key', 'cx').single()).data!.model
    const res = await post({ cx: 'gemini:gemini-2.5-flash' })
    expect(res.status).toBe(409)
    const json = await res.json()
    expect(json).toMatchObject({ confirm: 'cx', error: 'Customer emails will go to Google Gemini. Confirm to move the Customer team there.' })
    expect((await db().from('seats').select('model').eq('key', 'cx').single()).data!.model).toBe(before)
  })

  it('a team-wide AI change that would move the Customer team asks first too (review 4b)', async () => {
    // Only the refusal is driven here: it writes nothing (no test writes the founder's settings).
    const { POST: aiPOST } = await import('@/app/api/settings/ai/route')
    const team = (body: unknown) => aiPOST(new Request('http://localhost/api/settings/ai', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
    const forcedModel = process.env.MARKOS_FORCE_MODEL
    const { MODEL_CHOICES, refToString, modelFor } = await import('@/lib/llm/models')
    const { loadModelOverrides } = await import('@/lib/company/seats')
    const { customerProviderLine } = await import('@/lib/ui/settings')
    const before = (await db().from('profiles').select('agent_models').eq('id', 1).single()).data!.agent_models
    delete process.env.MARKOS_FORCE_MODEL
    try {
      await loadModelOverrides()
      const now = modelFor('cx').provider
      const elsewhere = MODEL_CHOICES.find(m => m.ref.provider !== now)!.ref
      const refused = await team({ action: 'team', ref: refToString(elsewhere) })
      expect(refused.status).toBe(409)
      expect(await refused.json()).toMatchObject({ confirm: 'cx', error: customerProviderLine(elsewhere.provider) })
      expect((await db().from('profiles').select('agent_models').eq('id', 1).single()).data!.agent_models).toEqual(before)
    } finally {
      process.env.MARKOS_FORCE_MODEL = forcedModel
    }
    // Every team-wide write is behind the check, before anything is written.
    const src = readFileSync('app/api/settings/ai/route.ts', 'utf8').replace(/\r\n/g, '\n')
    const calls = [...src.matchAll(/await setTeam\(/g)].map(m => m.index!)
    expect(calls).toHaveLength(3)
    for (const at of calls) expect(src.slice(Math.max(0, at - 400), at)).toMatch(/const ask = await needsCustomerConfirm\(body, [^)]*\)\s*\n\s*if \(ask\) return ask/)
    expect(src.indexOf('needsCustomerConfirm(body, `${d.preset.provider}')).toBeLessThan(src.indexOf('writeConnections(next)\n      await setTeam'))
  })

  it('between OpenAI-compatible servers it asks too: LM Studio to DeepSeek, OpenAI to DeepSeek (review 4b round 2)', async () => {
    // The connection file lives in this test file's own MARKOS_HOME; only the refusal is driven
    // (nothing is written), with the Customer team on an OpenAI-compatible model before and after.
    const fs = await import('node:fs')
    const { connectionsFile, readConnections, writeConnections } = await import('@/lib/llm/connection')
    const { POST: aiPOST } = await import('@/app/api/settings/ai/route')
    const save = (body: Record<string, unknown>) => aiPOST(new Request('http://localhost/api/settings/ai', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'save', model: 'test-model', ...body }) }))
    const forcedModel = process.env.MARKOS_FORCE_MODEL
    const file = connectionsFile()
    const had = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
    const before = (await db().from('profiles').select('agent_models').eq('id', 1).single()).data!.agent_models
    process.env.MARKOS_FORCE_MODEL = 'openai-compat:test-model'
    try {
      writeConnections({ ...readConnections(), compat: { preset: 'lmstudio', baseUrl: 'http://127.0.0.1:1234/v1' } })
      const toDeepSeek = await save({ preset: 'deepseek', apiKey: 'sk-test-not-a-real-key-0000' })
      expect(toDeepSeek.status).toBe(409)
      expect(await toDeepSeek.json()).toEqual({ confirm: 'cx', error: 'Customer emails will go to DeepSeek. Confirm to move the Customer team there.' })
      expect(readConnections().compat).toMatchObject({ preset: 'lmstudio', baseUrl: 'http://127.0.0.1:1234/v1' })
      // One cloud company to another.
      writeConnections({ ...readConnections(), compat: { preset: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-test-not-a-real-key-1111' } })
      const cloud = await save({ preset: 'deepseek', apiKey: 'sk-test-not-a-real-key-0000' })
      expect(cloud.status).toBe(409)
      // Any other server by its address.
      const custom = await save({ preset: 'custom', baseUrl: 'https://llm.example.com/v1', apiKey: 'sk-test-not-a-real-key-2222' })
      expect(await custom.json()).toMatchObject({ confirm: 'cx', error: 'Customer emails will go to llm.example.com. Confirm to move the Customer team there.' })
      expect(readConnections().compat?.preset).toBe('openai')
      expect((await db().from('profiles').select('agent_models').eq('id', 1).single()).data!.agent_models).toEqual(before)
    } finally {
      process.env.MARKOS_FORCE_MODEL = forcedModel
      if (had === null) fs.rmSync(file, { force: true }); else fs.writeFileSync(file, had)
    }
  })

  it('moving closer, or staying on the same server, never asks; another provider always does', async () => {
    const { customerMoveAsks, endpointOf } = await import('@/lib/ui/settings')
    const asks = (p1: string, c1: Parameters<typeof endpointOf>[1], p2: string, c2: Parameters<typeof endpointOf>[1]) => {
      const a = endpointOf(p1, c1), b = endpointOf(p2, c2)
      return customerMoveAsks({ provider: p1, key: a.key }, { provider: p2, key: b.key, nearby: b.nearby })
    }
    const lm = { compat: { preset: 'lmstudio', baseUrl: 'http://127.0.0.1:1234/v1' } }
    const ds = { compat: { preset: 'deepseek', baseUrl: 'https://api.deepseek.com' } }
    const oa = { compat: { preset: 'openai', baseUrl: 'https://api.openai.com/v1' } }
    const lan = { compat: { preset: 'custom', baseUrl: 'http://192.168.1.20:8080/v1' } }
    expect(asks('openai-compat', lm, 'openai-compat', ds)).toBe(true)
    expect(asks('openai-compat', oa, 'openai-compat', ds)).toBe(true)
    expect(asks('openai-compat', ds, 'openai-compat', lm)).toBe(false)
    expect(asks('openai-compat', lm, 'openai-compat', lan)).toBe(false)
    expect(asks('openai-compat', ds, 'openai-compat', { compat: { ...ds.compat, preset: 'deepseek' } })).toBe(false)
    expect(asks('ollama', {}, 'ollama', { ollama: { baseUrl: 'https://ollama.example.com' } })).toBe(true)
    expect(asks('gemini', {}, 'gemini', {})).toBe(false)
    expect(asks('openai-compat', lm, 'ollama', {})).toBe(true)
    // Two companies behind one gateway differ only by path: it asks.
    expect(asks('openai-compat', { compat: { preset: 'custom', baseUrl: 'https://gw.example.com/a/v1' } }, 'openai-compat', { compat: { preset: 'custom', baseUrl: 'https://gw.example.com/b/v1' } })).toBe(true)
    expect(asks('openai-compat', { compat: { preset: 'custom', baseUrl: 'https://gw.example.com/a/v1/' } }, 'openai-compat', { compat: { preset: 'custom', baseUrl: 'https://gw.example.com/a/v1' } })).toBe(false)
    expect(endpointOf('openai-compat', { compat: { preset: 'openai', baseUrl: 'https://gateway.example.com/v1' } }).words).toBe('gateway.example.com')
  })
})

describe('the source', () => {
  it('the night runs the breaker before the brief, on full nights only, and adds its lines by code', () => {
    const src = readFileSync('lib/engine/execs/night.ts', 'utf8').replace(/\r\n/g, '\n')
    expect(src.indexOf('runBreaker(')).toBeGreaterThan(0)
    expect(src.indexOf('runBreaker(')).toBeLessThan(src.indexOf('let brief: MorningBrief | null = null'))
    expect(src).toMatch(/risks: \[\.\.\.breakerLines/)
  })

  it('the breaker makes no AI call', () => {
    const src = readFileSync('lib/company/breaker.ts', 'utf8').replace(/\r\n/g, '\n')
    expect(src).not.toMatch(/generateObject|generateText|from '\.\/llm'|from '@\/lib\/llm/)
  })
})
