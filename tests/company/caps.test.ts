import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import type { ProviderRequest } from '@/lib/llm/types'
import { CapReached, currentSpendScopes, spendScope, withSpend, type SpendScope } from '@/lib/company/call'
import { generateObject, generateText } from '@/lib/company/llm'
import { modelPriceUnknown, priceUnknown, spendLabel, summariseSpend } from '@/lib/company/spend'
import { AGENTS, AGENT_KEYS } from '@/lib/llm/models'
import { NIGHT_ATTEMPTS, startNight } from '@/lib/engine/execs/night'
import { writeReport } from '@/lib/engine/execs/report'
import { createTasks, executeTask } from '@/lib/engine/execs/tasks'
import { ExecReportSchema } from '@/lib/engine/schemas'
import { startJob } from '@/lib/utils/jobs'
import { z } from 'zod'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { writeConnections } from '@/lib/llm/connection'

// Gap J, the cap holes: the night's cap is checked before every AI call (not only between
// steps), night tasks and reports get a budget, and a call whose price MarkOS can't compute
// is labelled "price unknown" (never $0) and is still held by the attempt and minute caps.

// A priced fake: the fake provider on a model id the price table knows ($25 per million output
// tokens), so a call costs what its usage says. And an unpriced one: an id the table lacks.
const PRICED = 'fake:claude-opus-5-5'
const UNPRICED = 'fake:mystery-model-7'
const QUARTER = { inputTokens: 0, outputTokens: 10_000, groundedRequests: 0 } // $0.25 on PRICED

const NAME = 'TEST: cap holes'
let productId = ''
let startedAt = ''
const nights: string[] = []
const props = (req: ProviderRequest) => Object.keys((req.jsonSchema?.properties ?? {}) as object)
const isBrief = (req: ProviderRequest) => props(req).includes('the_one_thing')
const args = { system: 's', prompt: 'p', purpose: 'test caps' }
const Shape = z.object({ ok: z.boolean() })

const REPORT = {
  headline: 'Quiet night', done: [], decisions_needed: [], risks: [], metrics: [], numbers_needed: [], insights: [],
  moves: [], handoffs: [], issues: [], next_24h: [],
}
const TASK = {
  summary: 'Done.', deliverable: 'Done.', findings: [], content_drafts: [], pipeline_adds: [], numbers_needed: [], handoffs: [], open_questions: [],
}

const forced = process.env.MARKOS_FORCE_MODEL
const useModel = (m: string) => { process.env.MARKOS_FORCE_MODEL = m }

async function finished(id: string) {
  for (let i = 0; i < 480; i++) {
    const { data } = await db().from('nights').select('*').eq('id', id).single()
    if (data && data.status !== 'running') return data
    await new Promise(r => setTimeout(r, 250))
  }
  throw new Error('the night never finished')
}

beforeAll(async () => {
  startedAt = new Date().toISOString()
  // No URL (no page checks over the network) and no repo. Intake runs first, with two calls.
  const { data, error } = await db().from('products').insert({ name: NAME, night_enabled: true, intake_status: 'none', url: '' }).select('id').single()
  if (error) throw error
  productId = data.id
})

beforeEach(() => {
  setFakeHandler(req => ({ text: req.jsonSchema ? '{}' : 'ok' }))
})

afterEach(() => {
  process.env.MARKOS_FORCE_MODEL = forced
})

afterAll(async () => {
  await db().from('meetings').delete().gte('created_at', startedAt)
  await db().from('team_messages').delete().gte('created_at', startedAt)
  await db().from('exec_reports').delete().gte('created_at', startedAt)
  if (nights.length) await db().from('nights').delete().in('id', nights)
  await db().from('notifications').delete().eq('type', 'brief').gte('created_at', startedAt)
  await db().from('tasks').delete().eq('product_id', productId)
  await db().from('issues').delete().eq('product_id', productId)
  await db().from('llm_calls').delete().gte('created_at', startedAt)
  // The filler rows below are dated a minute ahead.
  await db().from('llm_calls').delete().eq('purpose', 'test caps filler')
  await db().from('products').delete().eq('id', productId)
})

