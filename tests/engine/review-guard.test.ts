import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import { reviewAndRevise } from '@/lib/engine/review'
import { keepPassLists, missingPlatforms, persistContent, type ContentOutput } from '@/lib/engine/agents/content'
import type { Brain } from '@/lib/engine/brain'
import { STRATEGY, contentFor } from '../fixtures'
import { newProduct } from '../company/work-helpers'

// 6a review: after the Checker asks for a revision, which platforms are missing stays code's
// record of the pass. The revised calendar can't drop a missing platform from the list (the next
// night would then never write it), nor add a platform the pass didn't write.

let productId = ''
let runId = ''
let brain: Brain

beforeAll(async () => {
  productId = await newProduct('TEST: review guard')
  const { data, error } = await db().from('agent_runs').insert({ product_id: productId, run_type: 'agent:content', status: 'running', started_at: new Date().toISOString() }).select('id').single()
  if (error) throw error
  runId = data.id as string
  brain = { product: { id: productId, name: 'TEST review guard' }, research: null, strategy: STRATEGY, strategyStatus: 'approved', rules: [] } as unknown as Brain
})

afterEach(() => setFakeHandler(() => ({ text: '{}' })))

afterAll(async () => {
  await db().from('agent_reviews').delete().eq('product_id', productId)
  await db().from('content_items').delete().eq('product_id', productId)
  await db().from('agent_outputs').delete().eq('product_id', productId)
  await db().from('llm_calls').delete().eq('run_id', runId)
  await db().from('run_events').delete().eq('run_id', runId)
  await db().from('agent_runs').delete().eq('id', runId)
  await db().from('products').delete().eq('id', productId)
})

describe('a Checker revision keeps the pass’s platform lists', () => {
  it('pure: the failed and missing lists come from the output revised, and only written platforms stay', () => {
    const previous: ContentOutput = { calendars: [contentFor('linkedin')], failed_platforms: ['twitter: the AI failed'], missing_platforms: ['twitter'] }
    const revised: ContentOutput = { calendars: [contentFor('linkedin'), contentFor('twitter')], failed_platforms: [], missing_platforms: [] }
    const kept = keepPassLists(revised, previous)
    expect(kept.calendars.map(c => c.platform)).toEqual(['linkedin'])
    expect(kept.failed_platforms).toEqual(['twitter: the AI failed'])
    expect(kept.missing_platforms).toEqual(['twitter'])
  })

  it('pure (W1): a platform the pass wrote and the revision dropped joins the missing list, once', () => {
    const previous: ContentOutput = { calendars: [contentFor('linkedin'), contentFor('twitter')], failed_platforms: [], missing_platforms: ['blog'] }
    const revised: ContentOutput = { calendars: [contentFor('linkedin')], failed_platforms: [], missing_platforms: [] }
    const kept = keepPassLists(revised, previous)
    expect(kept.calendars.map(c => c.platform)).toEqual(['linkedin'])
    expect(kept.missing_platforms).toEqual(['blog', 'twitter'])
    // Dropping a platform that is already missing doesn't list it twice.
    const again = keepPassLists({ calendars: [], failed_platforms: [], missing_platforms: [] }, { calendars: [contentFor('twitter')], failed_platforms: [], missing_platforms: ['twitter'] })
    expect(again.missing_platforms).toEqual(['twitter'])
  })

  it('through reviewAndRevise: a revision that says nothing is missing still leaves twitter missing', async () => {
    await persistContent(brain, { calendars: [contentFor('linkedin')], failed_platforms: ['twitter: the AI failed'], missing_platforms: ['twitter'] }, runId)
    expect(await missingPlatforms(productId)).toEqual(['twitter'])
    const revisedCal = { ...contentFor('linkedin'), cadence: 'TEST revised cadence' }
    setFakeHandler(req => {
      // The revision: the model claims every platform is written and drops the missing list.
      if (req.system?.includes('reviewed your work')) return { text: JSON.stringify({ calendars: [revisedCal, contentFor('twitter')], failed_platforms: [], missing_platforms: [] }) }
      if (req.prompt.includes('REVISED WORK TO REVIEW')) return { text: JSON.stringify({ verdict: 'pass', issues: [] }) }
      return { text: JSON.stringify({ verdict: 'revise', issues: [{ severity: 'must_fix', problem: 'TEST: tighten the hook', fix: 'Tighten it.' }] }) }
    })
    const [outcome] = await reviewAndRevise(agent => ({ agent, productId }), brain, runId, ['content'])
    expect(outcome).toMatchObject({ agent: 'content', verdict: 'revise', revised: true })
    // The revised version is current, and its lists are the pass's.
    const { data } = await db().from('agent_outputs').select('content_json').eq('product_id', productId).eq('agent_name', 'content').order('version', { ascending: false }).limit(1).single()
    const current = data!.content_json as ContentOutput
    expect(current.calendars.map(c => c.cadence)).toEqual(['TEST revised cadence'])
    expect(current.calendars.map(c => c.platform)).toEqual(['linkedin'])
    expect(await missingPlatforms(productId)).toEqual(['twitter'])
  })
})
