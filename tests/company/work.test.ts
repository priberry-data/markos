import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import type { ProviderRequest } from '@/lib/llm/types'
import { CapReached } from '@/lib/company/call'
import { EDGES, TransitionError, canMove, edgeAllowed, finishItem, honouredCannotDo, openLoad, recoverItems, setStatus } from '@/lib/company/work'
import { ITEM_STATUSES, type ItemStatus } from '@/lib/company/words'
import { createTasks, dispatchTask, executeTask, queueHandoffs } from '@/lib/engine/execs/tasks'
import { rerouteTask } from '@/lib/engine/execs/chief-of-staff'
import { POST as taskAction } from '@/app/api/tasks/[id]/route'
import { cancelJob, isJobRunning } from '@/lib/utils/jobs'
import { isWaking } from '@/lib/company/wakes'
import { TASK, newDirective, newProduct, status, taskIn } from './work-helpers'

// The work item (Slice 3a-2): the transition table, conditional moves, seat runs, cannotDo,
// the clean-up that keeps work, the item scope and boot recovery.

const NAME = 'TEST work items'
const DATA_ENV = 'DATA_URL_TEST_WORK_ITEMS'
let productId = ''
let sql: ReturnType<typeof postgres>
const started = new Date(Date.now() - 1000).toISOString()
const props = (req: ProviderRequest) => Object.keys((req.jsonSchema?.properties ?? {}) as object)
const forced = process.env.MARKOS_FORCE_MODEL

beforeAll(async () => {
  sql = postgres(process.env.MARKOS_TEST_DB_URL!, { max: 1, onnotice: () => {} })
  productId = await newProduct(NAME)
})

afterEach(() => {
  process.env.MARKOS_FORCE_MODEL = forced
  setFakeHandler(req => ({ text: req.jsonSchema ? JSON.stringify(TASK) : 'notes' }))
})

afterAll(async () => {
  await db().from('decisions').delete().in('kind', ['hire', 'trial']) // 6a-3: gaps and typed asks can make hire cards
  delete process.env[DATA_ENV]
  await db().from('gaps').delete().gte('created_at', started)
  await db().from('team_messages').delete().eq('product_id', productId)
  await db().from('tasks').delete().eq('product_id', productId)
  await db().from('agent_runs').delete().eq('product_id', productId)
  await db().from('directives').delete().like('text', 'TEST: work%')
  await db().from('products').delete().eq('id', productId)
  await sql.end()
})

const run = (id: string) => executeTask(id)
const seatRun = async (taskId: string) => (await db().from('agent_runs').select('*').eq('task_id', taskId).maybeSingle()).data

