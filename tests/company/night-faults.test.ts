import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '@/lib/db'
import { startNight } from '@/lib/engine/execs/night'
import { createTasks } from '@/lib/engine/execs/tasks'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import { ProviderError, type ProviderRequest } from '@/lib/llm/types'
import { nightHealth, nightNeedsBanner } from '@/lib/company/night-health'
import { resetControls } from './controls-helpers'

// Failure sorting on a real (scripted) night (Slice 4a-2): two steps in a row that fail through
// the AI stop AI work for the night with one line; the code checks ran, the brief is by code, and
// no seat is blamed.
const HOST = 'faults.example.test'
const realFetch = globalThis.fetch
let productId = ''
const nights: string[] = []
const seen: ProviderRequest[] = []

beforeAll(async () => {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    if (u.host === HOST) return new Response('<html><title>ok</title><body>ok</body></html>', { status: 200, headers: { 'content-type': 'text/html' } })
    return realFetch(input, init)
  })
  const { data, error } = await db().from('products').insert({ name: 'TEST: night faults', night_enabled: true, intake_status: 'confirmed', url: `https://${HOST}/` }).select('id').single()
  if (error) throw error
  productId = data.id
})

beforeEach(async () => {
  await resetControls()
  await db().from('tasks').delete().eq('product_id', productId)
  seen.length = 0
})

afterAll(async () => {
  vi.unstubAllGlobals()
  if (nights.length) await db().from('nights').delete().in('id', nights)
  await db().from('tasks').delete().eq('product_id', productId)
  await db().from('qa_checks').delete().eq('product_id', productId)
  await db().from('issues').delete().eq('product_id', productId)
  await db().from('products').delete().eq('id', productId)
})

async function finished(id: string) {
  for (let i = 0; i < 400; i++) {
    const { data } = await db().from('nights').select('*').eq('id', id).single()
    if (data && data.status !== 'running') return data
    await new Promise(r => setTimeout(r, 250))
  }
  throw new Error('the night never finished')
}

describe('when the AI stops answering', () => {
  it('two timeouts in a row stop AI work: the checks ran, the brief is by code, both entries say provider, no seat is blamed', async () => {
    const ids = await createTasks([
      { exec: 'cpo', productId, task: 'TEST: faults one', origin: 'night' },
      { exec: 'cpo', productId, task: 'TEST: faults two', origin: 'night' },
      { exec: 'cpo', productId, task: 'TEST: faults three', origin: 'night' },
    ])
    // One insert gives the three the same created_at, and the queue breaks ties by id (random):
    // give them distinct times, so "three" is the newest on every OS (round 3, the Windows flake).
    const base = Date.now() - 60_000
    for (const [i, id] of ids.entries()) await db().from('tasks').update({ created_at: new Date(base + i * 1000).toISOString() }).eq('id', id)
    setFakeHandler(req => { seen.push(req); throw new ProviderError('qwen2.5:7b took more than 15 minutes to answer. Try a smaller model in Settings.', 'bad_request') })
    const id = await startNight('manual', { onlyProducts: [productId] })
    nights.push(id)
    const night = await finished(id)
    const log = night.log as Array<{ step: string; status: string; fault?: string; cause?: string; detail?: string }>
    expect(log.find(l => l.step.startsWith('Live page checks'))?.status).toBe('done')
    const failed = log.filter(l => l.status === 'failed' && l.step !== 'Night shift')
    expect(failed).toHaveLength(2)
    expect(failed.every(l => l.fault === 'provider')).toBe(true)
    expect(log.some(l => l.fault === 'seat')).toBe(false)
    const stop = log.find(l => l.step === 'Night shift')!
    expect(stop.detail).toBe('Your AI isn’t answering: A step took more than 15 minutes on qwen2.5:7b. Try a smaller model')
    // The third task was never started: it waits in the queue.
    const { data: third } = await db().from('tasks').select('status').eq('product_id', productId).eq('task', 'TEST: faults three').single()
    expect(third!.status).toBe('queued')
    // The brief is written by code: no AI call after the second failure.
    expect(night.brief.headline).toMatch(/cut short: Your AI isn’t answering/)
    // One banner, naming the cause and no seat.
    const h = nightHealth({ lastNight: night, schedule: null, now: Date.now(), tz: 'UTC' })
    expect(nightNeedsBanner(h)).toBe(true)
    expect(h.message).toContain('Your AI isn’t answering')
    expect(h.message).not.toMatch(/Product|CPO/)
  })

  it('a plan’s usage limit after the morning stops the night, and the banner says until when', async () => {
    await createTasks([{ exec: 'cpo', productId, task: 'TEST: faults limit', origin: 'night' }])
    const reset = new Date(Date.now() + 30 * 3600_000)
    const hhmm = `${String(reset.getHours()).padStart(2, '0')}:${String(reset.getMinutes()).padStart(2, '0')}`
    setFakeHandler(() => { throw new ProviderError('Claude usage limit reached', 'usage_limit', 429, reset) })
    const id = await startNight('manual', { onlyProducts: [productId] })
    nights.push(id)
    const night = await finished(id)
    const h = nightHealth({ lastNight: night, schedule: null, now: Date.now(), tz: 'UTC' })
    expect(nightNeedsBanner(h)).toBe(true)
    expect(h.message).toContain(`usage limit is reached until ${hhmm}`)
    const stop = (night.log as Array<{ step: string; fault?: string }>).find(l => l.step === 'Night shift')!
    expect(stop.fault).toBe('provider')
  })
})
