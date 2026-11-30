import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { pause, resume, setAway } from '@/lib/company/controls'
import { startNight } from '@/lib/engine/execs/night'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import type { ProviderRequest } from '@/lib/llm/types'
import { resetControls } from './controls-helpers'

// Small nights (design §9, plan item 5). Pause stops every model call: the night still runs its
// code checks and leaves a brief written by code, and never gets stuck at "running". Away shrinks
// a scheduled night to its checks and the brief: no marketing, tasks, outreach or reports.

let productId = ''
const nights: string[] = []
const seen: ProviderRequest[] = []

beforeAll(async () => {
  // No URL (no live checks over the network) and no repo: the night's work is AI only.
  const { data, error } = await db().from('products').insert({ name: 'TEST: small nights', night_enabled: true, intake_status: 'none', url: '' }).select('id').single()
  if (error) throw error
  productId = data.id
})

beforeEach(async () => {
  await resetControls()
  await db().from('founder_events').insert({ kind: 'visit', at: new Date(Date.now() - 60_000).toISOString() })
  seen.length = 0
  setFakeHandler(req => { seen.push(req); return { text: req.jsonSchema ? '{}' : 'ok' } })
})

afterEach(resetControls)

afterAll(async () => {
  if (nights.length) await db().from('nights').delete().in('id', nights)
  await db().from('tasks').delete().eq('product_id', productId)
  await db().from('products').delete().eq('id', productId)
})

async function finished(id: string) {
  for (let i = 0; i < 240; i++) {
    const { data } = await db().from('nights').select('*').eq('id', id).single()
    if (data && data.status !== 'running') return data
    await new Promise(r => setTimeout(r, 250))
  }
  throw new Error('the night never finished')
}

describe('a night while Paused', () => {
  it('runs (no refusal, no stuck row), makes no AI call, and leaves a brief written by code', async () => {
    await pause()
    const id = await startNight('schedule', { onlyProducts: [productId] })
    nights.push(id)
    const night = await finished(id)
    expect(seen).toHaveLength(0)
    expect(night.status).toBe('completed')
    expect(night.brief.headline).toMatch(/Paused/)
  })

  it('after Resume, the next night is a new, full one', async () => {
    await pause()
    const first = await startNight('manual', { onlyProducts: [productId] })
    nights.push(first)
    await finished(first)
    await resume()
    const second = await startNight('manual', { onlyProducts: [productId] })
    nights.push(second)
    expect(second).not.toBe(first)
    await finished(second)
    expect(seen.length).toBeGreaterThan(1)
  })
})

describe('a scheduled night while Away', () => {
  it('does its checks and the brief only', async () => {
    await setAway(new Date(Date.now() + 7 * 86400_000))
    const id = await startNight('schedule', { onlyProducts: [productId] })
    nights.push(id)
    const night = await finished(id)
    // Every AI call is the brief's (none for intake, tasks, marketing, outreach or reports).
    const isBrief = (r: ProviderRequest) => Object.keys((r.jsonSchema?.properties ?? {}) as object).includes('the_one_thing')
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.every(isBrief)).toBe(true)
    expect(night.log.map((l: { step: string }) => l.step)).toContain('Away')
  })

  it('the founder’s own "Run night now" still runs the full night', async () => {
    await setAway(new Date(Date.now() + 7 * 86400_000))
    const id = await startNight('manual', { onlyProducts: [productId] })
    nights.push(id)
    await finished(id)
    expect(seen.length).toBeGreaterThan(1)
  })
})
