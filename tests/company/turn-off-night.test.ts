import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import { ProviderError, type ProviderRequest } from '@/lib/llm/types'
import { makeRoutine } from '@/lib/company/routines'
import { forgetSeatStates } from '@/lib/company/seat-of'
import { turnSeatOff, turnedOffText } from '@/lib/company/seats'
import { startNight } from '@/lib/engine/execs/night'
import { createTasks } from '@/lib/engine/execs/tasks'
import { seatName } from '@/lib/ui/seats'
import { resetControls } from './controls-helpers'

// Review of Slice 5a (items 1 and 2): Turn off reaches a night that is already running. The night
// reads the seats again before every step, so a step of a seat turned off in the night is skipped
// before it claims its repeat's period; a step running when you click stops at once (its call in
// flight too), is skipped, never failed or Couldn't do it, and gives its period back. Either way
// the repeat runs on a later night once the seat is back (D43).

let productId = ''
const nights: string[] = []
const asks: string[] = []
const OFF = () => turnedOffText(seatName('cpo')!)
const keys = (req: ProviderRequest) => Object.keys((req.jsonSchema?.properties ?? {}) as object)
const DONE = { summary: 'Weekly numbers checked.', deliverable: 'Done.', findings: [], content_drafts: [], pipeline_adds: [], numbers_needed: [], handoffs: [], open_questions: [], cannot_do: null }

const until = async (fn: () => Promise<boolean> | boolean, ms = 30_000) => {
  const end = Date.now() + ms
  while (!(await fn())) { if (Date.now() > end) throw new Error('timed out'); await new Promise(r => setTimeout(r, 50)) }
}

async function finished(id: string) {
  for (let i = 0; i < 400; i++) {
    const { data } = await db().from('nights').select('*').eq('id', id).single()
    if (data && data.status !== 'running') return data
    await new Promise(r => setTimeout(r, 250))
  }
  throw new Error('the night never finished')
}

/** A finished ask you typed for Product (cpo), to make a repeat from. */
async function finishedAsk(text: string): Promise<string> {
  const { data, error } = await db().from('directives').insert({ text, status: 'routed', origin: 'founder' }).select('id').single()
  if (error) throw error
  asks.push(data.id)
  const ids = await createTasks([{ exec: 'cpo', productId, task: text, directiveId: data.id, origin: 'founder' }])
  await db().from('tasks').update({ status: 'done', result_summary: 'Done.' }).in('id', ids)
  return data.id
}

type Entry = { step: string; status: string; seat?: string; detail?: string; fault?: string }
const repeatEntry = (night: { log: unknown }, name: string) => (night.log as Entry[]).find(l => l.step === `Repeat · ${name}`)
const cpoOn = async () => { await db().from('seats').update({ status: 'active', tripped_at: null, tripped_reason: null }).in('key', ['cpo', 'cmo']); forgetSeatStates() }

beforeAll(async () => {
  const { data, error } = await db().from('products').insert({ name: 'TEST turn off night', night_enabled: true, intake_status: 'confirmed', url: '' }).select('id').single()
  if (error) throw error
  productId = data.id
})

beforeEach(async () => {
  await resetControls()
  await db().from('founder_events').insert({ kind: 'visit', at: new Date(Date.now() - 60_000).toISOString() })
  await db().from('routines').delete().not('id', 'is', null)
  await cpoOn()
})

afterEach(async () => {
  setFakeHandler(() => ({ text: '{}' }))
  await cpoOn()
  await resetControls()
})

afterAll(async () => {
  await db().from('routines').delete().not('id', 'is', null)
  if (nights.length) await db().from('nights').delete().in('id', nights)
  await db().from('agent_runs').delete().eq('product_id', productId)
  await db().from('tasks').delete().eq('product_id', productId)
  await db().from('tasks').delete().like('task', 'TEST turn off night%')
  for (const a of asks) await db().from('directives').delete().eq('id', a)
  await db().from('directives').delete().like('text', 'TEST turn off night%')
  await db().from('products').delete().eq('id', productId)
})

