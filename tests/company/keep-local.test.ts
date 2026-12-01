import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import type { ProviderRequest } from '@/lib/llm/types'
import { generateObject, generateText, researchThenShape, searchModelFor, canReadFiles } from '@/lib/company/llm'
import { LocalOnlyRefused } from '@/lib/company/local'
import { createTasks, executeTask } from '@/lib/engine/execs/tasks'
import { startVerification } from '@/lib/company/brief-email'
import fs from 'node:fs'
import { aiPolicyFile } from '@/lib/company/privacy'

// FINAL §5's "zero Gemini calls" test (Slice 4a-1): with Keep everything on this computer on and
// a Gemini key and an Anthropic key in the environment, nothing reaches either. The team runs on
// fake:local, the tests' stand-in for a model on this computer.
const saved = { force: process.env.MARKOS_FORCE_MODEL, gemini: process.env.GEMINI_API_KEY, anthropic: process.env.ANTHROPIC_API_KEY, local: process.env.MARKOS_KEEP_LOCAL }
const seen: ProviderRequest[] = []
const started = new Date().toISOString()
let productId = ''

beforeAll(async () => {
  process.env.MARKOS_FORCE_MODEL = 'fake:local'
  process.env.GEMINI_API_KEY = 'test-gemini-key'
  process.env.ANTHROPIC_API_KEY = 'test-anthropic-key'
  process.env.MARKOS_KEEP_LOCAL = '1'
  const { data, error } = await db().from('products').insert({ name: 'TEST: keep local', url: 'https://keep-local.example.test', description: 'x', night_enabled: false }).select('id').single()
  if (error) throw error
  productId = data.id
  setFakeHandler(req => {
    seen.push(req)
    const k = Object.keys((req.jsonSchema?.properties ?? {}) as object)
    if (k.includes('deliverable')) return { text: JSON.stringify({ summary: 'Done here.', deliverable: 'Done here.', findings: [], content_drafts: [], pipeline_adds: [], numbers_needed: [], handoffs: [], open_questions: [] }) }
    return { text: req.jsonSchema ? '{"ok":true}' : 'notes' }
  })
})

afterAll(async () => {
  // Every seat ran on fake:local here, so the switch was saved as on (review 4a, S1): not for other files.
  fs.rmSync(aiPolicyFile(), { force: true })
  await db().from('tasks').delete().eq('product_id', productId)
  await db().from('products').delete().eq('id', productId)
  for (const [k, v] of [['MARKOS_FORCE_MODEL', saved.force], ['GEMINI_API_KEY', saved.gemini], ['ANTHROPIC_API_KEY', saved.anthropic], ['MARKOS_KEEP_LOCAL', saved.local]] as const) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})

const ctx = { agent: 'cmo' as const }

describe('Keep everything on this computer', () => {
  it('refuses a web search, a research-then-shape, a cloud model passed in, and a file read, before any AI is called', async () => {
    const n = seen.length
    const errs = await Promise.all([
      generateText(ctx, { system: 's', prompt: 'p', grounded: true }).catch(e => e),
      researchThenShape(ctx, { system: 's', researchPrompt: 'r', shapeInstructions: 's', schema: z.object({ ok: z.boolean() }) } as never).catch(e => e),
      generateObject(ctx, { system: 's', prompt: 'p', schema: z.object({ ok: z.boolean() }), model: { provider: 'anthropic', model: 'claude-sonnet-5' } }).catch(e => e),
      generateObject(ctx, { system: 's', prompt: 'p', schema: z.object({ ok: z.boolean() }), model: { provider: 'gemini', model: 'gemini-3.8-flash' } }).catch(e => e),
      generateText(ctx, { system: 's', prompt: 'p', readPaths: ['/tmp'] }).catch(e => e),
    ])
    for (const e of errs) expect(e).toBeInstanceOf(LocalOnlyRefused)
    expect(errs.map(e => (e as LocalOnlyRefused).reason)).toEqual(['web', 'web', 'cloud', 'cloud', 'files'])
    expect(seen.length).toBe(n)
  })

  it('a call to the model on this computer still runs', async () => {
    const { data } = await generateObject(ctx, { system: 's', prompt: 'p', schema: z.object({ ok: z.boolean() }) })
    expect(data.ok).toBe(true)
  })

  it('a task whose seat can search carries on without the web: no search, no file read, done', async () => {
    expect(searchModelFor('cmo')).toBeNull()
    expect(canReadFiles('cto')).toBe(false)
    const n = seen.length
    const [id] = await createTasks([{ exec: 'cmo', productId, task: 'TEST: who are our competitors', origin: 'night' }])
    await executeTask(id)
    const { data: t } = await db().from('tasks').select('status').eq('id', id).single()
    expect(t!.status).toBe('done')
    const mine = seen.slice(n)
    expect(mine.length).toBeGreaterThan(0)
    expect(mine.some(r => r.grounded || (r.readPaths ?? []).length > 0)).toBe(false)
  })

  it('no AI call went to any provider but the test AI on this computer, Gemini and Anthropic included', async () => {
    const { data } = await db().from('llm_calls').select('provider, model').gte('created_at', started)
    expect((data ?? []).length).toBeGreaterThan(0)
    expect((data ?? []).filter(r => r.provider !== 'fake' || r.model !== 'local')).toEqual([])
  })

  it('the morning email refuses, as it already did', async () => {
    await expect(startVerification('me@example.test')).rejects.toThrow(/Off while everything stays on this computer/)
  })
})
