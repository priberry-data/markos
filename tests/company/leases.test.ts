import postgres from 'postgres'
import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import { ProviderError, type ProviderRequest } from '@/lib/llm/types'
import { setClockForTests } from '@/lib/utils/clock'
import { isJobRunning } from '@/lib/utils/jobs'
import { isWaking } from '@/lib/company/wakes'
import { LEASE, finishItem, heartbeat, setLeaseForTests, setStatus, startItem } from '@/lib/company/work'
import { closeOrphanSeatRuns, sweepLeases } from '@/lib/company/leases'
import { executeTask, waitFor } from '@/lib/engine/execs/tasks'
import { nightHeartbeat, pickUpInterruptedNight, startNight, stoppedLine } from '@/lib/engine/execs/night'
import { askState } from '@/lib/ui/asks'
import { resetControls } from './controls-helpers'
import { TASK, newProduct, status, taskIn } from './work-helpers'

// Slice 4b-1: leases and fencing; boot resumes instead of failing; exactly-once results; an
// interrupted night picks up. Test database, fake AI, clock pinned where time matters.

const NAME = 'TEST leases'
let productId = ''
let sql: ReturnType<typeof postgres>
const props = (req: ProviderRequest) => Object.keys((req.jsonSchema?.properties ?? {}) as object)
const saved = { ms: LEASE.ms, beat: LEASE.heartbeatMs }
const nights: string[] = []
const until = async (fn: () => Promise<boolean>, ms = 30_000) => {
  const end = Date.now() + ms
  while (!(await fn())) { if (Date.now() > end) throw new Error('timed out'); await new Promise(r => setTimeout(r, 100)) }
}
const row = async (id: string) => (await db().from('tasks').select('*').eq('id', id).single()).data!

beforeAll(async () => {
  sql = postgres(process.env.MARKOS_TEST_DB_URL!, { max: 1, onnotice: () => {} })
  productId = await newProduct(NAME)
  process.env.MARKOS_NO_WAKE = '1'
})

afterEach(() => {
  setLeaseForTests(saved.ms, saved.beat)
  setClockForTests(null)
  process.env.MARKOS_NO_WAKE = '1'
  setFakeHandler(req => ({ text: req.jsonSchema ? JSON.stringify(TASK) : 'notes' }))
})

afterAll(async () => {
  delete process.env.MARKOS_NO_WAKE
  await resetControls()
  await db().from('team_messages').delete().eq('product_id', productId)
  await db().from('content_items').delete().eq('product_id', productId)
  await db().from('pipeline').delete().eq('product_id', productId)
  await db().from('tasks').delete().eq('product_id', productId)
  await db().from('agent_runs').delete().eq('product_id', productId)
  await db().from('directives').delete().like('text', 'TEST: leases%')
  if (nights.length) {
    await db().from('agent_runs').delete().in('night_id', nights)
    await db().from('nights').update({ resumed_from: null }).in('id', nights)
    await db().from('nights').delete().in('id', nights)
  }
  await db().from('products').delete().eq('id', productId)
  await sql.end()
})

describe('the claim', () => {
  it('two workers racing to start one task: exactly one wins, with a lease', async () => {
    const id = await taskIn('queued', { exec: 'cmo', product_id: productId })
    const [a, b] = await Promise.all([startItem(id), startItem(id)])
    expect([a, b].filter(Boolean)).toHaveLength(1)
    const r = await row(id)
    expect(r.status).toBe('running')
    expect(r.lease_token).toBe((a ?? b)!.token)
    expect(Date.parse(r.lease_until)).toBeGreaterThan(Date.now())
  })

  it('a heartbeat extends the lease; once the claim is gone it says so', async () => {
    const id = await taskIn('queued', { exec: 'cmo', product_id: productId })
    const s = (await startItem(id))!
    await sql`update tasks set lease_until = now() + interval '10 seconds' where id = ${id}`
    expect(await heartbeat(id, s.token)).toBe(true)
    expect(Date.parse((await row(id)).lease_until)).toBeGreaterThan(Date.now() + 60_000)
    expect(await heartbeat(id, randomUUID())).toBe(false)
    await setStatus(id, 'running', 'cancelled', { by: 'cancel' })
    expect((await row(id)).lease_token).toBeNull()
    expect(await heartbeat(id, s.token)).toBe(false)
  })
})

