import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { configureAccounting } from '@/lib/llm'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import { CapReached, countAttempt, guarded, installCallCaps, setPauseCheck, spendScope, withSpend } from '@/lib/company/call'
import { generateText as llmText } from '@/lib/llm'
import { stopAllCalls } from '@/lib/utils/jobs'
import { generateText } from '@/lib/company/llm'
import { isLimitText, limitCutText, limitHeldText } from '@/lib/company/planner'
import { ProviderError } from '@/lib/llm/types'
import { agentsFor } from '@/lib/company/seat-of'
import { nothingWritten, runContent } from '@/lib/engine/agents/content'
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

describe('V3 (6a-1): a real failure is never hidden behind a limit refusal', () => {
  // How the pass settles (pure), and, since the 6a review, end to end: an attempt that fails and
  // whose count reaches the seat's limit ends its call as that real error; the limit refuses only
  // the next attempt's turn.
  const brain = { product: { id: 'parallel-limit', name: 'TEST parallel limit' }, research: null, strategy: STRATEGY, strategyStatus: 'approved', rules: [] } as unknown as Brain

  it('one platform with a provider error and the others at the limit, nothing written: the pass fails as the provider error, which the night reads as a failure', () => {
    // As the content pass settles them: one platform's call met a provider error, the other
    // three were refused by Marketing's limit before they started.
    const limit = new CapReached('attempts', limitCutText('Marketing', 1), 'seat')
    const results: PromiseSettledResult<unknown>[] = [
      { status: 'rejected', reason: new ProviderError('TEST: the provider refused the request', 'bad_request', 400) },
      { status: 'rejected', reason: limit }, { status: 'rejected', reason: limit }, { status: 'rejected', reason: limit },
    ]
    const err = nothingWritten(['linkedin', 'twitter', 'blog', 'email'], results)
    expect(err).not.toBeInstanceOf(CapReached)
    expect(err.message).toBe("NOVA could not write any content. linkedin: TEST: the provider refused the request (twitter, blog, email stopped at the team member's nightly limit)")
    // The night maps a marketing failure back to the limit only through isLimitText (night.ts,
    // waitForRun); this message never matches it, so the step is failed and the seat breaker
    // counts it.
    expect(isLimitText(err.message)).toBe(false)
  })

  it('a pass that wrote nothing with only real failures fails with them', () => {
    const err = nothingWritten(['linkedin'], [{ status: 'rejected', reason: new Error('TEST: bad answer') }])
    expect(err.message).toBe('NOVA could not write any content. linkedin: TEST: bad answer')
  })

  it('end to end: the last allowed attempt fails (401) — the call ends as that error, not the limit; the seat’s next call is refused as the limit', async () => {
    made = 0
    setFakeHandler(() => { throw new ProviderError('TEST: bad key', 'auth', 401) })
    const scope = marketingLimit(1)
    const [first, next] = await withSpend(scope, async () => [
      await generateText({ agent: 'content' }, args(0)).catch(e => e),
      await generateText({ agent: 'content' }, args(1)).catch(e => e),
    ])
    expect(made).toBe(1)
    expect(first).toBeInstanceOf(ProviderError)
    expect(first).toMatchObject({ kind: 'auth', message: 'TEST: bad key' })
    expect(next).toBeInstanceOf(CapReached)
    expect(next).toMatchObject({ scope: 'seat', message: limitCutText('Marketing', 1) })
  }, 30_000)

  it('end to end: a busy AI (503) on the last allowed attempt ends as that error; its retry is never started', async () => {
    made = 0
    let seen = 0
    setFakeHandler(() => { seen++; throw new ProviderError('TEST: busy', 'overloaded', 503) })
    const err = await withSpend(marketingLimit(1), () => generateText({ agent: 'content' }, args(0))).catch(e => e)
    expect(seen).toBe(1)
    expect(made).toBe(1)
    expect(err).toBeInstanceOf(ProviderError)
    expect(err).toMatchObject({ kind: 'overloaded' })
  }, 30_000)

  it('end to end: an answer that worked at the limit is unchanged', async () => {
    made = 0
    setFakeHandler(() => ({ text: 'ok' }))
    const r = await withSpend(marketingLimit(1), () => generateText({ agent: 'content' }, args(0)))
    expect(r.text).toBe('ok')
    expect(made).toBe(1)
  }, 30_000)

  it('every platform at the limit still throws the limit', async () => {
    setFakeHandler(() => ({ text: '{}' }))
    const err = await withSpend(marketingLimit(1, 1), () => runContent({ agent: 'content' }, brain, { runId: null, platforms: ['linkedin', 'twitter'] })).catch(e => e)
    expect(err).toBeInstanceOf(CapReached)
    expect(isLimitText(err.message)).toBe(true)
  }, 30_000)
})

