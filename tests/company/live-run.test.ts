import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { MARKED_TASK, liveRun } from '@/lib/ui/seat-room'
import { newProduct } from './work-helpers'

// Slice 5a-6: the seat room's live run. Only the seat's own running seat run; events as stored
// (already redacted); a marked task shows its placeholder; nothing for a seat with no live run.

describe.skipIf(!process.env.MARKOS_TEST_DB_URL)('the live run (test database)', () => {
  let productId = ''
  const runs: string[] = []
  const tasks: string[] = []
  beforeAll(async () => { productId = await newProduct('TEST live run') })
  afterAll(async () => {
    await db().from('run_events').delete().in('run_id', runs)
    await db().from('agent_runs').delete().in('id', runs)
    await db().from('tasks').delete().in('id', tasks)
    await db().from('products').delete().eq('id', productId)
  })

  async function run(fields: Record<string, unknown>) {
    const { data, error } = await db().from('agent_runs').insert({ product_id: productId, status: 'running', ...fields }).select('id').single()
    if (error) throw error
    runs.push(data.id as string)
    return data.id as string
  }
  async function task(words: string, tainted: boolean) {
    const { data, error } = await db().from('tasks').insert({ exec: 'cpo', product_id: productId, task: words, origin: 'night', status: 'running', tainted, ...(tainted ? { taint_kind: 'customer' } : {}) }).select('id').single()
    if (error) throw error
    tasks.push(data.id as string)
    return data.id as string
  }

  it('returns only a running seat run of that seat, with its events in order', async () => {
    expect(await liveRun('cpo')).toBeNull()
    // A marketing run and another seat's run are not this seat's live run.
    await run({ run_type: 'full', seat: 'cpo' })
    await run({ run_type: 'seat:cto', seat: 'cto' })
    expect(await liveRun('cpo')).toBeNull()
    const t = await task('TEST live run: compare the onboarding pages', false)
    const id = await run({ run_type: 'seat:cpo', seat: 'cpo', task_id: t })
    const at = (s: number) => new Date(Date.now() - s * 1000).toISOString()
    const { error } = await db().from('run_events').insert([
      { at: at(20), kind: 'status', seat: 'cpo', task_id: t, run_id: id, data: { from: 'queued', to: 'running' } },
      { at: at(10), kind: 'call', seat: 'cpo', task_id: t, run_id: id, data: { provider: 'claude-code', model: 'x', cost_usd: 0, outcome: 'ok', tries: 1, run_ms: 4000 } },
    ])
    if (error) throw error
    const live = (await liveRun('cpo'))!
    expect(live.runId).toBe(id)
    expect(live.task).toBe('TEST live run: compare the onboarding pages')
    expect(live.lines).toHaveLength(2)
    expect(live.lines[1].text).toMatch(/Product/)
    // The route answers the same, and 404 for a name that isn't a seat.
    const { GET } = await import('@/app/api/team/[seat]/live/route')
    const res = await GET(new Request('http://localhost'), { params: Promise.resolve({ seat: 'cpo' }) })
    expect((await res.json()).run.runId).toBe(id)
    expect((await GET(new Request('http://localhost'), { params: Promise.resolve({ seat: 'nobody' }) })).status).toBe(404)
    await db().from('agent_runs').update({ status: 'completed' }).eq('id', id)
  })

  it('a marked task shows its placeholder, never its words', async () => {
    const t = await task('TEST live run: the customer says invoices arrive twice', true)
    await run({ run_type: 'seat:cpo', seat: 'cpo', task_id: t })
    const live = (await liveRun('cpo'))!
    expect(live.task).toBe(MARKED_TASK)
    expect(JSON.stringify(live)).not.toContain('invoices arrive twice')
  })
})
