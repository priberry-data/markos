import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import { ProviderError, type ProviderRequest } from '@/lib/llm/types'
import { generateObject } from '@/lib/company/llm'
import { withNight } from '@/lib/company/call'
import { FULL_SIZE_TEST, SeatOff, agentsFor, forgetSeatStates, holdSeatOff, isSeatOff, refuseIfSeatOff } from '@/lib/company/seat-of'
import { MYRA_STAYS_ON, turnSeatOff, turnSeatOn, turnedOffText } from '@/lib/company/seats'
import { faultOf } from '@/lib/company/faults'
import { dispatchTask } from '@/lib/engine/execs/tasks'
import { MARKETING_OFF, MARKETING_TRIPPED, MarketingOff, startLaunch } from '@/lib/engine/orchestrator'
import { checkGroup, loadGroup, readChecked } from '@/lib/company/checker'
import { isJobRunning, startJob } from '@/lib/utils/jobs'
import { isWaking } from '@/lib/company/wakes'
import { seatName } from '@/lib/ui/seats'
import { read, rel, sourceFiles } from '../ui/source'
import { TASK, newDirective, newProduct, status, taskIn } from './work-helpers'
import { TEST_PURPOSE, fullSizeTest } from '@/lib/company/ai-test'
import { modelFor } from '@/lib/llm/models'

// Slice 5a-5 (D43): Turn off. Off means 0 AI calls, enforced once at the gateway; the seat's open
// work is cancelled; Myra can't be turned off; a launch doesn't start while Marketing is off.

const OK = z.object({ ok: z.boolean() })
const until = async (fn: () => Promise<boolean> | boolean, ms = 30_000) => {
  const end = Date.now() + ms
  while (!(await fn())) { if (Date.now() > end) throw new Error('timed out'); await new Promise(r => setTimeout(r, 50)) }
}

describe('who may turn a seat off (source)', () => {
  it('turnSeatOff and turnSeatOn are called only from the team route', () => {
    const files = sourceFiles('lib', 'app', 'components').filter(f => rel(f) !== 'lib/company/seats.ts')
    for (const fn of ['turnSeatOff(', 'turnSeatOn(']) {
      expect(files.filter(f => read(f).includes(fn)).map(rel), fn).toEqual(['app/api/team/[seat]/route.ts'])
    }
  })

  it('every AI call goes through the one refusal, before guarded()', () => {
    const src = read(sourceFiles('lib').find(f => rel(f) === 'lib/company/llm.ts')!)
    expect(src.split('await refuseIfSeatOff(ctx.agent').length - 1).toBe(3)
  })

  // The night's own behaviour (a seat turned off in the night, and Turn off during a step) is
  // tested end to end in turn-off-night.test.ts.
})

/** As a real provider answers a request cut off by its signal: a cancel (never a plain error). */
const hangUntilAborted = (req: ProviderRequest, onAbort?: () => void) => new Promise<never>((_, reject) => {
  const stop = () => { onAbort?.(); reject(new ProviderError('Cancelled.', 'aborted')) }
  if (req.signal?.aborted) stop()
  else req.signal?.addEventListener('abort', stop, { once: true })
})

/** llm_calls rows for this purpose (tries reach it; a cancel never does). */
const rowsFor = async (purpose: string) => (await db().from('llm_calls').select('id', { count: 'exact', head: true }).eq('purpose', purpose)).count ?? 0

