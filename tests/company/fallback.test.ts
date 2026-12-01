import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import { z } from 'zod'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import { ProviderError, type ModelRef, type ProviderRequest } from '@/lib/llm/types'
import { currentFallback, effectiveModel, generateObject, generateText, researchThenShape, withFallback } from '@/lib/company/llm'
import { LocalOnlyRefused, setOllamaProbe } from '@/lib/company/local'
import { MADE_HERE, NEEDS_WEB, NEEDS_WEB_OR_FILES, nextMorning, readyFallback } from '@/lib/company/fallback'
import { aiPolicyFile, fallbackModels, setFallback, writeAiPolicy } from '@/lib/company/privacy'
import { fallbackView } from '@/lib/ui/settings-view'
import { startJob, jobPromise } from '@/lib/utils/jobs'
import { setClockForTests } from '@/lib/utils/clock'
import { startNight } from '@/lib/engine/execs/night'
import { createTasks } from '@/lib/engine/execs/tasks'
import { resetControls } from './controls-helpers'

// Gap D, the night's fallback (Slice 4a-4, F1): when the Claude plan runs out at night and the
// founder turned it on, the night carries on with a model on this computer until 07:00. Never a
// billed key, never another computer, and work that needs the web or your files waits for the plan.
// fake:local is the tests' stand-in for an Ollama model on this computer (lib/company/local.ts).
const LOCAL: ModelRef = { provider: 'fake', model: 'local' }
const HOST = 'fallback.example.test'
const realFetch = globalThis.fetch
const saved = { ollama: process.env.OLLAMA_HOST, anthropic: process.env.ANTHROPIC_API_KEY, team: process.env.MARKOS_MODEL_DEFAULT }
const seen: ProviderRequest[] = []
const nights: string[] = []
let productId = ''

const keys = (req: ProviderRequest) => Object.keys((req.jsonSchema?.properties ?? {}) as object)
/** Answers each shape the night asks for, from the model on this computer. */
function answerLocally(req: ProviderRequest) {
  const k = keys(req)
  if (k.includes('deliverable')) return { text: JSON.stringify({ summary: 'Done on this computer.', deliverable: 'Done.', findings: [], content_drafts: [], pipeline_adds: [], numbers_needed: [], handoffs: [], open_questions: [], cannot_do: null }) }
  if (k.includes('next_24h')) return { text: JSON.stringify({ headline: 'A quiet night', done: [], decisions_needed: [], risks: [], metrics: [], numbers_needed: [], insights: [], moves: [], handoffs: [], issues: [], next_24h: [] }) }
  if (k.includes('top_decisions')) return { text: JSON.stringify({ headline: 'Carried on locally', the_one_thing: { product: null, focus: 'Read the reports', why: 'x' }, moves: [], top_decisions: [], overnight: [], per_product: [], risks: [], today_focus: [] }) }
  return { text: req.jsonSchema ? '{}' : 'notes' }
}

/** Tomorrow at hh:mm local: always ahead of the database's own clock, so no older call counts tonight. */
function tomorrowAt(h: number, m = 0): number {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  d.setHours(h, m, 0, 0)
  return d.getTime()
}
/** A clock pinned to `at` that still moves forward in real time. */
function pinClock(at: number) {
  const t0 = Date.now()
  setClockForTests(() => at + (Date.now() - t0))
}

async function finished(id: string) {
  for (let i = 0; i < 400; i++) {
    const { data } = await db().from('nights').select('*').eq('id', id).single()
    if (data && data.status !== 'running') return data
    await new Promise(r => setTimeout(r, 250))
  }
  throw new Error('the night never finished')
}

type Entry = { step: string; status: string; detail?: string; fault?: string }

beforeAll(async () => {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    if (u.host === HOST) return new Response('<html><title>ok</title><body>ok</body></html>', { status: 200, headers: { 'content-type': 'text/html' } })
    // Nothing in here may reach a billed key or another computer.
    if (!['127.0.0.1', 'localhost'].includes(u.hostname) && !u.hostname.endsWith('.local')) throw new Error(`no network in this test: ${u.host}`)
    return realFetch(input, init)
  })
  const { data, error } = await db().from('products').insert({ name: 'TEST: fallback', night_enabled: true, intake_status: 'confirmed', url: `https://${HOST}/` }).select('id').single()
  if (error) throw error
  productId = data.id
})

