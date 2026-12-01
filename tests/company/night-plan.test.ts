import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import type { ProviderRequest } from '@/lib/llm/types'
import { WAITING_STEP, fallbackBrief, startNight, type LogEntry } from '@/lib/engine/execs/night'
import { createTasks } from '@/lib/engine/execs/tasks'
import { setSeatModelsForTests } from '@/lib/company/llm'
import { readFileSync } from 'node:fs'
import { MOVED, REPEAT_SKIPPED, planNames, type NightPlan } from '@/lib/company/planner'
import { resetControls } from './controls-helpers'
import { currentSpendScopes } from '@/lib/company/call'
import { nextMorning } from '@/lib/company/fallback'
import { ZERO_BILLED } from '@/lib/company/call'
import { cancelJob } from '@/lib/utils/jobs'

// A scripted night on the fake AI (Slice 4a-7): the planner's plan is kept on the night, and a
// marketing pass that doesn't fit is logged as moved to tomorrow night, with no AI call for it.
let productId = ''
const nights: string[] = []
const seen: ProviderRequest[] = []

async function finished(id: string) {
  for (let i = 0; i < 400; i++) {
    const { data } = await db().from('nights').select('*').eq('id', id).single()
    if (data && data.status !== 'running') return data
    await new Promise(r => setTimeout(r, 250))
  }
  throw new Error('the night never finished')
}

beforeAll(async () => {
  const { data, error } = await db().from('products').insert({ name: 'TEST: night plan', night_enabled: true, intake_status: 'confirmed', url: '' }).select('id').single()
  if (error) throw error
  productId = data.id
})

beforeEach(async () => {
  await resetControls()
  await db().from('founder_events').insert({ kind: 'visit', at: new Date(Date.now() - 60_000).toISOString() })
  seen.length = 0
  setFakeHandler(req => { seen.push(req); return { text: req.jsonSchema ? '{}' : 'ok' } })
})

afterAll(async () => {
  if (nights.length) await db().from('nights').delete().in('id', nights)
  await db().from('tasks').delete().eq('product_id', productId)
  await db().from('products').delete().eq('id', productId)
})