describe('the transition table', () => {
  const EXPECTED = new Set([
    'queued>running', 'waiting>running', 'running>in_review', 'in_review>done',
    ...['queued', 'running', 'in_review'].flatMap(f => [`${f}>cannot_do`, `${f}>failed`]),
    ...['queued', 'running', 'in_review', 'waiting'].map(f => `${f}>cancelled`),
    'running>queued', 'running>waiting', 'in_review>queued', 'failed>queued', 'cancelled>queued', 'cannot_do>queued',
    'queued>queued', 'waiting>queued',
    'queued>done',
    // The seat breaker (Slice 4b-4): a tripped seat's waiting work is Couldn't do it.
    'waiting>cannot_do',
  ])

  it('allows exactly the edges in the plan, and no other pair', () => {
    for (const f of ITEM_STATUSES) for (const t of ITEM_STATUSES) {
      expect(canMove(f, t), `${f} > ${t}`).toBe(EXPECTED.has(`${f}>${t}`))
    }
  })

  it('rejected has no edge in or out', () => {
    expect(EDGES.some(e => e.to === 'rejected' || e.from.includes('rejected'))).toBe(false)
  })

  it('every other pair throws before anything is written', async () => {
    const id = await taskIn('done', { exec: 'cmo', product_id: productId })
    for (const t of ITEM_STATUSES.filter(t => !canMove('done', t))) {
      for (const by of ['start', 'finish', 'item', 'cancel', 'requeue', 'recover', 'retry', 'reroute'] as const) {
        await expect(setStatus(id, 'done', t as ItemStatus, { by })).rejects.toThrow(TransitionError)
      }
    }
    expect(await status(id)).toBe('done')
  })

  it('queued -> done is the founder\'s own to-do only', async () => {
    const d = await newDirective('TEST: work founder todo')
    const mine = await taskIn('queued', { exec: 'founder', product_id: productId, origin: 'founder', directive_id: d })
    const theirs = await taskIn('queued', { exec: 'cmo', product_id: productId })
    await expect(setStatus(mine, 'queued', 'done', { by: 'founder_done' })).rejects.toThrow(TransitionError)
    expect(await setStatus(theirs, 'queued', 'done', { by: 'founder_done', founderOnly: true })).toBe(false)
    expect(await status(theirs)).toBe('queued')
    expect(await setStatus(mine, 'queued', 'done', { by: 'founder_done', founderOnly: true })).toBe(true)
    expect(edgeAllowed('queued', 'done', 'finish')).toBe(false)
  })

  it('the trip mover only takes queued or waiting work to Couldn\'t do it (4b-4)', () => {
    expect(edgeAllowed('waiting', 'cannot_do', 'trip')).toBe(true)
    expect(edgeAllowed('queued', 'cannot_do', 'trip')).toBe(true)
    expect(edgeAllowed('running', 'cannot_do', 'trip')).toBe(false)
    expect(edgeAllowed('waiting', 'cannot_do', 'item')).toBe(false)
  })

  it('two writers racing on the same move: exactly one wins', async () => {
    const id = await taskIn('queued', { exec: 'cmo', product_id: productId })
    const r = await Promise.all([1, 2, 3].map(() => setStatus(id, 'queued', 'running', { by: 'start' })))
    expect(r.filter(Boolean)).toHaveLength(1)
  })

  it('Reroute of a done task is refused; anything else open goes back in the queue', async () => {
    const done = await taskIn('done', { exec: 'cmo', product_id: productId, result_summary: 'Kept' })
    await expect(rerouteTask(done, 'sales')).rejects.toThrow(/already done/)
    expect((await db().from('tasks').select('status, exec, result_summary').eq('id', done).single()).data).toMatchObject({ status: 'done', exec: 'cmo', result_summary: 'Kept' })
    const failed = await taskIn('failed', { exec: 'cmo', product_id: productId })
    await rerouteTask(failed, 'sales')
    cancelJob(`task:${failed}`)
    expect((await db().from('tasks').select('exec').eq('id', failed).single()).data!.exec).toBe('sales')
  })

  it('Retry works on Couldn\'t do it, and is refused for a seat that was retired', async () => {
    const cant = await taskIn('cannot_do', { exec: 'cmo', product_id: productId })
    const ok = await taskAction(new Request('http://localhost/x', { method: 'POST', body: JSON.stringify({ action: 'retry' }) }) as never, { params: Promise.resolve({ id: cant }) })
    cancelJob(`task:${cant}`)
    expect(ok.status).toBe(200)
    expect(['queued', 'running', 'in_review', 'done']).toContain(await status(cant))

    // 3b-5: the COO's seat is retired by the migration itself.
    const coo = await taskIn('cannot_do', { exec: 'coo', product_id: productId })
    const res = await taskAction(new Request('http://localhost/x', { method: 'POST', body: JSON.stringify({ action: 'retry' }) }) as never, { params: Promise.resolve({ id: coo }) })
    expect(res.status).toBe(400)
    expect(await status(coo)).toBe('cannot_do')
  })
})

