import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import type { ProviderRequest } from '@/lib/llm/types'
import { AGENT_KEYS, modelFor, setModelOverrides } from '@/lib/llm/models'
import { CapReached, spendScope, withItem, withSpend, type SpendScope } from '@/lib/company/call'
import { generateText } from '@/lib/company/llm'
import { agentsFor, forgetSeatStates, hiredModelOf, isSeatOff, refuseIfSeatOff, seatForAgent, seatOfCall, seatOfRow, setHiredModels } from '@/lib/company/seat-of'
import { hiredModels, limitable, loadModelOverrides, mergeModels, setSeatLimit, setSeatModel, splitModelChoices, turnSeatOff, turnSeatOn } from '@/lib/company/seats'
import { openSeatRun } from '@/lib/company/work'
import { createTasks, executeTask } from '@/lib/engine/execs/tasks'
import { profileFor, systemFor } from '@/lib/engine/execs/roster'
import { callsBySeat, countCalls, rosterFrom } from '@/lib/ui/team'
import { teamStatus } from '@/lib/engine/execs/team-status'
import { readWeek, runSeatOf, weekView, type WeekInput } from '@/lib/company/week'
import { newProduct } from './work-helpers'
import { resetControls } from './controls-helpers'

// Slice 6a-2 (D58): one rule for whose call a call is. A hired seat runs as an existing AI key (the
// Designer as `creative`, Marketing's), and inside its own runs every call is its own: Turn off,
// the nightly limit's count and the model all follow the seat, never the AI key. Outside a hired
// seat's run nothing changes. Test database, fake AI; a test-only Designer row, removed after.

const KEY = 'designer'
const DONE = JSON.stringify({ summary: 'Done.', deliverable: 'Done.', findings: [], content_drafts: [], pipeline_adds: [], numbers_needed: [], handoffs: [], open_questions: [] })
const forced = process.env.MARKOS_FORCE_MODEL
let productId = ''
let runId = ''
let since = ''
const runs: string[] = []

beforeAll(async () => {
  const { data: c } = await db().from('llm_calls').select('created_at').order('created_at', { ascending: false }).limit(1)
  since = (c?.[0]?.created_at as string | undefined) ?? '1970-01-01T00:00:00Z'
  await db().from('seats').delete().eq('key', KEY)
  const { error } = await db().from('seats').insert({
    key: KEY, name: 'Designer', title: 'Designer', runs_as: 'creative', reports_to: 'founder', owns: [],
    capabilities: ['files'], level: 'L1', status: 'active', origin: 'founder', created_at: new Date().toISOString(),
  })
  if (error) throw error
  forgetSeatStates(KEY)
  productId = await newProduct('TEST: seat identity')
  runId = await openSeatRun({ seat: KEY })
  runs.push(runId)
})

afterEach(async () => {
  process.env.MARKOS_FORCE_MODEL = forced
  setFakeHandler(() => ({ text: '{}' }))
  setModelOverrides({})
  setHiredModels({})
  await resetControls()
})

afterAll(async () => {
  for (const k of [KEY, 'cmo']) { try { await turnSeatOn(k) } catch { /* already on, or gone */ } }
  await db().from('tasks').delete().eq('product_id', productId)
  const { data: more } = await db().from('agent_runs').select('id').eq('seat', KEY)
  const all = [...runs, ...(more ?? []).map(r => r.id as string)]
  await db().from('run_events').delete().in('run_id', all)
  await db().from('agent_runs').delete().in('id', all)
  await db().from('products').delete().eq('id', productId)
  await db().from('seats').delete().eq('key', KEY)
  forgetSeatStates(KEY)
  await db().from('llm_calls').delete().gt('created_at', since)
})

const inDesigner = <T>(fn: () => Promise<T>) => withItem({ taskId: null, seat: KEY, runId }, fn)
const args = (p: string) => ({ system: 's', prompt: p, purpose: `test:${p}` })

