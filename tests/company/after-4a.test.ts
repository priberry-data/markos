import { readFileSync } from 'node:fs'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { spendScope, withSpend, ZERO_BILLED } from '@/lib/company/call'
import { setSeatModelsForTests } from '@/lib/company/llm'
import { createTasks, executeTask } from '@/lib/engine/execs/tasks'
import { startLaunch } from '@/lib/engine/orchestrator'
import { nightTask } from '@/lib/engine/execs/night'
import { resetControls } from './controls-helpers'
import { newProduct } from './work-helpers'

// The checks left over from Slice 4a's last review round (departures-4a.md, "After release"):
// a root that can't be read makes refused work wait; a repeat's task refused in the middle of its
// run gives back its claim only when the cancel won; startLaunch checks Stop itself.

const BILLED = { provider: 'fake' as const, model: 'billed' }
let productId = ''
const realFetch = globalThis.fetch
/** Billed AI at $0 for this call: a call on a paid key is refused before it starts. */
const atZero = <T>(fn: () => Promise<T>) => withSpend(spendScope({ scope: 'night', capBilledUsd: 0 }), fn)

beforeAll(async () => {
  productId = await newProduct('TEST after 4a')
})

afterEach(async () => {
  globalThis.fetch = realFetch
  setSeatModelsForTests(null)
  await resetControls()
})

afterAll(async () => {
  await db().from('tasks').delete().eq('product_id', productId)
  await db().from('agent_runs').delete().eq('product_id', productId)
  await db().from('routines').delete().like('name', 'TEST: after 4a%')
  await db().from('directives').delete().like('text', 'TEST: after 4a%')
  await db().from('products').delete().eq('id', productId)
})

describe('work refused at $0 in the middle of its run', () => {
  it('handed on from work whose root can’t be read: it waits for a paid key, never cancelled (round 5)', async () => {
    setSeatModelsForTests({ sales: BILLED })
    // The root is the team's own work: read normally, its hand-off would be cancelled.
    const [root] = await createTasks([{ exec: 'cto', productId, task: 'TEST: after 4a a root', origin: 'night' }])
    await db().from('tasks').update({ status: 'done' }).eq('id', root)
    const [control, unread] = await createTasks([
      { exec: 'sales', productId, task: 'TEST: after 4a handed on (root read)', origin: 'cto', parentId: root, rootId: root },
      { exec: 'sales', productId, task: 'TEST: after 4a handed on (root unread)', origin: 'cto', parentId: root, rootId: root },
    ])
    await atZero(() => executeTask(control)).catch(() => undefined)
    expect((await db().from('tasks').select('status, error_message').eq('id', control).single()).data).toMatchObject({ status: 'cancelled', error_message: ZERO_BILLED })

    // The root's read fails (the database answers with an error) for this one run.
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/tasks?') && url.includes('select=origin') && url.includes(`id=eq.${root}`)) {
        return new Response(JSON.stringify({ message: 'connection reset', code: 'XX000' }), { status: 503, headers: { 'Content-Type': 'application/json' } })
      }
      return realFetch(input, init)
    }) as typeof fetch
    await atZero(() => executeTask(unread)).catch(() => undefined)
    globalThis.fetch = realFetch
    expect((await db().from('tasks').select('status, wait_reason').eq('id', unread).single()).data).toEqual({ status: 'waiting', wait_reason: 'budget' })
  })

  it('a repeat’s task gives back its period’s claim when its cancel wins, and only then', async () => {
    setSeatModelsForTests({ sales: BILLED })
    const { data: r, error } = await db().from('routines').insert({ name: 'TEST: after 4a repeat', ask: 'Follow up', seat: 'sales', product_id: productId, cadence: 'weekly', created_at: new Date().toISOString() }).select('id').single()
    if (error) throw error
    const claim = async (period: string) => {
      const { data: d } = await db().from('directives').insert({ text: `TEST: after 4a repeat ask ${period}`, target_exec: 'sales', status: 'routed', origin: 'routine', tainted: false, pasted: [] }).select('id').single()
      await db().from('routine_runs').insert({ routine_id: r!.id, period, directive_id: d!.id, at: new Date().toISOString() })
      const [task] = await createTasks([{ exec: 'sales', productId, task: `TEST: after 4a repeat task ${period}`, origin: 'routine', directiveId: d!.id as string }])
      return { directive: d!.id as string, task }
    }
    const claims = async (directive: string) => (await db().from('routine_runs').select('routine_id', { count: 'exact', head: true }).eq('directive_id', directive)).count

    // The run is refused in the middle (its call on a paid key at $0): cancelled, claim given back.
    const won = await claim('2026-W50')
    await atZero(() => executeTask(won.task)).catch(() => undefined)
    expect((await db().from('tasks').select('status').eq('id', won.task).single()).data!.status).toBe('cancelled')
    expect(await claims(won.directive)).toBe(0)

    // Someone else moved the task first (the founder cancelled it while it ran): the run's cancel
    // loses, so it gives back nothing; the claim stays with whoever owns the row now.
    const lost = await claim('2026-W51')
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      // Just before the run's own cancel lands, the task is cancelled by someone else.
      if ((init?.method ?? 'GET') === 'PATCH' && url.includes('/tasks?') && url.includes(`id=eq.${lost.task}`) && String(init?.body ?? '').includes('"cancelled"')) {
        globalThis.fetch = realFetch
        await db().from('tasks').update({ status: 'cancelled', lease_token: null, lease_until: null, error_message: 'Cancelled by you' }).eq('id', lost.task)
      }
      return realFetch(input, init)
    }) as typeof fetch
    await atZero(() => executeTask(lost.task)).catch(() => undefined)
    globalThis.fetch = realFetch
    expect((await db().from('tasks').select('status, error_message').eq('id', lost.task).single()).data).toEqual({ status: 'cancelled', error_message: 'Cancelled by you' })
    expect(await claims(lost.directive)).toBe(1)
  })
})