beforeEach(async () => {
  // No Ollama here: what its /api/show would say for the test model (review 4a, S3).
  setOllamaProbe('qwen2.5:0.5b', 'here', 'http://127.0.0.1:11434')
  await resetControls()
  await db().from('tasks').delete().eq('product_id', productId)
  seen.length = 0
})

afterEach(() => {
  setClockForTests(null)
  fs.rmSync(aiPolicyFile(), { force: true })
  for (const [k, v] of [['OLLAMA_HOST', saved.ollama], ['ANTHROPIC_API_KEY', saved.anthropic], ['MARKOS_MODEL_DEFAULT', saved.team]] as const) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})

afterAll(async () => {
  vi.unstubAllGlobals()
  if (nights.length) await db().from('nights').delete().in('id', nights)
  await db().from('tasks').delete().eq('product_id', productId)
  await db().from('qa_checks').delete().eq('product_id', productId)
  await db().from('issues').delete().eq('product_id', productId)
  await db().from('exec_reports').delete().eq('product_id', productId)
  await db().from('products').delete().eq('id', productId)
})

describe('A17: the scope reaches work started by startJob', () => {
  it('a job started inside withFallback sees the fallback model', async () => {
    let inJob: ModelRef | null = null
    await withFallback(LOCAL, async () => {
      startJob('test:a17', async () => { await Promise.resolve(); inJob = currentFallback() })
    })
    await jobPromise('test:a17')
    expect(inJob).toEqual(LOCAL)
    expect(currentFallback()).toBeNull()
  })
})

describe('the gateway inside the fallback, in order', () => {
  beforeEach(() => setFakeHandler(req => { seen.push(req); return answerLocally(req) }))

  it('refuses the web, files and research-then-shape before any AI is reached', async () => {
    await withFallback(LOCAL, async () => {
      await expect(generateText({ agent: 'cmo' }, { system: 's', prompt: 'p', grounded: true, purpose: 'test' })).rejects.toMatchObject({ reason: 'web' })
      await expect(generateText({ agent: 'cpo' }, { system: 's', prompt: 'p', readPaths: ['/tmp'], purpose: 'test' })).rejects.toMatchObject({ reason: 'files' })
      await expect(researchThenShape({ agent: 'research' }, { system: 's', prompt: 'p', schema: z.object({ a: z.string() }), purpose: 'test' } as never)).rejects.toBeInstanceOf(LocalOnlyRefused)
    })
    // Never reached the lending loop: no request at all, so no search request either.
    expect(seen).toHaveLength(0)
  })

  it('never billed: an Anthropic model the caller asked for, or a shape model, goes to the model on this computer', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-anthropic-key'
    await withFallback(LOCAL, async () => {
      expect(effectiveModel('cpo', { model: { provider: 'anthropic', model: 'claude-sonnet-5' } })).toEqual(LOCAL)
      await generateText({ agent: 'cpo' }, { system: 's', prompt: 'p', model: { provider: 'anthropic', model: 'claude-sonnet-5' }, purpose: 'test' })
      await generateObject({ agent: 'cmo' }, { system: 's', prompt: 'p', schema: z.object({ a: z.string().optional() }), tier: 'shape', purpose: 'test' })
    })
    expect(seen.map(r => r.model)).toEqual(['local', 'local'])
  })

  it('re-checks the model: an OLLAMA_HOST moved to another computer mid-night is refused', async () => {
    const ollama: ModelRef = { provider: 'ollama', model: 'qwen2.5:0.5b' }
    process.env.OLLAMA_HOST = 'http://127.0.0.1:11434'
    await withFallback(ollama, async () => {
      process.env.OLLAMA_HOST = 'http://models.example.com:11434'
      await expect(generateText({ agent: 'cpo' }, { system: 's', prompt: 'p', purpose: 'test' })).rejects.toMatchObject({ reason: 'cloud' })
    })
    expect(seen).toHaveLength(0)
  })
})

