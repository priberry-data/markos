import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import { forgetSeatStates } from '@/lib/company/seat-of'
import { openLoad } from '@/lib/company/work'
import { systemFor } from '@/lib/engine/execs/roster'
import { listSeatsNow } from '@/lib/company/seats'
import { NOT_ON_TEAM, createTasks, executeTask, queueHandoffs, refusedText } from '@/lib/engine/execs/tasks'
import { HANDOFF_KEYS, TaskResultSchema } from '@/lib/engine/schemas'
import { eventText } from '@/lib/ui/ask-events'
import { resetControls } from './controls-helpers'
import { newDirective, newProduct, TASK } from './work-helpers'
import { clearLeftovers, markLeftovers, type Mark } from '../leftovers'

// Slice 7a-1 (D87): the executives can hand work to the roles you added. Code, not the model,
// decides: a seat with no row on the team is dropped with code's line (never a hire card), a hired
// seat gets an ordinary task with its parent's marks, hand-offs stay one hop, and the AI Engineer
// takes none in 7a. Test database, fake AI.

const NAME = 'TEST handoff hired'
let sql: ReturnType<typeof postgres>
let productId = ''
let mark: Mark
const directives: string[] = []
const hireDecisions: string[] = []
let deliver: Omit<typeof TASK, 'handoffs'> & { handoffs: Array<{ to: string; task: string; why: string }> } = { ...TASK, handoffs: [] }
const hires = async () => Number((await sql`select count(*)::int as n from decisions where kind = 'hire' and created_at >= ${mark.since}`)[0].n)

beforeAll(async () => {
  sql = postgres(process.env.MARKOS_TEST_DB_URL!, { max: 1, onnotice: () => {} })
  mark = await markLeftovers()
  await resetControls()
  productId = await newProduct(NAME)
  // Security on the team, as Approve on its card makes it.
  const [d] = await sql`insert into decisions (key, kind, seat, question, options, created_at, state, answered_by, answered_at)
    values ('hire:security:TEST-handoff-hired', 'hire', 'chief_of_staff', 'TEST: handoff hire', '[]', now(), 'approved', 'founder', now()) returning id`
  hireDecisions.push(d.id)
  await sql`select markos_hire_seat(${d.id}::uuid, now())`
  forgetSeatStates()
  setFakeHandler(req => ({ text: req.jsonSchema ? JSON.stringify(deliver) : 'notes' }))
})

afterAll(async () => {
  await db().from('tasks').delete().eq('product_id', productId)
  await db().from('agent_runs').delete().eq('product_id', productId)
  if (directives.length) {
    await db().from('tasks').delete().in('directive_id', directives)
    await db().from('agent_runs').delete().in('directive_id', directives)
    await db().from('directives').delete().in('id', directives)
  }
  if ((await sql`select 1 from seats where key = 'security' and origin = 'founder'`).length) {
    await sql`select markos_retire_hired_seat('security', now())`
    await sql`delete from seats where key = 'security' and origin = 'founder'`
  }
  if (hireDecisions.length) await sql`delete from decisions where id in ${sql(hireDecisions)}`
  forgetSeatStates()
  await db().from('products').delete().eq('id', productId)
  await resetControls()
  await clearLeftovers(mark)
  await sql.end()
})

