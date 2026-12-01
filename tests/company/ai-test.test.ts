import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import type { ProviderRequest } from '@/lib/llm/types'
import { setPauseCheck, CapReached } from '@/lib/company/call'
import { TEST_PRODUCT, fullSizeTest, smallModel, testOf } from '@/lib/company/ai-test'
import { aiPolicyFile } from '@/lib/company/privacy'

// The full-size Test (Slice 4a-3): one real-sized job about a made-up product. A model that needs
// a second try (lib/llm repaired its answer) gets simple answers.
const ref = { provider: 'fake' as const, model: 'fake' }
const CANARY = 'TEST-FOUNDER-CANARY-8812'
const seen: ProviderRequest[] = []
let productId = ''
const good = JSON.stringify({ summary: 'A plan.', deliverable: 'Three posts.', findings: [], content_drafts: [], pipeline_adds: [], numbers_needed: [], handoffs: [], open_questions: [], cannot_do: null })

beforeAll(async () => {
  const { data, error } = await db().from('products').insert({ name: `TEST: ${CANARY}`, url: '', description: CANARY, night_enabled: false }).select('id').single()
  if (error) throw error
  productId = data.id
})
afterEach(() => { fs.rmSync(aiPolicyFile(), { force: true }); setPauseCheck(() => false) })
afterAll(async () => { await db().from('products').delete().eq('id', productId) })

describe('the full-size Test', () => {
  it('a valid first answer passes on the first try, and the model answers in full', async () => {
    setFakeHandler(req => { seen.push(req); return { text: good } })
    const r = await fullSizeTest(ref)
    expect(r).toMatchObject({ ok: true, firstTry: true })
    expect(testOf(ref)).toMatchObject({ ok: true, firstTry: true })
    expect(smallModel(ref)).toBe(false)
  })

  it('an answer that needed repairing passes on a second try, and simple answers turn on', async () => {
    let n = 0
    setFakeHandler(() => ({ text: n++ === 0 ? 'not json at all' : good }))
    const r = await fullSizeTest(ref)
    expect(r).toMatchObject({ ok: true, firstTry: false })
    expect(smallModel(ref)).toBe(true)
  })

  it('an answer that is never usable fails, and simple answers turn on', async () => {
    setFakeHandler(() => ({ text: '{"nope": 1}' }))
    const r = await fullSizeTest(ref)
    expect(r).toMatchObject({ ok: false, firstTry: false })
    expect(smallModel(ref)).toBe(true)
  })

  it('sends only the made-up product: none of the founder’s data', async () => {
    seen.length = 0
    setFakeHandler(req => { seen.push(req); return { text: good } })
    await fullSizeTest(ref)
    expect(seen).toHaveLength(1)
    const text = `${seen[0].system}\n${seen[0].prompt}`
    expect(text).toContain(TEST_PRODUCT)
    expect(text).not.toContain(CANARY)
    expect(seen[0].grounded).toBeFalsy()
    expect(seen[0].readPaths ?? []).toEqual([])
  })

  it('is refused while Paused, and nothing is written', async () => {
    setPauseCheck(() => true)
    setFakeHandler(() => ({ text: good }))
    await expect(fullSizeTest(ref)).rejects.toBeInstanceOf(CapReached)
    expect(testOf(ref)).toBeNull()
  })
})