describe('readyFallback and the switch', () => {
  it('off: nothing to say; on: only Ollama on this computer that Ollama still lists', async () => {
    expect(await readyFallback()).toEqual({ why: null })
    writeAiPolicy({ fallback: { on: true, model: 'ollama:qwen2.5:0.5b' } })
    process.env.OLLAMA_HOST = 'http://models.example.com:11434'
    expect((await readyFallback(async () => ['qwen2.5:0.5b'])).why).toMatch(/isn’t on this computer/)
    process.env.OLLAMA_HOST = 'http://127.0.0.1:11434'
    expect((await readyFallback(async () => ['llama3.2:1b'])).why).toMatch(/doesn’t have qwen2.5:0.5b/)
    expect((await readyFallback(async () => ['qwen2.5:0.5b'])).ref).toEqual({ provider: 'ollama', model: 'qwen2.5:0.5b' })
    // A cloud model under a plain name (Ollama's /api/show says remote): refused (review 4a, S3).
    setOllamaProbe('qwen2.5:0.5b', 'remote', 'http://127.0.0.1:11434')
    expect((await readyFallback(async () => ['qwen2.5:0.5b'])).why).toMatch(/runs on another computer/)
    setOllamaProbe('qwen2.5:0.5b', 'unknown', 'http://127.0.0.1:11434')
    expect((await readyFallback(async () => ['qwen2.5:0.5b'])).why).toMatch(/can’t treat it as on this computer/)
    setOllamaProbe('qwen2.5:0.5b', 'here', 'http://127.0.0.1:11434')
    writeAiPolicy({ fallback: { on: true, model: 'ollama:gpt-oss:120b-cloud' } })
    expect((await readyFallback(async () => ['gpt-oss:120b-cloud'])).why).toMatch(/cloud models/)
    writeAiPolicy({ fallback: { on: true, model: 'anthropic:claude-sonnet-5' } })
    expect((await readyFallback()).why).toMatch(/isn’t an Ollama model/)
  })

  it('turns on only for a Claude plan team and a tested model on this computer; off always works', async () => {
    process.env.OLLAMA_HOST = 'http://127.0.0.1:11434'
    const test = { at: new Date().toISOString(), seconds: 30, ok: true, firstTry: true }
    writeAiPolicy({ tests: { 'ollama:qwen2.5:0.5b': test, 'ollama:big:cloud': test, 'gemini:gemini-flash': test, 'ollama:bad': { ...test, ok: false } } })
    expect(fallbackModels()).toEqual(['ollama:qwen2.5:0.5b'])
    process.env.MARKOS_MODEL_DEFAULT = 'gemini:gemini-flash'
    expect(await setFallback({ on: true, model: 'ollama:qwen2.5:0.5b' })).toMatchObject({ ok: false })
    expect(await fallbackView(async () => ['qwen2.5:0.5b'])).toBeUndefined()
    process.env.MARKOS_MODEL_DEFAULT = 'claude-code:sonnet'
    expect(await setFallback({ on: true, model: 'ollama:bad' })).toMatchObject({ ok: false })
    expect(await setFallback({ on: true, model: 'ollama:big:cloud' })).toMatchObject({ ok: false })
    expect(await setFallback({ on: true, model: 'ollama:qwen2.5:0.5b' })).toEqual({ ok: true, fallback: { on: true, model: 'ollama:qwen2.5:0.5b' } })
    const view = await fallbackView(async () => ['qwen2.5:0.5b', 'llama3.2:1b'])
    expect(view).toMatchObject({ on: true, model: 'ollama:qwen2.5:0.5b' })
    expect(view!.ready.map(m => m.value)).toEqual(['ollama:qwen2.5:0.5b'])
    expect(view!.untested.map(m => m.value)).toEqual(['ollama:llama3.2:1b'])
    expect(await setFallback({ on: false })).toEqual({ ok: true, fallback: { on: false, model: 'ollama:qwen2.5:0.5b' } })
  })

  it('the stop hour is the next 07:00', () => {
    const late = new Date(2026, 11, 14, 23, 30)
    expect(nextMorning(late).getTime()).toBe(new Date(2026, 11, 15, 7, 0).getTime())
    const early = new Date(2026, 11, 15, 2, 0)
    expect(nextMorning(early).getTime()).toBe(new Date(2026, 11, 15, 7, 0).getTime())
  })
})

