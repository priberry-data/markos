import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { newsFor, shouldReport } from '@/lib/engine/execs/news'

// A seat writes its nightly report only when code finds news since the last one.
let productId = ''
beforeAll(async () => {
  const { data, error } = await db().from('products').insert({ name: 'TEST: news', url: 'https://news.example.test', night_enabled: false }).select('id').single()
  if (error) throw error
  productId = data.id
})
afterAll(async () => {
  await db().from('exec_reports').delete().eq('product_id', productId)
  await db().from('issues').delete().eq('product_id', productId)
  await db().from('products').delete().eq('id', productId)
})

describe('reports only when there is news', () => {
  it('the first report always runs', async () => {
    expect(await shouldReport('cto', productId, [])).toBe(true)
  })

  it('no change since the last report means no report', async () => {
    await db().from('exec_reports').insert({ exec: 'cto', product_id: productId, report: { headline: 'All quiet' } })
    expect(await newsFor('cto', productId, new Date(Date.now() - 1000), [])).toEqual({})
    expect(await shouldReport('cto', productId, [])).toBe(false)
  })

  it('a new issue is news for the CTO, but not for Sales', async () => {
    await db().from('issues').insert({ product_id: productId, title: 'TEST: news issue', severity: 'high', origin: 'qa', status: 'open' })
    expect(await shouldReport('cto', productId, [])).toBe(true)
    await db().from('exec_reports').insert({ exec: 'sales', product_id: productId, report: { headline: 'Quiet' } })
    expect(await shouldReport('sales', productId, [])).toBe(false)
  })
})

describe('a night that starts late', () => {
  it('runs only checks and the brief during the working day', async () => {
    const { isLateStart } = await import('@/lib/engine/execs/night')
    const at = (h: number) => { const d = new Date(2026, 10, 27, h, 5); return d }
    expect(isLateStart(at(2))).toBe(false)
    expect(isLateStart(at(6))).toBe(false)
    expect(isLateStart(at(7))).toBe(true)
    expect(isLateStart(at(13))).toBe(true)
    expect(isLateStart(at(22))).toBe(false)
  })
})