describe('V1 and V2 (6a-1): a place held by a call still finishing', () => {
  /** As the night makes a seat's scope (night.ts): both lines. */
  const nightLimit = (calls: number) => spendScope({ scope: 'seat', agents: agentsFor('cmo'), maxAttempts: calls,
    messages: { attempts: limitCutText('Marketing', calls), held: limitHeldText('Marketing', calls) } })
  /** A call that runs until its signal aborts. */
  const hang = (req: { signal?: AbortSignal }) => new Promise<never>((_, reject) => {
    req.signal?.addEventListener('abort', () => reject(req.signal!.reason), { once: true })
  })

  it('V1: calls refused while another call holds the last place say "stopped at its limit … still finishing", never "reached"', async () => {
    made = 0
    let seen = 0
    let open!: () => void
    const gate = new Promise<void>(r => { open = r })
    setFakeHandler(async () => { seen++; await gate; return { text: 'ok' } })
    const scope = nightLimit(1)
    const settled: unknown[] = []
    const all = withSpend(scope, () => Promise.all([0, 1, 2].map(i => generateText({ agent: 'content' }, args(i)).catch(e => { settled.push(e); return e }))))
    await until(() => seen === 1 && settled.length === 2)
    open()
    const results = await all
    const refused = results.filter(r => r instanceof CapReached) as CapReached[]
    expect(refused).toHaveLength(2)
    for (const r of refused) {
      expect(r.message).toBe('Marketing stopped at its limit of 1 AI call tonight. A call that was still finishing counts toward it.')
      expect(r.message).not.toContain('reached')
      expect(r.scope).toBe('seat')
      // Still read as the limit wherever a run's error carries it back.
      expect(isLimitText(r.message)).toBe(true)
    }
    expect(made).toBe(1)
  }, 30_000)

  it('V1: once the limit is counted, the line is the usual "reached"', async () => {
    const scope = nightLimit(1)
    scope.attempts = 1
    const err = await withSpend(scope, () => generateText({ agent: 'content' }, args(9))).catch(e => e)
    expect(err).toMatchObject({ message: limitCutText('Marketing', 1) })
  })

  it('V2: limit 2, call A stopped by Pause while it holds its place gives the place back', async () => {
    const scope = nightLimit(2)
    setFakeHandler(req => hang(req))
    const a = withSpend(scope, () => generateText({ agent: 'content' }, args(0))).catch(e => e)
    await until(() => (scope.heldAttempts ?? 0) === 1)
    expect(stopAllCalls()).toBeGreaterThanOrEqual(1)
    const err = await a
    expect(err).toMatchObject({ cap: 'paused' })
    expect(scope.heldAttempts ?? 0).toBe(0)
    expect(scope.attempts).toBe(0)
  }, 30_000)

  it('V2: limit 2, call A stopped by its time limit while it holds its place gives the place back', async () => {
    const scope = nightLimit(2)
    setFakeHandler(req => hang(req))
    const a = withSpend(scope, () => guarded({ agent: 'content' }, ctx => llmText(ctx, args(0)), { deadlineMs: 300 })).catch(e => e)
    await until(() => (scope.heldAttempts ?? 0) === 1)
    const err = await a
    expect(err).toMatchObject({ cap: 'minutes' })
    expect(scope.heldAttempts ?? 0).toBe(0)
    // The place is free again: the next two calls both run.
    setFakeHandler(() => ({ text: 'ok' }))
    made = 0
    await withSpend(scope, () => Promise.all([1, 2].map(i => generateText({ agent: 'content' }, args(i)))))
    expect(made).toBe(2)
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
