import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import { ProviderError, type ProviderRequest } from '@/lib/llm/types'
import { pause, setAway } from '@/lib/company/controls'
import { canDelegate } from '@/lib/company/work'
import {
  ALREADY_REPEATS, MAX_ROUTINES, ONE_PER_PART, REWRITE_IT, RoutineError, cadenceWords, deleteRoutine, dueRoutines, isoWeek, keepsPeriod, makeRoutine,
  nextRun, nightDateOf, pauseRoutine, periodOf, queuedForNight, resumeRoutine, runRoutine, runnableQueued, type Routine,
} from '@/lib/company/routines'
import { now, setClockForTests } from '@/lib/utils/clock'
import { startNight } from '@/lib/engine/execs/night'
import { tonightPlan } from '@/lib/company/tonight'
import { createTasks } from '@/lib/engine/execs/tasks'
import { getThread, canRepeat } from '@/lib/ui/asks'
import { repeatsView } from '@/lib/ui/settings-view'
import { resetControls } from './controls-helpers'

// Your own recurring jobs (Slice 4a-5, gap G, F2, F9): made only by your click on a finished ask
// you typed, run once per period inside the night shift, with no founder authority.
let productId = ''
const nights: string[] = []
const seen: ProviderRequest[] = []
const asks: string[] = []

const keys = (req: ProviderRequest) => Object.keys((req.jsonSchema?.properties ?? {}) as object)
function answer(req: ProviderRequest) {
  seen.push(req)
  if (keys(req).includes('deliverable')) return { text: JSON.stringify({ summary: 'Weekly numbers checked.', deliverable: 'Done.', findings: [], content_drafts: [], pipeline_adds: [], numbers_needed: [], handoffs: [], open_questions: [], cannot_do: null }) }
  return { text: req.jsonSchema ? '{}' : 'ok' }
}

/** An ask you typed, routed into these parts (no AI call: written as the router leaves it). */
async function finishedAsk(opts: { text?: string; parts?: Array<{ exec: string; task: string }>; origin?: string; tainted?: boolean; pasted?: unknown[] } = {}): Promise<string> {
  const { data, error } = await db().from('directives').insert({
    text: opts.text ?? 'TEST: routines check the sign-ups', status: 'routed', origin: opts.origin ?? 'founder', tainted: opts.tainted ?? false, pasted: opts.pasted ?? [],
  }).select('id').single()
  if (error) throw error
  asks.push(data.id)
  const parts = opts.parts ?? [{ exec: 'cpo', task: 'TEST: routines check this week’s sign-ups' }]
  const ids = await createTasks(parts.map(p => ({ exec: p.exec as 'cpo', productId, task: p.task, directiveId: data.id, origin: 'founder', tainted: opts.tainted })))
  await db().from('tasks').update({ status: 'done', result_summary: 'Done.' }).in('id', ids)
  return data.id
}

const routine = (over: Partial<Routine> = {}): Routine => ({
  id: 'r1', name: 'Weekly numbers', ask: 'Check numbers', seat: 'cpo', product_id: null, cadence: 'weekly', weekday: 1, monthday: null,
  thread_id: null, source_directive_id: null, created_at: new Date(2026, 11, 1).toISOString(), paused_at: null, held_reason: null, deleted_at: null, ...over,
})

async function finished(id: string) {
  for (let i = 0; i < 400; i++) {
    const { data } = await db().from('nights').select('*').eq('id', id).single()
    if (data && data.status !== 'running') return data
    await new Promise(r => setTimeout(r, 250))
  }
  throw new Error('the night never finished')
}

async function clearRoutines() {
  await db().from('routines').delete().not('id', 'is', null)
}

beforeAll(async () => {
  const { data, error } = await db().from('products').insert({ name: 'TEST: routines', night_enabled: true, intake_status: 'confirmed', url: '' }).select('id').single()
  if (error) throw error
  productId = data.id
})

beforeEach(async () => {
  await resetControls()
  await db().from('founder_events').insert({ kind: 'visit', at: new Date(Date.now() - 60_000).toISOString() })
  await clearRoutines()
  seen.length = 0
  setFakeHandler(answer)
})

