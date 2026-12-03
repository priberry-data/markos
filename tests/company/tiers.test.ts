import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import type { ProviderRequest } from '@/lib/llm/types'
import { currentSpendScopes } from '@/lib/company/call'
import { createTasks, executeTask } from '@/lib/engine/execs/tasks'
import { routedTier, tierAttempts, tierOf } from '@/lib/company/tiers'
import { RESEARCH } from '../fixtures'
import { writeAiPolicy } from '@/lib/company/privacy'
import { UNUSABLE_TWICE as UNUSABLE } from '@/lib/company/ai-test'

// Effort tiers (Slice 4a-7): each part's cap on AI calls comes from the tier the router wrote.
// quick: one deliver call and no gather; standard 6; deep 12; on a model here 1, 2 and 4.
const seen: Array<{ req: ProviderRequest; cap: number | undefined }> = []
let productId = ''
let repo = ''
const DONE = JSON.stringify({ summary: 'Done.', deliverable: 'Done.', findings: [], content_drafts: [], pipeline_adds: [], numbers_needed: [], handoffs: [], open_questions: [] })
const runCap = () => currentSpendScopes().find(s => s.scope === 'run')?.maxAttempts
const answer = (bad = false) => setFakeHandler(req => {
  seen.push({ req, cap: runCap() })
  if (Object.keys((req.jsonSchema?.properties ?? {}) as object).includes('deliverable')) return { text: bad ? '{not json' : DONE }
  return { text: req.jsonSchema ? '{}' : 'Working notes.' }
})
const run = async (tier: 'quick' | 'standard' | 'deep' | null, exec: 'cfo' | 'data' = 'cfo') => {
  seen.length = 0
  const [id] = await createTasks([{ exec, productId, task: 'Check the signup flow', origin: 'night', tier }])
  await executeTask(id).catch(() => undefined)
  const { data } = await db().from('tasks').select('status, error_message').eq('id', id).single()
  return data!
}

beforeAll(async () => {
  repo = mkdtempSync(path.join(tmpdir(), 'markos-tiers-'))
  writeFileSync(path.join(repo, 'index.ts'), 'export const x = 1\n')
  const { data, error } = await db().from('products').insert({
    name: 'TEST: tiers', url: 'https://tiers.example.test', description: 'A one-liner', repo_paths: [repo], night_enabled: false,
  }).select('id').single()
  if (error) throw error
  productId = data.id
  await db().from('product_brains').upsert({ product_id: productId, research: RESEARCH }, { onConflict: 'product_id' })
})

afterEach(() => { process.env.MARKOS_FORCE_MODEL = 'fake:fake' })

afterAll(async () => {
  await db().from('tasks').delete().eq('product_id', productId)
  await db().from('products').delete().eq('id', productId)
  rmSync(repo, { recursive: true, force: true })
})

describe('the tier rules', () => {
  it('quick 1 · standard 6 · deep 12, and 1 · 2 · 4 on a model here; an older task is standard', () => {
    expect([tierAttempts('quick', false), tierAttempts('standard', false), tierAttempts('deep', false)]).toEqual([1, 6, 12])
    expect([tierAttempts('quick', true), tierAttempts('standard', true), tierAttempts('deep', true)]).toEqual([1, 2, 4])
    expect(tierOf({ tier: null })).toBe('standard')
    expect(tierOf({ tier: 'deep' })).toBe('deep')
  })

  it('a Data part is never quick (it plans its queries, then reads them); a part that needs the web or files is never routed quick', () => {
    expect(tierOf({ tier: 'quick', exec: 'data' })).toBe('standard')
    expect(routedTier('quick', ['web'])).toBe('standard')
    expect(routedTier('quick', ['files', 'sql'])).toBe('standard')
    // A marked part (pasted or customer text) is never deep (review 4a); standard and quick stay.
    expect(routedTier('deep', [], true)).toBe('standard')
    expect(routedTier('deep', [], false)).toBe('deep')
    expect(routedTier('quick', [], true)).toBe('quick')
    expect(routedTier('quick', ['records'])).toBe('quick')
    expect(routedTier('deep', ['web'])).toBe('deep')
  })
})

describe('a task runs inside its tier', () => {
  it('a quick task makes 1 call and no gather: no web search, no file read', async () => {
    answer()
    const t = await run('quick')
    expect(t.status).not.toBe('failed')
    expect(seen).toHaveLength(1)
    expect(seen[0].req.grounded).toBeFalsy()
    expect(seen[0].req.readPaths ?? []).toEqual([])
    expect(seen[0].cap).toBe(1)
  })

  it('a quick task with an unusable answer stops at its one call', async () => {
    answer(true)
    const t = await run('quick')
    expect(seen).toHaveLength(1)
    expect(t.status).toBe('failed')
    expect(t.error_message).toContain('cap of 1 AI calls')
  })

  it('a standard task (and an older one with no tier) gathers first, under a 6-call cap', async () => {
    answer()
    await run('standard')
    expect(seen.some(s => s.req.grounded)).toBe(true)
    expect(seen.every(s => s.cap === 6)).toBe(true)
    await run(null)
    expect(seen.every(s => s.cap === 6)).toBe(true)
  })

  it('a deep task runs under a 12-call cap', async () => {
    answer()
    await run('deep')
    expect(seen.length).toBeGreaterThan(1)
    expect(seen.every(s => s.cap === 12)).toBe(true)
  })

  it('in small-model mode, a quick part whose one answer is unusable ends Couldn’t do it, the model’s fault (as in 4a-3)', async () => {
    writeAiPolicy({ simpleAnswers: ['fake:fake'] })
    try {
      answer(true)
      const t = await run('quick')
      expect(seen).toHaveLength(1)
      expect(t.status).toBe('cannot_do')
      expect(t.error_message).toContain(UNUSABLE)
    } finally {
      writeAiPolicy({ simpleAnswers: [] })
    }
  })

  it('on a model on this computer the caps are 1, 2 and 4', async () => {
    process.env.MARKOS_FORCE_MODEL = 'fake:local'
    answer()
    for (const [tier, cap] of [['quick', 1], ['standard', 2], ['deep', 4]] as const) {
      await run(tier)
      expect(seen.length).toBeGreaterThan(0)
      expect(seen.every(s => s.cap === cap)).toBe(true)
    }
  })
})
