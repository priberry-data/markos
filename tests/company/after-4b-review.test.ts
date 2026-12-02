import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import type { ProviderRequest } from '@/lib/llm/types'
import { executeTask } from '@/lib/engine/execs/tasks'
import { NOT_RUN, runTask } from '@/lib/engine/execs/night'
import { Preempted } from '@/lib/company/wakes'
import { TASK, newProduct, status, taskIn } from './work-helpers'
import { readSource } from '../source'

// Review 4b, should-fix 4: a pre-empt or a stop that lands while the run checks its claim (after
// the deliver call, before anything is kept) never leaves the task in review holding its lease;
// and the night never logs a task that didn't run as done.

let productId = ''
const props = (req: ProviderRequest) => Object.keys((req.jsonSchema?.properties ?? {}) as object)
const row = async (id: string) => (await db().from('tasks').select('status, lease_token, lease_until').eq('id', id).single()).data!

beforeAll(async () => { productId = await newProduct('TEST after-4b review') })
afterEach(() => setFakeHandler(req => ({ text: req.jsonSchema ? JSON.stringify(TASK) : 'notes' })))
afterAll(async () => {
  await db().from('tasks').delete().eq('product_id', productId)
  await db().from('agent_runs').delete().eq('product_id', productId)
  await db().from('products').delete().eq('id', productId)
})

/** Runs a task whose deliver call comes back fine, with `reason` aborting the run just as it does. */
async function abortedAtReview(reason: Error) {
  const id = await taskIn('queued', { exec: 'cmo', product_id: productId, task: 'TEST: after-4b review abort at review' })
  const ctrl = new AbortController()
  setFakeHandler(req => {
    if (props(req).includes('deliverable')) { ctrl.abort(reason); return { text: JSON.stringify(TASK) } }
    return { text: 'notes' }
  })
  const out = await executeTask(id, ctrl.signal).catch(e => e as Error)
  return { id, out }
}

describe('a pre-empt or a stop during the review step', () => {
  it('Stop it: the task goes back in the queue with no lease, never stuck in review', async () => {
    const { id, out } = await abortedAtReview(new Preempted())
    expect(out).toBeNull()
    expect(await row(id)).toEqual({ status: 'queued', lease_token: null, lease_until: null })
  })

  it('Pause or your Stop: the task is cancelled with the reason, never stuck in review', async () => {
    const { id, out } = await abortedAtReview(new Error('Paused by you'))
    expect(out).toBeInstanceOf(Error)
    const r = await row(id)
    expect(r.status).toBe('cancelled')
    expect(r.lease_token).toBeNull()
    const { data } = await db().from('tasks').select('error_message').eq('id', id).single()
    expect(data!.error_message).toContain('Paused by you')
  })
})

describe('the night and a task that didn\'t run', () => {
  it('runTask says the task didn\'t run (the step is skipped), never done', async () => {
    const id = await taskIn('cancelled', { exec: 'cmo', product_id: productId, task: 'TEST: after-4b review already cancelled' })
    await expect(runTask(id, new AbortController().signal)).rejects.toThrow(NOT_RUN)
    expect(await status(id)).toBe('cancelled')
  })

  it('the step logs it as skipped with no fault (a source check)', async () => {
    const src = readSource('lib/engine/execs/night.ts')
    // Its message is NOT_RUN, or STILL_OPEN for an earlier night's task still open (5b review).
    expect(src).toMatch(/if \(err instanceof TaskNotRun\) \{ log\.push\(entry\('skipped', err\.message\)\)/)
    expect(src).toMatch(/class TaskNotRun extends Error \{ constructor\(message = NOT_RUN\)/)
  })
})