afterEach(async () => {
  setClockForTests(null)
  await resetControls()
})

/** Tomorrow at hh:mm local (ahead of the database's clock, and never Away), moving in real time. */
function pinClock(h: number, m = 0) {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  d.setHours(h, m, 0, 0)
  const at = d.getTime()
  const t0 = Date.now()
  setClockForTests(() => at + (Date.now() - t0))
}

afterAll(async () => {
  await clearRoutines()
  if (nights.length) await db().from('nights').delete().in('id', nights)
  await db().from('tasks').delete().eq('product_id', productId)
  await db().from('directives').delete().like('text', 'TEST: routines%')
  await db().from('directives').delete().like('text', 'TEST: routines%')
  await db().from('products').delete().eq('id', productId)
})

describe('when a repeat is due (pure)', () => {
  // 14 Dec 2026 is a Monday.
  const mon = new Date(2026, 11, 14, 2)
  const tue = new Date(2026, 11, 15, 2)
  const nextMon = new Date(2026, 11, 21, 2)

  it('a weekly Monday repeat runs on the Monday night and not on Tuesday', () => {
    const r = routine()
    expect(dueRoutines([r], [], mon)).toHaveLength(1)
    const ran = [{ routine_id: r.id, period: periodOf('weekly', mon) }]
    expect(dueRoutines([r], ran, tue)).toHaveLength(0)
  })

  it('with Monday’s night missed it runs on Tuesday, once; next Monday it runs again', () => {
    const r = routine()
    expect(dueRoutines([r], [], tue)).toHaveLength(1)
    const ran = [{ routine_id: r.id, period: periodOf('weekly', tue) }]
    expect(dueRoutines([r], ran, new Date(2026, 11, 16, 2))).toHaveLength(0)
    expect(dueRoutines([r], ran, nextMon)).toHaveLength(1)
  })

  it('an earlier period is never replayed, and nothing is due before the day it was made', () => {
    // Made on Wednesday for Mondays: this week's Monday is gone, so it waits for next Monday.
    const r = routine({ created_at: new Date(2026, 11, 16, 12).toISOString() })
    expect(dueRoutines([r], [], new Date(2026, 11, 17, 2))).toHaveLength(0)
    expect(dueRoutines([r], [], nextMon)).toHaveLength(1)
    expect(nextRun(r, [], new Date(2026, 11, 16, 12))!.getDate()).toBe(21)
  })

  it('daily and monthly; paused, held and deleted repeats never run; at most 5 a night, oldest first', () => {
    expect(dueRoutines([routine({ cadence: 'daily', weekday: null })], [], tue)).toHaveLength(1)
    const monthly = routine({ cadence: 'monthly', weekday: null, monthday: 15 })
    expect(dueRoutines([monthly], [], mon)).toHaveLength(0)
    expect(dueRoutines([monthly], [], tue)).toHaveLength(1)
    expect(dueRoutines([routine({ paused_at: 'x' }), routine({ held_reason: 'restored' }), routine({ deleted_at: 'x' })], [], mon)).toHaveLength(0)
    const many = Array.from({ length: 7 }, (_, i) => routine({ id: `r${i}`, cadence: 'daily', created_at: new Date(2026, 10, 7 - i).toISOString() }))
    expect(dueRoutines(many, [], mon).map(r => r.id)).toEqual(['r6', 'r5', 'r4', 'r3', 'r2'])
  })

  it('the least recently run go first (review 4a, D3): a sixth daily repeat isn’t starved by the five oldest', () => {
    const six = Array.from({ length: 6 }, (_, i) => routine({ id: `d${i}`, cadence: 'daily', created_at: new Date(2026, 10, 1 + i).toISOString() }))
    // Last night the five oldest ran; d5 didn't.
    const ran = six.slice(0, 5).map(r => ({ routine_id: r.id, period: periodOf('daily', new Date(2026, 11, 13, 2)), at: new Date(2026, 11, 13, 3).toISOString() }))
    expect(dueRoutines(six, ran, mon).map(r => r.id)[0]).toBe('d5')
    expect(dueRoutines(six, ran, mon)).toHaveLength(5)
  })

  it('one night date, worked out at the start (review 4a, D2)', () => {
    // A Sunday repeat found at 23:58 and run at 00:05 claims one week, the week of the night's date.
    expect(nightDateOf(new Date(2026, 11, 20, 23, 58)).getDate()).toBe(21)
    expect(periodOf('weekly', nightDateOf(new Date(2026, 11, 20, 23, 58)))).toBe(periodOf('weekly', nightDateOf(new Date(2026, 11, 21, 0, 5))))
    // Monthly: a night started on 30 Nov at 23:00 belongs to 1 Dec, and claims December once.
    expect(periodOf('monthly', nightDateOf(new Date(2026, 10, 30, 23)))).toBe('2026-12')
    // Run now at 15:00, then the 02:00 night: one daily period, so one run.
    expect(periodOf('daily', nightDateOf(new Date(2026, 11, 14, 15)))).toBe(periodOf('daily', nightDateOf(new Date(2026, 11, 15, 2))))
    // A 02:00 night is that day's.
    expect(nightDateOf(new Date(2026, 11, 14, 2)).getDate()).toBe(14)
  })

  it('a held-back run keeps its period only when tomorrow night is in it (D5)', () => {
    expect(keepsPeriod({ cadence: 'daily' }, mon)).toBe(false)
    expect(keepsPeriod({ cadence: 'weekly' }, mon)).toBe(true)
    expect(keepsPeriod({ cadence: 'weekly' }, new Date(2026, 11, 20, 7))).toBe(false)
    expect(keepsPeriod({ cadence: 'monthly' }, new Date(2026, 11, 30, 7))).toBe(true)
    expect(keepsPeriod({ cadence: 'monthly' }, new Date(2026, 11, 31, 7))).toBe(false)
  })

  it('periods and words', () => {
    expect(isoWeek(mon)).toBe('2026-W51')
    expect(isoWeek(new Date(2027, 0, 1))).toBe('2026-W53')
    expect(periodOf('daily', mon)).toBe('2026-12-14')
    expect(periodOf('monthly', mon)).toBe('2026-12')
    expect(cadenceWords(routine())).toBe('Every Monday')
    expect(cadenceWords(routine({ cadence: 'monthly', monthday: 1 }))).toBe('Every month on the 1st')
    expect(cadenceWords(routine({ cadence: 'daily' }))).toBe('Every night')
  })
})

