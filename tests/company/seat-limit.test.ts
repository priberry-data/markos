import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import type { ProviderRequest } from '@/lib/llm/types'
import { CapReached, countAttempt, currentSpendScopes, spendCapHit, spendScope, withSpend } from '@/lib/company/call'
import { CALLS, atLimitText, isLimitText, limitCutText, planTonight, type PlanInput } from '@/lib/company/planner'
import { makeRoutine } from '@/lib/company/routines'
import { LIMIT_REACHED, whyNotChecked } from '@/lib/company/checker'
import { LimitError, limitable, setSeatLimit } from '@/lib/company/seats'
import { agentsFor } from '@/lib/company/seat-of'
import { movedText, startNight } from '@/lib/engine/execs/night'
import { dataEnvVar } from '@/lib/engine/execs/data'
import { OPEN_STATUSES } from '@/lib/company/words'
import { createTasks, waitFor, waitsInQueue } from '@/lib/engine/execs/tasks'
import { yoursQueued } from '@/lib/company/tonight'
import { limitFor } from '@/lib/ui/seat-room'
import { POST as seatRoute } from '@/app/api/team/[seat]/route'
import { resetControls } from './controls-helpers'

// Slice 5b-4 (gap J, D54): a seat's nightly limit on AI calls. The planner moves a seat's steps
// past its limit; the night skips a step whose seat is at its limit and stops one mid-way after
// the call under way; your own asks are never limited and use none of the room.

const NOW = Date.parse('2026-12-10T02:00:00Z')
const input = (over: Partial<PlanInput> = {}): PlanInput => ({
  asks: 0, repeats: [], products: [], portfolioReports: 0, topProductId: null, payer: 'plan', attemptCap: 40,
  minutesLeft: 300, testMinutesPerCall: null, usdPerCall: 0, stopsBy: '07:00', now: NOW, ...over,
})
const ANALYTICS = { data: { calls: 6, name: 'Analytics' } }
const repeat = (n: number, seat = 'data') => ({ id: `r${n}`, name: `Numbers ${n}`, keeps: true, seat })