describe('running a task', () => {
  it('opens a seat run with a null product, and every call it makes carries that run', async () => {
    const [id] = await createTasks([{ exec: 'cpo', productId: null, task: 'TEST: work portfolio look', origin: 'night' }])
    await run(id)
    expect(await status(id)).toBe('done')
    const r = await seatRun(id)
    expect(r).toMatchObject({ run_type: 'seat:cpo', seat: 'cpo', task_id: id, product_id: null, status: 'completed' })
    const { data: calls } = await db().from('llm_calls').select('run_id').eq('run_id', r!.id)
    expect(calls!.length).toBeGreaterThan(0)
    await db().from('tasks').delete().eq('id', id)
    await db().from('agent_runs').delete().eq('id', r!.id)
  })

  it('a citation that isn\'t in the sources is removed and the task is still Done', async () => {
    setFakeHandler(req => (props(req).includes('deliverable')
      ? { text: JSON.stringify({ ...TASK, summary: 'Looked.', findings: [{ point: 'Invented', source: 'https://never-retrieved.example/x' }] }) }
      : { text: 'notes' }))
    const [id] = await createTasks([{ exec: 'cpo', productId, task: 'TEST: work cite', origin: 'night' }])
    await run(id)
    const { data } = await db().from('tasks').select('status, result').eq('id', id).single()
    expect(data!.status).toBe('done')
    expect(JSON.stringify(data!.result)).not.toContain('never-retrieved.example')
  })

  it('an empty summary and deliverable ends failed: nothing usable came back', async () => {
    setFakeHandler(req => (props(req).includes('deliverable') ? { text: JSON.stringify({ ...TASK, summary: '', deliverable: '' }) } : { text: 'notes' }))
    const [id] = await createTasks([{ exec: 'cpo', productId, task: 'TEST: work empty', origin: 'night' }])
    await run(id)
    const { data } = await db().from('tasks').select('status, error_message').eq('id', id).single()
    expect(data).toMatchObject({ status: 'failed', error_message: 'Nothing usable came back.' })
    expect((await seatRun(id))!.status).toBe('failed')
  })

  it('cannot_do: write_code is always honoured, keeps the deliverable and writes one gap', async () => {
    const fix = 'Change the webhook handler like this:\n' + 'x'.repeat(2000)
    setFakeHandler(req => (props(req).includes('deliverable')
      ? { text: JSON.stringify({ ...TASK, summary: 'Wrote the fix.', deliverable: fix, cannot_do: { reason: 'write_code', detail: 'It needs the code changed and deployed.' } }) }
      : { text: 'notes' }))
    const d = await newDirective('TEST: work fix the webhook')
    const [id] = await createTasks([{ exec: 'cto', productId, task: 'TEST: work webhook', directiveId: d }])
    await run(id)
    const { data } = await db().from('tasks').select('status, result, cannot_do_reason, error_message').eq('id', id).single()
    expect(data).toMatchObject({ status: 'cannot_do', cannot_do_reason: 'write_code', error_message: 'It needs the code changed and deployed.' })
    expect((data!.result as { deliverable: string }).deliverable).toBe(fix)
    const { data: gaps } = await db().from('gaps').select('capability, directive_id, task_id').eq('task_id', id)
    expect(gaps).toEqual([{ capability: 'write_code', directive_id: d, task_id: id }])
  })

  it('cannot_do: other next to real work is ignored; no_data with nothing written is honoured', async () => {
    setFakeHandler(req => (props(req).includes('deliverable')
      ? { text: JSON.stringify({ ...TASK, summary: 'Plan.', deliverable: 'y'.repeat(2000), cannot_do: { reason: 'other', detail: 'Hmm.' } }) }
      : { text: 'notes' }))
    const [a] = await createTasks([{ exec: 'cpo', productId, task: 'TEST: work spurious', origin: 'night' }])
    await run(a)
    expect(await status(a)).toBe('done')
    setFakeHandler(req => (props(req).includes('deliverable')
      ? { text: JSON.stringify({ ...TASK, summary: 'No data.', deliverable: '', cannot_do: { reason: 'no_data', detail: 'There are no sign-ups recorded.' } }) }
      : { text: 'notes' }))
    const [b] = await createTasks([{ exec: 'cpo', productId, task: 'TEST: work no data', origin: 'night' }])
    await run(b)
    expect(await status(b)).toBe('cannot_do')
    expect((await db().from('gaps').select('id').eq('task_id', b)).data).toEqual([])
    expect(honouredCannotDo({ reason: 'policy', detail: '' }, 'z'.repeat(199))).toBe(true)
    expect(honouredCannotDo({ reason: 'policy', detail: '' }, 'z'.repeat(200))).toBe(false)
    expect(honouredCannotDo({ reason: 'needs_access', detail: '' }, 'z'.repeat(5000))).toBe(true)
  })

  it('a data task\'s nested queries carry the seat run\'s run_id', async () => {
    process.env[DATA_ENV] = process.env.MARKOS_TEST_DB_URL!
    setFakeHandler(req => {
      const k = props(req)
      if (k.includes('queries')) return { text: JSON.stringify({ queries: [{ purpose: 'products', sql: 'select count(*)::int as n from products' }] }) }
      if (k.includes('answer')) return { text: JSON.stringify({ answer: 'Counted.', metrics: [], findings: [], data_quality: [], caveats: [] }) }
      return { text: '{}' }
    })
    const [id] = await createTasks([{ exec: 'data', productId, task: 'TEST: work count', origin: 'night' }])
    await run(id)
    expect(await status(id)).toBe('done')
    const r = await seatRun(id)
    const { data: calls } = await db().from('llm_calls').select('run_id, agent').eq('run_id', r!.id)
    expect(calls!.length).toBeGreaterThanOrEqual(2)
    expect(calls!.every(c => c.agent === 'data')).toBe(true)
    delete process.env[DATA_ENV]
  })

  it('a task with a budget still stops at its cap when its run comes from the item scope', async () => {
    process.env.MARKOS_FORCE_MODEL = 'fake:claude-opus-5-5'
    setFakeHandler(req => ({ text: req.jsonSchema ? JSON.stringify(TASK) : 'notes', usage: { inputTokens: 0, outputTokens: 10_000, groundedRequests: 0 } }))
    const [id] = await createTasks([{ exec: 'cmo', productId, task: 'TEST: work capped', origin: 'night' }])
    const err = await executeTask(id, undefined, { budgetUsd: 0.05 }).catch(e => e)
    expect(err).toBeInstanceOf(CapReached)
    expect(await status(id)).toBe('failed')
    const r = await seatRun(id)
    const { data: calls } = await db().from('llm_calls').select('run_id').eq('run_id', r!.id)
    expect(calls).toHaveLength(1)
  })
})