describe('whose call it is (seatOfCall)', () => {
  it('outside any run, and inside a seed seat’s run, it is seatForAgent for every AI key', async () => {
    for (const a of AGENT_KEYS) expect(seatOfCall(a), a).toBe(seatForAgent(a))
    await withItem({ taskId: null, seat: 'cmo', runId }, async () => {
      for (const a of AGENT_KEYS) expect(seatOfCall(a), a).toBe(seatForAgent(a))
    })
    for (const a of AGENT_KEYS) expect(seatOfRow(a, 'cmo'), a).toBe(seatForAgent(a))
    for (const a of AGENT_KEYS) expect(seatOfRow(a, null), a).toBe(seatForAgent(a))
  })

  it('inside a hired seat’s run every call is its own, nested research included; the Checker’s and Myra’s stay theirs', async () => {
    await inDesigner(async () => {
      expect(seatOfCall('creative')).toBe(KEY)
      expect(seatOfCall('research')).toBe(KEY)
      expect(seatOfCall('cmo')).toBe(KEY)
      expect(seatOfCall('director')).toBe('gate')
      expect(seatOfCall('chief_of_staff')).toBe('chief_of_staff')
    })
    expect(seatOfRow('creative', KEY)).toBe(KEY)
    expect(seatOfRow('director', KEY)).toBe('gate')
    expect(callsBySeat([{ seat: KEY, agent: 'creative', n: 2 }, { seat: KEY, agent: 'director' }, { seat: null, agent: 'creative' }]))
      .toEqual({ [KEY]: 2, gate: 1, cmo: 1 })
  })
})

describe('Turn off follows the seat, both ways', () => {
  it('Designer off stops its own calls as creative, not Marketing’s; Marketing off stops Marketing’s, not the Designer’s', async () => {
    await turnSeatOff(KEY)
    await expect(inDesigner(() => refuseIfSeatOff('creative'))).rejects.toSatisfy(isSeatOff)
    await expect(inDesigner(() => generateText({ agent: 'creative' }, args('designer off')))).rejects.toSatisfy(isSeatOff)
    await expect(refuseIfSeatOff('creative')).resolves.toBeUndefined()
    await turnSeatOn(KEY)
    await turnSeatOff('cmo')
    try {
      await expect(refuseIfSeatOff('creative')).rejects.toSatisfy(isSeatOff)
      await expect(inDesigner(() => refuseIfSeatOff('creative'))).resolves.toBeUndefined()
      setFakeHandler(() => ({ text: 'ok' }))
      await expect(inDesigner(() => generateText({ agent: 'creative' }, args('marketing off')))).resolves.toMatchObject({ text: 'ok' })
    } finally {
      await turnSeatOn('cmo')
    }
  })
})

describe('the nightly limit counts by seat', () => {
  const scopes = () => {
    const designer = spendScope({ scope: 'seat', seat: KEY, agents: agentsFor(KEY), maxAttempts: 2 })
    const marketing = spendScope({ scope: 'seat', seat: 'cmo', agents: agentsFor('cmo'), maxAttempts: 5 })
    return { designer, marketing }
  }
  const inBoth = <T>(s: { designer: SpendScope; marketing: SpendScope }, fn: () => Promise<T>) => withSpend(s.marketing, () => withSpend(s.designer, fn))

  it('a creative call in the Designer’s run counts toward the Designer only; one outside counts toward Marketing only; a nested research call counts toward the Designer', async () => {
    const s = scopes()
    setFakeHandler(async (req: ProviderRequest) => {
      // The outer call makes a nested call as `research` while it runs (V5 as the rule).
      if (req.prompt === 'outer') await generateText({ agent: 'research' }, args('nested'))
      return { text: 'ok' }
    })
    await inBoth(s, () => inDesigner(() => generateText({ agent: 'creative' }, args('outer'))))
    expect([s.designer.attempts, s.marketing.attempts]).toEqual([2, 0])
    await inBoth(s, () => generateText({ agent: 'creative' }, args('marketing')))
    expect([s.designer.attempts, s.marketing.attempts]).toEqual([2, 1])
  })

  it('the Designer at its limit is refused as the limit; Marketing’s calls as the same AI key still run', async () => {
    const s = scopes()
    s.designer.attempts = 2
    setFakeHandler(() => ({ text: 'ok' }))
    const refused = await inBoth(s, () => inDesigner(() => generateText({ agent: 'creative' }, args('over')))).catch(e => e)
    expect(refused).toBeInstanceOf(CapReached)
    expect((refused as CapReached).scope).toBe('seat')
    await expect(inBoth(s, () => generateText({ agent: 'creative' }, args('still runs')))).resolves.toMatchObject({ text: 'ok' })
    expect(s.marketing.attempts).toBe(1)
  })

  it('spend in the week view goes to the seat of the run the call was made in', () => {
    expect(runSeatOf({ agent_runs: { seat: KEY, run_type: `seat:${KEY}` } })).toBe(KEY)
    expect(runSeatOf({ agent_runs: { seat: null, run_type: 'content' } })).toBeNull()
    expect(runSeatOf({ agent_runs: null })).toBeNull()
    const call = (agent: string, run_seat: string | null) => ({ agent, run_seat, provider: 'fake', model: 'fake', cost_usd: 0.01, status: 'ok', created_at: new Date().toISOString(), local: false, unknown: false })
    const view = weekView({
      now: Date.now(), firstNightAt: null, asks: { done: 0, couldnt: 0 }, drafts: { approved: 0, rejected: 0 },
      calls: [call('creative', KEY), call('creative', KEY), call('director', KEY), call('creative', null)],
      minutes: [], goals: [], nights: [], trips: [], couldnt: [], flags: [], customers: { notes: 0, pains: 0, requests: 0, bugs: 0 },
      toSolve: [], repeats: [], seatDrafts: [], products: [],
    } satisfies WeekInput)
    const lines = Object.fromEntries(view.spend.map(s => [s.name, s.line]))
    expect(lines.Designer).toMatch(/^2 AI calls/)
    expect(lines.Marketing).toMatch(/^1 AI call\b/)
    expect(Object.keys(lines)).toHaveLength(3)
  })
})