describe('a spend scope checks its caps before every AI call', () => {
  it('stops before the next attempt once a call takes it over its dollar cap (a JSON repair here)', async () => {
    useModel(PRICED)
    let calls = 0
    setFakeHandler(() => { calls++; return { text: '{}', usage: QUARTER } }) // invalid: lib/llm would repair
    const scope = spendScope({ scope: 'run', capUsd: 0.05 })
    const err = await withSpend(scope, () => generateObject({ agent: 'cto' }, { ...args, schema: Shape })).catch(e => e)
    expect(calls).toBe(1)
    expect(err).toBeInstanceOf(CapReached)
    expect((err as CapReached).cap).toBe('dollars')
    expect((err as CapReached).scope).toBe('run')
    expect(scope.spentUsd).toBeCloseTo(0.25, 5)
  })

  it('makes no call at all when the cap is already reached', async () => {
    useModel(PRICED)
    let calls = 0
    setFakeHandler(() => { calls++; return { text: 'ok' } })
    const err = await withSpend(spendScope({ scope: 'night', capUsd: 1 }, { spentUsd: 1 }), () => generateText({ agent: 'cto' }, args)).catch(e => e)
    expect(calls).toBe(0)
    expect(err).toBeInstanceOf(CapReached)
    expect((err as CapReached).scope).toBe('night')
  })

  it('a budget on a call with no run is enforced (lib/llm only enforces it on a run)', async () => {
    useModel(PRICED)
    let calls = 0
    setFakeHandler(() => { calls++; return { text: '{}', usage: QUARTER } })
    const err = await generateObject({ agent: 'cto', budgetUsd: 0.05 }, { ...args, schema: Shape }).catch(e => e)
    expect(calls).toBe(1)
    expect(err).toBeInstanceOf(CapReached)
    expect((err as CapReached).cap).toBe('dollars')
  })

  it('reaches work the night starts as a job (marketing runs go through startJob)', async () => {
    const scope = spendScope({ scope: 'night', capUsd: 3 })
    let seen: readonly SpendScope[] = []
    await withSpend(scope, async () => {
      await startJob(`test:caps:${Date.now()}`, async () => { seen = currentSpendScopes() })
    })
    expect(seen).toContain(scope)
  })
})