describe.skipIf(!process.env.MARKOS_TEST_DB_URL)('Turn off (test database)', () => {
  let productId = ''
  const seen: ProviderRequest[] = []
  beforeAll(async () => {
    productId = await newProduct('TEST turn off')
    process.env.MARKOS_NO_WAKE = '1'
  })
  afterEach(async () => {
    seen.length = 0
    setFakeHandler(() => ({ text: '{}' }))
    for (const k of ['cmo', 'cpo', 'data', 'gate']) await db().from('seats').update({ status: 'active', tripped_at: null, tripped_reason: null }).eq('key', k)
    forgetSeatStates()
  })
  afterAll(async () => {
    delete process.env.MARKOS_NO_WAKE
    await db().from('tasks').delete().eq('product_id', productId)
    await db().from('tasks').delete().like('task', 'TEST turn off%')
    await db().from('directives').delete().like('text', 'TEST turn off%')
    await db().from('content_items').delete().eq('product_id', productId)
    await db().from('agent_runs').delete().eq('product_id', productId)
    await db().from('products').delete().eq('id', productId)
    await db().from('llm_calls').delete().like('purpose', 'TEST turn off%')
  })

  it('round 2: one seat\'s hold is forgotten alone, so turning off a second seat can\'t drop the first one\'s', async () => {
    holdSeatOff('cpo')
    holdSeatOff('data')
    forgetSeatStates('data')
    // The database still says both are on: only the hold refuses Product's calls.
    await expect(refuseIfSeatOff('cpo')).rejects.toSatisfy(isSeatOff)
    await refuseIfSeatOff('data')
    forgetSeatStates()
    await refuseIfSeatOff('cpo')
  })

  it('round 2: a launch refused while the seat breaker has Marketing off says so, and never that you turned it off', async () => {
    await db().from('seats').update({ tripped_at: new Date().toISOString(), tripped_reason: 'TEST turn off' }).eq('key', 'cmo')
    forgetSeatStates()
    const err = await startLaunch(productId).catch(e => e)
    expect(err).toBeInstanceOf(MarketingOff)
    expect(err.message).toBe(MARKETING_TRIPPED)
    // A call refused the same way says the seat breaker's words too.
    const off = await generateObject({ agent: 'content' }, { system: 's', prompt: 'p', schema: OK, purpose: 'test' }).catch(e => e)
    expect(off).toMatchObject({ name: 'SeatOff', seat: 'cmo', tripped: true })
    expect(off.message).toMatch(/after 3 failed nights/)
  })

  it('Myra can\'t be turned off', async () => {
    await expect(turnSeatOff('chief_of_staff')).rejects.toThrow(MYRA_STAYS_ON)
    const { POST } = await import('@/app/api/team/[seat]/route')
    const res = await POST(new Request('http://localhost/api/team/chief_of_staff', { method: 'POST', body: JSON.stringify({ action: 'off' }) }), { params: Promise.resolve({ seat: 'chief_of_staff' }) })
    expect(res.status).toBe(403)
    expect((await db().from('seats').select('status').eq('key', 'chief_of_staff').single()).data!.status).toBe('active')
  })

  it('off means no call starts for any of the seat\'s agents; Myra, seatless agents and the full-size Test still run', async () => {
    setFakeHandler(req => { seen.push(req); return { text: JSON.stringify({ ok: true }) } })
    await turnSeatOff('cmo')
    for (const agent of agentsFor('cmo')) {
      const err = await generateObject({ agent: agent as never }, { system: 's', prompt: 'p', schema: OK, purpose: 'test' }).catch(e => e)
      expect(err, agent).toBeInstanceOf(SeatOff)
      expect(faultOf(err), agent).toBeNull()
    }
    expect(seen).toEqual([])
    await generateObject({ agent: 'chief_of_staff' }, { system: 's', prompt: 'p', schema: OK, purpose: 'test' })
    await generateObject({ agent: 'intake' as never }, { system: 's', prompt: 'p', schema: OK, purpose: 'test' })
    await generateObject({ agent: 'cmo' }, { system: 's', prompt: 'p', schema: OK, purpose: FULL_SIZE_TEST })
    expect(seen).toHaveLength(3)
    await turnSeatOn('cmo')
    await generateObject({ agent: 'content' }, { system: 's', prompt: 'p', schema: OK, purpose: 'test' })
    expect(seen).toHaveLength(4)
  })

  it('the real full-size Test still runs while Marketing is off and tripped, so Turn it back on works', async () => {
    expect(TEST_PURPOSE).toBe(FULL_SIZE_TEST)
    await turnSeatOff('cmo')
    await db().from('seats').update({ tripped_at: new Date().toISOString(), tripped_reason: 'TEST turn off' }).eq('key', 'cmo')
    forgetSeatStates()
    setFakeHandler(req => { seen.push(req); return { text: JSON.stringify({ ...TASK, cannot_do: null }) } })
    const test = await fullSizeTest(modelFor('cmo'))
    expect(test.ok, test.error).toBe(true)
    expect(seen).toHaveLength(1)
  })

  it('turning a seat off cancels its queued, waiting and running work and settles the asks; no call starts after the click', async () => {
    const ask = await newDirective('TEST turn off: an ask')
    const queued = await taskIn('queued', { exec: 'cpo', product_id: productId, task: 'TEST turn off queued', origin: 'founder', directive_id: ask })
    const waiting = await taskIn('waiting', { exec: 'cpo', product_id: productId, task: 'TEST turn off waiting', origin: 'night' })
    const running = await taskIn('queued', { exec: 'cpo', product_id: productId, task: 'TEST turn off running', origin: 'night' })
    let entered = false
    let aborted = false
    setFakeHandler(req => {
      seen.push(req)
      if (!req.prompt.includes('TEST turn off running')) return { text: '{}' }
      entered = true
      return hangUntilAborted(req, () => { aborted = true })
    })
    // Only the running one is started; the others stay where they are until the click.
    delete process.env.MARKOS_NO_WAKE
    try {
      dispatchTask(running)
      await until(() => entered)
    } finally { process.env.MARKOS_NO_WAKE = '1' }
    const before = seen.length
    const clicked = new Date().toISOString()
    expect(await turnSeatOff('cpo')).toBe(3)
    await until(() => !isWaking(`task:${running}`) && !isJobRunning(`task:${running}`))
    expect(aborted).toBe(true)
    for (const id of [queued, waiting, running]) expect(await status(id), id).toBe('cancelled')
    const text = turnedOffText(seatName('cpo')!)
    expect((await db().from('tasks').select('error_message').eq('id', queued).single()).data!.error_message).toBe(text)
    expect(seen.length).toBe(before)
    expect((await db().from('llm_calls').select('id', { count: 'exact', head: true }).eq('agent', 'cpo').gte('created_at', clicked)).count).toBe(0)
    // Cancelled, not failed: no "Couldn't finish" note for the running one.
    const { data: notes } = await db().from('run_events').select('data').eq('kind', 'note').eq('task_id', running)
    expect((notes ?? []).filter(n => (n.data as { about?: string }).about === 'failed')).toEqual([])
    // The ask its task belonged to is settled: it no longer waits on anything.
    expect((await db().from('directives').select('outcome').eq('id', ask).single()).data!.outcome).not.toBeNull()
  })

  it('a night\'s AI call in flight stops at Turn off: it ends as the seat being off, and no try, retry or repair starts after the click', async () => {
    const P = 'TEST turn off: a night call ' + crypto.randomUUID()
    let entered = false
    setFakeHandler(req => { if (!req.prompt.includes(P)) return { text: '{}' }; entered = true; return hangUntilAborted(req) })
    let out: unknown = null
    const nightId = crypto.randomUUID()
    // The night's own job, as the night runs its steps: Turn off reaches the call through its seat.
    startJob(`night:${nightId}`, signal => withNight(nightId, () => generateObject({ agent: 'cpo', signal }, { system: 's', prompt: P, schema: OK, purpose: P })).then(r => { out = r }, e => { out = e }))
    await until(() => entered)
    expect(await rowsFor(P)).toBe(0)
    await turnSeatOff('cpo')
    await until(() => out !== null)
    expect(isSeatOff(out)).toBe(true)
    expect(faultOf(out)).toBeNull()
    expect(await rowsFor(P)).toBe(0)
    // Its call event says why it stopped (no try reached the AI's records, so it carries no purpose).
    const { data: ev } = await db().from('run_events').select('data').eq('kind', 'call').eq('data->>agent', 'cpo').eq('night_id', nightId).order('id', { ascending: false }).limit(1)
    expect((ev?.[0]?.data as { outcome?: string } | undefined)?.outcome).toBe('seat_off')
  })

  it('a Turn off this process didn\'t make (another process, the seat row flipped) stops the next repair and the next retry: each try reads the seat again', async () => {
    const flip = async () => { await db().from('seats').update({ status: 'off' }).eq('key', 'cpo'); forgetSeatStates() }
    // A repair: the first answer doesn't fit, and the seat goes off while it was out.
    const R = 'TEST turn off: a repair ' + crypto.randomUUID()
    setFakeHandler(async req => { if (req.prompt.includes(R)) await flip(); return { text: '{"nope":1}' } })
    const repair = await generateObject({ agent: 'cpo' }, { system: 's', prompt: R, schema: OK, purpose: R }).catch(e => e)
    expect(isSeatOff(repair)).toBe(true)
    expect(await rowsFor(R)).toBe(1)
    await db().from('seats').update({ status: 'active' }).eq('key', 'cpo'); forgetSeatStates()
    // A retry: the AI was busy, and the seat goes off before the next try.
    const T = 'TEST turn off: a retry ' + crypto.randomUUID()
    setFakeHandler(async req => { if (req.prompt.includes(T)) { await flip(); throw new ProviderError('busy', 'overloaded') } return { text: '{}' } })
    const retry = await generateObject({ agent: 'cpo' }, { system: 's', prompt: T, schema: OK, purpose: T }).catch(e => e)
    expect(isSeatOff(retry)).toBe(true)
    expect(await rowsFor(T)).toBe(1)
  })

  it('a call in flight in a process that didn\'t make the Turn off still stops, within about a second', async () => {
    const W = 'TEST turn off: watched ' + crypto.randomUUID()
    let entered = false
    setFakeHandler(async req => {
      if (!req.prompt.includes(W)) return { text: '{}' }
      entered = true
      // Only the database changes: nothing in this process is told.
      await db().from('seats').update({ status: 'off' }).eq('key', 'cpo')
      return hangUntilAborted(req)
    })
    const started = Date.now()
    const err = await generateObject({ agent: 'cpo' }, { system: 's', prompt: W, schema: OK, purpose: W }).catch(e => e)
    expect(entered).toBe(true)
    expect(isSeatOff(err)).toBe(true)
    expect(Date.now() - started).toBeLessThan(5000)
    expect(await rowsFor(W)).toBe(0)
  })

  it('a task whose call lands between the switch and the abort ends cancelled, "You turned … off", with no Couldn\'t finish note', async () => {
    const id = await taskIn('queued', { exec: 'cpo', product_id: productId, task: 'TEST turn off landing', origin: 'night' })
    setFakeHandler(async req => {
      if (!req.prompt.includes('TEST turn off landing')) return { text: '{}' }
      // The switch is written, but nothing was aborted yet: the answer lands, and doesn't fit.
      await db().from('seats').update({ status: 'off' }).eq('key', 'cpo'); forgetSeatStates()
      return { text: '{"nope":1}' }
    })
    delete process.env.MARKOS_NO_WAKE
    try {
      dispatchTask(id)
      await until(async () => (await status(id)) === 'cancelled')
      await until(() => !isWaking(`task:${id}`) && !isJobRunning(`task:${id}`))
    } finally { process.env.MARKOS_NO_WAKE = '1' }
    expect((await db().from('tasks').select('error_message').eq('id', id).single()).data!.error_message).toBe(turnedOffText(seatName('cpo')!))
    const { data: notes } = await db().from('run_events').select('data').eq('kind', 'note').eq('task_id', id)
    expect((notes ?? []).filter(n => (n.data as { about?: string }).about === 'failed')).toEqual([])
  })

  it('turning on works; a seat the breaker turned off must use Turn it back on (the Test first)', async () => {
    await turnSeatOff('data')
    expect((await db().from('seats').select('status').eq('key', 'data').single()).data!.status).toBe('off')
    await turnSeatOn('data')
    expect((await db().from('seats').select('status').eq('key', 'data').single()).data!.status).toBe('active')
    await db().from('seats').update({ tripped_at: new Date().toISOString(), tripped_reason: 'TEST' }).eq('key', 'data')
    await expect(turnSeatOn('data')).rejects.toThrow(/Turn it back on/)
  })

  it('with Marketing off no launch starts: startLaunch and run-agents refuse with one line', async () => {
    await turnSeatOff('cmo')
    await expect(startLaunch(productId)).rejects.toBeInstanceOf(MarketingOff)
    const { POST } = await import('@/app/api/products/[id]/run-agents/route')
    const res = await POST(new Request(`http://localhost/api/products/${productId}/run-agents`, { method: 'POST' }), { params: Promise.resolve({ id: productId }) })
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe(MARKETING_OFF)
    expect((await db().from('agent_runs').select('id').eq('product_id', productId).not('run_type', 'like', 'seat%')).data).toEqual([])
  })

  it('the Checker off makes drafts not checked, with no call', async () => {
    setFakeHandler(req => { seen.push(req); return { text: '{}' } })
    const { data } = await db().from('content_items').insert({ product_id: productId, platform: 'linkedin', title: 'TEST turn off draft', body: 'A post.', status: 'draft' }).select('id').single()
    await turnSeatOff('gate')
    expect(await checkGroup((await loadGroup(`post:${data!.id}`))!)).toEqual(['not_checked'])
    expect(readChecked((await db().from('content_items').select('checked').eq('id', data!.id).single()).data!.checked)!.why_not).toBe('The Checker is off')
    expect(seen).toEqual([])
  })
})