describe('two seats on one AI key, each with its own model', () => {
  it('the Designer’s calls use its model inside its runs; Marketing’s creative calls keep theirs', async () => {
    delete process.env.MARKOS_FORCE_MODEL
    setModelOverrides({ creative: 'fake:creative-model' })
    setHiredModels({ [KEY]: 'fake:designer-model' })
    const seen: string[] = []
    setFakeHandler(req => { seen.push(req.model); return { text: 'ok' } })
    await inDesigner(() => generateText({ agent: 'creative' }, args('designer model')))
    await generateText({ agent: 'creative' }, args('marketing model'))
    expect(seen).toEqual(['designer-model', 'creative-model'])
    expect(modelFor('creative')).toEqual({ provider: 'fake', model: 'creative-model' })
  })

  it('a forced model (the tests’ own) wins over a hired seat’s, as it does over every seat’s', async () => {
    process.env.MARKOS_FORCE_MODEL = 'fake:fake'
    setHiredModels({ [KEY]: 'fake:designer-model' })
    expect(hiredModelOf(KEY)).toBeNull()
  })

  it('loadModelOverrides keeps a hired seat’s model off the AI key it shares, and on the seat', async () => {
    delete process.env.MARKOS_FORCE_MODEL
    await setSeatModel(KEY, 'openai-compat:designer-model')
    try {
      await loadModelOverrides()
      expect(hiredModelOf(KEY)).toEqual({ provider: 'openai-compat', model: 'designer-model' })
      expect(modelFor('creative')).not.toEqual({ provider: 'openai-compat', model: 'designer-model' })
    } finally {
      await setSeatModel(KEY, null)
      await loadModelOverrides()
    }
  })

  it('mergeModels, hiredModels and splitModelChoices never hand one seat’s pick to the other', () => {
    expect(mergeModels({ creative: 'claude-code:haiku' }, [{ key: KEY, runs_as: 'creative', model: 'ollama:qwen3:8b' }, { key: 'cmo', runs_as: 'cmo', model: 'claude-code:opus' }]))
      .toEqual({ creative: 'claude-code:haiku', cmo: 'claude-code:opus' })
    expect(hiredModels([{ key: KEY, model: 'ollama:qwen3:8b', status: 'active' }, { key: 'legal', model: 'ollama:x', status: 'retired' }, { key: 'cmo', model: 'claude-code:opus', status: 'active' }]))
      .toEqual({ [KEY]: 'ollama:qwen3:8b' })
    const agents = [{ key: 'creative', defaultRef: 'claude-code:sonnet' }, { key: 'cmo', defaultRef: 'claude-code:sonnet' }]
    // Marketing's creative pick stays Marketing's; the Designer, with no field of its own, is left as it is.
    const kept = splitModelChoices({ creative: 'ollama:qwen3:8b' }, {}, ['cmo', KEY], agents, { cmo: 'cmo', [KEY]: 'creative' })
    expect(kept.profile).toEqual({ creative: 'ollama:qwen3:8b' })
    expect(Object.hasOwn(kept.seats, KEY)).toBe(false)
    // With its own field, the Designer's pick goes to its own row.
    const own = splitModelChoices({ creative: 'ollama:qwen3:8b', [KEY]: 'ollama:llama3:8b' }, {}, ['cmo', KEY], agents, { cmo: 'cmo', [KEY]: 'creative' })
    expect(own.seats[KEY]).toBe('ollama:llama3:8b')
    expect(own.profile).toEqual({ creative: 'ollama:qwen3:8b' })
  })
})

