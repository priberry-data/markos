import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { CapReached, ZERO_BILLED, billedHold, billedOff, countAttempt, estimateUsd, guarded, setPauseCheck, spendCapHit, spendScope, withSpend } from '@/lib/company/call'
import { billedCapFrom, billedUsd, billsPerCall } from '@/lib/company/spend'
import { writeConnections } from '@/lib/llm/connection'
import { NIGHT_BILLED_USD } from '@/lib/engine/execs/night'
import type { ModelRef } from '@/lib/llm/types'
import { pinUnbilled, unbilledSearch } from '@/lib/company/llm'

// Decision 4 (Slice 4a-7, F3): a nightly cap on AI keys that bill per call, apart from the
// API-equivalent cap. Claude Code's API-equivalent value never counts toward it. Before a billed
// call starts it holds its estimate, so calls in parallel can't overshoot the cap.
const SONNET: ModelRef = { provider: 'anthropic', model: 'claude-sonnet-5' }
const night = (cap: number) => spendScope({ scope: 'night', capBilledUsd: cap, messages: { billed: `Tonight's $${cap} cap on billed AI was reached.` } })
const row = (provider: ModelRef['provider'], cost: number) => ({ provider, model: provider === 'anthropic' ? 'claude-sonnet-5' : 'sonnet', cost_usd: cost, status: 'ok' as const })

beforeAll(() => setPauseCheck(() => false))
afterAll(() => setPauseCheck(null))
afterEach(() => writeConnections({}))

describe('which AI bills per call', () => {
  it('the Anthropic API, Gemini and a remote OpenAI-compatible server (OpenRouter); never Claude Code or a model here', () => {
    expect(billsPerCall({ provider: 'anthropic', model: 'claude-sonnet-5' })).toBe(true)
    expect(billsPerCall({ provider: 'gemini', model: 'gemini-flash' })).toBe(true)
    expect(billsPerCall({ provider: 'claude-code', model: 'sonnet' })).toBe(false)
    expect(billsPerCall({ provider: 'fake', model: 'local' })).toBe(false)
    writeConnections({ compat: { baseUrl: 'https://openrouter.ai/api/v1', preset: 'openrouter', apiKey: 'test-key' } } as never)
    expect(billsPerCall({ provider: 'openai-compat', model: 'any' })).toBe(true)
    writeConnections({ compat: { baseUrl: 'http://127.0.0.1:1234/v1' } } as never)
    expect(billsPerCall({ provider: 'openai-compat', model: 'any' })).toBe(false)
    expect(billedUsd([row('anthropic', 0.5), row('claude-code', 3)])).toBe(0.5)
    expect(NIGHT_BILLED_USD).toBe(5)
  })
})

