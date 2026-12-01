import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import type { ProviderRequest } from '@/lib/llm/types'
import { isJobRunning } from '@/lib/utils/jobs'
import { isWaking } from '@/lib/company/wakes'
import { ACTION_KINDS, actionKey, ofSegment, toActions, type Action } from '@/lib/company/actions'
import { applyActions, executeTask, keepKey, type TaskRow } from '@/lib/engine/execs/tasks'
import { SupersededError } from '@/lib/company/work'
import type { TaskResult } from '@/lib/engine/schemas'
import { resetControls } from './controls-helpers'
import { TASK, newProduct, status, taskIn } from './work-helpers'

// Slice 5a-1 (F5, D34): the seven actions as the code's one contract. The wire stays flat;
// toActions() maps it in a fixed order, and actionKey() keeps 4b's exactly-once keys byte for byte.

const FULL: TaskResult = {
  summary: 'TEST summary', deliverable: 'TEST deliverable',
  findings: [{ point: 'TEST point', source: null }],
  content_drafts: [{ platform: 'linkedin', title: 'TEST draft', body: 'A post.' }],
  pipeline_adds: [{ kind: 'partner', name: 'TEST org', website: null, why_fit: 'x', source: null, contact: null, pitch_subject: null, pitch_body: null }],
  numbers_needed: [],
  handoffs: [{ to: 'sales', task: 'TEST follow up', why: 'x' }],
  open_questions: ['TEST open question?'],
  cannot_do: { reason: 'no_data', detail: 'TEST no data' },
  decision: { question: 'TEST which?', options: ['A', 'B'], recommendation: 1, one_way: false },
}

describe('toActions (pure)', () => {
  it('maps a full result to the kinds in a fixed order', () => {
    const kinds = toActions(FULL).map(a => a.kind === 'attachArtifact' ? `attachArtifact:${a.artifact}` : a.kind)
    expect(kinds).toEqual([
      'createChild', 'postFinding', 'attachArtifact:deliverable', 'attachArtifact:draft', 'attachArtifact:pipeline',
      'submit', 'cannotDo', 'requestDecision',
    ])
    // The seventh kind, verdict, is the Checker's: a task never writes one.
    expect(ACTION_KINDS).toEqual(['createChild', 'postFinding', 'attachArtifact', 'submit', 'cannotDo', 'requestDecision', 'verdict'])
  })

  it('the seat\'s decision wins over open questions; with none, the first open question is a decision with no options', () => {
    const d = toActions(FULL).find(a => a.kind === 'requestDecision')!
    expect(d).toEqual({ kind: 'requestDecision', question: 'TEST which?', options: ['A', 'B'], recommendation: 1, door: 'two_way' })
    const q = toActions({ ...FULL, decision: null }).find(a => a.kind === 'requestDecision')!
    expect(q).toEqual({ kind: 'requestDecision', question: 'TEST open question?', options: [], recommendation: null, door: 'two_way' })
    expect(toActions({ ...FULL, decision: null, open_questions: [] }).some(a => a.kind === 'requestDecision')).toBe(false)
  })

  it('options are trimmed to 2-4; one real option gives none; a recommendation must point at one', () => {
    const six = toActions({ ...FULL, decision: { question: 'Q?', options: ['a', 'b', 'c', 'd', 'e', 'f'], recommendation: 5, one_way: true } })
      .find(a => a.kind === 'requestDecision') as Extract<Action, { kind: 'requestDecision' }>
    expect(six.options).toEqual(['a', 'b', 'c', 'd'])
    expect(six.recommendation).toBeNull()
    expect(six.door).toBe('one_way')
    const one = toActions({ ...FULL, decision: { question: 'Q?', options: ['a', 'a', ' '], recommendation: 0, one_way: false } })
      .find(a => a.kind === 'requestDecision') as Extract<Action, { kind: 'requestDecision' }>
    expect(one.options).toEqual([])
    expect(one.recommendation).toBeNull()
  })

  it('an action that breaks the contract is left out (a hand-off to a seat that does not exist)', () => {
    const bad = { ...FULL, handoffs: [{ to: 'nobody', task: 'x', why: 'y' }] } as unknown as TaskResult
    expect(toActions(bad).some(a => a.kind === 'createChild')).toBe(false)
  })
})

describe('actionKey', () => {
  it('matches 4b\'s keys exactly', () => {
    const base = keepKey({ id: '11111111-1111-1111-1111-111111111111', exec: 'cmo' })
    expect(base).toBe('task:11111111-1111-1111-1111-111111111111:cmo')
    const many: TaskResult = {
      ...FULL,
      content_drafts: [FULL.content_drafts[0], { ...FULL.content_drafts[0], title: 'second' }],
      handoffs: [FULL.handoffs[0], { to: 'cto', task: 'second', why: 'x' }],
    }
    const acts = toActions(many)
    const keys = (seg: 'handoff' | 'draft' | 'pipeline') => ofSegment(acts, seg).map((a, i) => actionKey(base, a, i))
    expect(keys('handoff')).toEqual([`${base}:handoff:0`, `${base}:handoff:1`])
    expect(keys('draft')).toEqual([`${base}:draft:0`, `${base}:draft:1`])
    expect(keys('pipeline')).toEqual([`${base}:pipeline:0`])
    // The same strings 4b wrote inline (`${keyBase}:handoff:${i}` and the others).
    expect(keys('draft')[1]).toBe('task:11111111-1111-1111-1111-111111111111:cmo:draft:1')
    expect(actionKey(base, acts.find(a => a.kind === 'submit')!, 0)).toBeNull()
  })
})