describe('making a repeat (the founder’s click)', () => {
  it('copies the part’s seat, product and task; "Repeat this" shows only on a finished ask you typed', async () => {
    const id = await finishedAsk()
    const thread = (await getThread(id))!
    expect(canRepeat(thread.asks[0])).toBe(true)
    const r = await makeRoutine(id, 'weekly', 1)
    expect(r).toMatchObject({ seat: 'cpo', product_id: productId, ask: 'TEST: routines check this week’s sign-ups', cadence: 'weekly', weekday: 1, thread_id: id, source_directive_id: id })
    const again = (await getThread(id))!
    expect(again.asks[0].repeat).toEqual({ id: r.id, words: 'Every Monday' })
    expect(canRepeat(again.asks[0])).toBe(false)
  })

  it('refuses a marked ask, a pasted ask, a two-part ask, a decision click, and an 11th', async () => {
    await expect(makeRoutine(await finishedAsk({ tainted: true }), 'daily')).rejects.toThrow(REWRITE_IT)
    await expect(makeRoutine(await finishedAsk({ pasted: [{ start: 0, end: 5 }] }), 'daily')).rejects.toThrow(REWRITE_IT)
    await expect(makeRoutine(await finishedAsk({ parts: [{ exec: 'cpo', task: 'TEST: routines a' }, { exec: 'cmo', task: 'TEST: routines b' }] }), 'daily')).rejects.toThrow(ONE_PER_PART)
    await expect(makeRoutine(await finishedAsk({ origin: 'decision' }), 'daily')).rejects.toBeInstanceOf(RoutineError)
    for (let i = 0; i < MAX_ROUTINES; i++) await makeRoutine(await finishedAsk(), 'daily')
    await expect(makeRoutine(await finishedAsk(), 'daily')).rejects.toThrow(/You have 10 repeats already/)
    // Pausing one makes room; resuming it while 10 are active is refused.
    const { data: one } = await db().from('routines').select('id').limit(1).single()
    await pauseRoutine(one!.id)
    const extra = await makeRoutine(await finishedAsk(), 'daily')
    await expect(resumeRoutine(one!.id)).rejects.toThrow(/You have 10 repeats already/)
    await deleteRoutine(extra.id)
    expect((await resumeRoutine(one!.id)).paused_at).toBeNull()
  })
})