describe('a hired seat does a task as itself', () => {
  it('its calls are made as its AI key with its own instructions, and are counted as its own', async () => {
    const p = profileFor(KEY)!
    expect(p).toMatchObject({ key: KEY, agent: 'creative', web: false, repo: true })
    expect(systemFor(KEY)).toContain('You are the Designer')
    expect(systemFor('cmo')).toContain('You are the CMO')
    const seen: Array<{ system: string; agent?: string }> = []
    setFakeHandler(req => {
      seen.push({ system: req.system })
      if (Object.keys((req.jsonSchema?.properties ?? {}) as object).includes('deliverable')) return { text: DONE }
      return { text: req.jsonSchema ? '{}' : 'Working notes.' }
    })
    const [id] = await createTasks([{ exec: KEY, productId, task: 'TEST: a brand sheet', origin: 'night' }])
    await executeTask(id)
    const { data: task } = await db().from('tasks').select('status').eq('id', id).single()
    expect(task!.status).toBe('done')
    expect(seen.length).toBeGreaterThan(0)
    for (const s of seen) expect(s.system).toContain('You are the Designer')
    const { data: run } = await db().from('agent_runs').select('id').eq('task_id', id).eq('seat', KEY).single()
    const { data: calls } = await db().from('llm_calls').select('agent').eq('run_id', run!.id)
    expect((calls ?? []).length).toBeGreaterThan(0)
    expect(new Set((calls ?? []).map(c => c.agent))).toEqual(new Set(['creative']))
    expect(callsBySeat((calls ?? []).map(c => ({ seat: KEY, agent: c.agent as string })))).toEqual({ [KEY]: (calls ?? []).length })
    // Through the real readers: Team's count (markos_calls_by_seat), the week's spend lines (the
    // llm_calls read embeds the seat run), and the tile's status.
    const counted = await countCalls(since, new Date(Date.now() + 60_000).toISOString())
    expect(counted[KEY as never]).toBeGreaterThanOrEqual((calls ?? []).length)
    const week = await readWeek()
    expect(week.spend.map(l => l.name)).toContain('Designer')
    expect((await teamStatus())[KEY as never]).toMatchObject({ seat: KEY, doneToday: 1 })
  }, 60_000)

  it('its room’s switch and limit reach it: Turn off and a nightly limit work on a hired seat', async () => {
    await setSeatLimit(KEY, 3)
    expect((await db().from('seats').select('night_calls').eq('key', KEY).single()).data!.night_calls).toBe(3)
    await setSeatLimit(KEY, null)
    expect(limitable(KEY)).toBe(true)
  })

  it('the roster shows a hired seat that isn’t retired, after the seed seats', () => {
    const base = { paused: false, status: {}, needs: {}, failed: {}, callsToday: {}, activeThisWeek: [] } as unknown as Parameters<typeof rosterFrom>[0]
    const seats = [{ key: KEY, name: 'Designer', title: 'Designer', status: 'active', reports_to: 'founder' }]
    const view = rosterFrom({ ...base, seats } as never)
    expect(view.bySeat[KEY as never]).toMatchObject({ seat: KEY, name: 'Designer' })
    expect(rosterFrom({ ...base, seats: [{ ...seats[0], status: 'retired' }] } as never).bySeat[KEY as never]).toBeUndefined()
  })
})

