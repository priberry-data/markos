import { describe, expect, it } from 'vitest'
import { CALLS, LOCAL_MINUTES_PER_CALL, MARKETING_MAX, planNames, planTonight, tonightLine, type PlanInput, type PlanProduct } from '@/lib/company/planner'
import { minutesToStop } from '@/lib/company/tonight'

// The night planner (Slice 4a-7) is pure: no AI call, no database.
const NOW = Date.parse('2026-12-10T02:00:00Z')
const daysAgo = (n: number) => new Date(NOW - n * 86400_000).toISOString()
const product = (id: string, over: Partial<PlanProduct> = {}): PlanProduct => ({ id, name: id.toUpperCase(), intake: false, lastDeepNight: daysAgo(1), reports: 0, customers: false, data: false, ...over })
const input = (over: Partial<PlanInput> = {}): PlanInput => ({
  asks: 0, repeats: [], products: [], portfolioReports: 0, topProductId: null, payer: 'plan', attemptCap: 40,
  minutesLeft: 300, testMinutesPerCall: null, usdPerCall: 0, stopsBy: '07:00', now: NOW, ...over,
})

describe('planTonight', () => {
  it('a local night with 300 minutes and a measured 25 minutes a call plans 12 calls: your asks first, the rest moved', () => {
    const plan = planTonight(input({
      payer: 'local', testMinutesPerCall: 25, asks: 2, repeats: [{ id: 'r1', name: 'Weekly numbers', keeps: true }],
      products: [product('a', { reports: 3 }), product('b', { lastDeepNight: daysAgo(1) })],
    }))
    expect(plan.room).toBe(12)
    expect(plan.basis).toBe('test')
    expect(plan.totals.calls).toBeLessThanOrEqual(12)
    expect(plan.steps.slice(0, 3).map(s => s.kind)).toEqual(['ask', 'ask', 'repeat'])
    // 3 + 3 + 3 = 9 of the 11 the steps may use; the 3 reports fit 2; the brief takes the last.
    expect(plan.steps.map(s => s.name)).toEqual(['Queued ask 1', 'Queued ask 2', 'Repeat · Weekly numbers', 'Report 1 · A', 'Report 2 · A', 'Morning brief'])
    expect(plan.totals).toEqual({ calls: 12, minutes: 300, usd: 0 })
    expect(plan.overflow.map(s => s.name)).toEqual(['Marketing · A', 'Marketing · B'])
    // A report can't be held back by name: it's past the room, and the night's caps stop it.
    expect(plan.pastRoom.map(s => s.name)).toEqual(['Report 3 · A'])
    expect(plan.label).toBe('free on your computer')
    expect(tonightLine(plan)).toBe('Tonight: ≈ 12 AI calls · stops by 07:00 · free on your computer')
  })

  it('a product with no marketing pass in 3 nights moves up, ahead of reports; the top goal’s product goes first', () => {
    const plan = planTonight(input({
      products: [product('a', { reports: 7 }), product('b', { lastDeepNight: daysAgo(4) }), product('c', { lastDeepNight: daysAgo(1) }), product('top', { lastDeepNight: daysAgo(0) })],
      topProductId: 'top',
    }))
    const names = plan.steps.map(s => s.name)
    expect(names.indexOf('Marketing · TOP')).toBeLessThan(names.indexOf('Marketing · B'))
    expect(names.indexOf('Marketing · B')).toBeLessThan(names.indexOf('Report 1 · A'))
    // At most two marketing passes a night: C waits.
    expect(plan.steps.filter(s => s.kind === 'marketing')).toHaveLength(MARKETING_MAX)
    expect(plan.overflow.map(s => s.name)).toEqual(['Marketing · A', 'Marketing · C'])
  })

  it('with no Test, the code bound is used and the plan says it is an estimate from code', () => {
    const plan = planTonight(input({ payer: 'local', asks: 1 }))
    expect(plan.basis).toBe('code')
    expect(plan.room).toBe(Math.floor(300 / LOCAL_MINUTES_PER_CALL) > 40 ? 40 : Math.floor(300 / LOCAL_MINUTES_PER_CALL))
    expect(plan.totals.minutes).toBe((CALLS.ask + CALLS.brief) * LOCAL_MINUTES_PER_CALL)
  })

  it('never plans past the stop hour on a model here: 30 minutes left at 10 a call is 3 calls', () => {
    const plan = planTonight(input({ payer: 'local', testMinutesPerCall: 10, minutesLeft: 30, asks: 3 }))
    expect(plan.totals.calls).toBeLessThanOrEqual(3)
    expect(plan.totals.minutes).toBeLessThanOrEqual(30)
    expect(plan.pastRoom.filter(s => s.kind === 'ask')).toHaveLength(3)
    expect(plan.overflow).toEqual([])
  })

  it('the label is right for the plan, a model here, a billed key, and the billed cap limits the room', () => {
    expect(planTonight(input({ asks: 1 })).label).toBe('uses your Claude plan')
    const billed = planTonight(input({ payer: 'billed', usdPerCall: 0.1, billedCapUsd: 1, asks: 5 }))
    expect(billed.room).toBe(10)
    expect(billed.totals.calls).toBeLessThanOrEqual(10)
    expect(billed.label).toBe(`about $${billed.totals.usd.toFixed(2)} billed`)
    expect(billed.totals.usd).toBe(1)
    expect(planTonight(input({ payer: 'other' })).label).toBe('cost unknown')
    // A paid key MarkOS has no price for never reads "$0.00" (review 4a).
    expect(planTonight(input({ payer: 'billed', usdPerCall: 0, priceUnknown: true, asks: 1 })).label).toBe('billed · price unknown')
    // A computer on your network: free, and limited by minutes like this one (D6).
    const net = planTonight(input({ payer: 'network', testMinutesPerCall: 30, asks: 1 }))
    expect(net.label).toBe('free on a computer on your network')
    expect(net.room).toBe(10)
  })

  it('the night’s 40-call cap holds on the plan: the steps use at most 39 and the brief the last', () => {
    const plan = planTonight(input({ asks: 20 }))
    expect(plan.totals.calls).toBeLessThanOrEqual(40)
    expect(plan.steps.at(-1)?.name).toBe('Morning brief')
  })

  it('reads a saved plan in either shape', () => {
    expect(planNames(['QA live checks', 'Morning brief'])).toEqual(['QA live checks', 'Morning brief'])
    expect(planNames(planTonight(input({ asks: 1 })))).toEqual(['Queued ask 1', 'Morning brief'])
    expect(planNames(null)).toEqual([])
  })

  it('minutes to the stop hour: from 02:00 it is 300, from 06:30 it is 30', () => {
    const at = (h: number, m: number) => { const d = new Date(2026, 11, 10, h, m); return d }
    expect(minutesToStop(at(2, 0))).toBe(300)
    expect(minutesToStop(at(6, 30))).toBe(30)
  })

  it('plans in the order the night runs (review 4a, D4): Data and intake first, then your asks; held steps keep their own keys', () => {
    const plan = planTonight(input({
      asks: 5, repeats: [{ id: 'r1', name: 'Numbers', keeps: true }, { id: 'r2', name: 'Numbers', keeps: false }],
      products: [product('a', { data: true, customers: true }), product('b', { intake: true }), product('c', { lastDeepNight: daysAgo(5) })],
      attemptCap: 20,
    }))
    expect(plan.steps.slice(0, 3).map(s => s.kind)).toEqual(['data', 'intake', 'ask'])
    // Two repeats with one name are two keys, so holding one never holds the other.
    const repeats = [...plan.steps, ...plan.overflow].filter(s => s.kind === 'repeat')
    expect(repeats.map(s => s.key)).toEqual(['repeat:r1', 'repeat:r2'])
    expect(repeats.map(s => s.keeps)).toEqual([true, false])
  })

  it('what last night held back goes right after your asks tonight, so nothing waits night after night', () => {
    const products = [product('a', { customers: true, lastDeepNight: daysAgo(5) })]
    const without = planTonight(input({ asks: 3, products, attemptCap: 20 }))
    expect(without.overflow.map(s => s.key)).toContain('outreach:a')
    const promoted = planTonight(input({ asks: 3, products, attemptCap: 20, promoted: ['outreach:a'] }))
    expect(promoted.steps.map(s => s.key)).toContain('outreach:a')
    // The marketing pass waits instead.
    expect(promoted.steps.map(s => s.kind).filter(k => k !== 'ask' && k !== 'brief')).toEqual(['outreach'])
    expect(promoted.overflow.map(s => s.key)).toEqual(['marketing:a'])
  })
})