describe('hand-offs to the roles you added (7a-1, D87)', () => {
  it('the schema takes a hired seat and the AI Engineer as a target, and refuses a retired seat', () => {
    const ok = (to: string) => TaskResultSchema.safeParse({ ...TASK, handoffs: [{ to, task: 'x', why: 'y' }] }).success
    expect(ok('security')).toBe(true)
    expect(ok('ai_engineer')).toBe(true)
    expect(ok('cto')).toBe(true)
    expect(ok('qa')).toBe(false)
    expect(ok('platform')).toBe(false)
    expect([...HANDOFF_KEYS]).toEqual(['cmo', 'cfo', 'cpo', 'cto', 'sales', 'cx', 'data', 'designer', 'community', 'recruiter', 'legal', 'security', 'ai_engineer'])
  })

  it('Engineering hands to an active Security: Security gets a task, counted on its own limit', async () => {
    const [root] = await createTasks([{ exec: 'cto', productId, task: 'TEST: handoff hired root', origin: 'night' }])
    const before = (await openLoad()).get('security') ?? 0
    const { ids, refused } = await queueHandoffs([{ to: 'security', task: 'TEST: handoff hired check the keys', why: 'x' }], { from: 'cto', productId, nightId: null, parent: { id: root } })
    expect(refused).toEqual([])
    expect(ids).toHaveLength(1)
    const { data: t } = await db().from('tasks').select('exec, origin, parent_id, tainted').eq('id', ids[0]).single()
    expect(t).toEqual({ exec: 'security', origin: 'cto', parent_id: root, tainted: false })
    expect((await openLoad()).get('security') ?? 0).toBe(before + 1)
    // The thread says who passed it to whom.
    const { data: ev } = await db().from('run_events').select('kind, seat, data').eq('task_id', ids[0]).eq('kind', 'note').single()
    expect(eventText(ev as never)).toBe('Engineering passed on to Security: “TEST: handoff hired check the keys — x”')
  })

  it('a hand-off to a Designer you haven’t added is dropped with code’s line, and makes no hire card', async () => {
    const hiresBefore = await hires()
    const { ids, refused } = await queueHandoffs([{ to: 'designer', task: 'TEST: handoff hired brand sheet', why: 'x' }], { from: 'cmo', productId, nightId: null })
    expect(ids).toEqual([])
    expect(refused).toEqual([{ to: 'designer', task: 'TEST: handoff hired brand sheet', reason: NOT_ON_TEAM }])
    expect(refusedText(refused)).toBe('Not passed on: “TEST: handoff hired brand sheet” (Designer isn’t on the team, so this wasn’t passed on)')
    const { count } = await db().from('tasks').select('id', { count: 'exact', head: true }).eq('exec', 'designer').eq('product_id', productId)
    expect(count).toBe(0)
    expect(await hires()).toBe(hiresBefore)
  })

  it('a hand-off to the AI Engineer is dropped in 7a: it never becomes a task', async () => {
    const { ids, refused } = await queueHandoffs([{ to: 'ai_engineer', task: 'TEST: handoff hired fix the bug', why: 'x' }], { from: 'cto', productId, nightId: null })
    expect(ids).toEqual([])
    expect(refusedText(refused)).toBe('Not passed on: “TEST: handoff hired fix the bug” (the AI Engineer isn’t on the team, so this wasn’t passed on)')
    const { count } = await db().from('tasks').select('id', { count: 'exact', head: true }).eq('exec', 'ai_engineer')
    expect(count).toBe(0)
  })

  it('a marked report’s hand-off to Security is queued marked', async () => {
    const { ids } = await queueHandoffs([{ to: 'security', task: 'TEST: handoff hired marked', why: 'x' }], { from: 'cto', productId, nightId: null, marked: 'notes' })
    expect(ids).toHaveLength(1)
    const { data: t } = await db().from('tasks').select('tainted, taint_kind').eq('id', ids[0]).single()
    expect(t).toEqual({ tainted: true, taint_kind: 'notes' })
  })

  it('Security, asked by you, hands back to Engineering (one hop), and Engineering can’t hand on again', async () => {
    const directiveId = await newDirective('TEST: handoff hired ask Security')
    directives.push(directiveId)
    const [root] = await createTasks([{ exec: 'security', productId, task: 'TEST: handoff hired review the auth code', directiveId }])
    deliver = { ...TASK, handoffs: [{ to: 'cto', task: 'TEST: handoff hired patch the session check', why: 'x' }] }
    await executeTask(root)
    const { data: kids } = await db().from('tasks').select('id, exec, parent_id').eq('parent_id', root)
    expect(kids!.map(k => k.exec)).toEqual(['cto'])
    deliver = { ...TASK, handoffs: [{ to: 'cmo', task: 'TEST: handoff hired announce it', why: 'x' }] }
    await executeTask(kids![0].id)
    const { count } = await db().from('tasks').select('id', { count: 'exact', head: true }).eq('parent_id', kids![0].id)
    expect(count).toBe(0)
    deliver = { ...TASK, handoffs: [] }
  })

  it('the teammates line lists the roles at work and never a retired seat', async () => {
    await listSeatsNow()
    const prompt = systemFor('cmo')
    expect(prompt).toMatch(/^- security \(Security\): /m)
    expect(prompt).not.toMatch(/^- (qa|platform) /m)
    expect(prompt).not.toMatch(/^- designer /m)
  })
})
