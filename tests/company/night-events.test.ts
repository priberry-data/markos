import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { nightEventCalls } from '@/lib/ui/nights'
import { nightRows } from '@/lib/ui/what-happened'

// 3b review C4: a night's call events are read page by page, so a database row cap (Docker's
// max_rows is 1,000) never cuts the count short silently; past the last page it reads "≈".

let nightId = ''
const started = new Date(Date.now() - 3600_000).toISOString()

beforeAll(async () => {
  const { data, error } = await db().from('nights').insert({ trigger: 'manual', status: 'completed', started_at: started, finished_at: new Date().toISOString() }).select('id').single()
  if (error) throw error
  nightId = data.id
  const base = Date.parse(started)
  const rows = Array.from({ length: 1200 }, (_, i) => ({
    at: new Date(base + i * 1000).toISOString(), kind: 'call', seat: 'cmo', night_id: nightId,
    data: { tries: 1, run_ms: 10, outcome: 'ok' }, tainted: false,
  }))
  for (let i = 0; i < rows.length; i += 500) {
    const { error: e } = await db().from('run_events').insert(rows.slice(i, i + 500))
    if (e) throw e
  }
})

afterAll(async () => {
  await db().from('run_events').delete().eq('night_id', nightId)
  await db().from('nights').delete().eq('id', nightId)
})

describe('a night\'s call events', () => {
  it('1,200 events: all read, in order, and complete', async () => {
    const { calls, complete } = await nightEventCalls(nightId)
    expect(calls).toHaveLength(1200)
    expect(complete).toBe(true)
    const ats = calls.map(c => Date.parse(c.created_at))
    expect(ats).toEqual([...ats].sort((a, b) => a - b))
  })

  it('a last page that isn\'t full is complete, even when it is the last page allowed', async () => {
    const { calls, complete } = await nightEventCalls(nightId, 2)
    expect(calls).toHaveLength(1200)
    expect(complete).toBe(true)
  })

  it('more than the pages allowed: incomplete, and the rows carry "≈" (exact false)', async () => {
    const { calls, complete } = await nightEventCalls(nightId, 1)
    expect(calls).toHaveLength(1000)
    expect(complete).toBe(false)
    const night = { id: nightId, started_at: started, finished_at: new Date().toISOString(), log: [{ step: 'CMO report', status: 'done', at: new Date().toISOString() }] }
    const rows = nightRows(night as never, calls, [], [], [], calls, complete)
    expect(rows[0].exact).toBe(false)
    expect(nightRows(night as never, calls, [], [], [], calls, true)[0].exact).toBe(true)
  })
})