describe('the planner stops a seat at its limit (pure)', () => {
  it('a limit of 6 on Analytics: its first two steps fit (3 calls each), the third is moved with why', () => {
    const plan = planTonight(input({ repeats: [repeat(1), repeat(2), repeat(3)], seatLimits: ANALYTICS }))
    expect(plan.steps.map(s => s.name)).toEqual(['Repeat · Numbers 1', 'Repeat · Numbers 2', 'Morning brief'])
    expect(plan.overflow).toHaveLength(1)
    expect(plan.overflow[0]).toMatchObject({ name: 'Repeat · Numbers 3', why: 'Moved to tomorrow night: Analytics is at its limit of 6 AI calls a night' })
    expect(plan.totals.calls).toBe(3 + 3 + CALLS.brief)
  })

  it('a limit below one step: the step is planned at the calls left (the night stops it there), and the next is moved', () => {
    const plan = planTonight(input({ repeats: [repeat(1), repeat(2)], seatLimits: { data: { calls: 2, name: 'Analytics' } } }))
    expect(plan.steps[0]).toMatchObject({ name: 'Repeat · Numbers 1', est: { calls: 2 } })
    expect(plan.overflow.map(s => s.name)).toEqual(['Repeat · Numbers 2'])
    expect(plan.overflow[0].why).toBe(atLimitText('Analytics', 2))
  })

  it('your own queued asks to a limited seat are never moved and use none of its room', () => {
    const plan = planTonight(input({
      asks: 3, askSeats: [{ seat: 'data', mine: true }, { seat: 'data', mine: true }, { seat: 'data', mine: true }],
      repeats: [repeat(1)], seatLimits: { data: { calls: 3, name: 'Analytics' } },
    }))
    expect(plan.steps.map(s => s.name)).toEqual(['Queued ask 1', 'Queued ask 2', 'Queued ask 3', 'Repeat · Numbers 1', 'Morning brief'])
    expect(plan.overflow).toEqual([])
  })

  it('work the team handed on counts; other seats, and seats with no limit, are untouched', () => {
    const plan = planTonight(input({
      asks: 2, askSeats: [{ seat: 'data', mine: false }, { seat: 'cto', mine: false }],
      repeats: [repeat(1), repeat(2, 'cto')], seatLimits: { data: { calls: 3, name: 'Analytics' } },
    }))
    expect(plan.steps.map(s => s.name)).toEqual(['Queued ask 1', 'Queued ask 2', 'Repeat · Numbers 2', 'Morning brief'])
    expect(plan.overflow.map(s => s.name)).toEqual(['Repeat · Numbers 1'])
  })

  it('Intake is no seat’s: a limit on Product neither moves it nor uses Product’s room (5b review)', () => {
    const fresh = { id: 'p1', name: 'New', intake: true, lastDeepNight: null, reports: 0, customers: false, data: false }
    const plan = planTonight(input({ products: [fresh], repeats: [repeat(1, 'cpo')], seatLimits: { cpo: { calls: 1, name: 'Product' } } }))
    const intake = plan.steps.find(s => s.kind === 'intake')
    expect(intake).toMatchObject({ name: 'Intake · New', est: { calls: CALLS.intake } })
    expect(intake?.seat).toBeUndefined()
    // Product's one call is still there for its repeat.
    expect(plan.steps.find(s => s.name === 'Repeat · Numbers 1')).toMatchObject({ est: { calls: 1 } })
    expect(plan.overflow).toEqual([])
  })

  it('a queued task with no known seat counts as yours (never moved)', () => {
    const plan = planTonight(input({ asks: 1, seatLimits: ANALYTICS }))
    expect(plan.steps[0]).toMatchObject({ name: 'Queued ask 1', mine: true })
  })

  it('what the night logs for a held step: the limit line, and for a repeat whose period ends, skipped for this period', () => {
    expect(movedText({ kind: 'data', why: atLimitText('Analytics', 2) })).toBe('Moved to tomorrow night: Analytics is at its limit of 2 AI calls a night')
    expect(movedText({ kind: 'repeat', keeps: false, why: atLimitText('Analytics', 1) })).toBe('Analytics is at its limit of 1 AI call a night, so this run is skipped; it repeats as usual')
    expect(movedText({ kind: 'data' })).toBe('Moved to tomorrow night')
    expect(isLimitText(atLimitText('Marketing', 5))).toBe(true)
    expect(isLimitText(`failed (${limitCutText('Marketing', 1)})`)).toBe(true)
    expect(isLimitText('Tonight’s cap of 40 AI calls was reached.')).toBe(false)
  })

  it('yoursQueued: your ask, your answer to a decision, the work handed on from them, and a root that can’t be read', () => {
    expect(yoursQueued({ origin: 'founder', root_origin: null })).toBe(true)
    expect(yoursQueued({ origin: 'cto', root_origin: 'founder' })).toBe(true)
    expect(yoursQueued({ origin: 'decision', root_origin: null })).toBe(true)
    expect(yoursQueued({ origin: 'cto', root_origin: null, root_unread: true })).toBe(true)
    expect(yoursQueued({ origin: 'routine', root_origin: null })).toBe(false)
    expect(yoursQueued({ origin: 'cto', root_origin: 'night' })).toBe(false)
  })
})