describe('the night follows its plan', () => {
  it('with room for 3 calls, the marketing pass moves to tomorrow night: logged, kept in the plan, no run started for it', async () => {
    const id = await startNight('manual', { onlyProducts: [productId], budgets: { attempts: 3 } })
    nights.push(id)
    const night = await finished(id)
    const plan = night.plan as NightPlan
    expect(plan.room).toBe(3)
    expect(plan.overflow.map(s => s.name)).toContain('Marketing · TEST: night plan')
    expect(planNames(plan)).toContain('Morning brief')
    const moved = (night.log as LogEntry[]).find(l => l.step === 'Marketing · TEST: night plan')
    expect(moved).toMatchObject({ status: 'skipped', detail: MOVED, seat: 'cmo' })
    expect((night.log as LogEntry[]).some(l => l.step.startsWith('Prospecting'))).toBe(false)
    // No marketing run started for it (a pass opens an agent run for the product).
    const { count: runs } = await db().from('agent_runs').select('id', { count: 'exact', head: true }).eq('product_id', productId)
    expect(runs).toBe(0)
    // The product keeps its place at the front of the queue.
    const { data: p } = await db().from('products').select('last_deep_night').eq('id', productId).single()
    expect(p!.last_deep_night).toBeNull()
  })

  it('a daily repeat that doesn’t fit claims no period, and says this run is skipped (tomorrow is a new period, D5)', async () => {
    const { data: r, error } = await db().from('routines').insert({
      name: 'TEST: night plan numbers', ask: 'Check the numbers', seat: 'cpo', product_id: productId, cadence: 'daily', created_at: new Date(Date.now() - 2 * 86400_000).toISOString(),
    }).select('id').single()
    if (error) throw error
    try {
      const id = await startNight('manual', { onlyProducts: [productId], routines: true, budgets: { attempts: 3 } })
      nights.push(id)
      const night = await finished(id)
      expect((night.plan as NightPlan).overflow.map(s => s.name)).toContain('Repeat · TEST: night plan numbers')
      expect((night.plan as NightPlan).overflow.find(s => s.name === 'Repeat · TEST: night plan numbers')).toMatchObject({ key: `repeat:${r.id}`, keeps: false })
      expect((night.log as LogEntry[]).find(l => l.step === 'Repeat · TEST: night plan numbers')).toMatchObject({ status: 'skipped', detail: REPEAT_SKIPPED })
      const { count } = await db().from('routine_runs').select('routine_id', { count: 'exact', head: true }).eq('routine_id', r.id)
      expect(count).toBe(0)
    } finally {
      await db().from('routines').delete().eq('id', r.id)
    }
  })

  it('with the usual room, the pass runs and the plan lists it; the night stops by the next 07:00', async () => {
    const deadlines: Array<number | undefined> = []
    setFakeHandler(req => { seen.push(req); deadlines.push(currentSpendScopes().find(s => s.scope === 'night')?.deadlineAt); return { text: req.jsonSchema ? '{}' : 'ok' } })
    const id = await startNight('manual', { onlyProducts: [productId] })
    nights.push(id)
    const night = await finished(id)
    const stop = nextMorning(new Date(night.started_at as string)).getTime()
    const inNight = deadlines.filter((d): d is number => d !== undefined)
    expect(inNight.length).toBeGreaterThan(0)
    for (const d of inNight) expect(d).toBeLessThanOrEqual(stop)
    expect(planNames(night.plan)).toContain('Marketing · TEST: night plan')
    expect((night.log as LogEntry[]).find(l => l.step === 'Marketing · TEST: night plan')?.status).not.toBe('skipped')
  })

  it('a $0 billed cap (review 4a, blocker 1): a night on an AI that isn’t billed runs its steps as usual, and every one of its AI calls sees the $0 cap', async () => {
    const underCap: Array<{ purpose: string; capped: boolean }> = []
    setFakeHandler(req => {
      seen.push(req)
      underCap.push({ purpose: String(req.system ?? '').slice(0, 60), capped: currentSpendScopes().some(s => s.capBilledUsd === 0) })
      return { text: req.jsonSchema ? '{}' : 'ok' }
    })
    const id = await startNight('manual', { onlyProducts: [productId], budgets: { billedUsd: 0 } })
    nights.push(id)
    const night = await finished(id)
    const log = night.log as LogEntry[]
    expect(log.find(l => l.step === 'Marketing · TEST: night plan')?.status).not.toBe('skipped')
    expect(log.some(l => /cap on billed AI/.test(l.detail ?? '') || l.detail === ZERO_BILLED)).toBe(false)
    expect(log.find(l => l.step === 'Night shift')).toBeUndefined()
    expect(seen.length).toBeGreaterThan(0)
    // Marketing runs included (they run as agent runs the step waits for): none escapes the cap.
    expect(underCap.length).toBeGreaterThan(1)
    expect(underCap.filter(c => !c.capped)).toEqual([])
  })

  it('a $0 billed cap covers the morning brief: the brief runs under the billed cap (a paid key would be refused before it starts)', async () => {
    // Tests force every seat onto the fake AI, so the brief can't be put on a paid key here; what is
    // checked is that the brief's call sees the night's billed cap. A billed call under a $0 scope
    // is refused before it starts (tests/company/billed-cap.test.ts).
    const briefCaps: Array<Array<number | undefined>> = []
    setFakeHandler(req => {
      seen.push(req)
      if (/morning brief/i.test(String(req.system ?? ''))) briefCaps.push(currentSpendScopes().map(s => s.capBilledUsd))
      return { text: req.jsonSchema ? '{}' : 'ok' }
    })
    const id = await startNight('manual', { onlyProducts: [productId], budgets: { billedUsd: 0 } })
    nights.push(id)
    await finished(id)
    expect(briefCaps.length).toBeGreaterThan(0)
    for (const caps of briefCaps) expect(caps).toContain(0)
  })

  it('a brief the billed cap refuses is written by code, and doesn’t say the night was cut short', () => {
    const log: LogEntry[] = [{ step: 'Marketing · TEST: night plan', status: 'done', detail: 'ok', at: '2026-12-01T22:00:00.000Z' } as LogEntry]
    const brief = fallbackBrief(log, ZERO_BILLED, { onlyBrief: true })
    expect(brief.headline).toContain(ZERO_BILLED)
    expect(brief.headline).not.toMatch(/cut short/)
    expect(brief.the_one_thing.focus).not.toMatch(/stopped/)
    expect(brief.overnight[0].summary).toContain('Marketing · TEST: night plan')
    expect(fallbackBrief(log, 'x').headline).toMatch(/cut short/)
    // The night shift passes onlyBrief for a refused brief only, never when the night stopped.
    const src = readFileSync('lib/engine/execs/night.ts', 'utf8')
    expect(src).toMatch(/const onlyBrief = !stopped && err instanceof CapReached && err\.cap === 'dollars'/)
  })
})