describe.skipIf(!process.env.MARKOS_TEST_DB_URL)('applyActions (test database)', () => {
  let productId = ''
  let sql: ReturnType<typeof postgres>
  const props = (req: ProviderRequest) => Object.keys((req.jsonSchema?.properties ?? {}) as object)
  const until = async (fn: () => Promise<boolean>, ms = 30_000) => {
    const end = Date.now() + ms
    while (!(await fn())) { if (Date.now() > end) throw new Error('timed out'); await new Promise(r => setTimeout(r, 100)) }
  }

  beforeAll(async () => {
    sql = postgres(process.env.MARKOS_TEST_DB_URL!, { max: 1, onnotice: () => {} })
    productId = await newProduct('TEST actions')
    process.env.MARKOS_NO_WAKE = '1'
  })
  afterEach(() => setFakeHandler(req => ({ text: req.jsonSchema ? JSON.stringify(TASK) : 'notes' })))
  afterAll(async () => {
    delete process.env.MARKOS_NO_WAKE
    await resetControls()
    await db().from('run_events').delete().in('task_id', (await db().from('tasks').select('id').eq('product_id', productId)).data!.map(t => t.id))
    await db().from('content_items').delete().eq('product_id', productId)
    await db().from('pipeline').delete().eq('product_id', productId)
    await db().from('tasks').delete().eq('product_id', productId)
    await db().from('agent_runs').delete().eq('product_id', productId)
    await db().from('directives').delete().like('text', 'TEST: actions%')
    await db().from('products').delete().eq('id', productId)
    await sql.end()
  })

  it('a replay applies nothing twice, and each applied action records one event with its kind', async () => {
    const { data: d } = await db().from('directives').insert({ text: 'TEST: actions replay', status: 'routed', origin: 'founder' }).select('id').single()
    const id = await taskIn('queued', { exec: 'cmo', product_id: productId, origin: 'founder', directive_id: d!.id, task: 'TEST: actions replay task' })
    let n = 0
    setFakeHandler(req => {
      if (!props(req).includes('deliverable')) return { text: 'notes' }
      if (!req.prompt.includes('TEST: actions replay task')) return { text: JSON.stringify(TASK) }
      n++
      return { text: JSON.stringify({
        ...TASK,
        content_drafts: [{ platform: 'linkedin', title: `TEST actions draft ${n}`, body: 'A post.' }],
        pipeline_adds: [{ kind: 'partner', name: `TEST actions org ${n}`, website: null, why_fit: 'x', source: null, contact: null, pitch_subject: null, pitch_body: null }],
        handoffs: [{ to: 'sales', task: `TEST actions follow up ${n}`, why: 'x' }],
      }) }
    })
    await executeTask(id)
    expect(await status(id)).toBe('done')
    const base = keepKey({ id, exec: 'cmo' })
    const keys = async (t: string) => ((await db().from(t).select('source_key').like('source_key', `${base}%`)).data ?? []).map(r => r.source_key).sort()
    expect(await keys('content_items')).toEqual([`${base}:draft:0`])
    expect(await keys('pipeline')).toEqual([`${base}:pipeline:0`])
    expect(await keys('tasks')).toEqual([`${base}:handoff:0`])
    const events = (await db().from('run_events').select('data').eq('task_id', id).eq('kind', 'action')).data!
    expect(events.map(e => (e.data as { action: string }).action).sort()).toEqual(['attachArtifact', 'attachArtifact', 'attachArtifact', 'createChild', 'submit'])
    // MarkOS stopped after keeping and before finishing: the second run keeps nothing new.
    await sql`update tasks set status = 'queued', result = null, lease_token = null, lease_until = null where id = ${id}`
    await executeTask(id)
    expect(n).toBe(2)
    expect((await db().from('content_items').select('title').like('title', 'TEST actions draft%')).data!.map(x => x.title)).toEqual(['TEST actions draft 1'])
    expect((await db().from('pipeline').select('name').like('name', 'TEST actions org%')).data!.map(x => x.name)).toEqual(['TEST actions org 1'])
    expect((await db().from('tasks').select('task').eq('parent_id', id)).data!.map(x => x.task)).toEqual(['TEST actions follow up 1'])
    for (const k of (await db().from('tasks').select('id').eq('parent_id', id)).data!) await until(async () => !(isWaking(`task:${k.id}`) || isJobRunning(`task:${k.id}`)))
  })

  it('a lost lease applies nothing', async () => {
    const id = await taskIn('running', { exec: 'cmo', product_id: productId, task: 'TEST: actions lost lease' })
    const task = { id, exec: 'cmo', product_id: productId, task: 'TEST: actions lost lease', why: null, origin: 'night', night_id: null } as TaskRow
    const lost = async () => { throw new SupersededError() }
    await expect(applyActions(task, toActions({ ...FULL, cannot_do: null, content_drafts: [{ platform: 'linkedin', title: 'TEST actions LOST', body: 'x' }] }), { sources: [], web: false, stillOurs: lost }))
      .rejects.toBeInstanceOf(SupersededError)
    expect((await db().from('content_items').select('id').eq('title', 'TEST actions LOST')).data).toEqual([])
    expect((await db().from('tasks').select('id').eq('parent_id', id)).data).toEqual([])
    expect((await db().from('run_events').select('id').eq('task_id', id)).data).toEqual([])
  })
})
