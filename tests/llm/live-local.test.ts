import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { z } from 'zod'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { configureAccounting, generateObject } from '@/lib/llm'
import { writeConnections } from '@/lib/llm/connection'
import { setModelOverrides } from '@/lib/llm/models'
import { listOllamaModels, ollama, sizeFor } from '@/lib/llm/providers/ollama'
import { listCompatModels, openaiCompat } from '@/lib/llm/providers/openai-compat'
import { ProviderError } from '@/lib/llm/types'
import { InvalidOutputError } from '@/lib/llm'
import { RouterSchema, type RouterOutput } from '@/lib/engine/schemas'
import { askBlock, routerSystem } from '@/lib/company/router'

// A real model, not a stub: runs only where MARKOS_LIVE_OLLAMA names a model
// that Ollama has pulled (the local-ai job in CI does this with a small one).
// Ollama also serves the OpenAI chat-completions API at /v1, so the same model
// checks the OpenAI-compatible provider against a real server.

const model = process.env.MARKOS_LIVE_OLLAMA
const base = process.env.MARKOS_LIVE_OLLAMA_URL ?? 'http://127.0.0.1:11434'

// Every call to Ollama has its own limit, and the whole file ends within 12 minutes, inside the CI
// step's 15. Round 3 of review 4a: a CI run printed nothing for 12 minutes after the window tests,
// then the step was killed. Vitest prints a file's results only when the file ends, and a test
// that hits its own timeout leaves its request running, so Ollama (one request at a time on a CPU)
// kept the tests after it waiting. Now a slow step is cut off (Ollama stops when the request
// closes), each test logs when it starts, and a stall shows up as a named failure.
const fileDeadline = AbortSignal.timeout(12 * 60_000)
const within = (ms: number) => AbortSignal.any([AbortSignal.timeout(ms), fileDeadline])
const started = Date.now()

/** Varied Chinese characters, each used once in 20,000: a token or more each, depending on the model. `from` starts further along. */
const chinese = (length: number, from = 0) => Array.from({ length }, (_, i) => String.fromCodePoint(0x4e00 + (((from + i) * 7919) % 20_000))).join('')

/** How many tokens Ollama reads for `text`, from a one-token answer in a window with room to spare. */
async function tokensOf(text: string): Promise<number> {
  const res = await fetch(`${base}/api/chat`, {
    method: 'POST',
    signal: within(120_000),
    body: JSON.stringify({ model, stream: false, truncate: false, messages: [{ role: 'user', content: text }], options: { num_ctx: 8192, num_predict: 1 } }),
  })
  const n = ((await res.json()) as { prompt_eval_count?: number }).prompt_eval_count
  if (typeof n !== 'number') throw new Error(`Ollama didn’t say how many tokens it read (HTTP ${res.status})`)
  return n
}

/** The window the model was trained for, as Ollama reports it. */
async function trainedWindow(): Promise<number> {
  const res = await fetch(`${base}/api/show`, { method: 'POST', body: JSON.stringify({ model }), signal: within(30_000) })
  const info = ((await res.json()) as { model_info?: Record<string, unknown> }).model_info ?? {}
  const n = Object.entries(info).find(([k, v]) => k.endsWith('.context_length') && typeof v === 'number')?.[1]
  if (typeof n !== 'number') throw new Error('Ollama didn’t say how long a window this model was trained for')
  return n
}
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'markos-live-'))
const saved = { home: process.env.MARKOS_HOME, force: process.env.MARKOS_FORCE_MODEL }