describe('seven $0 nights with seats on a paid key (round 3 of review 4a)', () => {
  const BILLED = { provider: 'fake' as const, model: 'billed' }
  async function founderAsk(exec: string, text: string): Promise<string> {
    const { data: d, error } = await db().from('directives').insert({ text, target_exec: exec, status: 'routed', origin: 'founder', tainted: false, pasted: [] }).select('id').single()
    if (error) throw error
    const [id] = await createTasks([{ exec: exec as 'cto', productId, task: text, directiveId: d.id as string }])
    return id
  }

  it('the queue doesn’t grow, no period is claimed, your asks on other seats still run, and refusals are skipped, never failed', async () => {
    setSeatModelsForTests({ cpo: BILLED, sales: BILLED })
    const { data: r, error } = await db().from('routines').insert({
      name: 'TEST: round 3 numbers', ask: 'Check the numbers', seat: 'cpo', product_id: productId, cadence: 'daily', created_at: new Date(Date.now() - 2 * 86400_000).toISOString(),
    }).select('id').single()
    if (error) throw error
    const since = new Date().toISOString()
    const waiting = await founderAsk('cpo', 'TEST: round 3 an ask for a seat on a paid key')
    const mine: string[] = []
    try {
      const sizes: number[] = []
      for (let i = 0; i < 7; i++) {
        mine.push(await founderAsk('cto', `TEST: round 3 your ask ${i + 1}`))
        const id = await startNight('manual', { onlyProducts: [productId], routines: true, budgets: { billedUsd: 0 } })
        nights.push(id)
        const night = await finished(id)
        const log = night.log as LogEntry[]
        // Refusals are skipped with the reason; none is a failure.
        expect(log.filter(l => l.status === 'failed' && (l.detail ?? '').includes('$0'))).toEqual([])
        expect(log.find(l => l.step === 'Repeat · TEST: round 3 numbers')).toMatchObject({ status: 'skipped', detail: ZERO_BILLED })
        expect(log.find(l => l.step.startsWith('Prospecting'))).toMatchObject({ status: 'skipped', detail: ZERO_BILLED })
        expect(log.find(l => l.step === WAITING_STEP)?.status).toBe('skipped')
        if (!log.some(l => l.status === 'failed')) expect(night.status).toBe('completed')
        // Your ask on a seat that isn't on a paid key ran tonight.
        const { data: t } = await db().from('tasks').select('status').eq('id', mine[i]).single()
        expect(t!.status).not.toBe('queued')
        const { count } = await db().from('tasks').select('id', { count: 'exact', head: true }).eq('product_id', productId).eq('status', 'queued').gte('created_at', since)
        sizes.push(count ?? 0)
      }
      // Only the ask on the paid seat waits, night after night: nothing piles up.
      expect(sizes).toEqual([1, 1, 1, 1, 1, 1, 1])
      expect((await db().from('tasks').select('status').eq('id', waiting).single()).data!.status).toBe('queued')
      const { count: claims } = await db().from('routine_runs').select('routine_id', { count: 'exact', head: true }).eq('routine_id', r.id)
      expect(claims).toBe(0)
      const { count: prospecting } = await db().from('tasks').select('id', { count: 'exact', head: true }).eq('product_id', productId).eq('exec', 'sales').gte('created_at', since)
      expect(prospecting).toBe(0)
    } finally {
      setSeatModelsForTests(null)
      await db().from('routines').delete().eq('id', r.id)
      await db().from('tasks').delete().in('id', [waiting, ...mine])
    }
  }, 240_000)
})