describe('the billed cap', () => {
  it('a $0.05 cap stops within one call, with the message', async () => {
    const s = night(0.05)
    await withSpend(s, () => guarded({ agent: 'cmo' }, async () => { countAttempt(row('anthropic', 0.06)); return 'one' }))
    expect(s.billedUsd).toBeCloseTo(0.06)
    await expect(withSpend(s, () => guarded({ agent: 'cmo' }, async () => 'two'))).rejects.toThrow('Tonight\'s $0.05 cap on billed AI was reached.')
  })

  it('Claude Code’s API-equivalent rows never count toward it', async () => {
    const s = night(0.05)
    await withSpend(s, () => guarded({ agent: 'cmo' }, async () => { countAttempt(row('claude-code', 9)); return 'x' }))
    expect(s.billedUsd).toBe(0)
    await expect(withSpend(s, () => guarded({ agent: 'cmo' }, async () => 'y'))).resolves.toBe('y')
  })

  it('three calls at once with room for one estimate: only one starts; the hold is released when it ends', async () => {
    const est = estimateUsd(SONNET)
    expect(est).toBeGreaterThan(0)
    const s = night(est * 1.5)
    let started = 0
    let finish!: () => void
    const gate = new Promise<void>(r => { finish = r })
    const call = () => withSpend(s, () => guarded({ agent: 'cmo' }, async () => { started++; await gate; return 'ok' }, { model: SONNET }))
    const results = Promise.allSettled([call(), call(), call()])
    await new Promise(r => setTimeout(r, 20))
    expect(started).toBe(1)
    expect(s.reservedUsd).toBeCloseTo(est)
    finish()
    const out = await results
    expect(out.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    const refused = out.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    expect(refused).toHaveLength(2)
    expect(refused.every(r => r.reason instanceof CapReached && r.reason.cap === 'dollars')).toBe(true)
    expect(s.reservedUsd).toBe(0)
  })

  it('a paid key whose price MarkOS doesn’t know adds nothing: the cap counts known prices (the night’s call cap covers the rest)', async () => {
    writeConnections({ compat: { baseUrl: 'https://openrouter.ai/api/v1', preset: 'openrouter', apiKey: 'test-key' } } as never)
    const unknown: ModelRef = { provider: 'openai-compat', model: 'some-unpriced-model-x' }
    expect(billsPerCall(unknown)).toBe(true)
    expect(estimateUsd(unknown)).toBe(0)
    const s = night(0.05)
    await withSpend(s, () => guarded({ agent: 'cmo' }, async () => { countAttempt({ ...unknown, cost_usd: 0, status: 'ok' }); return 'x' }, { model: unknown }))
    expect(s.billedUsd).toBe(0)
  })

  it('a call to Claude Code holds nothing', async () => {
    const s = night(0.0001)
    await withSpend(s, () => guarded({ agent: 'cmo' }, async () => { expect(s.reservedUsd).toBe(0); return 1 }, { model: { provider: 'claude-code', model: 'sonnet' } }))
  })
})

describe('a $0 cap (review 4a, blocker 1)', () => {
  it('refuses billed calls only: a Claude plan or local call runs, and the night is never stopped by it', async () => {
    const s = night(0)
    expect(spendCapHit(s)).toBeNull()
    await expect(withSpend(s, () => guarded({ agent: 'cmo' }, async () => { countAttempt(row('claude-code', 2)); return 'plan' }, { model: { provider: 'claude-code', model: 'sonnet' } }))).resolves.toBe('plan')
    await expect(withSpend(s, () => guarded({ agent: 'cmo' }, async () => 'local', { model: { provider: 'fake', model: 'local' } }))).resolves.toBe('local')
    expect(spendCapHit(s)).toBeNull()
    // Billed spend from outside the night (a daytime ask during a Run now night, counted by
    // syncNight) never stops it: billed calls are refused one by one instead (round 2).
    s.billedUsd = 0.4
    expect(spendCapHit(s)).toBeNull()
    await expect(withSpend(s, () => guarded({ agent: 'cmo' }, async () => 'plan', { model: { provider: 'claude-code', model: 'sonnet' } }))).resolves.toBe('plan')
    await expect(withSpend(s, () => guarded({ agent: 'cmo' }, async () => 'x', { model: SONNET, billed: billedHold([[SONNET]]) }))).rejects.toThrow(ZERO_BILLED)
  })

  it('a billed call is refused before it starts, for this step only (scope call), with words that say why', async () => {
    const s = night(0)
    let ran = false
    const err = await withSpend(s, () => guarded({ agent: 'cmo' }, async () => { ran = true; return 'x' }, { model: SONNET })).catch(e => e)
    expect(ran).toBe(false)
    expect(err).toBeInstanceOf(CapReached)
    expect(err.scope).toBe('call')
    expect(err.message).toBe(ZERO_BILLED)
  })

  it('a paid key with no known price is refused too: $0 means no paid key at all', async () => {
    writeConnections({ compat: { baseUrl: 'https://openrouter.ai/api/v1', preset: 'openrouter', apiKey: 'test-key' } } as never)
    const unknown: ModelRef = { provider: 'openai-compat', model: 'some-unpriced-model-x' }
    await expect(withSpend(night(0), () => guarded({ agent: 'cmo' }, async () => 'x', { model: unknown }))).rejects.toThrow(ZERO_BILLED)
  })

  it('a blank field is the $5 default, never $0; a value that can’t be read is $0', () => {
    expect(billedCapFrom(null)).toBe(5)
    expect(billedCapFrom(undefined)).toBe(5)
    expect(billedCapFrom('')).toBe(5)
    expect(billedCapFrom('  ')).toBe(5)
    expect(billedCapFrom(0)).toBe(0)
    expect(billedCapFrom('2.5')).toBe(2.5)
    expect(billedCapFrom('NaN')).toBe(0)
    expect(billedCapFrom(Infinity)).toBe(0)
    expect(billedCapFrom(-1)).toBe(0)
  })
})

describe('the hold (review 4a, S5)', () => {
  it('is for every model the call can reach: a search lent to a billed key holds, a plan-only one doesn’t', () => {
    const plan: ModelRef = { provider: 'claude-code', model: 'sonnet' }
    expect(billedHold([[plan]])).toBeNull()
    expect(billedHold([[plan, SONNET]])).toEqual({ refs: [SONNET], usd: estimateUsd(SONNET) })
    // research-then-shape: the search stage and the shape stage each hold.
    expect(billedHold([[plan, SONNET], [SONNET]])!.usd).toBeCloseTo(2 * estimateUsd(SONNET))
  })

  it('is kept across retries until the call ends', async () => {
    const s = night(5)
    const est = estimateUsd(SONNET)
    await withSpend(s, () => guarded({ agent: 'cmo' }, async () => {
      countAttempt({ ...row('anthropic', 0), status: 'error' })
      expect(s.reservedUsd).toBeCloseTo(est)
      countAttempt(row('anthropic', 0.01))
      expect(s.reservedUsd).toBeCloseTo(est)
      return 'ok'
    }, { model: SONNET }))
    expect(s.reservedUsd).toBe(0)
  })
})

describe('a web search at $0 billed (review 4a)', () => {
  const PLAN: ModelRef = { provider: 'claude-code', model: 'sonnet' }
  const HERE: ModelRef = { provider: 'fake', model: 'local' }
  it('goes to the first AI on the list that doesn’t bill, instead of being refused for a paid key on the list', () => {
    expect(pinUnbilled([SONNET, PLAN])).toEqual(PLAN)
    expect(pinUnbilled([SONNET, HERE, PLAN])).toEqual(HERE)
    // Every AI that can search bills: nothing to pin, and the call is refused (the hold covers them all).
    expect(pinUnbilled([SONNET])).toBeNull()
    // No paid key on the list: the list is left alone (lib/llm moves down it as usual).
    expect(pinUnbilled([PLAN, HERE])).toBeNull()
  })

  it('pins only under a $0 scope, and only a search with no model of its own', async () => {
    const args = { system: 's', prompt: 'p', grounded: true }
    expect(billedOff()).toBe(false)
    expect(unbilledSearch('cmo', args)).toBe(args)
    await withSpend(night(0), async () => {
      expect(billedOff()).toBe(true)
      const withModel = { ...args, model: SONNET }
      expect(unbilledSearch('cmo', withModel)).toBe(withModel)
      const plain: { system: string; prompt: string; grounded?: boolean } = { system: 's', prompt: 'p' }
      expect(unbilledSearch('cmo', plain)).toBe(plain)
    })
    await withSpend(night(5), async () => { expect(billedOff()).toBe(false) })
  })
})

describe('the morning brief’s billed scope (review 4a)', () => {
  const PLAN: ModelRef = { provider: 'claude-code', model: 'sonnet' }
  it('seeded with the night’s billed spend it refuses every call, so it is seeded only for a billed brief', async () => {
    // A brief on the Claude plan after other seats reached the cap: unseeded, it is written by its AI.
    const unseeded = night(0.05)
    await expect(withSpend(unseeded, () => guarded({ agent: 'chief_of_staff' }, async () => 'brief', { model: PLAN }))).resolves.toBe('brief')
    // Seeded (a brief on a paid key), the reached cap refuses it.
    const seeded = night(0.05)
    seeded.billedUsd = 0.06
    await expect(withSpend(seeded, () => guarded({ agent: 'chief_of_staff' }, async () => 'brief', { model: PLAN }))).rejects.toThrow('cap on billed AI was reached')
    // At $0 a billed brief is refused before it starts, seeded or not; one on the plan runs.
    await expect(withSpend(night(0), () => guarded({ agent: 'chief_of_staff' }, async () => 'brief', { model: SONNET, billed: billedHold([[SONNET]]) }))).rejects.toThrow(ZERO_BILLED)
    await expect(withSpend(night(0), () => guarded({ agent: 'chief_of_staff' }, async () => 'brief', { model: PLAN }))).resolves.toBe('brief')
  })
})

describe('work refused at $0 waits (round 2)', () => {
  it('only your own ask refused at $0 goes back in the queue; the team’s or a repeat’s work doesn’t (round 3); a run-scope dollar cap still fails it', async () => {
    const { waitsInQueue, zeroBilled } = await import('@/lib/engine/execs/tasks')
    expect(zeroBilled(new CapReached('dollars', ZERO_BILLED, 'call'))).toBe(true)
    expect(waitsInQueue(new CapReached('dollars', ZERO_BILLED, 'call'), 'founder')).toBe(true)
    expect(waitsInQueue(new CapReached('dollars', ZERO_BILLED, 'call'), 'night')).toBe(false)
    expect(waitsInQueue(new CapReached('dollars', ZERO_BILLED, 'call'), 'routine')).toBe(false)
    expect(waitsInQueue(new CapReached('dollars', 'This step’s cap', 'run'))).toBe(false)
    expect(waitsInQueue(new CapReached('attempts', 'Stopped after 3 tries', 'call'))).toBe(false)
    expect(waitsInQueue(new Error('boom'))).toBe(false)
  })
})