describe('a mixed team: each step priced by its own seat (round 2 of review 4a)', () => {
  // The team is on the Claude plan; one seat (the Data team) is on a paid key at $0.12 a call.
  const PAID = { payer: 'billed' as const, usdPerCall: 0.12 }
  const mixed = (billedCapUsd: number) => planTonight(input({
    payer: 'plan', billedCapUsd, asks: 2, costs: { data: PAID },
    repeats: [{ id: 'r1', name: 'Numbers', keeps: true }],
    products: [product('a', { data: true, intake: false, customers: true, reports: 2 }), product('b', { intake: true })],
  }))

  it('at $0 the paid seat’s step makes no call and takes no room; the rest of the night plans as usual, never "$0.36 billed"', () => {
    const plan = mixed(0)
    const data = plan.steps.find(s => s.kind === 'data')!
    expect(data).toMatchObject({ refused: true, payer: 'billed', est: { calls: 0, usd: 0 } })
    // Nothing is held back: intake, the repeat, the marketing pass and the customer drafts all fit.
    expect(plan.overflow).toEqual([])
    expect(plan.steps.map(s => s.kind)).toEqual(expect.arrayContaining(['intake', 'repeat', 'marketing', 'outreach']))
    expect(plan.totals.usd).toBe(0)
    expect(plan.label).toBe('uses your Claude plan · no paid key tonight')
    expect(plan.label).not.toMatch(/\$/)
  })

  it('at $5 only the paid seat’s step counts against the cap, priced at its own seat', () => {
    const plan = mixed(5)
    expect(plan.overflow).toEqual([])
    expect(plan.steps.find(s => s.kind === 'data')!.est.usd).toBe(0.36)
    expect(plan.totals.usd).toBe(0.36)
    // The whole night isn't limited to 5 / 0.12 = 41 calls priced at the paid seat: the plan steps
    // fill the night's 40-call cap as usual.
    expect(plan.steps.filter(s => s.payer === 'plan').length).toBeGreaterThan(3)
    expect(plan.label).toBe('about $0.36 billed · uses your Claude plan')
  })

  it('a tight billed cap holds back only paid steps: $0.30 leaves room for none of Data’s 3 calls, the plan seats run', () => {
    const plan = mixed(0.3)
    expect(plan.overflow.map(s => s.kind)).toEqual(['data'])
    expect(plan.steps.map(s => s.kind)).toEqual(expect.arrayContaining(['intake', 'repeat', 'marketing', 'outreach']))
  })

  it('a team all on paid keys at $0: every step is refused and the label says no paid key, with no price', () => {
    const plan = planTonight(input({ payer: 'billed', usdPerCall: 0.12, billedCapUsd: 0, asks: 3, products: [product('a')] }))
    expect(plan.steps.every(s => s.refused)).toBe(true)
    expect(plan.totals).toEqual({ calls: 0, minutes: 0, usd: 0 })
    expect(plan.label).toBe('no paid key tonight')
  })
})