describe('fencing', () => {
  it('a run whose lease ran out writes nothing after the sweep gave its task to another run', async () => {
    const id = await taskIn('queued', { exec: 'cmo', product_id: productId })
    const a = (await startItem(id))!
    // A's computer froze: its lease runs out, the sweep puts the task back, B claims it.
    await sql`update tasks set lease_until = now() - interval '1 minute' where id = ${id}`
    const swept = await sweepLeases()
    expect(swept.requeued).toContain(id)
    expect((await row(id)).status).toBe('queued')
    const b = (await startItem(id))!
    expect(b.token).not.toBe(a.token)
    // A wakes up and tries to finish with its old token: nothing is written.
    await sql`update tasks set status = 'in_review' where id = ${id}`
    expect(await finishItem(id, a.runId, { result: { summary: 'A late', deliverable: 'A late' }, sources: [] }, a.token)).toBeNull()
    const r = await row(id)
    expect(r.status).toBe('in_review')
    expect(r.result).toBeNull()
    expect(r.lease_token).toBe(b.token)
    expect((await db().from('agent_runs').select('status').eq('id', a.runId).single()).data!.status).not.toBe('completed')
  })

  it('a heartbeat that finds the claim gone aborts the run: no drafts kept, the row is left to its new owner', async () => {
    setLeaseForTests(60_000, 150)
    const id = await taskIn('queued', { exec: 'cmo', product_id: productId, task: 'TEST: leases lost claim' })
    let aborted = false
    setFakeHandler(async req => {
      if (props(req).includes('deliverable')) {
        // While the deliver call is out, another run takes the claim.
        await sql`update tasks set lease_token = ${randomUUID()} where id = ${id}`
        await until(async () => !!req.signal?.aborted, 10_000).catch(() => undefined)
        aborted = !!req.signal?.aborted
        return { text: JSON.stringify({ ...TASK, content_drafts: [{ platform: 'linkedin', title: 'TEST leases LOST', body: 'A post nobody should keep.' }] }) }
      }
      return { text: 'notes' }
    })
    await executeTask(id).catch(() => undefined)
    expect(aborted).toBe(true)
    expect((await row(id)).status).toBe('running')
    expect((await db().from('content_items').select('id').eq('title', 'TEST leases LOST')).data).toEqual([])
    expect((await db().from('agent_runs').select('status').eq('task_id', id).single()).data!.status).toBe('cancelled')
  })
})

describe('boot', () => {
  it('leaves another process\'s live lease alone, and puts back one that ran out or one from before 4b', async () => {
    const live = await taskIn('running', { exec: 'cmo', product_id: productId, lease_token: randomUUID(), lease_until: new Date(Date.now() + 120_000).toISOString() })
    const old = await taskIn('in_review', { exec: 'cmo', product_id: productId })
    const { data: r1 } = await db().from('agent_runs').insert({ run_type: 'seat:cmo', seat: 'cmo', task_id: live, product_id: productId, status: 'running' }).select('id').single()
    const r = await sweepLeases()
    expect(r.requeued).toContain(old)
    expect(r.requeued).not.toContain(live)
    expect(await status(live)).toBe('running')
    expect(await status(old)).toBe('queued')
    expect(await closeOrphanSeatRuns()).toBeGreaterThanOrEqual(0)
    expect((await db().from('agent_runs').select('status').eq('id', r1!.id).single()).data!.status).toBe('running')
  })

  it('an ask cut off while being passed on is routed again, never failed', async () => {
    delete process.env.MARKOS_NO_WAKE
    setFakeHandler(req => ({
      text: req.jsonSchema && props(req).includes('parts')
        ? JSON.stringify({ kind: 'route', understanding: 'x', record_question: false, parts: [{ seat: 'cmo', product: null, task: 'TEST: leases write a post', why: 'x', priority: 'normal', due: null, needs: [], checks: ['a post'], tier: 'standard' }], clarify: null, unowned: null })
        : req.jsonSchema ? JSON.stringify(TASK) : 'notes',
    }))
    const { data } = await db().from('directives').insert({ text: 'TEST: leases cut off ask', status: 'routing', origin: 'founder' }).select('id').single()
    const r = await sweepLeases()
    expect(r.rerouted).toContain(data!.id)
    await until(async () => !(isWaking(`directive:${data!.id}`) || isJobRunning(`directive:${data!.id}`)) && (await db().from('directives').select('status').eq('id', data!.id).single()).data!.status !== 'routing')
    const d = (await db().from('directives').select('status, error_message, lease_token').eq('id', data!.id).single()).data!
    expect(d.status).toBe('routed')
    expect(d.error_message).toBeNull()
    expect(d.lease_token).toBeNull()
    const { data: made } = await db().from('tasks').select('id, source_key').eq('directive_id', data!.id)
    expect(made!.map(t => t.source_key)).toEqual([`route:${data!.id}:0`])
    for (const t of made!) await until(async () => !(isWaking(`task:${t.id}`) || isJobRunning(`task:${t.id}`)))
    // Cut off again after its tasks were written: routing again makes no second set and no call.
    await sql`update directives set status = 'routing', lease_token = null, lease_until = null where id = ${data!.id}`
    let calls = 0
    setFakeHandler(req => { calls++; return { text: req.jsonSchema ? JSON.stringify(TASK) : 'notes' } })
    process.env.MARKOS_NO_WAKE = '1'
    const { routeAsk } = await import('@/lib/company/router')
    await routeAsk(data!.id)
    expect(calls).toBe(0)
    expect((await db().from('tasks').select('id').eq('directive_id', data!.id)).data).toHaveLength(1)
    expect((await db().from('directives').select('status').eq('id', data!.id).single()).data!.status).toBe('routed')
    for (const t of made!) await until(async () => !(isWaking(`task:${t.id}`) || isJobRunning(`task:${t.id}`)))
    await db().from('tasks').delete().eq('directive_id', data!.id)
  })
})