describe('hand-offs and open work', () => {
  it('a waiting task counts in openLoad and in the hand-off de-duplication', async () => {
    const w = await taskIn('waiting', { exec: 'sales', product_id: productId, task: 'TEST: work waiting thing', origin: 'cmo' })
    expect((await openLoad()).get('sales')).toBeGreaterThanOrEqual(1)
    const out = await queueHandoffs([{ to: 'sales', task: 'TEST: work waiting thing', why: 'x' }], { from: 'cmo', productId, nightId: null })
    expect(out.ids).toEqual([])
    expect(out.refused).toEqual([{ to: 'sales', task: 'TEST: work waiting thing', reason: 'already open' }])
    await db().from('tasks').delete().eq('id', w)
  })

  it('a child carries its parent\'s marks and points at it and its root', async () => {
    const parent = await taskIn('done', { exec: 'cfo', product_id: productId, web: true })
    const out = await queueHandoffs([{ to: 'cto', task: 'TEST: work check the pricing code', why: 'x' }], {
      from: 'cfo', productId, nightId: null, parent: { id: parent, root_id: null, tainted: false, taint_kind: null, web: true },
    })
    const { data } = await db().from('tasks').select('parent_id, root_id, web, tainted').eq('id', out.ids[0]).single()
    expect(data).toEqual({ parent_id: parent, root_id: parent, web: true, tainted: false })
  })
})