describe('a night whose Claude plan runs out', () => {
  /** The Claude plan (fake:fake here) runs out on its first call; the model on this computer answers. */
  function planRunsOut(resetAt: Date | undefined, onLocal?: (req: ProviderRequest) => void) {
    setFakeHandler(req => {
      seen.push(req)
      if (req.model !== 'local') throw new ProviderError('Claude usage limit reached', 'usage_limit', 429, resetAt)
      onLocal?.(req)
      return answerLocally(req)
    })
  }

  it('the switch: carries on with the model on this computer; web work waits in the queue; the brief says so', async () => {
    writeAiPolicy({ fallback: { on: true, model: 'fake:local' } })
    const base = tomorrowAt(2)
    pinClock(base)
    const [plain, web] = await createTasks([
      { exec: 'cpo', productId, task: 'TEST: fallback plain', origin: 'night', priority: 'high' },
      { exec: 'cmo', productId, task: 'TEST: fallback needs the web', origin: 'night' },
    ])
    planRunsOut(new Date(base + 8 * 3600_000))
    const id = await startNight('manual', { onlyProducts: [productId] })
    nights.push(id)
    const night = await finished(id)
    const log = night.log as Entry[]

    // The first refusal came from the plan; every request after it went to the model here.
    const first = seen.findIndex(r => r.model === 'local')
    expect(first).toBeGreaterThan(0)
    expect(seen.slice(first).every(r => r.model === 'local')).toBe(true)
    expect(seen.slice(first).some(r => r.grounded || r.readPaths?.length)).toBe(false)

    expect(night.fallback).toMatchObject({ model: 'fake:local' })
    expect(log.some(l => /Your Claude plan ran out \(it resets at 10:00\)\. Carrying on with local on this computer until 07:00\./.test(l.detail ?? ''))).toBe(true)

    const { data: tasks } = await db().from('tasks').select('id, status, outcome, wait_reason').in('id', [plain, web])
    const byId = new Map((tasks ?? []).map(t => [t.id, t]))
    expect(byId.get(plain)!.status).toBe('done')
    expect(byId.get(plain)!.outcome).toContain('Made on local on this computer because your Claude plan ran out')
    // Needs the web: waits for the plan (4b-1, D23), never Couldn't do it or failed, and no seat blamed.
    expect(byId.get(web)).toMatchObject({ status: 'waiting', wait_reason: 'needs_plan' })
    expect(log.some(l => l.detail === NEEDS_WEB_OR_FILES && l.fault === 'provider')).toBe(true)
    expect(log.find(l => l.step.startsWith('Marketing'))).toMatchObject({ status: 'skipped', detail: NEEDS_WEB })
    expect(log.some(l => l.status === 'done' && l.detail?.endsWith(MADE_HERE))).toBe(true)
    expect(log.some(l => l.fault === 'seat')).toBe(false)

    expect(night.brief.overnight[0].summary).toMatch(/^Made on local on this computer because your Claude plan ran out at 02:\d\d\.$/)
    expect(night.status).not.toBe('failed')
  })

  it('the plan runs out inside a marketing run: Marketing is skipped, nothing more starts on this computer, the product keeps its place', async () => {
    writeAiPolicy({ fallback: { on: true, model: 'fake:local' } })
    pinClock(tomorrowAt(2))
    await db().from('products').update({ last_deep_night: null }).eq('id', productId)
    planRunsOut(undefined)
    const id = await startNight('manual', { onlyProducts: [productId] })
    nights.push(id)
    const night = await finished(id)
    const log = night.log as Entry[]
    const marketing = log.filter(l => l.step.startsWith('Marketing'))
    expect(marketing.at(-1)).toMatchObject({ status: 'skipped', detail: NEEDS_WEB })
    expect(log.find(l => l.step.startsWith('Prospecting'))).toMatchObject({ status: 'skipped', detail: NEEDS_WEB })
    expect(night.fallback).toMatchObject({ model: 'fake:local' })
    // One planning run, started before the switch; none after it, and no research on this computer.
    const { data: runs } = await db().from('agent_runs').select('id').eq('product_id', productId).eq('run_type', 'launch')
    expect(runs).toHaveLength(1)
    expect(seen.some(r => r.model === 'local' && r.system.includes('REX'))).toBe(false)
    const { data: p } = await db().from('products').select('last_deep_night').eq('id', productId).single()
    expect(p!.last_deep_night).toBeNull()
    await db().from('agent_runs').delete().eq('product_id', productId)
  })

  it('a reset before 07:00 waits as today, with no fallback', async () => {
    writeAiPolicy({ fallback: { on: true, model: 'fake:local' } })
    const base = tomorrowAt(2)
    pinClock(base)
    await createTasks([{ exec: 'cpo', productId, task: 'TEST: fallback waits', origin: 'night' }])
    planRunsOut(new Date(base + 2 * 3600_000))
    const id = await startNight('manual', { onlyProducts: [productId] })
    nights.push(id)
    let row: { paused_reason: string | null; fallback: unknown } | null = null
    for (let i = 0; i < 200 && !row?.paused_reason; i++) {
      const { data } = await db().from('nights').select('paused_reason, fallback').eq('id', id).single()
      row = data
      if (!row?.paused_reason) await new Promise(r => setTimeout(r, 150))
    }
    expect(row!.paused_reason).toBe('Waiting for the Claude plan’s usage limit to reset')
    expect(row!.fallback).toBeNull()
    expect(seen.some(r => r.model === 'local')).toBe(false)
    const { cancelJob } = await import('@/lib/utils/jobs')
    cancelJob(`night:${id}`)
    await finished(id)
  })

  it('switch off: the night stops as it always did', async () => {
    pinClock(tomorrowAt(2))
    await createTasks([{ exec: 'cpo', productId, task: 'TEST: fallback off', origin: 'night' }])
    planRunsOut(undefined)
    const id = await startNight('manual', { onlyProducts: [productId] })
    nights.push(id)
    const night = await finished(id)
    const stop = (night.log as Entry[]).find(l => l.step === 'Night shift')!
    expect(stop.detail).toMatch(/so the night stopped\. Work already saved is kept\.$/)
    expect(night.fallback).toBeNull()
    expect(seen.some(r => r.model === 'local')).toBe(false)
  })

  it('not on this computer: no fallback, and the stop says why in one line', async () => {
    writeAiPolicy({ fallback: { on: true, model: 'ollama:qwen2.5:0.5b' } })
    process.env.OLLAMA_HOST = 'http://models.example.com:11434'
    pinClock(tomorrowAt(2))
    await createTasks([{ exec: 'cpo', productId, task: 'TEST: fallback elsewhere', origin: 'night' }])
    planRunsOut(undefined)
    const id = await startNight('manual', { onlyProducts: [productId] })
    nights.push(id)
    const night = await finished(id)
    const stop = (night.log as Entry[]).find(l => l.step === 'Night shift')!
    expect(stop.detail).toMatch(/so the night stopped\. Work already saved is kept\. Your computer’s model can’t carry on: Ollama isn’t on this computer\.$/)
    expect(night.fallback).toBeNull()
    expect(seen.every(r => r.model !== 'qwen2.5:0.5b' && r.model !== 'local')).toBe(true)
  })

  it('the stop hour: at 07:00 the night stops with the time-limit message', async () => {
    writeAiPolicy({ fallback: { on: true, model: 'fake:local' } })
    pinClock(tomorrowAt(6, 50))
    await createTasks([
      { exec: 'cpo', productId, task: 'TEST: fallback hour one', origin: 'night', priority: 'high' },
      { exec: 'cpo', productId, task: 'TEST: fallback hour two', origin: 'night' },
    ])
    // The first answer from this computer takes the clock past 07:00.
    planRunsOut(undefined, () => pinClock(tomorrowAt(7, 0) + 30_000))
    const id = await startNight('manual', { onlyProducts: [productId] })
    nights.push(id)
    const night = await finished(id)
    const stop = (night.log as Entry[]).find(l => l.step === 'Night shift')!
    expect(stop.detail).toBe('It’s 07:00, so the night stopped: your computer’s model carries on only until then.')
    expect(night.fallback).toMatchObject({ model: 'fake:local' })
    const { data: two } = await db().from('tasks').select('status').eq('product_id', productId).eq('task', 'TEST: fallback hour two').single()
    expect(two!.status).toBe('queued')
  })
})