describe('a marketing pass refused at $0 (round 3)', () => {
  it('isn’t counted as done: the step isn’t done and the product keeps its place (last_deep_night unchanged)', async () => {
    await db().from('products').update({ last_deep_night: null }).eq('id', productId)
    const BILLED = { provider: 'fake' as const, model: 'billed' }
    setSeatModelsForTests({ research: BILLED, strategy: BILLED, content: BILLED, search: BILLED, distribution: BILLED })
    try {
      const id = await startNight('manual', { onlyProducts: [productId], budgets: { billedUsd: 0 } })
      nights.push(id)
      const night = await finished(id)
      const pass = (night.log as LogEntry[]).find(l => l.step === 'Marketing · TEST: night plan')
      expect(pass?.status).not.toBe('done')
      const { data: p } = await db().from('products').select('last_deep_night').eq('id', productId).single()
      expect(p!.last_deep_night).toBeNull()
    } finally {
      setSeatModelsForTests(null)
    }
  }, 120_000)
})

describe('tonight’s plan prices each report by its own seat (round 3)', () => {
  it('one paid seat prices only its own report; Sales is part of the marketing pass', async () => {
    const { portfolio } = await import('@/lib/engine/execs/context')
    const { tonightPlan } = await import('@/lib/company/tonight')
    const products = (await portfolio()).filter(p => p.id === productId)
    const BILLED = { provider: 'fake' as const, model: 'billed' }
    setSeatModelsForTests({ cmo: BILLED })
    try {
      const plan = await tonightPlan(products, { start: new Date(), attemptCap: 40, billedCapUsd: 0, portfolioReports: 0, scoped: true, repeats: false })
      const reports = [...plan.steps, ...plan.pastRoom].filter(s => s.kind === 'report')
      expect(reports.filter(s => s.refused)).toHaveLength(1)
      expect(reports.filter(s => !s.refused).length).toBeGreaterThan(0)
      // The marketing pass isn't refused: its seats aren't all on a paid key.
      expect([...plan.steps, ...plan.overflow].find(s => s.kind === 'marketing')?.refused).toBeUndefined()
      setSeatModelsForTests({ research: BILLED, strategy: BILLED, content: BILLED, search: BILLED, distribution: BILLED, sales: BILLED })
      const all = await tonightPlan(products, { start: new Date(), attemptCap: 40, billedCapUsd: 0, portfolioReports: 0, scoped: true, repeats: false })
      expect([...all.steps, ...all.overflow].find(s => s.kind === 'marketing')?.refused).toBe(true)
    } finally {
      setSeatModelsForTests(null)
    }
  })
})