describe('the seat scope (pure)', () => {
  it('counts and stops only its own agents: the Checker’s read (director) never counts toward the writing seat', async () => {
    const scope = spendScope({ scope: 'seat', agents: agentsFor('data'), maxAttempts: 2, messages: { attempts: limitCutText('Analytics', 2) } })
    const row = (agent: string) => ({ agent, provider: 'fake' as const, model: 'fake', cost_usd: 0, status: 'ok' as const })
    await withSpend(scope, async () => {
      expect(currentSpendScopes()).toContain(scope)
      countAttempt(row('director'))
      countAttempt(row('chief_of_staff'))
      expect(scope.attempts).toBe(0)
      countAttempt(row('data'))
      countAttempt(row('data'))
    })
    expect(scope.attempts).toBe(2)
    const hit = spendCapHit(scope)
    expect(hit).toBeInstanceOf(CapReached)
    expect(hit).toMatchObject({ scope: 'seat', cap: 'attempts', message: limitCutText('Analytics', 2) })
  })

  it('a seat cap makes the task wait for the next night with the limit’s own line, and the Checker reads it as a limit', () => {
    const err = new CapReached('attempts', limitCutText('Analytics', 2), 'seat')
    expect(waitsInQueue(err, 'routine')).toBe(true)
    expect(waitFor(err)).toEqual({ wait_reason: 'night_cap', resume_after: null, error_message: limitCutText('Analytics', 2) })
    expect(whyNotChecked(err)).toBe(LIMIT_REACHED)
    // The call's own tries running out is still the AI not answering.
    expect(whyNotChecked(new CapReached('attempts', 'x'))).toBe('The Checker’s AI didn’t answer')
  })

  it('who can have a limit, and what the seat room shows', () => {
    expect(limitable('data')).toBe(true)
    expect(limitable('cmo')).toBe(true)
    expect(limitable('chief_of_staff')).toBe(false)
    expect(limitable('gate')).toBe(false)
    expect(limitable('coo')).toBe(false)
    expect(limitFor('gate', { status: 'active' })).toBeNull()
    expect(limitFor('chief_of_staff', { status: 'active' })).toBeNull()
    expect(limitFor('data', { status: 'active', night_calls: 2 })).toEqual({ calls: 2, line: 'At most 2 AI calls a night' })
    expect(limitFor('data', { status: 'active', night_calls: null })?.calls).toBeNull()
  })
})

// ---- with the test database -------------------------------------------------------------

let productId = ''
const nights: string[] = []
const asks: string[] = []
const keys = (req: ProviderRequest) => Object.keys((req.jsonSchema?.properties ?? {}) as object)
const DONE = { summary: 'Numbers checked.', deliverable: 'Done.', findings: [], content_drafts: [], pipeline_adds: [], numbers_needed: [], handoffs: [], open_questions: [], cannot_do: null }
type Entry = { step: string; status: string; seat?: string; detail?: string; fault?: string; calls?: number }

async function finished(id: string) {
  for (let i = 0; i < 400; i++) {
    const { data } = await db().from('nights').select('*').eq('id', id).single()
    if (data && data.status !== 'running') return data
    await new Promise(r => setTimeout(r, 250))
  }
  throw new Error('the night never finished')
}

/** A finished ask of yours for Product (cpo), to make a repeat from. */
async function finishedAsk(text: string): Promise<string> {
  const { data, error } = await db().from('directives').insert({ text, status: 'routed', origin: 'founder' }).select('id').single()
  if (error) throw error
  asks.push(data.id)
  const ids = await createTasks([{ exec: 'cpo', productId, task: text, directiveId: data.id, origin: 'founder' }])
  await db().from('tasks').update({ status: 'done', result_summary: 'Done.' }).in('id', ids)
  return data.id
}

const post = (seat: string, body: unknown) => seatRoute(new Request(`http://localhost/api/team/${seat}`, { method: 'POST', body: JSON.stringify(body) }), { params: Promise.resolve({ seat }) })
const clearLimits = () => db().from('seats').update({ night_calls: null }).not('night_calls', 'is', null)