describe('exactly once (D27)', () => {
  it('the same task run again after a crash keeps one set of hand-offs, drafts and pipeline rows', async () => {
    const { data: d } = await db().from('directives').insert({ text: 'TEST: leases replay', status: 'routed', origin: 'founder' }).select('id').single()
    const id = await taskIn('queued', { exec: 'cmo', product_id: productId, origin: 'founder', directive_id: d!.id, task: 'TEST: leases replay task' })
    let n = 0
    setFakeHandler(req => {
      if (!props(req).includes('deliverable')) return { text: 'notes' }
      if (!req.prompt.includes('TEST: leases replay task')) return { text: JSON.stringify(TASK) }
      n++
      return { text: JSON.stringify({
        ...TASK,
        content_drafts: [{ platform: 'linkedin', title: `TEST leases replay draft ${n}`, body: 'A post.' }],
        pipeline_adds: [{ kind: 'partner', name: `TEST leases org ${n}`, website: null, why_fit: 'x', source: null, contact: null, pitch_subject: null, pitch_body: null }],
        handoffs: [{ to: 'sales', task: `TEST leases follow up ${n}`, why: 'x' }],
      }) }
    })
    await executeTask(id)
    expect(await status(id)).toBe('done')
    // MarkOS stopped after keeping what it made and before finishing: the sweep put it back.
    await sql`update tasks set status = 'queued', result = null, lease_token = null, lease_until = null where id = ${id}`
    await executeTask(id)
    expect(n).toBe(2)
    const drafts = (await db().from('content_items').select('title').like('title', 'TEST leases replay draft%')).data!
    const orgs = (await db().from('pipeline').select('name').like('name', 'TEST leases org%')).data!
    const kids = (await db().from('tasks').select('task').eq('parent_id', id)).data!
    expect(drafts.map(x => x.title)).toEqual(['TEST leases replay draft 1'])
    expect(orgs.map(x => x.name)).toEqual(['TEST leases org 1'])
    expect(kids.map(x => x.task)).toEqual(['TEST leases follow up 1'])
    for (const k of (await db().from('tasks').select('id').eq('parent_id', id)).data!) await until(async () => !(isWaking(`task:${k.id}`) || isJobRunning(`task:${k.id}`)))
    await db().from('directives').delete().eq('id', d!.id)
  })
})