// Slice 7b-1 (D88): the AI Engineer runs as `cto`, Engineering's AI key, so two seats share it. In
// HIRE_KEYS, the one rule above makes a call in its run its own; a cto call anywhere else stays
// Engineering's, and Turn off follows the seat both ways.
describe('the AI Engineer and Engineering share the cto key (7b-1)', () => {
  const ENG = 'ai_engineer'
  let engRun = ''
  const inEngineer = <T>(fn: () => Promise<T>) => withItem({ taskId: null, seat: ENG, runId: engRun }, fn)

  beforeAll(async () => {
    await db().from('seats').delete().eq('key', ENG)
    const { error } = await db().from('seats').insert({
      key: ENG, name: 'AI Engineer', title: 'AI Engineer', runs_as: 'cto', reports_to: 'cto', owns: [],
      capabilities: ['code'], level: 'L2', status: 'active', origin: 'founder', created_at: new Date().toISOString(),
    })
    if (error) throw error
    forgetSeatStates(ENG)
    engRun = await openSeatRun({ seat: ENG })
    runs.push(engRun)
  })

  afterAll(async () => {
    for (const k of [ENG, 'cto']) { try { await turnSeatOn(k) } catch { /* already on */ } }
    await db().from('run_events').delete().eq('run_id', engRun)
    await db().from('agent_runs').delete().eq('seat', ENG)
    await db().from('seats').delete().eq('key', ENG)
    forgetSeatStates(ENG)
  })

  it('a cto call outside any item is Engineering’s; inside the AI Engineer’s run it is the AI Engineer’s; a row in its run is its own', async () => {
    expect(seatOfCall('cto')).toBe('cto')
    await inEngineer(async () => {
      expect(seatOfCall('cto')).toBe(ENG)
      expect(seatOfCall('director')).toBe('gate')
    })
    await withItem({ taskId: null, seat: 'cto', runId }, async () => { expect(seatOfCall('cto')).toBe('cto') })
    expect(seatOfRow('cto', ENG)).toBe(ENG)
    expect(seatOfRow('cto', null)).toBe('cto')
    expect(seatOfRow('cto', 'cto')).toBe('cto')
    expect(callsBySeat([{ seat: ENG, agent: 'cto', n: 3 }, { seat: null, agent: 'cto', n: 2 }])).toEqual({ [ENG]: 3, cto: 2 })
  })

  it('Turn off follows the seat both ways: the AI Engineer off stops its cto calls, not Engineering’s; Engineering off stops Engineering’s, not its', async () => {
    await turnSeatOff(ENG)
    try {
      await expect(inEngineer(() => refuseIfSeatOff('cto'))).rejects.toSatisfy(isSeatOff)
      await expect(refuseIfSeatOff('cto')).resolves.toBeUndefined()
    } finally { await turnSeatOn(ENG) }
    await turnSeatOff('cto')
    try {
      await expect(refuseIfSeatOff('cto')).rejects.toSatisfy(isSeatOff)
      await expect(inEngineer(() => refuseIfSeatOff('cto'))).resolves.toBeUndefined()
    } finally { await turnSeatOn('cto') }
  })

  it('what fails without it in HIRE_KEYS: the same rows count as Engineering’s', async () => {
    vi.resetModules()
    vi.doMock('@/lib/engine/schemas', async importOriginal => {
      const real = await importOriginal<typeof import('@/lib/engine/schemas')>()
      const hire = real.HIRE_KEYS.filter(k => k !== ENG) as readonly string[]
      return { ...real, HIRE_KEYS: hire, isHireKey: (k: string | null | undefined) => !!k && hire.includes(k), ownsItsRuns: (k: string | null | undefined) => (!!k && hire.includes(k)) || k === real.SUPPORT_KEY }
    })
    try {
      const without = await import('@/lib/company/seat-of')
      expect(without.seatOfRow('cto', ENG)).toBe('cto')
      expect(without.seatOfRow('creative', KEY)).toBe(KEY)
    } finally {
      vi.doUnmock('@/lib/engine/schemas')
      vi.resetModules()
    }
  })
})