describe('startLaunch', () => {
  it('checks Stop itself: a stopped night starts no launch and writes no run', async () => {
    const stop = new AbortController()
    stop.abort(new Error('Stopped by you.'))
    await expect(startLaunch(productId, { signal: stop.signal })).rejects.toThrow(/Stopped/)
    const { count } = await db().from('agent_runs').select('id', { count: 'exact', head: true }).eq('product_id', productId).eq('run_type', 'launch')
    expect(count).toBe(0)
  })

  it('the night passes its Stop to it', () => {
    expect(readFileSync('lib/engine/execs/night.ts', 'utf8')).toMatch(/startLaunch\(p\.id, \{ signal \}\)/)
  })
})

describe('a Data or Prospecting task written inside its step (departures-4b, item 17)', () => {
  it('a Stop that lands while the task is written cancels it: nothing is left queued', async () => {
    const stop = new AbortController()
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await realFetch(input, init)
      // Stop pressed while the insert is on its way back.
      if ((init?.method ?? 'GET') === 'POST' && String(input).includes('/tasks') && String(init?.body ?? '').includes('TEST: after 4a written during Stop')) stop.abort(new Error('Stopped by you.'))
      return res
    }) as typeof fetch
    const err = await nightTask(stop.signal, { exec: 'data', productId, origin: 'night', nightId: null, task: 'TEST: after 4a written during Stop' }).catch(e => e)
    globalThis.fetch = realFetch
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toBe('Stopped by you.')
    const { data } = await db().from('tasks').select('status, error_message').eq('task', 'TEST: after 4a written during Stop')
    expect(data).toEqual([{ status: 'cancelled', error_message: 'Stopped by you.' }])
  })

  it('a Stop pressed before writes nothing', async () => {
    const stop = new AbortController()
    stop.abort(new Error('Stopped by you.'))
    await expect(nightTask(stop.signal, { exec: 'data', productId, origin: 'night', nightId: null, task: 'TEST: after 4a never written' })).rejects.toThrow('Stopped by you.')
    const { count } = await db().from('tasks').select('id', { count: 'exact', head: true }).eq('task', 'TEST: after 4a never written')
    expect(count).toBe(0)
  })
})