describe('waiting (D30)', () => {
  it('a usage limit gives waiting with the reset; the sweep after it gives queued; the ask reads Working', async () => {
    const reset = new Date(Date.now() + 3600_000)
    setFakeHandler(() => { throw new ProviderError('Claude usage limit reached', 'usage_limit', 429, reset) })
    const id = await taskIn('queued', { exec: 'cmo', product_id: productId })
    await executeTask(id).catch(() => undefined)
    const r = await row(id)
    expect(r.status).toBe('waiting')
    expect(r.wait_reason).toBe('plan_reset')
    expect(Date.parse(r.resume_after)).toBe(reset.getTime())
    expect(r.lease_token).toBeNull()
    expect(r.error_message).toMatch(/^Waiting for your plan to reset at \d\d:\d\d$/)
    expect(askState({ status: 'routed', clarify: null, error_message: null }, [{ status: r.status, error_message: r.error_message }])).toEqual({ word: 'Working', reason: null })
    expect((await sweepLeases(Date.now())).resumed).not.toContain(id)
    expect((await sweepLeases(reset.getTime() + 1000)).resumed).toContain(id)
    const after = await row(id)
    expect(after.status).toBe('queued')
    expect(after.wait_reason).toBeNull()
    expect(after.resume_after).toBeNull()
  })

  it('each wait has its reason', () => {
    expect(waitFor(new ProviderError('x', 'usage_limit')).wait_reason).toBe('plan_reset')
    expect(waitFor(new ProviderError('x', 'usage_limit')).resume_after).toBeNull()
  })
})

describe('the night\'s lease', () => {
  it('a night the sweep marked interrupted can\'t renew its lease, and its fenced writes change nothing', async () => {
    const token = randomUUID()
    const { data } = await db().from('nights').insert({ trigger: 'manual', status: 'running', lease_token: token, lease_until: new Date(Date.now() - 60_000).toISOString() }).select('id').single()
    nights.push(data!.id)
    const r = await sweepLeases()
    expect(r.interrupted.map(n => n.id)).toContain(data!.id)
    expect(await nightHeartbeat(data!.id, token)).toBe(false)
    const n = (await db().from('nights').select('status, error_message').eq('id', data!.id).single()).data!
    expect(n.status).toBe('failed')
    expect(n.error_message).toMatch(/Interrupted/)
  })

  it('starting a night marks a running one with a lapsed lease interrupted, and leaves a live one', async () => {
    const live = randomUUID()
    const { data: a } = await db().from('nights').insert({ trigger: 'manual', status: 'running', lease_token: live, lease_until: new Date(Date.now() + 120_000).toISOString() }).select('id').single()
    nights.push(a!.id)
    const r1 = (await db().rpc('markos_start_night', { p_trigger: 'manual', p_now: new Date().toISOString(), p_resumed_from: null })).data as { id: string; created: boolean }
    expect(r1).toEqual({ id: a!.id, created: false })
    await sql`update nights set lease_until = now() - interval '1 minute' where id = ${a!.id}`
    const r2 = (await db().rpc('markos_start_night', { p_trigger: 'manual', p_now: new Date().toISOString(), p_resumed_from: null })).data as { id: string; created: boolean; token: string }
    expect(r2.created).toBe(true)
    expect(r2.token).toMatch(/^[0-9a-f-]{36}$/)
    nights.push(r2.id)
    expect((await db().from('nights').select('status').eq('id', a!.id).single()).data!.status).toBe('failed')
    await db().from('nights').update({ status: 'completed', lease_token: null, lease_until: null }).eq('id', r2.id)
  })
})