describe.skipIf(!process.env.MARKOS_TEST_DB_URL)('a seat’s night limit (test database)', () => {
  beforeAll(async () => {
    const { data, error } = await db().from('products').insert({ name: 'TEST seat limit', night_enabled: true, intake_status: 'confirmed', url: '' }).select('id').single()
    if (error) throw error
    productId = data.id
  })
  beforeEach(async () => {
    await resetControls()
    await db().from('founder_events').insert({ kind: 'visit', at: new Date(Date.now() - 60_000).toISOString() })
    await db().from('routines').delete().not('id', 'is', null)
    await clearLimits()
  })
  afterEach(async () => {
    setFakeHandler(() => ({ text: '{}' }))
    await clearLimits()
    await resetControls()
  })
  afterAll(async () => {
    await clearLimits()
    await db().from('routines').delete().not('id', 'is', null)
    if (nights.length) await db().from('nights').delete().in('id', nights)
    await db().from('agent_runs').delete().eq('product_id', productId)
    await db().from('tasks').delete().eq('product_id', productId)
    for (const a of asks) await db().from('directives').delete().eq('id', a)
    await db().from('products').delete().eq('id', productId)
  })

  it('the route takes a whole number from 1 to 40 or null, refuses the rest with 400, and Myra and the Checker can’t have one', async () => {
    for (const calls of [0, 41, 2.5, '5', undefined]) expect((await post('data', { action: 'limit', calls })).status, String(calls)).toBe(400)
    for (const seat of ['chief_of_staff', 'gate', 'coo']) expect((await post(seat, { action: 'limit', calls: 5 })).status, seat).toBe(400)
    expect((await post('data', { action: 'limit', calls: 5 })).status).toBe(200)
    expect((await db().from('seats').select('night_calls, status').eq('key', 'data').single()).data).toEqual({ night_calls: 5, status: 'active' })
    expect((await post('data', { action: 'limit', calls: null })).status).toBe(200)
    expect((await db().from('seats').select('night_calls').eq('key', 'data').single()).data?.night_calls).toBeNull()
    await expect(setSeatLimit('gate', 3)).rejects.toBeInstanceOf(LimitError)
    // The column's own check holds too.
    expect((await db().from('seats').update({ night_calls: 41 }).eq('key', 'data')).error).not.toBeNull()
  })

  it('a limit of 1 on Product: its first repeat runs, its second is moved with why; your ask to it at night still runs and counts for nothing', async () => {
    const r1 = await makeRoutine(await finishedAsk('TEST seat limit: first numbers'), 'daily')
    const r2 = await makeRoutine(await finishedAsk('TEST seat limit: second numbers'), 'daily')
    // Your ask, typed at night for the same seat: queued, and it runs first.
    const { data: ask } = await db().from('directives').insert({ text: 'TEST seat limit: your ask', status: 'routed', origin: 'founder' }).select('id').single()
    asks.push(ask!.id)
    await createTasks([{ exec: 'cpo', productId, task: 'TEST seat limit: your ask at 03:00', directiveId: ask!.id, origin: 'founder' }])
    await setSeatLimit('cpo', 1)
    setFakeHandler(req => ({ text: keys(req).includes('deliverable') ? JSON.stringify(DONE) : req.jsonSchema ? '{}' : 'ok' }))
    const id = await startNight('manual', { onlyProducts: [productId], routines: true })
    nights.push(id)
    const night = await finished(id)
    const log = night.log as Entry[]
    const mine = log.find(l => l.step.includes('your ask at 03:00'))
    expect(mine).toMatchObject({ status: 'done', seat: 'cpo' })
    expect(mine?.calls).toBeUndefined()
    const [first, second] = [r1, r2].map(r => log.find(l => l.step === `Repeat · ${r.name}`))
    expect(first).toMatchObject({ status: 'done', seat: 'cpo', calls: 1 })
    expect(second).toMatchObject({ status: 'skipped', seat: 'cpo', detail: movedText({ kind: 'repeat', keeps: false, why: atLimitText('Product', 1) }) })
    expect(second?.fault).toBeUndefined()
    // Moved, so it claimed no period and made no task.
    expect((await db().from('routine_runs').select('routine_id').eq('routine_id', r2.id)).data).toEqual([])
  }, 120_000)

  it('a step at its limit in the middle finishes the call under way, then stops: skipped with the limit’s line, the task waits for the next night, no fault and no Couldn’t do it', async () => {
    const r = await makeRoutine(await finishedAsk('TEST seat limit: cut short'), 'daily')
    await setSeatLimit('cpo', 1)
    let deliverableCalls = 0
    // The first answer can't be read, so lib/llm would repair it with a second try: the limit stops that try.
    setFakeHandler(req => {
      if (keys(req).includes('deliverable') && req.prompt.includes('cut short')) { deliverableCalls++; return { text: '{not json' } }
      return { text: req.jsonSchema ? '{}' : 'ok' }
    })
    const id = await startNight('manual', { onlyProducts: [productId], routines: true })
    nights.push(id)
    const night = await finished(id)
    const entry = (night.log as Entry[]).find(l => l.step === `Repeat · ${r.name}`)
    expect(entry).toMatchObject({ status: 'skipped', seat: 'cpo', detail: limitCutText('Product', 1), calls: 1 })
    expect(entry?.fault).toBeUndefined()
    expect(deliverableCalls).toBe(1)
    const { data: task } = await db().from('tasks').select('id, status, wait_reason, error_message').eq('origin', 'routine').like('task', '%cut short%').single()
    expect(task).toMatchObject({ status: 'waiting', wait_reason: 'night_cap', error_message: limitCutText('Product', 1) })
    // No "Couldn't finish" note for it.
    const { data: notes } = await db().from('run_events').select('data').eq('kind', 'note').eq('task_id', task!.id)
    expect((notes ?? []).filter(n => JSON.stringify(n.data).includes('Couldn'))).toEqual([])
    expect(night.status).not.toBe('failed')
  }, 120_000)

  it('repeated nights under a low limit on Analytics and Sales leave at most one open Data task and one open Prospecting task for the product', async () => {
    // A product of its own, connected to a database (the test database stands in for it), so its
    // nights run a Data step and a Prospecting step that each write a night task.
    const { data: p, error } = await db().from('products').insert({ name: 'TEST pile up', night_enabled: true, intake_status: 'confirmed', url: '' }).select('id').single()
    if (error) throw error
    const pid = p.id as string
    const envVar = dataEnvVar('TEST pile up')
    process.env[envVar] = process.env.MARKOS_TEST_DB_URL!
    try {
      await setSeatLimit('data', 1)
      await setSeatLimit('sales', 1)
      // Every answer is unreadable, so a task's second try (lib/llm's repair) is the one the limit stops.
      setFakeHandler(() => ({ text: '{not json' }))
      const open = async (exec: string) => (await db().from('tasks').select('id, status').eq('product_id', pid).eq('exec', exec).eq('origin', 'night').in('status', [...OPEN_STATUSES])).data ?? []
      for (let n = 1; n <= 3; n++) {
        const id = await startNight('manual', { onlyProducts: [pid] })
        nights.push(id)
        const night = await finished(id)
        // The night wrote its steps (it ran them, or the limit skipped them), never a second task.
        expect((night.log as Entry[]).some(l => l.step === 'Data · TEST pile up'), `night ${n}`).toBe(true)
        expect((night.log as Entry[]).some(l => l.step === 'Prospecting · TEST pile up'), `night ${n}`).toBe(true)
        expect((await open('data')).length, `night ${n}: open Data tasks`).toBe(1)
        expect((await open('sales')).length, `night ${n}: open Prospecting tasks`).toBe(1)
      }
    } finally {
      delete process.env[envVar]
      await db().from('agent_runs').delete().eq('product_id', pid)
      await db().from('tasks').delete().eq('product_id', pid)
      await db().from('notifications').delete().eq('product_id', pid)
      await db().from('products').delete().eq('id', pid)
    }
  }, 240_000)

  /** A night MarkOS closed in the middle of, to pick up: failed, with this log. */
  async function closedNight(log: Entry[]): Promise<string> {
    const { data, error } = await db().from('nights').insert({
      trigger: 'schedule', status: 'failed', started_at: new Date(Date.now() - 3600_000).toISOString(), log,
    }).select('id').single()
    if (error) throw error
    nights.push(data.id)
    return data.id as string
  }
  const failedStep = (step: string, seat: string, calls: number): Entry & { at: string } => ({ at: new Date(Date.now() - 1800_000).toISOString(), step, status: 'failed', seat, calls })

  it('Intake is no seat’s at night: Product at its limit (calls carried from the night picked up) doesn’t skip it, and it counts no calls', async () => {
    const { data: p, error } = await db().from('products').insert({ name: 'TEST intake limit', night_enabled: true, intake_status: 'none', url: '' }).select('id').single()
    if (error) throw error
    const pid = p.id as string
    try {
      await setSeatLimit('cpo', 1)
      setFakeHandler(req => ({ text: req.jsonSchema ? '{}' : 'ok' }))
      const prev = await closedNight([failedStep('Repeat · TEST earlier', 'cpo', 1)])
      const id = await startNight('resume', { resumedFrom: prev, onlyProducts: [pid] })
      nights.push(id)
      const intake = ((await finished(id)).log as Entry[]).find(l => l.step === 'Intake · TEST intake limit')
      expect(intake).toBeDefined()
      expect(intake).toMatchObject({ seat: 'cpo' })
      expect(intake?.detail ?? '').not.toBe(atLimitText('Product', 1))
      expect(intake?.calls).toBeUndefined()
    } finally {
      await db().from('agent_runs').delete().eq('product_id', pid)
      await db().from('tasks').delete().eq('product_id', pid)
      await db().from('notifications').delete().eq('product_id', pid)
      await db().from('products').delete().eq('id', pid)
    }
  }, 120_000)

  it('a night picked up twice still counts the calls of a step that failed in the first one', async () => {
    const r = await makeRoutine(await finishedAsk('TEST seat limit: picked up twice'), 'daily')
    await setSeatLimit('cpo', 1)
    setFakeHandler(req => ({ text: keys(req).includes('deliverable') ? JSON.stringify(DONE) : req.jsonSchema ? '{}' : 'ok' }))
    // The first night: Product's step failed after 1 call, then MarkOS closed.
    const first = await closedNight([failedStep('Repeat · TEST earlier', 'cpo', 1)])
    // Picked up (without your repeats), and MarkOS closed during that one too.
    const second = await startNight('resume', { resumedFrom: first, onlyProducts: [productId] })
    nights.push(second)
    const picked = ((await finished(second)).log as Array<Entry & { carried?: Record<string, number> }>).filter(l => l.step === 'Picked up')
    expect(picked.at(-1)?.carried).toEqual({ cpo: 1 })
    await db().from('nights').update({ status: 'failed' }).eq('id', second)
    // Picked up again: Product's 1 call from the first night still counts, so its repeat is at the limit.
    const third = await startNight('resume', { resumedFrom: second, onlyProducts: [productId], routines: true })
    nights.push(third)
    const log = (await finished(third)).log as Array<Entry & { carried?: Record<string, number> }>
    expect(log.find(l => l.step === `Repeat · ${r.name}`)).toMatchObject({ status: 'skipped', seat: 'cpo', detail: atLimitText('Product', 1) })
    // The copied "Picked up" line carries no total of its own; only the new one does (no double count).
    const carried = log.filter(l => l.carried)
    expect(carried).toHaveLength(1)
    expect(carried[0].carried?.cpo).toBe(1)
  }, 180_000)
})