describe('round 4 of review 4a', () => {
  const BILLED = { provider: 'fake' as const, model: 'billed' }
  let pid = ''
  beforeAll(async () => {
    const { data, error } = await db().from('products').insert({ name: 'TEST: round 4', night_enabled: true, intake_status: 'confirmed', url: '' }).select('id').single()
    if (error) throw error
    pid = data.id
    await db().from('product_brains').upsert({ product_id: pid, strategy_status: 'approved' }, { onConflict: 'product_id' })
  })
  afterAll(async () => {
    await db().from('agent_runs').delete().eq('product_id', pid)
    await db().from('tasks').delete().eq('product_id', pid)
    await db().from('product_brains').delete().eq('product_id', pid)
    await db().from('products').delete().eq('id', pid)
  })
  const runTypes = async () => ((await db().from('agent_runs').select('run_type').eq('product_id', pid)).data ?? []).map(r => r.run_type as string)

  it('Stop during the content step starts no further runs', async () => {
    await db().from('agent_runs').delete().eq('product_id', pid)
    let nightId = ''
    let stopped = false
    setFakeHandler(async req => {
      if (!stopped && nightId && (await runTypes()).includes('agent:content')) {
        stopped = true
        cancelJob(`night:${nightId}`, 'Stopped by you')
        // The content run is still working when Stop is pressed.
        await new Promise(r => setTimeout(r, 300))
      }
      return { text: req.jsonSchema ? '{}' : 'ok' }
    })
    nightId = await startNight('manual', { onlyProducts: [pid] })
    nights.push(nightId)
    const night = await finished(nightId)
    expect(stopped).toBe(true)
    expect(night.status).toBe('cancelled')
    // Neither search nor distribution was started after Stop.
    expect(await runTypes()).toEqual(['agent:content'])
    // The stopped step says so, never "failed", and no task was written after Stop (round 5).
    expect((night.log as LogEntry[]).find(l => l.step === 'Marketing · TEST: round 4')).toMatchObject({ status: 'skipped', detail: 'Stopped by you.' })
    const { count } = await db().from('tasks').select('id', { count: 'exact', head: true }).eq('product_id', pid).eq('status', 'queued')
    expect(count).toBe(0)
  }, 120_000)

  it('a mixed marketing pass at $0 (content on a paid key, the rest not) is skipped with the reason, and dated for the order only', async () => {
    await db().from('agent_runs').delete().eq('product_id', pid)
    await db().from('products').update({ last_deep_night: null, last_marketing_skip: null }).eq('id', pid)
    setSeatModelsForTests({ content: BILLED })
    try {
      const id = await startNight('manual', { onlyProducts: [pid], budgets: { billedUsd: 0 } })
      nights.push(id)
      const night = await finished(id)
      const pass = (night.log as LogEntry[]).find(l => l.step === 'Marketing · TEST: round 4')
      // Skipped with the reason; search and distribution (the fake AI's empty answer fails them)
      // are kept after it; the pass itself is never a failure.
      expect(pass?.status).toBe('skipped')
      expect(pass?.detail?.startsWith(`${ZERO_BILLED} The rest of the pass: search failed`)).toBe(true)
      expect((night.log as LogEntry[]).filter(l => l.step.startsWith('Marketing') && l.status === 'failed')).toEqual([])
      const { data: p } = await db().from('products').select('last_deep_night, last_marketing_skip').eq('id', pid).single()
      expect(p!.last_deep_night).toBeNull()
      expect(p!.last_marketing_skip).not.toBeNull()
    } finally {
      setSeatModelsForTests(null)
    }
  }, 120_000)

  it('at $0, queued team work on a paid seat is cancelled (a repeat gives back its claim); work handed on from your ask waits', async () => {
    setSeatModelsForTests({ sales: BILLED })
    const { data: d } = await db().from('directives').insert({ text: 'TEST: round 4 ask', target_exec: 'cto', status: 'routed', origin: 'founder', tainted: false, pasted: [] }).select('id').single()
    const [root] = await createTasks([{ exec: 'cto', productId: pid, task: 'TEST: round 4 your ask', directiveId: d!.id as string }])
    await db().from('tasks').update({ status: 'done' }).eq('id', root)
    const [handoff] = await createTasks([{ exec: 'sales', productId: pid, task: 'TEST: round 4 handed on from your ask', origin: 'cto', parentId: root, rootId: root }])
    const [team] = await createTasks([{ exec: 'sales', productId: pid, task: 'TEST: round 4 a customer conversation', origin: 'customer' }])
    const { data: r } = await db().from('routines').insert({ name: 'TEST: round 4 repeat', ask: 'Follow up', seat: 'sales', product_id: pid, cadence: 'weekly', created_at: new Date(Date.now() - 30 * 86400_000).toISOString() }).select('id').single()
    const { data: rd } = await db().from('directives').insert({ text: 'TEST: round 4 repeat ask', target_exec: 'sales', status: 'routed', origin: 'routine', tainted: false, pasted: [] }).select('id').single()
    await db().from('routine_runs').insert({ routine_id: r!.id, period: '2026-W01', directive_id: rd!.id, at: new Date().toISOString() })
    const [leftover] = await createTasks([{ exec: 'sales', productId: pid, task: 'TEST: round 4 a repeat leftover', origin: 'routine', directiveId: rd!.id as string }])
    try {
      const id = await startNight('manual', { onlyProducts: [pid], budgets: { billedUsd: 0 } })
      nights.push(id)
      const night = await finished(id)
      const status = async (t: string) => (await db().from('tasks').select('status, error_message').eq('id', t).single()).data!
      expect((await status(handoff)).status).toBe('queued')
      expect(await status(team)).toMatchObject({ status: 'cancelled', error_message: ZERO_BILLED })
      expect((await status(leftover)).status).toBe('cancelled')
      const { count } = await db().from('routine_runs').select('routine_id', { count: 'exact', head: true }).eq('routine_id', r!.id)
      expect(count).toBe(0)
      const line = (night.log as LogEntry[]).find(l => l.step === WAITING_STEP)
      expect(line?.detail).toMatch(/^One of your asks waits for a paid key; 2 other queued tasks were cancelled: /)
    } finally {
      setSeatModelsForTests(null)
      await db().from('routines').delete().eq('id', r!.id)
    }
  }, 120_000)
})