describe.skipIf(!process.env.MARKOS_TEST_DB_URL)('Turn off reaches a running night', () => {
  it('a seat turned off in the night: its later step is skipped before its repeat claims a period, and the repeat runs on a later night', async () => {
    const r = await makeRoutine(await finishedAsk('TEST turn off night: weekly numbers'), 'daily')
    // Your queued ask for Engineering runs first (before the repeats); while it runs, you turn Product off.
    const { data: ask } = await db().from('directives').insert({ text: 'TEST turn off night: an earlier ask', status: 'routed', origin: 'founder' }).select('id').single()
    asks.push(ask!.id)
    await createTasks([{ exec: 'cto', productId, task: 'TEST turn off night: an earlier step', directiveId: ask!.id, origin: 'founder' }])
    setFakeHandler(async req => {
      if (keys(req).includes('deliverable') && req.prompt.includes('an earlier step')) await turnSeatOff('cpo')
      return { text: keys(req).includes('deliverable') ? JSON.stringify(DONE) : req.jsonSchema ? '{}' : 'ok' }
    })
    const id = await startNight('manual', { onlyProducts: [productId], routines: true })
    nights.push(id)
    const night = await finished(id)
    expect((night.log as Entry[]).find(l => l.step.includes('an earlier step'))?.status).toBe('done')
    const entry = repeatEntry(night, r.name)
    expect(entry).toMatchObject({ status: 'skipped', seat: 'cpo', detail: OFF() })
    expect(entry?.fault).toBeUndefined()
    // No period claimed, no task made: nothing that could read Couldn't do it.
    expect((await db().from('routine_runs').select('routine_id').eq('routine_id', r.id)).data).toEqual([])
    expect((await db().from('tasks').select('id').eq('origin', 'routine').like('task', '%weekly numbers%')).data).toEqual([])
    // Back on: the next night runs it, and that night claims the period.
    await cpoOn()
    setFakeHandler(req => ({ text: keys(req).includes('deliverable') ? JSON.stringify(DONE) : req.jsonSchema ? '{}' : 'ok' }))
    const next = await startNight('manual', { onlyProducts: [productId], routines: true })
    nights.push(next)
    expect(repeatEntry(await finished(next), r.name)).toMatchObject({ status: 'done', seat: 'cpo' })
    expect((await db().from('routine_runs').select('night_id').eq('routine_id', r.id)).data).toEqual([{ night_id: next }])
  }, 120_000)

  it('Turn off during a step stops the call in flight: no further AI call, the step is skipped (not failed), the task is cancelled with no note, and the period is given back', async () => {
    const r = await makeRoutine(await finishedAsk('TEST turn off night: in flight'), 'daily')
    let entered = false
    let aborted = false
    setFakeHandler(req => {
      if (!(keys(req).includes('deliverable') && req.prompt.includes('in flight'))) return { text: req.jsonSchema ? '{}' : 'ok' }
      entered = true
      // As a real provider does: a cut-off request ends as a cancel.
      return new Promise((_, reject) => {
        const stop = () => { aborted = true; reject(new ProviderError('Cancelled.', 'aborted')) }
        if (req.signal?.aborted) stop()
        else req.signal?.addEventListener('abort', stop, { once: true })
      })
    })
    const id = await startNight('manual', { onlyProducts: [productId], routines: true })
    nights.push(id)
    await until(() => entered, 60_000)
    const clicked = new Date().toISOString()
    await turnSeatOff('cpo')
    const night = await finished(id)
    expect(aborted).toBe(true)
    expect(repeatEntry(night, r.name)).toMatchObject({ status: 'skipped', seat: 'cpo', detail: OFF() })
    expect(repeatEntry(night, r.name)?.fault).toBeUndefined()
    // No try, retry or repair after the click.
    const { count } = await db().from('llm_calls').select('id', { count: 'exact', head: true }).eq('agent', 'cpo').gte('created_at', clicked)
    expect(count).toBe(0)
    const { data: t } = await db().from('tasks').select('id, status, error_message').eq('origin', 'routine').like('task', '%in flight%').single()
    expect(t).toMatchObject({ status: 'cancelled', error_message: OFF() })
    const { data: notes } = await db().from('run_events').select('data').eq('kind', 'note').eq('task_id', t!.id)
    expect((notes ?? []).filter(n => (n.data as { about?: string }).about === 'failed')).toEqual([])
    // Its period is free again: the repeat runs on a later night.
    expect((await db().from('routine_runs').select('routine_id').eq('routine_id', r.id)).data).toEqual([])
  }, 120_000)

  // Round 2 (item 5): a marketing pass whose run ends cancelled because Marketing was turned off is
  // never a done step, and the product keeps its place (last_deep_night unchanged).
  const marketingEntry = (night: { log: unknown }) => (night.log as Entry[]).find(l => l.step === 'Marketing · TEST turn off night')
  const research = (req: ProviderRequest) => req.system.includes('REX')
  const hangResearch = (flag: { entered: boolean }) => (req: ProviderRequest) => {
    if (!research(req)) return { text: req.jsonSchema ? '{}' : 'ok' }
    flag.entered = true
    return new Promise<never>((_, reject) => {
      const stop = () => reject(new ProviderError('Cancelled.', 'aborted'))
      if (req.signal?.aborted) stop()
      else req.signal?.addEventListener('abort', stop, { once: true })
    })
  }
  for (const where of ['in this process', 'in another process'] as const) {
    it(`Marketing turned off ${where} while its pass runs: the step is skipped, never done, and the product keeps its place`, async () => {
      await db().from('products').update({ last_deep_night: null }).eq('id', productId)
      const flag = { entered: false }
      setFakeHandler(hangResearch(flag))
      const id = await startNight('manual', { onlyProducts: [productId] })
      nights.push(id)
      await until(() => flag.entered, 60_000)
      // Another process: only the database says so; this process learns of it from the call's watcher.
      if (where === 'in this process') await turnSeatOff('cmo')
      else await db().from('seats').update({ status: 'off' }).eq('key', 'cmo')
      const night = await finished(id)
      const entry = marketingEntry(night)
      expect(entry).toMatchObject({ status: 'skipped', seat: 'cmo', detail: turnedOffText(seatName('cmo')!) })
      expect(entry?.fault).toBeUndefined()
      expect((await db().from('products').select('last_deep_night').eq('id', productId).single()).data!.last_deep_night).toBeNull()
      const { data: run } = await db().from('agent_runs').select('status').eq('product_id', productId).eq('run_type', 'launch').order('started_at', { ascending: false }).limit(1).single()
      expect(run!.status).toBe('cancelled')
    }, 120_000)
  }
})