describe('teamPayer at $0 (round 2)', () => {
  it('leaves paid keys out, since their calls are refused, not spent; a team all on paid keys stays billed', async () => {
    const { teamPayer } = await import('@/lib/company/tonight')
    const PLAN = { provider: 'claude-code' as const, model: 'sonnet' }
    const PAID = { provider: 'anthropic' as const, model: 'claude-sonnet-5' }
    expect(teamPayer([PLAN, PAID]).payer).toBe('billed')
    expect(teamPayer([PLAN, PAID], true).payer).toBe('plan')
    expect(teamPayer([PAID], true).payer).toBe('billed')
  })
})

describe('what last night held back (round 2)', () => {
  it('comes from the last full night’s plan: a newer Run now for some products is skipped', async () => {
    const { heldLastNight } = await import('@/lib/company/tonight')
    const full = { steps: [], overflow: [{ key: 'marketing:a' }, { key: 'repeat:r1' }] }
    const scoped = { steps: [], overflow: [{ key: 'marketing:b' }], scoped: true }
    expect(heldLastNight([scoped, full])).toEqual(['marketing:a', 'repeat:r1'])
    expect(heldLastNight([full, scoped])).toEqual(['marketing:a', 'repeat:r1'])
    // A plan saved before 4a (a list of names) has nothing held back.
    expect(heldLastNight([['Marketing · A']])).toEqual([])
    expect(heldLastNight([])).toEqual([])
  })
})

describe('round 3 nits', () => {
  it('a refused brief still keeps one call, as the night does; a seat here uses its own tested minutes', () => {
    const plan = planTonight(input({ payer: 'billed', usdPerCall: 0.1, billedCapUsd: 0, asks: 20, costs: { ask: { payer: 'plan', usdPerCall: 0 } } }))
    expect(plan.steps.find(s => s.kind === 'brief')!.refused).toBe(true)
    expect(plan.totals.calls).toBeLessThanOrEqual(39)
    const local = planTonight(input({ payer: 'plan', asks: 1, costs: { ask: { payer: 'local', usdPerCall: 0, minutesPerCall: 7 } } }))
    expect(local.steps.find(s => s.kind === 'ask')!.est.minutes).toBe(CALLS.ask * 7)
  })

  it('a marketing pass skipped at $0 moves back in the order without counting as a real run (round 4)', () => {
    // A never ran (and so is stale); B ran 2 nights ago. Without the skip date, A stays first.
    const before = planTonight(input({ products: [product('a', { lastDeepNight: null }), product('b', { lastDeepNight: daysAgo(2) }), product('c', { lastDeepNight: daysAgo(1) })] }))
    expect(before.steps.filter(s => s.kind === 'marketing').map(s => s.name)).toEqual(['Marketing · A', 'Marketing · B'])
    // A's pass was skipped at $0 last night: B and C go first, A waits its turn.
    const after = planTonight(input({ products: [product('a', { lastDeepNight: null, lastSkipped: daysAgo(0) }), product('b', { lastDeepNight: daysAgo(2) }), product('c', { lastDeepNight: daysAgo(1) })] }))
    expect(after.steps.filter(s => s.kind === 'marketing').map(s => s.name)).toEqual(['Marketing · B', 'Marketing · C'])
    expect(after.overflow.map(s => s.name)).toEqual(['Marketing · A'])
  })
})
