import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import type { ProviderRequest, ProviderResponse } from '@/lib/llm/types'
import { setClockForTests } from '@/lib/utils/clock'
import { submitAsk } from '@/lib/company/router'
import { resetWakesForTests, wakeState } from '@/lib/company/wakes'
import { startNight } from '@/lib/engine/execs/night'
import { resetControls } from './controls-helpers'
import { newProduct } from './work-helpers'
import { readSource } from '../source'

// V8 (Slice 6a-1): the morning brief, and the clean-decisions call inside it (5a-3), hold a place in
// the one-at-a-time queue like every night step. Before, they ran after the steps with no place, so
// on a model on this computer your ask typed during the brief could run beside it. Test database,
// fake AI ('fake:local' stands for a model on this computer).

const NAME = 'TEST night place'
let productId = ''
const forced = process.env.MARKOS_FORCE_MODEL
const nights: string[] = []
const asks: string[] = []
let sinceCalls = ''
let sinceNotices = ''
const until = async (fn: () => boolean | Promise<boolean>, ms = 60_000) => {
  const end = Date.now() + ms
  while (!(await fn())) { if (Date.now() > end) throw new Error('timed out'); await new Promise(r => setTimeout(r, 25)) }
}
/** The brief's own call (its schema's today_focus) or its clean-decisions call (5a-3). */
const isBrief = (req: ProviderRequest) => !!(req.jsonSchema && JSON.stringify(req.jsonSchema).includes('"today_focus"'))
  || req.system.includes('pick at most three decisions only the founder can make today')

beforeAll(async () => {
  productId = await newProduct(NAME)
  await db().from('products').update({ night_enabled: false }).eq('id', productId)
  // AI calls and notices are stamped by the database's clock: note the newest before, remove newer after.
  const { data: c } = await db().from('llm_calls').select('created_at').order('created_at', { ascending: false }).limit(1)
  sinceCalls = (c?.[0]?.created_at as string | undefined) ?? '1970-01-01T00:00:00Z'
  const { data: n } = await db().from('notifications').select('created_at').lte('created_at', new Date().toISOString()).order('created_at', { ascending: false }).limit(1)
  sinceNotices = (n?.[0]?.created_at as string | undefined) ?? '1970-01-01T00:00:00Z'
})

afterEach(async () => {
  process.env.MARKOS_FORCE_MODEL = forced
  setClockForTests(null)
  setFakeHandler(() => ({ text: '{}' }))
  await resetControls()
  resetWakesForTests()
})

afterAll(async () => {
  if (asks.length) {
    await db().from('tasks').delete().in('directive_id', asks)
    await db().from('agent_runs').delete().in('directive_id', asks)
    await db().from('directives').delete().in('id', asks)
  }
  if (nights.length) {
    await db().from('decisions').delete().in('night_id', nights)
    await db().from('agent_runs').delete().in('night_id', nights)
    await db().from('nights').delete().in('id', nights)
  }
  await db().from('tasks').delete().eq('product_id', productId)
  await db().from('products').delete().eq('id', productId)
  await db().from('llm_calls').delete().gt('created_at', sinceCalls)
  await db().from('notifications').delete().gt('created_at', sinceNotices).lte('created_at', new Date().toISOString())
})

/** 23:00 tonight, always ahead of the real clock (AI calls are stamped by the database's clock). */
function pinTonight() {
  const at = new Date(); at.setHours(23, 0, 0, 0)
  if (at.getTime() <= Date.now()) at.setDate(at.getDate() + 1)
  setClockForTests(at.getTime())
}

describe('the morning brief holds a place on this computer (V8)', () => {
  it('every AI call of the night, the brief and its clean-decisions call included, is made holding a place; an ask typed during the brief waits for it; never two calls at once', async () => {
    process.env.MARKOS_FORCE_MODEL = 'fake:local'
    pinTonight()
    const calls: Array<{ brief: boolean; holding: string[] }> = []
    let inFlight = 0
    let most = 0
    let briefSeen = false
    let open!: () => void
    const gate = new Promise<void>(r => { open = r })
    let routed = false
    setFakeHandler(async (req): Promise<Partial<ProviderResponse>> => {
      inFlight++
      most = Math.max(most, inFlight)
      try {
        const brief = isBrief(req)
        calls.push({ brief, holding: wakeState().holding.map(h => h.key) })
        if (req.prompt.includes('TEST: night place ask')) { routed = true; return { text: '{}' } }
        // The first brief call waits until the test has typed its ask and seen it wait.
        if (brief && !briefSeen) { briefSeen = true; await gate }
        return { text: '{}' }
      } finally { inFlight-- }
    })
    const night = await startNight('manual', { onlyProducts: [productId] })
    nights.push(night)
    await until(() => briefSeen)
    // The brief holds the place: your ask, typed now, waits for it.
    expect(wakeState().holding.map(h => h.key), JSON.stringify(wakeState())).toEqual([expect.stringContaining('Morning brief')])
    const ask = await submitAsk({ text: 'TEST: night place ask', origin: 'founder' })
    asks.push(ask)
    await until(() => wakeState().waiting.some(w => w.key === `directive:${ask}`))
    expect(routed).toBe(false)
    open()
    await until(async () => (await db().from('nights').select('status').eq('id', night).single()).data!.status !== 'running', 120_000)
    await until(() => routed)
    // The recording: every call the night made held a place, and the brief's calls held the brief's.
    const nightCalls = calls.filter(c => !c.holding.some(k => k.startsWith('directive:')))
    expect(nightCalls.length).toBeGreaterThan(0)
    for (const c of nightCalls) expect(c.holding, JSON.stringify(c)).not.toEqual([])
    const briefCalls = calls.filter(c => c.brief)
    expect(briefCalls.length).toBeGreaterThan(0)
    for (const c of briefCalls) expect(c.holding).toEqual([expect.stringContaining('Morning brief')])
    expect(most).toBe(1)
  }, 180_000)

  it('the brief step is not one Stop it can move aside, and keeps its own spend scope (a source check)', () => {
    const night = readSource('lib/engine/execs/night.ts')
    const at = night.indexOf("name: 'Morning brief'")
    expect(at).toBeGreaterThan(0)
    const call = night.slice(night.lastIndexOf('withPlace(', at), night.indexOf('writeBrief(nightId)', at))
    expect(call).toContain("seat: 'chief_of_staff'")
    expect(call).toContain("origin: 'night'")
    expect(call).not.toContain('preempt')
    expect(call).toContain('withSpend(briefScope')
  })
})