describe('an interrupted night picks up (part 3)', () => {
  // Two days ago, local time, so no other test's "last visit" moves into the future.
  const day = new Date(Date.now() - 2 * 86400_000)
  const at = (h: number, m: number) => { const d = new Date(day); d.setHours(h, m, 0, 0); return d }

  async function interrupted(): Promise<{ id: string; trigger: string | null; started_at: string | null }[]> {
    const started = at(2, 0)
    const { data } = await db().from('nights').insert({
      trigger: 'schedule', status: 'running', started_at: started.toISOString(), lease_token: randomUUID(), lease_until: at(3, 45).toISOString(),
      log: [{ at: at(3, 40).toISOString(), step: `CMO report · ${NAME}`, status: 'done', detail: 'A headline' }],
    }).select('id').single()
    nights.push(data!.id)
    return [{ id: data!.id, trigger: 'schedule', started_at: started.toISOString() }]
  }

  async function visitAt(t: Date) {
    await resetControls()
    await db().from('founder_events').insert({ at: new Date(t.getTime() - 3600_000).toISOString(), kind: 'visit', path: '/' })
  }

  it('booted at 04:10: a resumed night starts, pointing at the interrupted one', async () => {
    delete process.env.MARKOS_NO_WAKE
    const list = await interrupted()
    await visitAt(at(4, 10))
    const started: Array<{ trigger: string; opts: { resumedFrom: string } }> = []
    const did = await pickUpInterruptedNight(list, at(4, 10), async (trigger, opts) => { started.push({ trigger, opts }); return 'x' })
    expect(did).toBe('resumed')
    expect(started).toEqual([{ trigger: 'resume', opts: { resumedFrom: list[0].id } }])
  })

  it('a resumed night carries over the steps already done and doesn\'t run them again', async () => {
    const list = await interrupted()
    await db().from('nights').update({ status: 'failed', lease_token: null, lease_until: null }).eq('id', list[0].id)
    const reports: string[] = []
    setFakeHandler(req => { if (/report/i.test(req.system ?? '') || props(req).includes('headline')) reports.push(req.system ?? ''); return { text: req.jsonSchema ? JSON.stringify(TASK) : 'notes' } })
    const id = await startNight('resume', { resumedFrom: list[0].id, onlyProducts: [productId] })
    nights.push(id)
    await until(async () => !isJobRunning(`night:${id}`), 120_000)
    const log = (await db().from('nights').select('log').eq('id', id).single()).data!.log as Array<{ step: string; status: string; detail?: string }>
    const cmo = log.filter(l => l.step === `CMO report · ${NAME}`)
    expect(cmo).toHaveLength(1)
    expect(cmo[0].detail).toMatch(/before MarkOS closed/)
    expect(log.some(l => l.step === 'Picked up' && /Last night stopped at 03:40 when MarkOS closed/.test(l.detail ?? ''))).toBe(true)
    expect(log.some(l => l.step === `CPO report · ${NAME}`)).toBe(true)
  })

  it('booted at 08:00: no AI work, the brief only, written by code, saying when it stopped', async () => {
    const list = await interrupted()
    await db().from('nights').update({ status: 'failed', lease_token: null, lease_until: null }).eq('id', list[0].id)
    await visitAt(at(8, 0))
    const started: string[] = []
    expect(await pickUpInterruptedNight(list, at(8, 0), async () => { started.push('night'); return 'x' })).toBe('brief')
    expect(started).toEqual([])
    const brief = (await db().from('nights').select('brief').eq('id', list[0].id).single()).data!.brief as { headline: string }
    expect(brief.headline).toContain(stoppedLine(at(3, 40)))
  })

  it('never while Paused, Away or in a server started only to post', async () => {
    const list = await interrupted()
    await db().from('nights').update({ status: 'failed', lease_token: null, lease_until: null }).eq('id', list[0].id)
    await resetControls() // no visit in 3 days: Away
    delete process.env.MARKOS_NO_WAKE
    const never = async () => { throw new Error('no night should start') }
    expect(await pickUpInterruptedNight(list, at(4, 10), never)).toBeNull()
    await visitAt(at(4, 10))
    await db().from('company_controls').update({ paused_at: at(4, 0).toISOString() }).eq('id', 1)
    expect(await pickUpInterruptedNight(list, at(4, 10), never)).toBeNull()
    await db().from('company_controls').update({ paused_at: null }).eq('id', 1)
    process.env.MARKOS_NO_WAKE = '1'
    expect(await pickUpInterruptedNight(list, at(4, 10), never)).toBeNull()
  })
})

describe('restore (rule 9)', () => {
  it('a backup with a live lease and a running task restores to queued with no lease; a running night restores failed', async () => {
    const t = await taskIn('running', { exec: 'cmo', product_id: productId, lease_token: randomUUID(), lease_until: new Date(Date.now() + 120_000).toISOString() })
    const w = await taskIn('waiting', { exec: 'cmo', product_id: productId, wait_reason: 'plan_reset', resume_after: new Date(Date.now() + 3600_000).toISOString() })
    const { data: n } = await db().from('nights').insert({ trigger: 'schedule', status: 'running', lease_token: randomUUID(), lease_until: new Date(Date.now() + 120_000).toISOString() }).select('id').single()
    nights.push(n!.id)
    await sql`select markos_restore_backfills()`
    for (const id of [t, w]) {
      const r = await row(id)
      expect(r.status).toBe('queued')
      expect(r.lease_token).toBeNull()
      expect(r.lease_until).toBeNull()
      expect(r.wait_reason).toBeNull()
    }
    const night = (await db().from('nights').select('status, error_message, lease_token').eq('id', n!.id).single()).data!
    expect(night).toEqual({ status: 'failed', error_message: 'Restored from a backup', lease_token: null })
  })
})
