import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { configureAccounting } from '@/lib/llm'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import { CapReached, countAttempt, installCallCaps, setPauseCheck, spendScope, withSpend } from '@/lib/company/call'
import { generateText } from '@/lib/company/llm'
import { limitCutText } from '@/lib/company/planner'
import { agentsFor } from '@/lib/company/seat-of'
import { runContent } from '@/lib/engine/agents/content'
import type { Brain } from '@/lib/engine/brain'
import { STRATEGY } from '../fixtures'
import { db } from '@/lib/db'
import { startAgentRun } from '@/lib/engine/orchestrator'
import { isJobRunning } from '@/lib/utils/jobs'
import { resetControls } from './controls-helpers'

// 5b review: a seat's nightly limit holds for calls in parallel. The content agent writes one call
// per platform at once, and the limiter gives three of them a turn together; each turn re-checks
// the limit with the attempts already under way counted, so a limit of 1 lets exactly one start.

let made = 0
beforeAll(() => {
  installCallCaps() // first, so the in-memory recorder below replaces the database one
  configureAccounting({ record: async row => { made++; countAttempt(row) }, lookupSpent: async () => 0 })
  setPauseCheck(() => false)
})
afterAll(() => {
  setFakeHandler(() => ({ text: '{}' }))
  setPauseCheck(null)
})

const marketingLimit = (calls: number, attempts = 0) =>
  spendScope({ scope: 'seat', agents: agentsFor('cmo'), maxAttempts: calls, messages: { attempts: limitCutText('Marketing', calls) } }, { attempts })
const args = (i: number) => ({ system: 's', prompt: `p${i}`, purpose: `test:${i}` })
const until = async (ok: () => boolean, ms = 3000) => {
  for (const end = Date.now() + ms; Date.now() < end && !ok();) await new Promise(r => setTimeout(r, 10))
}

describe('a seat’s limit with calls in parallel', () => {
  it('limit 1, four calls at once: exactly one call is made; the other three stop as the limit, not as errors', async () => {
    made = 0
    let seen = 0
    let open!: () => void
    const gate = new Promise<void>(r => { open = r })
    // The first call to reach the AI waits until the test lets it answer, so all four are in flight together.
    setFakeHandler(async () => { seen++; await gate; return { text: 'ok' } })
    const scope = marketingLimit(1)
    const settled: PromiseSettledResult<unknown>[] = []
    const all = withSpend(scope, () => Promise.all([0, 1, 2, 3].map(i =>
      generateText({ agent: 'content' }, args(i)).then(
        v => { settled.push({ status: 'fulfilled', value: v }); return v },
        e => { settled.push({ status: 'rejected', reason: e }); throw e },
      ).catch(e => e))))
    // Waits for the state it depends on: one call at the AI and the other three refused (or, if
    // the limit didn't hold, more than one at the AI).
    await until(() => seen > 1 || (seen === 1 && settled.length === 3))
    open()
    const results = await all
    expect(seen).toBe(1)
    expect(made).toBe(1)
    expect(scope.attempts).toBe(1)
    expect(scope.heldAttempts ?? 0).toBe(0)
    const refused = results.filter(r => r instanceof CapReached)
    expect(refused).toHaveLength(3)
    for (const r of refused) expect(r).toMatchObject({ scope: 'seat', cap: 'attempts', message: limitCutText('Marketing', 1) })
  }, 30_000)

  it('limit 3, four calls at once: three are made, the fourth stops as the limit', async () => {
    made = 0
    setFakeHandler(async () => { await new Promise(r => setTimeout(r, 20)); return { text: 'ok' } })
    const scope = marketingLimit(3)
    const results = await withSpend(scope, () => Promise.all([0, 1, 2, 3].map(i => generateText({ agent: 'content' }, args(i)).catch(e => e))))
    expect(made).toBe(3)
    expect(results.filter(r => r instanceof CapReached)).toHaveLength(1)
    expect(scope.heldAttempts ?? 0).toBe(0)
  }, 30_000)

  it('the content agent with every platform refused by the limit stops as that limit (the night reads it skipped)', async () => {
    made = 0
    setFakeHandler(() => ({ text: '{}' }))
    const brain = { product: { id: 'parallel-limit', name: 'TEST parallel limit' }, research: null, strategy: STRATEGY, strategyStatus: 'approved', rules: [] } as unknown as Brain
    const err = await withSpend(marketingLimit(1, 1), () => runContent({ agent: 'content' }, brain, { runId: null, platforms: ['linkedin', 'twitter', 'blog', 'email'] })).catch(e => e)
    expect(made).toBe(0)
    expect(err).toBeInstanceOf(CapReached)
    expect(err).toMatchObject({ scope: 'seat', message: limitCutText('Marketing', 1) })
  }, 30_000)
})

describe.skipIf(!process.env.MARKOS_TEST_DB_URL)('a run stopped by the limit (test database)', () => {
  let productId = ''
  beforeAll(async () => {
    await resetControls()
    const { data, error } = await db().from('products').insert({ name: 'TEST limit notice', night_enabled: false, intake_status: 'confirmed', url: '' }).select('id').single()
    if (error) throw error
    productId = data.id as string
    const { error: e2 } = await db().from('product_brains').upsert({ product_id: productId, strategy: STRATEGY, strategy_status: 'approved' })
    if (e2) throw e2
  })
  afterAll(async () => {
    await db().from('notifications').delete().eq('product_id', productId)
    await db().from('agent_runs').delete().eq('product_id', productId)
    await db().from('product_brains').delete().eq('product_id', productId)
    await db().from('products').delete().eq('id', productId)
    await resetControls()
  })

  it('sends no “failed” notice when every agent stopped at Marketing’s nightly limit', async () => {
    setFakeHandler(() => ({ text: '{}' }))
    // Marketing already at its limit of 1: NOVA's every platform is refused before it reaches the AI.
    const runId = await withSpend(marketingLimit(1, 1), () => startAgentRun(productId, 'content'))
    // Waits for the run's job itself to end (its status is written before its notice).
    for (let i = 0; i < 300 && isJobRunning(runId); i++) await new Promise(r => setTimeout(r, 50))
    expect(isJobRunning(runId)).toBe(false)
    const { data: run } = await db().from('agent_runs').select('status, error_message').eq('id', runId).single()
    expect(run).toMatchObject({ status: 'failed' })
    expect(run!.error_message).toContain(limitCutText('Marketing', 1))
    const { data: notes } = await db().from('notifications').select('type, title').eq('product_id', productId)
    expect((notes ?? []).filter(n => n.type === 'agent_error')).toEqual([])
  }, 30_000)
})
