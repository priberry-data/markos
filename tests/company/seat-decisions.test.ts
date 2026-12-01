import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import type { ProviderRequest } from '@/lib/llm/types'
import { tightenDoor } from '@/lib/company/actions'
import { answer, chipDue, getDecision, recordQuestion, DecisionError } from '@/lib/company/decisions'
import { executeTask } from '@/lib/engine/execs/tasks'
import { resetControls } from './controls-helpers'
import { readSource } from '../source'
import { TASK, newDirective, newProduct, status, taskIn } from './work-helpers'

// Slice 5a-1 (D35): decisions raised by seats. They reuse kind 'question' (the 7-day countdown,
// the cap, the Needs-you verbs), carry up to 4 options, a recommendation and a door the model may
// only tighten, at most one per ask. Nothing applies without your click.

let productId = ''
const props = (req: ProviderRequest) => Object.keys((req.jsonSchema?.properties ?? {}) as object)
const DAY = 86400_000
const asks: string[] = []
const withDecision = (decision: unknown) => setFakeHandler(req => (props(req).includes('deliverable')
  ? { text: JSON.stringify({ ...TASK, decision }) }
  : { text: req.jsonSchema ? JSON.stringify(TASK) : 'notes' }))
const questionOf = async (ask: string) => (await db().from('decisions').select('*').eq('key', `question:${ask}`)).data ?? []

beforeAll(async () => {
  productId = await newProduct('TEST seat decisions')
  process.env.MARKOS_NO_WAKE = '1'
})
afterEach(() => setFakeHandler(req => ({ text: req.jsonSchema ? JSON.stringify(TASK) : 'notes' })))
afterAll(async () => {
  delete process.env.MARKOS_NO_WAKE
  await resetControls()
  if (asks.length) {
    await db().from('decisions').delete().in('directive_id', asks)
    await db().from('directives').delete().in('thread_id', asks)
  }
  await db().from('tasks').delete().eq('product_id', productId)
  await db().from('agent_runs').delete().eq('product_id', productId)
  if (asks.length) await db().from('directives').delete().in('id', asks)
  await db().from('products').delete().eq('id', productId)
})

async function run(ask: string, extra: Record<string, unknown> = {}) {
  const id = await taskIn('queued', { exec: 'cmo', product_id: productId, origin: 'founder', directive_id: ask, task: 'TEST: seat decision task', ...extra })
  await executeTask(id)
  return id
}

describe('a seat brings you a decision', () => {
  it('a task returning a decision gives one question row with its options, recommendation and door', async () => {
    const ask = await newDirective('TEST: seat decision one'); asks.push(ask)
    withDecision({ question: 'TEST: launch on Tuesday or Thursday?', options: ['Tuesday', 'Thursday', 'Tuesday'], recommendation: 1, one_way: true })
    const id = await run(ask)
    expect(await status(id)).toBe('done')
    const rows = await questionOf(ask)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ kind: 'question', seat: 'cmo', options: ['Tuesday', 'Thursday'], recommendation: 1, door: 'one_way', tainted: false, state: 'open' })
  })

  it('a second decision on the same ask is dropped', async () => {
    const ask = await newDirective('TEST: seat decision two'); asks.push(ask)
    withDecision({ question: 'TEST: first?', options: ['A', 'B'], recommendation: 0, one_way: false })
    await run(ask)
    withDecision({ question: 'TEST: second?', options: ['C', 'D'], recommendation: 0, one_way: false })
    await run(ask, { task: 'TEST: seat decision task again' })
    const rows = await questionOf(ask)
    expect(rows.map(r => r.question)).toEqual(['TEST: first?'])
  })

  it('a marked task\'s decision is marked and refuses Approve', async () => {
    const ask = await newDirective('TEST: seat decision marked'); asks.push(ask)
    withDecision({ question: 'TEST: marked choice?', options: ['A', 'B'], recommendation: 0, one_way: false })
    await run(ask, { tainted: true, taint_kind: 'customer' })
    const [row] = await questionOf(ask)
    expect(row.tainted).toBe(true)
    await expect(answer(row.id, 'approve', { option: 0 })).rejects.toMatchObject({ status: 409 })
    expect((await getDecision(row.id))!.state).toBe('open')
  })

  it('Approve on an option sends it as an ask in the same thread (the founder\'s click), once', async () => {
    const ask = await newDirective('TEST: seat decision approve'); asks.push(ask)
    const id = (await recordQuestion(ask, 'TEST: which plan?', 'cmo', { options: ['Plan A', 'Plan B'], recommendation: 0 }))!
    const r = await answer(id, 'approve', { option: 1 })
    expect(r.directiveId).toBeTruthy()
    const { data: sent } = await db().from('directives').select('text, origin, thread_id').eq('id', r.directiveId!).single()
    expect(sent).toMatchObject({ text: 'TEST: which plan? → Plan B', origin: 'decision', thread_id: ask })
    expect((await getDecision(id))!.state).toBe('answered')
    expect((await answer(id, 'approve', { option: 0 })).already).toBe(true)
    // A question with no options is still answered in your own words only.
    const ask2 = await newDirective('TEST: seat decision plain'); asks.push(ask2)
    const plain = (await recordQuestion(ask2, 'TEST: plain question?', 'cmo'))!
    await expect(answer(plain, 'approve', { option: 0 })).rejects.toBeInstanceOf(DecisionError)
  })

  it('one_way: false never loosens a door code set', async () => {
    expect(tightenDoor('one_way', 'two_way')).toBe('one_way')
    expect(tightenDoor('two_way', 'one_way')).toBe('one_way')
    expect(tightenDoor('two_way', 'two_way')).toBe('two_way')
    const ask = await newDirective('TEST: seat decision door'); asks.push(ask)
    withDecision({ question: 'TEST: door?', options: ['A', 'B'], recommendation: null, one_way: false })
    await run(ask)
    expect((await questionOf(ask))[0].door).toBe('two_way')
  })

  it('the countdown applies: 7 days, the chip from day 4', async () => {
    const ask = await newDirective('TEST: seat decision countdown'); asks.push(ask)
    const id = (await recordQuestion(ask, 'TEST: countdown?', 'cmo', { options: ['A', 'B'], recommendation: 0 }))!
    const d = (await getDecision(id))!
    const made = Date.parse(d.created_at)
    expect(Date.parse(d.withdraw_at!)).toBeGreaterThanOrEqual(made + 7 * DAY - 60_000)
    expect(chipDue(d, made + 3 * DAY - 60_000)).toBe(false)
    expect(chipDue(d, Date.parse(d.withdraw_at!) - 3 * DAY + 1000)).toBe(true)
  })
})

describe('the source (F4, extended to seats\' decisions)', () => {
  it('no code path answers a question without answer(); a task only records it', () => {
    const tasks = readSource('lib/engine/execs/tasks.ts')
    expect(tasks).not.toMatch(/from\('decisions'\)/)
    expect(tasks).not.toMatch(/\banswer\(/)
    const src = readSource('lib/company/decisions.ts')
    const body = (name: string) => { const i = src.indexOf(`export async function ${name}(`); return src.slice(i, src.indexOf('\n}\n', i)) }
    expect(body('recordQuestion')).not.toMatch(/answered_by|submitAsk|state:/)
    const asksMade = [...src.matchAll(/origin: 'decision'/g)].map(m => m.index!)
    const handler = src.indexOf('export async function answer(')
    expect(asksMade.every(i => i > handler)).toBe(true)
  })
})