describe('a call whose price MarkOS can’t compute', () => {
  it('is labelled "price unknown", adds no dollars, and is still held by the attempt cap', async () => {
    useModel(UNPRICED)
    let calls = 0
    setFakeHandler(() => { calls++; return { text: 'ok', usage: QUARTER } })
    const scope = spendScope({ scope: 'night', capUsd: 0.05, maxAttempts: 3 })
    for (let i = 0; i < 3; i++) await withSpend(scope, () => generateText({ agent: 'cto' }, args))
    const err = await withSpend(scope, () => generateText({ agent: 'cto' }, args)).catch(e => e)
    expect(calls).toBe(3) // the dollar cap couldn't see them; the attempt cap did
    expect(err).toBeInstanceOf(CapReached)
    expect((err as CapReached).cap).toBe('attempts')
    expect(scope.spentUsd).toBe(0)
    expect(scope.unknownCalls).toBe(3)

    const { data: rows } = await db().from('llm_calls').select('provider, model, cost_usd, status')
      .eq('purpose', 'test caps').eq('model', 'mystery-model-7').gte('created_at', startedAt)
    expect(rows).toHaveLength(3)
    expect(rows!.every(r => priceUnknown(r))).toBe(true)
    expect(spendLabel(summariseSpend(rows))).toBe('price unknown (3 calls)')
  })

  it('is held by the minutes cap too', async () => {
    useModel(UNPRICED)
    let calls = 0
    setFakeHandler(() => { calls++; return { text: 'ok' } })
    const err = await withSpend(spendScope({ scope: 'night', deadlineAt: Date.now() - 1 }), () => generateText({ agent: 'cto' }, args)).catch(e => e)
    expect(calls).toBe(0)
    expect((err as CapReached).cap).toBe('minutes')
  })

  it('is told apart from priced calls, failed attempts and AIs on this computer', () => {
    expect(priceUnknown({ provider: 'fake', model: 'mystery-model-7', cost_usd: 0, status: 'ok' })).toBe(true)
    expect(priceUnknown({ provider: 'openai-compat', model: 'some/free-model', cost_usd: 0, status: 'ok' })).toBe(true)
    expect(priceUnknown({ provider: 'fake', model: 'mystery-model-7', cost_usd: 0, status: 'error' })).toBe(false)
    expect(priceUnknown({ provider: 'gemini', model: 'gemini-3.8-flash', cost_usd: 0, status: 'ok' })).toBe(false)
    expect(priceUnknown({ provider: 'ollama', model: 'llama9', cost_usd: 0, status: 'ok' })).toBe(false)
    expect(priceUnknown({ provider: 'claude-code', model: 'sonnet', cost_usd: 0.4, status: 'ok' })).toBe(false)
    expect(spendLabel({ usd: 0.42, unknownCalls: 0 })).toBe('$0.42')
    expect(spendLabel({ usd: 0.42, unknownCalls: 1 })).toBe('$0.42 + 1 call with price unknown')
  })

  it('OpenRouter is priced (it reports each call’s cost); its $0 calls are still “price unknown”', () => {
    const saved = process.env.MARKOS_HOME
    const home = mkdtempSync(path.join(tmpdir(), 'markos-caps-or-'))
    process.env.MARKOS_HOME = home
    try {
      writeConnections({ compat: { preset: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'placeholder-for-test' } })
      for (const model of ['anthropic/claude-sonnet-5', 'openai/gpt-5.2', 'deepseek/deepseek-chat']) {
        expect(modelPriceUnknown({ provider: 'openai-compat', model })).toBe(false)
        expect(priceUnknown({ provider: 'openai-compat', model, cost_usd: 0.012, status: 'ok' })).toBe(false)
        expect(priceUnknown({ provider: 'openai-compat', model, cost_usd: 0, status: 'ok' })).toBe(true)
      }
      // Another hosted OpenAI-compatible service reports no cost: its models stay unpriced.
      writeConnections({ compat: { preset: 'groq', baseUrl: 'https://api.groq.com/openai/v1', apiKey: 'placeholder-for-test' } })
      expect(modelPriceUnknown({ provider: 'openai-compat', model: 'llama-9-70b' })).toBe(true)
    } finally {
      if (saved === undefined) delete process.env.MARKOS_HOME
      else process.env.MARKOS_HOME = saved
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('is never a default install’s AI (no warning in Settings, no time limit on its nights)', () => {
    expect(AGENT_KEYS.filter(k => modelPriceUnknown(AGENTS[k].model))).toEqual([])
  })
})

describe('a night task', () => {
  it('cut off by the night’s cap waits for the next night, with no “couldn’t finish” post', async () => {
    useModel(PRICED)
    setFakeHandler(req => ({ text: req.jsonSchema ? '{}' : 'notes', usage: QUARTER }))
    const [id] = await createTasks([{ exec: 'cmo', productId, task: 'TEST: capped task', origin: 'night' }])
    const err = await withSpend(spendScope({ scope: 'night', capUsd: 0.05 }), () => executeTask(id, undefined, { budgetUsd: 10 })).catch(e => e)
    expect(err).toBeInstanceOf(CapReached)
    // It waits for the next night (4b-1, D30): never Couldn't do it.
    const { data } = await db().from('tasks').select('status, wait_reason, resume_after').eq('id', id).single()
    expect(data).toEqual({ status: 'waiting', wait_reason: 'night_cap', resume_after: null })
    const { count } = await db().from('run_events').select('id', { count: 'exact', head: true }).eq('task_id', id).eq('kind', 'note').eq('data->>about', 'failed')
    expect(count).toBe(0)
    await db().from('tasks').delete().eq('id', id)
  })
})

describe('an exec report', () => {
  it('stops at its budget (no repair call past it)', async () => {
    useModel(PRICED)
    let calls = 0
    setFakeHandler(() => { calls++; return { text: '{}', usage: QUARTER } })
    const err = await writeReport({ exec: 'cpo', productId, nightId: null, budgetUsd: 0.05 }).catch(e => e)
    expect(calls).toBe(1)
    expect(err).toBeInstanceOf(CapReached)
    expect((err as CapReached).cap).toBe('dollars')
    const { count } = await db().from('exec_reports').select('id', { count: 'exact', head: true }).eq('product_id', productId)
    expect(count).toBe(0)
  })
})

describe('the night shift', () => {
  it('stops before the next AI call when a call in the middle of a step takes it over the cap', async () => {
    useModel(PRICED)
    const work: ProviderRequest[] = []
    setFakeHandler(req => { if (!isBrief(req)) work.push(req); return { text: req.jsonSchema ? '{}' : 'notes', usage: QUARTER } })
    const id = await startNight('manual', { onlyProducts: [productId], budgets: { nightUsd: 0.05, runUsd: 10 } })
    nights.push(id)
    const night = await finished(id)
    // Intake makes two calls; the first costs $0.25 against a $0.05 cap, so the second never starts.
    expect(work).toHaveLength(1)
    expect(night.status).toBe('partial')
    expect(night.paused_reason).toMatch(/usage cap \(\$0\.05 API-equivalent\) was reached/)
    expect(night.brief).toBeTruthy() // the brief still runs, outside the night's scope
  })

  it('gives every task and report its own budget inside the night’s', async () => {
    useModel('fake:fake')
    await db().from('products').update({ intake_status: 'none' }).eq('id', productId)
    const [taskId] = await createTasks([{ exec: 'cmo', productId, task: 'TEST: draft a caps note', origin: 'night' }])
    const reports: Array<readonly SpendScope[]> = []
    const tasks: Array<readonly SpendScope[]> = []
    setFakeHandler(req => {
      const keys = props(req)
      if (keys.includes('next_24h')) { reports.push(currentSpendScopes().map(s => ({ ...s }))); return { text: JSON.stringify(REPORT) } }
      if (keys.includes('deliverable')) { tasks.push(currentSpendScopes().map(s => ({ ...s }))); return { text: JSON.stringify(TASK) } }
      return { text: req.jsonSchema ? '{}' : 'notes' }
    })
    const id = await startNight('manual', { onlyProducts: [productId], budgets: { nightUsd: 50, runUsd: 0.75 } })
    nights.push(id)
    await finished(id)
    expect(reports.length).toBeGreaterThan(0)
    expect(tasks.length).toBeGreaterThan(0)
    for (const seen of [...reports, ...tasks]) {
      // 5b-4: the seat's own scope sits between them (no dollar cap; it counts the seat's night calls).
      expect(seen.map(s => [s.scope, s.capUsd])).toEqual([['night', 50], ['seat', undefined], ['run', 0.75]])
    }
    const { data: task } = await db().from('tasks').select('status').eq('id', taskId).single()
    expect(task!.status).toBe('done')
    expect(ExecReportSchema.safeParse(REPORT).success).toBe(true)
  })

  it('holds an AI it can’t price to the call cap mid-step, and says "price unknown" in the log', async () => {
    useModel(UNPRICED)
    await db().from('products').update({ intake_status: 'none' }).eq('id', productId)
    const work: ProviderRequest[] = []
    setFakeHandler(req => { if (!isBrief(req)) work.push(req); return { text: req.jsonSchema ? '{}' : 'notes', usage: QUARTER } })
    // Tonight already used all but one of its calls (dated ahead, so they count as tonight's).
    const ahead = new Date(Date.now() + 60_000).toISOString()
    const filler = Array.from({ length: NIGHT_ATTEMPTS - 2 }, () => ({
      agent: 'cto', purpose: 'test caps filler', provider: 'fake', model: 'fake', status: 'ok', cost_usd: 0, created_at: ahead,
    }))
    const { error } = await db().from('llm_calls').insert(filler)
    if (error) throw error
    try {
      const id = await startNight('manual', { onlyProducts: [productId], budgets: { nightUsd: 0.05, runUsd: 10 } })
      nights.push(id)
      const night = await finished(id)
      // $0.25 a call by usage, but no known price: the dollar cap can't stop it; the call cap does,
      // after intake's first call and before its second.
      expect(work).toHaveLength(1)
      expect(night.paused_reason).toMatch(new RegExp(`cap of ${NIGHT_ATTEMPTS} AI calls`))
      const spend = (night.log as Array<{ step: string; detail?: string }>).find(l => l.step === 'AI spend tonight')
      expect(spend?.detail).toMatch(/price unknown/)
      expect(spend?.detail).not.toMatch(/\$0\.00/)
    } finally {
      await db().from('llm_calls').delete().eq('purpose', 'test caps filler')
    }
  })
})

describe('Slice 4a-1: a remote or cloud Ollama has no known price', () => {
  it('counts as price unknown, so a $0 call is never shown as free', () => {
    const before = process.env.OLLAMA_HOST
    process.env.OLLAMA_HOST = 'http://127.0.0.1:11434'
    expect(modelPriceUnknown({ provider: 'ollama', model: 'qwen3:8b' })).toBe(false)
    expect(modelPriceUnknown({ provider: 'ollama', model: 'gpt-oss:120b-cloud' })).toBe(true)
    process.env.OLLAMA_HOST = 'http://models.example.com:11434'
    expect(modelPriceUnknown({ provider: 'ollama', model: 'qwen3:8b' })).toBe(true)
    process.env.OLLAMA_HOST = 'http://192.168.1.20:11434'
    expect(modelPriceUnknown({ provider: 'ollama', model: 'qwen3:8b' })).toBe(false)
    if (before === undefined) delete process.env.OLLAMA_HOST
    else process.env.OLLAMA_HOST = before
  })
})
