import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import type { ProviderRequest } from '@/lib/llm/types'
import { createTasks, executeTask } from '@/lib/engine/execs/tasks'
import { writeBrief } from '@/lib/engine/execs/chief-of-staff'
import { NO_DECISIONS, SIMPLE_ANSWERS, UNUSABLE_TWICE } from '@/lib/company/ai-test'
import { aiPolicyFile, writeAiPolicy } from '@/lib/company/privacy'

// Small-model mode (Slice 4a-3, D25): each call asks for one artifact or one "can't do"; code
// fills the rest. No hand-offs; two unusable answers are the model's fault, never the seat's.
let productId = ''
const nights: string[] = []
const seen: ProviderRequest[] = []
const keys = (r: ProviderRequest) => Object.keys((r.jsonSchema?.properties ?? {}) as object)

beforeAll(async () => {
  const { data, error } = await db().from('products').insert({ name: 'TEST: small model', url: '', night_enabled: false }).select('id').single()
  if (error) throw error
  productId = data.id
  writeAiPolicy({ simpleAnswers: ['fake:fake'] })
})
afterEach(() => { seen.length = 0 })
afterAll(async () => {
  fs.rmSync(aiPolicyFile(), { force: true })
  await db().from('tasks').delete().eq('product_id', productId)
  if (nights.length) await db().from('nights').delete().in('id', nights)
  await db().from('products').delete().eq('id', productId)
})

describe('small-model mode', () => {
  it('a task asks for summary, deliverable and cannot_do only, ends done, and hands nothing on', async () => {
    setFakeHandler(req => {
      seen.push(req)
      if (keys(req).includes('deliverable')) return { text: JSON.stringify({ summary: 'Done small.', deliverable: 'A short plan.', cannot_do: null, handoffs: [{ to: 'sales', task: 'x', why: 'y' }] }) }
      return { text: 'notes' }
    })
    const [id] = await createTasks([{ exec: 'cpo', productId, task: 'TEST: small task', origin: 'night' }])
    await executeTask(id)
    const deliver = seen.find(r => keys(r).includes('deliverable'))!
    expect(keys(deliver).sort()).toEqual(['cannot_do', 'deliverable', 'summary'])
    const { data: t } = await db().from('tasks').select('status, result, outcome').eq('id', id).single()
    expect(t!.status).toBe('done')
    expect(t!.result.handoffs).toEqual([])
    expect(t!.outcome).toContain(SIMPLE_ANSWERS)
    const { count } = await db().from('tasks').select('id', { count: 'exact', head: true }).eq('parent_id', id)
    expect(count).toBe(0)
  })

  it('two unusable answers end Couldn’t do it, with the fault on the model, never the seat', async () => {
    setFakeHandler(req => (keys(req).includes('deliverable') ? { text: '{"wrong": true}' } : { text: 'notes' }))
    const [id] = await createTasks([{ exec: 'cpo', productId, task: 'TEST: small unusable', origin: 'night' }])
    await executeTask(id)
    const { data: t } = await db().from('tasks').select('status, error_message').eq('id', id).single()
    expect(t!.status).toBe('cannot_do')
    expect(t!.error_message).toBe(UNUSABLE_TWICE)
    const { data: ev } = await db().from('run_events').select('data').eq('kind', 'call').eq('task_id', id)
    const faults = (ev ?? []).map(e => (e.data as { fault?: string }).fault).filter(Boolean)
    expect(faults).toContain('model')
    expect(faults).not.toContain('seat')
  })

  it('the brief asks for no decisions, and says decisions need a larger model', async () => {
    const { data: n, error } = await db().from('nights').insert({ status: 'running', trigger: 'manual', started_at: new Date().toISOString(), log: [] }).select('id').single()
    if (error) throw error
    nights.push(n.id)
    setFakeHandler(req => {
      seen.push(req)
      return { text: JSON.stringify({ headline: 'A quiet night', overnight: ['Nothing failed'], today_focus: ['Read the reports'], top_decisions: [{ question: 'q', recommendation: 'r', exec: 'cfo', product: null }] }) }
    })
    const brief = await writeBrief(n.id)
    expect(keys(seen[0]).sort()).toEqual(['headline', 'overnight', 'today_focus'])
    expect(brief.top_decisions).toEqual([])
    expect(brief.the_one_thing.why).toBe(NO_DECISIONS)
    const { count } = await db().from('decisions').select('id', { count: 'exact', head: true }).eq('night_id', n.id)
    expect(count).toBe(0)
  })
})
