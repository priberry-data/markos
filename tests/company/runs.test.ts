import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { recoverInterruptedRuns } from '@/lib/utils/recover-runs'
import { GET as pulse } from '@/app/api/pulse/route'

// Seat runs (Phase 1) share agent_runs with marketing runs. The marketing
// readers must not see them: startup recovery, pulse, Stop agents, the panel.
let productId = ''

beforeAll(async () => {
  const { data, error } = await db().from('products').insert({ name: 'TEST: seat runs', url: 'https://seat-runs.example.test' }).select('id').single()
  if (error) throw error
  productId = data.id
})

afterAll(async () => {
  await db().from('agent_runs').delete().eq('product_id', productId)
  await db().from('products').delete().eq('id', productId)
})

describe('seat runs stay out of marketing run lists', () => {
  it('startup recovery leaves a running seat run alone', async () => {
    const { data: seat } = await db().from('agent_runs').insert({ product_id: productId, run_type: 'seat:cto', status: 'running' }).select('id').single()
    const { data: mkt } = await db().from('agent_runs').insert({ product_id: productId, run_type: 'launch', status: 'running' }).select('id').single()
    await recoverInterruptedRuns()
    const { data } = await db().from('agent_runs').select('id, status').in('id', [seat!.id, mkt!.id])
    const by = Object.fromEntries((data ?? []).map(r => [r.id, r.status]))
    expect(by[seat!.id]).toBe('running')
    expect(by[mkt!.id]).toBe('failed')
  })

  it('pulse fingerprint ignores seat runs', async () => {
    const fp = async () => (await (await pulse(new Request(`http://localhost/api/pulse?productId=${productId}`))).json()).runs
    const before = await fp()
    await db().from('agent_runs').insert({ product_id: productId, run_type: 'seat', status: 'running' })
    expect(await fp()).toBe(before)
  })
})