describe('boot recovery', () => {
  it('requeues a task stuck in running or in_review and fails its seat run', async () => {
    const a = await taskIn('running', { exec: 'cmo', product_id: productId })
    const b = await taskIn('in_review', { exec: 'cmo', product_id: productId })
    const { data: r } = await db().from('agent_runs').insert({ run_type: 'seat:cmo', seat: 'cmo', task_id: a, product_id: productId, status: 'running' }).select('id').single()
    const { recoverInterruptedWork } = await import('@/lib/utils/recover-runs')
    // No wake here: this checks the sweep only (tests/company/leases.test.ts covers the restart).
    process.env.MARKOS_NO_WAKE = '1'
    try {
      await recoverInterruptedWork()
    } finally {
      delete process.env.MARKOS_NO_WAKE
    }
    expect(await status(a)).toBe('queued')
    expect(await status(b)).toBe('queued')
    expect((await db().from('agent_runs').select('status').eq('id', r!.id).single()).data!.status).toBe('failed')
    expect((await recoverItems()).filter(t => t.id === a || t.id === b)).toEqual([])
  })
})

describe('a task cancelled or moved while it works (review fixes)', () => {
  const waitUntil = async (fn: () => Promise<boolean>, ms = 30_000) => {
    const until = Date.now() + ms
    while (!(await fn())) { if (Date.now() > until) throw new Error('timed out'); await new Promise(r => setTimeout(r, 100)) }
  }

  it('keeps nothing it made once it stops being its own: no drafts, and the run closes cancelled', async () => {
    const id = await taskIn('queued', { exec: 'cmo', product_id: productId, task: 'TEST: work superseded drafts' })
    setFakeHandler(async req => {
      if (props(req).includes('deliverable')) {
        // Cancelled while the deliver call was out.
        await setStatus(id, 'running', 'cancelled', { by: 'cancel' })
        return { text: JSON.stringify({ ...TASK, content_drafts: [{ platform: 'linkedin', title: 'TEST work SUPERSEDED', body: 'A post nobody should keep.' }] }) }
      }
      return { text: 'notes' }
    })
    await run(id)
    expect(await status(id)).toBe('cancelled')
    expect((await db().from('content_items').select('id').eq('product_id', productId).eq('title', 'TEST work SUPERSEDED')).data).toEqual([])
    expect((await seatRun(id))!.status).toBe('cancelled')
    expect((await db().from('tasks').select('result').eq('id', id).single()).data!.result).toBeNull()
  })

  it('a finish that finds the task gone closes its run cancelled, not completed', async () => {
    const id = await taskIn('cancelled', { exec: 'cmo', product_id: productId })
    const { data: r } = await db().from('agent_runs').insert({ run_type: 'seat:cmo', seat: 'cmo', task_id: id, product_id: productId, status: 'running' }).select('id').single()
    expect(await finishItem(id, r!.id as string, { result: { summary: 'x', deliverable: 'x' }, sources: [] })).toBeNull()
    expect((await db().from('agent_runs').select('status').eq('id', r!.id).single()).data!.status).toBe('cancelled')
  })

  it('moving a running task stops the old run and starts it for the new seat right away', async () => {
    const id = await taskIn('queued', { exec: 'cmo', product_id: productId, task: 'TEST: work moved while running' })
    let release!: () => void
    const gate = new Promise<void>(r => { release = r })
    let held = false
    setFakeHandler(async req => {
      // The first deliver call (the CMO's) waits until the task has been moved.
      if (props(req).includes('deliverable') && !held) { held = true; await gate }
      return { text: req.jsonSchema ? JSON.stringify(TASK) : 'notes' }
    })
    dispatchTask(id)
    await waitUntil(async () => held)
    await rerouteTask(id, 'sales')
    release()
    await waitUntil(async () => (await status(id)) === 'done' && !(isWaking(`task:${id}`) || isJobRunning(`task:${id}`)))
    expect((await db().from('tasks').select('exec').eq('id', id).single()).data!.exec).toBe('sales')
    const runs = (await db().from('agent_runs').select('seat, status').eq('task_id', id).order('started_at')).data!
    expect(runs.map(r => [r.seat, r.status])).toEqual([['cmo', 'cancelled'], ['sales', 'completed']])
  })
})