describe('making a repeat, review 4a', () => {
  it('the same ask can’t repeat twice', async () => {
    const id = await finishedAsk()
    await makeRoutine(id, 'daily')
    await expect(makeRoutine(id, 'weekly', 1)).rejects.toThrow(ALREADY_REPEATS)
  })

  it('a double click with 9 active makes one tenth, never an eleventh (a locked count)', async () => {
    for (let i = 0; i < MAX_ROUTINES - 1; i++) await makeRoutine(await finishedAsk(), 'daily')
    const [a, b] = [await finishedAsk(), await finishedAsk()]
    const out = await Promise.allSettled([makeRoutine(a, 'daily'), makeRoutine(b, 'daily')])
    expect(out.filter(o => o.status === 'fulfilled')).toHaveLength(1)
    const { count } = await db().from('routines').select('id', { count: 'exact', head: true }).is('deleted_at', null).is('paused_at', null)
    expect(count).toBe(MAX_ROUTINES)
  })
})

describe('a run', () => {
  beforeEach(() => pinClock(2))

  it('one run per period, by the primary key; its task has no founder authority', async () => {
    const r = await makeRoutine(await finishedAsk(), 'daily')
    const at = nightDateOf(now())
    const first = await runRoutine(r, null, at)
    expect(first).toBeTruthy()
    expect(await runRoutine(r, null, at)).toBeNull()
    const { data: t } = await db().from('tasks').select('origin, tainted, parent_id, directive_id').eq('id', first!).single()
    expect(t!.origin).toBe('routine')
    expect(canDelegate(t!)).toBe(false)
    const { data: d } = await db().from('directives').select('origin, status, thread_id, text').eq('id', t!.directive_id).single()
    expect(d).toMatchObject({ origin: 'routine', status: 'routed', thread_id: r.thread_id, text: r.ask })
    await db().from('tasks').delete().eq('id', first!)
  })

  it('a night runs it after your queued work, inside step(); a second night the same day doesn’t', async () => {
    const r = await makeRoutine(await finishedAsk(), 'daily')
    const id = await startNight('manual', { onlyProducts: [productId], routines: true })
    nights.push(id)
    const night = await finished(id)
    const entry = (night.log as Array<{ step: string; status: string; seat?: string }>).find(l => l.step === `Repeat · ${r.name}`)
    expect(entry).toMatchObject({ status: 'done', seat: 'cpo' })
    const { data: runs } = await db().from('routine_runs').select('night_id, directive_id').eq('routine_id', r.id)
    expect(runs).toHaveLength(1)
    expect(runs![0].night_id).toBe(id)
    // The run shows in the thread you made it from.
    const thread = (await getThread(r.source_directive_id!))!
    expect(thread.asks.map(a => a.origin)).toEqual(['founder', 'routine'])
    const second = await startNight('manual', { onlyProducts: [productId], routines: true })
    nights.push(second)
    const again = await finished(second)
    expect((again.log as Array<{ step: string }>).some(l => l.step.startsWith('Repeat ·'))).toBe(false)
    // Settings > Repeats lists it with its last run.
    const view = await repeatsView()
    expect(view).toHaveLength(1)
    expect(view![0]).toMatchObject({ name: r.name, words: 'Every night', paused: false, held: false })
    expect(view![0].last).toBeTruthy()
  })

  it('caps: with a night cap of 4 AI calls (room for the repeat in the plan), the repeat’s step stops at the cap and its task waits in the queue', async () => {
    // Money searches the web first (one call), so the busy deliver call meets the night's cap before its own.
    const r = await makeRoutine(await finishedAsk({ parts: [{ exec: 'cfo', task: 'TEST: routines check the signup flow' }] }), 'daily')
    // The AI is busy on every deliver call, so it retries until the night's cap stops it (the
    // planner's room fits the repeat; the night's cap still holds inside it).
    setFakeHandler(req => { seen.push(req); if (keys(req).includes('deliverable')) throw new ProviderError('busy', 'overloaded'); return { text: req.jsonSchema ? '{}' : 'ok' } })
    const id = await startNight('manual', { onlyProducts: [productId], routines: true, budgets: { attempts: 4 } })
    nights.push(id)
    const night = await finished(id)
    const stop = (night.log as Array<{ step: string; detail?: string }>).find(l => l.step === 'Night shift')
    expect(stop?.detail).toBe('Tonight\'s cap of 4 AI calls was reached. The rest waits for tomorrow night.')
    // At most 3 inside the night (one call is kept for the brief, which runs after it).
    expect(seen.filter(q => keys(q).includes('deliverable')).length).toBeLessThanOrEqual(3)
    const { data: run } = await db().from('routine_runs').select('directive_id').eq('routine_id', r.id).single()
    const { data: t } = await db().from('tasks').select('status, origin, wait_reason').eq('directive_id', run!.directive_id).single()
    expect(t).toEqual({ status: 'waiting', origin: 'routine', wait_reason: 'night_cap' })
  }, 60_000)

  it('a repeat’s task left in the queue doesn’t run once the repeat is paused, deleted or held (review 4a, S2)', async () => {
    const r = await makeRoutine(await finishedAsk(), 'daily')
    const taskId = await runRoutine(r, null, nightDateOf(now()))
    const row = async () => (await db().from('tasks').select('id, origin, directive_id').eq('id', taskId!).single()).data as { id: string; origin: string; directive_id: string }
    expect(await runnableQueued([await row()])).toHaveLength(1)
    // Tonight's plan counts what the night will run (D7): the same 20, less a paused repeat's task.
    const askCount = async () => {
      const plan = await tonightPlan([], { start: now(), attemptCap: 200, portfolioReports: 0, repeats: false })
      return [...plan.steps, ...plan.pastRoom].filter(s => s.kind === 'ask').length
    }
    const before = await askCount()
    await pauseRoutine(r.id)
    expect(await runnableQueued([await row()])).toHaveLength(0)
    if (before < 20) expect(await askCount()).toBe(before - 1)
    // A night doesn't run it: it stays queued.
    const id = await startNight('manual', { onlyProducts: [productId], routines: true })
    nights.push(id)
    const night = await finished(id)
    expect((night.log as Array<{ step: string }>).some(l => l.step.includes('routines check this week'))).toBe(false)
    expect((await db().from('tasks').select('status').eq('id', taskId!).single()).data!.status).toBe('queued')
    await resumeRoutine(r.id)
    expect(await runnableQueued([await row()])).toHaveLength(1)
    await db().from('routines').update({ held_reason: 'restored' }).eq('id', r.id)
    expect(await runnableQueued([await row()])).toHaveLength(0)
    await deleteRoutine(r.id)
    expect(await runnableQueued([await row()])).toHaveLength(0)
    // Deleting it cancels the task too, so it holds no place in the seat's queue.
    expect((await db().from('tasks').select('status').eq('id', taskId!).single()).data!.status).toBe('cancelled')
    // A task that isn't a repeat's always runs; a repeat's with no repeat behind it doesn't.
    expect(await runnableQueued([{ id: 'x', origin: 'founder', directive_id: null }, { id: 'y', origin: 'routine', directive_id: null }])).toEqual([{ id: 'x', origin: 'founder', directive_id: null }])
    await db().from('tasks').delete().eq('id', taskId!)
  })

  it('resuming a repeat cancels its task left from an earlier period, so it can’t run twice (round 2)', async () => {
    const r = await makeRoutine(await finishedAsk(), 'daily')
    const oldTask = await runRoutine(r, null, nightDateOf(new Date(Date.now() - 3 * 86400_000)))
    await pauseRoutine(r.id)
    await resumeRoutine(r.id)
    const { data: t } = await db().from('tasks').select('status, error_message').eq('id', oldTask!).single()
    expect(t).toMatchObject({ status: 'cancelled', error_message: 'A newer run of its repeat replaces it.' })
    await db().from('tasks').delete().eq('id', oldTask!)
  })

  it('leftover tasks of a paused repeat never take the night’s 20 places from your asks (round 2)', async () => {
    const r = await makeRoutine(await finishedAsk(), 'daily')
    const taskId = await runRoutine(r, null, nightDateOf(now()))
    const { data: left } = await db().from('tasks').select('exec, product_id, task, origin, directive_id').eq('id', taskId!).single()
    // 24 leftovers, all older than your ask (a cap stopped them on earlier nights).
    const old = new Date(Date.now() - 86400_000).toISOString()
    const { data: copies, error } = await db().from('tasks').insert(Array.from({ length: 24 }, () => ({ ...left, status: 'queued', created_at: old }))).select('id')
    if (error) throw error
    const [mine] = await createTasks([{ exec: 'cto', productId, task: 'TEST: round 2 your ask', origin: 'night' }])
    try {
      await pauseRoutine(r.id)
      const runnable = await queuedForNight([productId])
      expect(runnable.map(t => t.id)).toContain(mine)
      expect(runnable.some(t => t.directive_id === left!.directive_id)).toBe(false)
      expect(runnable.length).toBeLessThanOrEqual(20)
    } finally {
      await db().from('tasks').delete().in('id', [taskId!, mine, ...(copies ?? []).map(c => c.id as string)])
    }
  })

  it('a failed write takes the claim back, so the period isn’t spent with no run (review 4a)', async () => {
    const r = await makeRoutine(await finishedAsk(), 'daily')
    // A product that doesn't exist makes the task write fail after the claim and the ask.
    await expect(runRoutine({ ...r, product_id: '00000000-0000-0000-0000-0000000000a4' }, null, nightDateOf(now()))).rejects.toThrow()
    const { count } = await db().from('routine_runs').select('routine_id', { count: 'exact', head: true }).eq('routine_id', r.id)
    expect(count).toBe(0)
    // And the run can still happen tonight.
    expect(await runRoutine(r, null, nightDateOf(now()))).toBeTruthy()
  })

  it('a Paused night and an Away night run no repeat', async () => {
    const r = await makeRoutine(await finishedAsk(), 'daily')
    await pause()
    const a = await startNight('schedule', { onlyProducts: [productId], routines: true })
    nights.push(a)
    await finished(a)
    await resetControls()
    await setAway(new Date(Date.now() + 7 * 86400_000))
    const b = await startNight('schedule', { onlyProducts: [productId], routines: true })
    nights.push(b)
    await finished(b)
    const { count } = await db().from('routine_runs').select('routine_id', { count: 'exact', head: true }).eq('routine_id', r.id)
    expect(count).toBe(0)
  })

  it('a scoped test night without the test switch runs none', async () => {
    const r = await makeRoutine(await finishedAsk(), 'daily')
    const id = await startNight('manual', { onlyProducts: [productId] })
    nights.push(id)
    await finished(id)
    const { count } = await db().from('routine_runs').select('routine_id', { count: 'exact', head: true }).eq('routine_id', r.id)
    expect(count).toBe(0)
  })
})

describe('Settings > Repeats', () => {
  it('isn’t there until a repeat exists', async () => {
    expect(await repeatsView()).toBeUndefined()
  })
})