describe.skipIf(!model)('a real local model', () => {
  beforeEach((ctx) => {
    console.log(`[live] +${Math.round((Date.now() - started) / 1000)}s start: ${ctx.task.name}`)
  })
  beforeAll(() => {
    process.env.MARKOS_HOME = home
    delete process.env.MARKOS_FORCE_MODEL
    configureAccounting({ record: async () => {}, lookupSpent: async () => 0 })
  })
  afterAll(() => {
    setModelOverrides({})
    if (saved.home === undefined) delete process.env.MARKOS_HOME
    else process.env.MARKOS_HOME = saved.home
    if (saved.force !== undefined) process.env.MARKOS_FORCE_MODEL = saved.force
    fs.rmSync(home, { recursive: true, force: true })
  })

  it('is listed by both APIs', async () => {
    writeConnections({ ollama: { baseUrl: base } })
    expect(await listOllamaModels()).toContain(model)
    expect(await listCompatModels({ baseUrl: `${base}/v1` })).toContain(model)
  })

  it('answers through the native Ollama provider', async () => {
    writeConnections({ ollama: { baseUrl: base } })
    const res = await ollama.call({ model: model!, system: 'Answer in one short sentence.', prompt: 'Say hello.', maxOutputTokens: 60, signal: within(120_000) })
    expect(res.text.length).toBeGreaterThan(0)
    expect(res.usage.outputTokens).toBeGreaterThan(0)
  }, 300_000)

  it('refuses a prompt longer than the model was trained for, instead of letting Ollama shrink the window', async () => {
    writeConnections({ ollama: { baseUrl: base } })
    // ~40k tokens: inside MarkOS's own cap, beyond what a small model was trained for.
    const err = await ollama.call({ model: model!, system: 'Answer briefly.', prompt: 'word '.repeat(24_000), maxOutputTokens: 60, signal: within(120_000) }).catch(e => e)
    expect(err).toBeInstanceOf(ProviderError)
    expect(err.kind).toBe('bad_request')
    expect(err.message).toMatch(/can take at once \(\d[\d,]*\)/)
  }, 300_000)

  it('makes Ollama refuse a prompt longer than the model’s whole window, never cut it short', async () => {
    writeConnections({ ollama: { baseUrl: base } })
    // Chinese text runs about a token a character, three times what MarkOS's estimate assumes.
    // Sized from the window MarkOS will ask for (the model's own, within MarkOS's cap) so that
    // even the first try asks for all of it (tests/llm/openai-compat.test.ts checks that sizing):
    // the real prompt is about three times longer, and Ollama must fail, not drop the start.
    const window = await trainedWindow()
    const limit = Math.min(window, Number(process.env.MARKOS_OLLAMA_MAX_CTX) || 65536)
    const prompt = chinese(3 * (limit - 1000))
    const res = await ollama.call({ model: model!, system: 'Answer briefly.', prompt, maxOutputTokens: 60, signal: within(240_000) }).catch(e => e)
    if (!(res instanceof ProviderError)) throw new Error(`Ollama answered a prompt that didn’t fit instead of refusing it: ${JSON.stringify(res).slice(0, 200)}`)
    console.log(`[live] Ollama refused the oversized prompt (window ${window}): ${res.kind}: ${res.message}`)
    expect(res.message).toMatch(/longer than|context|exceed/i)
    expect(res.message).not.toMatch(/isn’t running/)
  }, 300_000)

  it('gives a prompt longer than MarkOS estimated a bigger window, and Ollama reads all of it', async () => {
    writeConnections({ ollama: { baseUrl: base } })
    // How many tokens this model makes of such text, measured on text the prompt below doesn't
    // start with (so Ollama has none of the prompt cached when it reads it).
    const perChar = (await tokensOf(chinese(2000, 10_000))) / 2000
    // About 10,000 real tokens: more than the 8,192-token window MarkOS asks for first (its
    // estimate assumes three characters a token), so Ollama refuses that one and MarkOS asks
    // again with twice the window; and short enough for a CPU to read in a minute or two.
    // A one-word reply, so the time goes on reading the prompt, not on writing an answer.
    const ask = 'Reply with the single word OK.'
    const req = { model: model!, system: ask, prompt: `${chinese(Math.round(10_000 / perChar))}\n\n${ask}`, maxOutputTokens: 60, temperature: 0 }
    expect(sizeFor(req)?.numCtx).toBe(8192)
    const res = await ollama.call({ ...req, signal: within(400_000) })
    console.log(`[live] Ollama read ${res.usage.inputTokens} prompt tokens after the window grew (${perChar.toFixed(2)} tokens a character)`)
    expect(res.usage.inputTokens).toBeGreaterThan(8192)
  }, 450_000)

  it('fills a fixed format through the whole AI layer, with the team on Ollama', async () => {
    writeConnections({ ollama: { baseUrl: base } })
    setModelOverrides({ _default: `ollama:${model}` })
    const { data, model: used } = await generateObject({ agent: 'cmo', signal: within(120_000) }, {
      system: 'You write short marketing notes.',
      prompt: 'Give one headline for a free invoicing app, and how many words it has.',
      schema: z.object({ headline: z.string().min(1), words: z.number() }),
      maxOutputTokens: 200,
    })
    expect(used).toEqual({ provider: 'ollama', model })
    expect(data.headline.length).toBeGreaterThan(0)
  }, 300_000)

  it('runs one full-size Test and writes its result (Slice 4a-3: shape only, never quality, A19)', async () => {
    writeConnections({ ollama: { baseUrl: base } })
    setModelOverrides({ _default: `ollama:${model}` })
    const { setPauseCheck } = await import('@/lib/company/call')
    setPauseCheck(() => false)
    const { fullSizeTest, testOf } = await import('@/lib/company/ai-test')
    const ref = { provider: 'ollama' as const, model: model! }
    // Its own limit, well inside the CI step's 15 minutes: a 0.5B model on a CI CPU can write the
    // full-size answer for many minutes, and a slow answer ends as a clean failed Test, never a
    // hung job (round 3: two CI runs timed out after the window tests, with no line in between).
    const t0 = Date.now()
    const r = await fullSizeTest(ref, within(240_000))
    console.log(`[live] full-size Test: ok ${r.ok}, first try ${r.firstTry}, ${Math.round((Date.now() - t0) / 1000)}s${r.error ? ` (${r.error.slice(0, 120)})` : ''}`)
    expect(typeof r.ok).toBe('boolean')
    expect(typeof r.firstTry).toBe('boolean')
    expect(testOf(ref)).toMatchObject({ ok: r.ok, firstTry: r.firstTry })
  }, 300_000)

  it('carries a Claude plan team on with this model when the plan runs out (Slice 4a-4, one fallback step)', async () => {
    writeConnections({ ollama: { baseUrl: base } })
    // The team is on the Claude plan; inside the fallback every call goes to Ollama on this computer.
    setModelOverrides({ _default: 'claude-code:sonnet' })
    const { setPauseCheck } = await import('@/lib/company/call')
    setPauseCheck(() => false)
    const { writeAiPolicy } = await import('@/lib/company/privacy')
    const { readyFallback } = await import('@/lib/company/fallback')
    const gateway = await import('@/lib/company/llm')
    writeAiPolicy({ fallback: { on: true, model: `ollama:${model}` } })
    const ready = await readyFallback()
    expect(ready.ref).toEqual({ provider: 'ollama', model })
    const { model: used } = await gateway.withFallback(ready.ref!, () => gateway.generateObject({ agent: 'cmo', signal: within(120_000) }, {
      system: 'You write short marketing notes.',
      prompt: 'Give one headline for a free invoicing app.',
      schema: z.object({ headline: z.string().min(1) }),
      maxOutputTokens: 200,
    }))
    expect(used).toEqual({ provider: 'ollama', model })
    // The web still waits for the plan, even with a real local model.
    await expect(gateway.withFallback(ready.ref!, () => gateway.generateText({ agent: 'cmo' }, { system: 's', prompt: 'p', grounded: true }))).rejects.toMatchObject({ reason: 'web' })
  }, 300_000)

  it('makes one marketing research dossier without web search (Slice 4a-6: a clean end in any state counts, A19)', async () => {
    writeConnections({ ollama: { baseUrl: base } })
    setModelOverrides({ _default: `ollama:${model}` })
    const { setPauseCheck } = await import('@/lib/company/call')
    setPauseCheck(() => false)
    const { runResearchNoSearch } = await import('@/lib/engine/agents/research')
    const product = {
      id: '00000000-0000-0000-0000-000000000000', name: 'Lumen Notes', url: '', description: 'Turns lecture notes into flashcards for students.',
      category: 'Education', stage: 'beta', target_audience: 'First-year students', target_geography: null, monthly_budget: null, goals: ['500 sign-ups'],
      competitors: null, already_tried: null, brand_voice: null, logo_url: null, primary_color: null, secondary_color: null, currency: null,
      ad_budget_monthly: null, launch_date: null, raising: false, announcing_launch: false,
    }
    // Its own limit too (see the full-size Test above): a clean end in any state counts.
    const t0 = Date.now()
    const outcome = await runResearchNoSearch({ agent: 'research', signal: within(240_000) }, { product, research: null, strategy: null, strategyStatus: 'none', rules: [] })
      .then(r => ({ ok: true as const, r }), (err: unknown) => ({ ok: false as const, err }))
    console.log(`[live] dossier without web search: ${outcome.ok ? 'made' : `ended (${String((outcome as { err: unknown }).err).slice(0, 120)})`}, ${Math.round((Date.now() - t0) / 1000)}s`)
    if (outcome.ok) {
      expect(outcome.r.research.unconfirmed).toBe(true)
      expect(outcome.r.sources).toEqual([])
    } else {
      expect(outcome.err).toBeInstanceOf(Error)
    }
  }, 300_000)

  it('answers and fills a format through the OpenAI-compatible provider', async () => {
    writeConnections({ compat: { preset: 'custom', baseUrl: `${base}/v1` } })
    const text = await openaiCompat.call({ model: model!, system: 'Answer in one short sentence.', prompt: 'Say hello.', maxOutputTokens: 60, signal: within(120_000) })
    expect(text.text.length).toBeGreaterThan(0)
    setModelOverrides({ _default: `openai-compat:${model}` })
    const { data } = await generateObject({ agent: 'cmo', signal: within(120_000) }, {
      system: 'You write short marketing notes.',
      prompt: 'Give one headline for a free invoicing app.',
      schema: z.object({ headline: z.string().min(1) }),
      maxOutputTokens: 200,
    })
    expect(data.headline.length).toBeGreaterThan(0)
  }, 300_000)

  // Slice 3a-3: the routing call only, 3 asks, no task run. A 0.5B model won't route well, so this
  // never checks accuracy: each case passes when the answer parses as RouterSchema (after
  // repair) or the call ends cleanly with a reason. Each case has its own time limit, under the
  // 60-second testTimeout.
  const REG = [
    { seat: 'cmo', owns: ['marketing', 'posts', 'launches'], capabilities: ['web'] },
    { seat: 'sales', owns: ['prospects', 'design partners', 'follow-ups'], capabilities: ['web'] },
    { seat: 'cfo', owns: ['pricing', 'money'], capabilities: ['web', 'files'] },
    { seat: 'cto', owns: ['code', 'architecture'], capabilities: ['files'] },
    { seat: 'data', owns: ['users', 'metrics'], capabilities: ['sql'] },
    { seat: 'chief_of_staff', owns: ['what we spent'], capabilities: ['records'] },
  ]
  for (const ask of ['Write a launch post for the notes app', 'Fix the Stripe webhook', 'How much did we spend this week?']) {
    it(`routes "${ask}" into the router's shape, or fails cleanly`, async () => {
      writeConnections({ ollama: { baseUrl: base } })
      setModelOverrides({ _default: `ollama:${model}` })
      // Its own limit, under the test's: a slow answer ends as a clean stop, not a timed-out test.
      const signal = within(45_000)
      try {
        const { data } = await generateObject<RouterOutput>({ agent: 'chief_of_staff', signal }, {
          system: routerSystem(REG, ['cmo', 'sales', 'cfo', 'cto', 'data']),
          prompt: `PRODUCTS:\n- Example Notes: a notes app\n\n${askBlock({ text: ask, tainted: false, pasted: [], target_exec: null }, '2026-12-14')}`,
          schema: RouterSchema,
          purpose: 'route',
          maxOutputTokens: 800,
        })
        expect(RouterSchema.safeParse(data).success).toBe(true)
      } catch (err) {
        // Ending cleanly: a provider or shape error with a reason, never a crash or a hang.
        expect(signal.aborted || err instanceof InvalidOutputError || err instanceof ProviderError, String(err)).toBe(true)
        expect((err as Error).message.length).toBeGreaterThan(0)
      }
    }, 55_000)
  }
})
