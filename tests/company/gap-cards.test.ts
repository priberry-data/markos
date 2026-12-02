import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import postgres from 'postgres'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import type { ProviderRequest } from '@/lib/llm/types'
import { ROUTER_NEEDS, type RouterOutput } from '@/lib/engine/schemas'
import { pause } from '@/lib/company/controls'
import { bootSafety, resetDraftCheckForTests } from '@/lib/company/boot'
import { answer, DecisionError, DRAFT_FAILED, recordBriefDecisions, reopenStuckDrafts, TAINTED_DECISION } from '@/lib/company/decisions'
import {
  AS_DRAFT, DO_IT_MYSELF, FILING_END, FILING_PACK, GIVE_FIX, OWN_IT, draftForGap, ensureGapCards, gapOptions, recordGap, unownedText,
} from '@/lib/company/gaps'
import { submitAsk } from '@/lib/company/router'
import { executeTask, createTasks } from '@/lib/engine/execs/tasks'
import { inboxItems, type InboxItem } from '@/lib/engine/execs/inbox'
import { getAsk, getThread, WITH_YOU } from '@/lib/ui/asks'
import { NeedsYou } from '@/components/today/needs-you'
import { POST as needsYouPOST } from '@/app/api/needs-you/route'
import type { MorningBrief } from '@/lib/engine/schemas'
import { setClockForTests } from '@/lib/utils/clock'
import { isJobRunning } from '@/lib/utils/jobs'
import { isWaking } from '@/lib/company/wakes'
import { read, sourceFiles, rel } from '../ui/source'
import { resetControls } from './controls-helpers'
import { TASK, newProduct } from './work-helpers'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {}, back: () => {}, prefetch: () => {} }),
  usePathname: () => '/today',
  useSearchParams: () => new URLSearchParams(),
}))

// Slice 3b-2: each open gap is a card in Needs you, with options fixed by code. "I'll own it" and
// "I'll do it myself" leave a to-do of your own; "Prepare ..." is one guarded call that saves a
// draft on the gap (nothing is filed or sent); a written fix is shown to copy. A card from marked
// work takes no one-click answer.

const NAME = 'TEST gap cards product'
const WHY = 'WHY-CANARY-3391 the filing needs a lawyer'
const FIX = 'FIX-CANARY-7720: check the signing secret in the webhook handler'
const started = new Date(Date.now() - 1000).toISOString()
let productId = ''
let sql: ReturnType<typeof postgres>
const asks: string[] = []
const seen: ProviderRequest[] = []
const props = (req: ProviderRequest) => Object.keys((req.jsonSchema?.properties ?? {}) as object)
const isRouter = (r: ProviderRequest) => props(r).includes('record_question')
const isDraft = (r: ProviderRequest) => props(r).includes('steps')

let route: RouterOutput
let deliver: Record<string, unknown> = TASK
let draft: unknown = { title: 'TEST filing pack', steps: ['Search the register for similar marks', 'Pick the classes'] }

function fake(req: ProviderRequest) {
  seen.push(req)
  if (isRouter(req)) return { text: JSON.stringify(route) }
  if (isDraft(req)) return { text: JSON.stringify(draft) }
  if (props(req).includes('deliverable')) return { text: JSON.stringify(deliver) }
  return { text: 'notes' }
}

const unowned = (capability: string, why = WHY): RouterOutput => ({
  kind: 'unowned', understanding: 'TEST', record_question: false, parts: [], clarify: null, unowned: { capability, why },
})
const part = (seat: string, extra: Partial<RouterOutput['parts'][number]> = {}): RouterOutput['parts'][number] => ({
  seat, product: null, task: `TEST: gaps work for ${seat}`, why: 'x', priority: 'normal', due: null, tier: 'standard', checks: ['It is done'], needs: [], ...extra,
})

async function idle(job: string) {
  // Queued in the scheduler (Slice 4b-2) or running.
  for (let i = 0; i < 300 && (isWaking(job) || isJobRunning(job)); i++) await new Promise(r => setTimeout(r, 50))
}
async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, ms = 30_000): Promise<T> {
  const until = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > until) throw new Error('timed out')
    await new Promise(r => setTimeout(r, 100))
  }
}
async function ask(text: string, extra: Partial<Parameters<typeof submitAsk>[0]> = {}): Promise<string> {
  const id = await submitAsk({ text, origin: 'founder', ...extra })
  asks.push(id)
  await idle(`directive:${id}`)
  return id
}
const tasksOf = async (id: string) => (await db().from('tasks').select('*').eq('directive_id', id).order('created_at')).data ?? []
const gapsOf = async (id: string) => (await db().from('gaps').select('*').eq('directive_id', id)).data ?? []
const cardOf = async (gapId: string) => (await db().from('decisions').select('*').eq('key', `gap:${gapId}`).maybeSingle()).data
const itemFor = async (gapId: string): Promise<InboxItem | undefined> => {
  const card = await cardOf(gapId)
  return card ? (await inboxItems()).find(i => i.decisionId === card.id) : undefined
}
const callsSince = async (since: string, purpose?: string) => {
  let q = db().from('llm_calls').select('id', { count: 'exact', head: true }).gte('created_at', since)
  if (purpose) q = q.eq('purpose', purpose)
  return (await q).count ?? 0
}
const post = (body: unknown) => needsYouPOST(new NextRequest('http://localhost:3001/api/needs-you', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
}))

beforeAll(async () => {
  sql = postgres(process.env.MARKOS_TEST_DB_URL!, { max: 1, onnotice: () => {} })
  await resetControls()
  productId = await newProduct(NAME)
})
afterEach(async () => {
  setFakeHandler(fake)
  deliver = TASK
  draft = { title: 'TEST filing pack', steps: ['Search the register for similar marks', 'Pick the classes'] }
  await resetControls()
})
setFakeHandler(fake)

afterAll(async () => {
  await db().from('decisions').delete().in('kind', ['hire', 'trial']) // 6a-3: gaps and typed asks can make hire cards
  await resetControls()
  await db().from('gaps').delete().gte('created_at', started)
  await db().from('decisions').delete().like('key', 'gap:%').gte('created_at', started)
  await db().from('tasks').delete().like('task', 'TEST: gaps%')
  await db().from('tasks').delete().eq('exec', 'founder').gte('created_at', started)
  if (asks.length) await db().from('directives').delete().in('id', asks)
  await db().from('agent_runs').delete().like('run_type', 'seat:%').gte('started_at', started)
  await db().from('products').delete().eq('id', productId)
  await sql.end()
})

describe('the options are code', () => {
  it('per capability, recommended first; a written fix only when there is one', () => {
    expect(gapOptions('legal_filing', false).map(o => o.label)).toEqual([OWN_IT, FILING_PACK])
    expect(gapOptions('write_code', true).map(o => o.label)).toEqual([GIVE_FIX, DO_IT_MYSELF])
    expect(gapOptions('write_code', false).map(o => o.label)).toEqual([DO_IT_MYSELF, AS_DRAFT])
    for (const c of ['payments', 'calendar', 'other_access']) expect(gapOptions(c, false).map(o => o.label)).toEqual([OWN_IT, AS_DRAFT])
  })

  it('the card\'s question says what unownedText says, for every code (SQL and TypeScript agree)', async () => {
    for (const c of [...ROUTER_NEEDS, 'some_new_thing']) {
      const [row] = await sql`select markos_gap_question(${c}) as q`
      expect(row.q).toBe(unownedText(c))
    }
  })
})

describe('"File our trademark"', () => {
  it('gives one card with exactly I\'ll own it and Prepare a filing pack, plus Not now and No', async () => {
    route = unowned('legal_filing')
    const id = await ask('TEST: gaps file our trademark')
    const gaps = await gapsOf(id)
    expect(gaps).toHaveLength(1)
    const item = await itemFor(gaps[0].id)
    expect(item).toMatchObject({ kind: 'gap', title: unownedText('legal_filing'), options: [OWN_IT, FILING_PACK], tainted: false })
    const html = renderToStaticMarkup(createElement(NeedsYou, { items: [item!], count: 1 }))
    const buttons = [...html.matchAll(/<button[^>]*>(?:<span[^>]*><\/span>)?([^<]+)<\/button>/g)].map(m => m[1])
    expect(buttons).toEqual([OWN_IT, FILING_PACK, 'Not now', 'No'])
    // The ask waits on you while the card does.
    expect((await getAsk(id))!.state).toEqual({ word: 'Needs you', reason: unownedText('legal_filing') })
  })

  it('"I\'ll own it" makes one to-do of yours with the ask\'s id, and the ask is with you', async () => {
    route = unowned('legal_filing')
    const id = await ask('TEST: gaps file our trademark (own it)')
    const [g] = await gapsOf(id)
    const card = await cardOf(g.id)
    const r = await answer(card!.id, 'approve', { option: 'own' })
    expect(r).toEqual({ ok: true, did: 'own' })
    const todos = (await db().from('tasks').select('exec, origin, directive_id, status, task').eq('exec', 'founder').eq('directive_id', id)).data!
    expect(todos).toHaveLength(1)
    expect(todos[0]).toMatchObject({ origin: 'founder', status: 'queued' })
    expect(todos[0].task).toContain('File the legal papers yourself')
    expect(todos[0].task).not.toContain('WHY-CANARY')
    expect((await gapsOf(id))[0].state).toBe('owned_by_founder')
    expect((await cardOf(g.id))!.state).toBe('answered')
    expect((await getAsk(id))!.state).toEqual({ word: 'Done', reason: WITH_YOU })
    // A second click changes nothing.
    expect(await answer(card!.id, 'approve', { option: 'own' })).toEqual({ ok: true, already: true })
    expect((await db().from('tasks').select('id').eq('exec', 'founder').eq('directive_id', id)).data).toHaveLength(1)
  })

  it('with the ask deleted, "I\'ll own it" makes a to-do with origin gap and no trigger error', async () => {
    route = unowned('legal_filing')
    const id = await ask('TEST: gaps file our trademark (ask deleted)')
    const [g] = await gapsOf(id)
    await db().from('directives').delete().eq('id', id)
    // The ask's card went with it; the gap now reads as one with no ask (like a night's), which
    // is still live, so the backfill gives it a card again.
    expect(await cardOf(g.id)).toBeNull()
    await ensureGapCards()
    const card = await cardOf(g.id)
    expect(card).toMatchObject({ directive_id: null, state: 'open' })
    expect(await answer(card!.id, 'approve', { option: 'own' })).toEqual({ ok: true, did: 'own' })
    const { data: todos } = await db().from('tasks').select('origin, directive_id').eq('exec', 'founder').eq('why', unownedText('legal_filing')).is('directive_id', null).gte('created_at', started)
    expect(todos).toEqual([{ origin: 'gap', directive_id: null }])
  })

  it('one rule for a live gap: no ask, an unfinished ask and a records-answered ask keep cards; a declined ask or a done task gives none, and a card whose task gets done is withdrawn', async () => {
    const mk = async (status: string) => (await sql`insert into directives (text, status, origin) values (${`TEST: gaps live ${status}`}, ${status}, 'founder') returning id`)[0].id as string
    const unowned = await mk('unowned'); const records = await mk('answered'); const declined = await mk('declined'); const routed = await mk('routed')
    const [done] = await sql`insert into tasks (exec, task, origin, status, directive_id) values ('cto', 'TEST: gaps live done elsewhere', 'founder', 'done', ${routed}) returning id`
    const [later] = await sql`insert into tasks (exec, task, origin, status, directive_id) values ('cto', 'TEST: gaps live done later', 'founder', 'cannot_do', ${routed}) returning id`
    const old = new Date(Date.now() - 5 * 86400_000).toISOString()
    const gap = async (d: string | null, task: string | null) => (await sql`insert into gaps (directive_id, task_id, capability, why, created_at) values (${d}, ${task}, 'payments', 'TEST: gaps live', ${old}) returning id`)[0].id as string
    const g = {
      noAsk: await gap(null, null), unowned: await gap(unowned, null), records: await gap(records, null),
      declined: await gap(declined, null), done: await gap(routed, done.id), later: await gap(routed, later.id),
    }
    try {
      await ensureGapCards()
      for (const k of ['noAsk', 'unowned', 'records', 'later'] as const) expect(await cardOf(g[k]), k).toMatchObject({ state: 'open' })
      for (const k of ['declined', 'done'] as const) expect(await cardOf(g[k]), k).toBeNull()
      // What the backfill makes counts as already emailed.
      const card = await cardOf(g.unowned)
      expect((await sql`select count(*)::int as n from brief_email_waiting where decision_id = ${card!.id}`)[0].n).toBe(1)
      // recordGap's own card follows the same rule.
      expect((await sql`select markos_gap_card(${g.done}) as n`)[0].n).toBe(0)
      // The task behind a card gets done elsewhere: the card is withdrawn.
      await sql`update tasks set status = 'done' where id = ${later.id}`
      await sql`select markos_reconcile_gap_cards()`
      expect(await cardOf(g.later)).toMatchObject({ state: 'withdrawn' })
      expect(await cardOf(g.records)).toMatchObject({ state: 'open' })
    } finally {
      const ids = Object.values(g)
      await sql`delete from decisions where key in ${sql(ids.map(i => `gap:${i}`))}`
      await sql`delete from gaps where id in ${sql(ids)}`
      await sql`delete from tasks where id in ${sql([done.id, later.id])}`
      await sql`delete from directives where id in ${sql([unowned, records, declined, routed])}`
    }
  })

  it('"Prepare a filing pack" is one guarded call and no task: no files, no web, public facts only; the draft is on the ask', async () => {
    route = unowned('legal_filing')
    const id = await ask('TEST: gaps file our trademark (filing pack)')
    const [g] = await gapsOf(id)
    const card = await cardOf(g.id)
    const tasksBefore = (await db().from('tasks').select('id', { count: 'exact', head: true })).count
    const since = new Date().toISOString()
    seen.length = 0
    expect(await answer(card!.id, 'approve', { option: 'draft' })).toEqual({ ok: true, did: 'draft' })
    expect(await callsSince(since)).toBe(1)
    expect((await db().from('tasks').select('id', { count: 'exact', head: true })).count).toBe(tasksBefore)
    const call = seen.find(isDraft)!
    expect(call.readPaths ?? []).toEqual([])
    expect(call.grounded ?? false).toBe(false)
    expect(call.prompt).toContain('(public facts only)')
    expect(call.prompt).toContain('TEST: gaps file our trademark (filing pack)')
    expect(`${call.system}\n${call.prompt}`).not.toContain('WHY-CANARY')
    const after = (await gapsOf(id))[0]
    expect(after.state).toBe('owned_by_founder')
    expect(after.draft).toContain('- Search the register for similar marks')
    expect(after.draft.endsWith(FILING_END)).toBe(true)
    // The draft call ran in a Chief of Staff seat run for this ask, closed when done.
    const { data: runs } = await db().from('agent_runs').select('status').eq('run_type', 'seat:chief_of_staff').eq('directive_id', id).order('started_at')
    expect(runs!.map(r => r.status)).toEqual(['completed', 'completed'])
    const thread = await getThread(id)
    expect(thread!.asks[0].gaps[0].draft).toBe(after.draft)
    expect(thread!.asks[0].state).toEqual({ word: 'Done', reason: WITH_YOU })
  })

  it('a draft that fails puts the card back, with nothing saved', async () => {
    route = unowned('payments')
    const id = await ask('TEST: gaps pay the invoice')
    const [g] = await gapsOf(id)
    const card = await cardOf(g.id)
    draft = {}
    const err = await answer(card!.id, 'approve', { option: 'draft' }).catch(e => e)
    expect(err).toBeInstanceOf(DecisionError)
    expect((err as DecisionError).message).toBe(DRAFT_FAILED)
    expect((await gapsOf(id))[0]).toMatchObject({ state: 'open', draft: null })
    expect((await cardOf(g.id))!.state).toBe('open')
    expect((await getAsk(id))!.state.word).toBe('Needs you')
  })

  it('while Paused, "Prepare a filing pack" gives 423 and makes no call', async () => {
    route = unowned('legal_filing')
    const id = await ask('TEST: gaps file our trademark (paused)')
    const [g] = await gapsOf(id)
    const card = await cardOf(g.id)
    await pause()
    const since = new Date().toISOString()
    const res = await post({ key: `decision:${card!.id}`, verb: 'approve', option: 'draft' })
    expect(res.status).toBe(423)
    expect(await callsSince(since)).toBe(0)
    expect((await gapsOf(id))[0].state).toBe('open')
    expect((await cardOf(g.id))!.state).toBe('open')
  })

  it('No: nobody does that part, the card leaves and the ask stops waiting', async () => {
    route = unowned('legal_filing')
    const id = await ask('TEST: gaps file our trademark (no)')
    const [g] = await gapsOf(id)
    const card = await cardOf(g.id)
    await answer(card!.id, 'no')
    expect((await gapsOf(id))[0].state).toBe('declined')
    expect(await itemFor(g.id)).toBeUndefined()
    expect((await getAsk(id))!.state).toEqual({ word: 'Done', reason: 'You said no.' })
  })

  it('a click sends the option\'s key: an index, a label, or a key the card doesn\'t have is refused', async () => {
    route = unowned('legal_filing')
    const id = await ask('TEST: gaps file our trademark (bad index)')
    const [g] = await gapsOf(id)
    const item = await itemFor(g.id)
    expect(item!.optionKeys).toEqual(['own', 'draft'])
    const thread = await getThread(id)
    expect(thread!.asks[0].decisions.find(d => d.kind === 'gap')).toMatchObject({ options: [OWN_IT, FILING_PACK], optionKeys: ['own', 'draft'] })
    // The buttons send those keys (a tab showing older options can't pick one the card dropped).
    const card = await cardOf(g.id)
    // 'self' and 'fix' are write_code's, not this card's.
    for (const option of [0, 1, 2, -1, 'I’ll own it', 'self', 'fix', 'DRAFT', null, undefined]) {
      await expect(answer(card!.id, 'approve', { option })).rejects.toThrow(/Pick one of the answers/)
    }
    expect((await cardOf(g.id))!.state).toBe('open')
    expect((await gapsOf(id))[0]).toMatchObject({ state: 'open', draft: null })
  })
})

describe('"Fix the Stripe webhook"', () => {
  it('shows Engineering\'s finished diagnosis and a card with no copyable fix (a final call may hold web-sourced brief sections): do it yourself, or a draft checklist', async () => {
    route = { kind: 'route', understanding: 'TEST', record_question: false, clarify: null, unowned: null, parts: [
      part('cto', { task: 'TEST: gaps diagnose the Stripe webhook', needs: ['files'] }),
      part('cto', { task: 'TEST: gaps deploy the fix', needs: ['write_code'] }),
    ] }
    deliver = { ...TASK, summary: 'Found it.', deliverable: FIX }
    const id = await ask('TEST: gaps fix the Stripe webhook')
    await waitFor(async () => (await tasksOf(id)).every(t => t.status === 'done'))
    const [g] = await gapsOf(id)
    const a = await getAsk(id)
    // A partly unowned ask: Needs you, with the finished part shown, never a false Done.
    expect(a!.state).toEqual({ word: 'Needs you', reason: '1 part needs you' })
    expect(a!.tasks.map(t => [t.exec, t.status])).toEqual([['cto', 'done']])
    const item = await itemFor(g.id)
    expect(item!.options).toEqual([DO_IT_MYSELF, AS_DRAFT])
    expect(item!.fix).toBeUndefined()
    const html = renderToStaticMarkup(createElement(NeedsYou, { items: [item!], count: 1 }))
    expect(html).not.toContain('FIX-CANARY-7720')
    expect(html).not.toContain('Copy the fix')
    const since = new Date().toISOString()
    const card = await cardOf(g.id)
    expect(await answer(card!.id, 'approve', { option: 'self' })).toEqual({ ok: true, did: 'self' })
    expect(await callsSince(since)).toBe(0)
    expect((await gapsOf(id))[0].state).toBe('owned_by_founder')
    // Your own to-do, in code words: never the deliverable.
    const { data: todo } = await db().from('tasks').select('task').eq('exec', 'founder').eq('directive_id', id)
    expect(todo).toHaveLength(1)
    expect(todo![0].task).not.toContain('FIX-CANARY-7720')
  })
})

describe('"Book a call with Asha" (3b-4: Myra\'s calendar seat is retired)', () => {
  it('a part that needs the calendar becomes one card: no one on the team can book meetings; the rest of the ask still runs', async () => {
    route = { kind: 'route', understanding: 'TEST', record_question: false, clarify: null, unowned: null,
      parts: [part('cmo', { task: 'TEST: gaps calendar write the invite text' }), part('cmo', { task: 'TEST: gaps calendar book it', needs: ['calendar'] })] }
    const id = await ask('TEST: gaps calendar book a call with Asha and write the invite')
    const gaps = await gapsOf(id)
    expect(gaps.map(g => g.capability)).toEqual(['calendar'])
    const item = await itemFor(gaps[0].id)
    expect(item).toMatchObject({ kind: 'gap', title: 'No one on the team can book meetings yet.' })
    const { data: tasks } = await db().from('tasks').select('exec, task').eq('directive_id', id)
    expect(tasks).toEqual([{ exec: 'cmo', task: 'TEST: gaps calendar write the invite text' }])
  })

  it('an answer naming the retired seat never gives it work: it becomes a question', async () => {
    route = { kind: 'route', understanding: 'TEST', record_question: false, clarify: null, unowned: null, parts: [part('ea', { task: 'TEST: gaps calendar for myra' })] }
    const id = await ask('TEST: gaps calendar ask myra')
    const { data: d } = await db().from('directives').select('status').eq('id', id).single()
    expect(d!.status).toBe('needs_clarity')
    const { count } = await db().from('tasks').select('id', { count: 'exact', head: true }).eq('directive_id', id)
    expect(count).toBe(0)
  })
})

describe('marked work', () => {
  it('a card from a pasted ask offers no one-click answer, and the server refuses one', async () => {
    route = unowned('legal_filing')
    const text = 'TEST: gaps file this: PASTED-TRADEMARK-TEXT'
    const id = await ask(text, { pasted: [{ start: text.indexOf('PASTED'), end: text.length }] })
    const [g] = await gapsOf(id)
    expect(g.tainted).toBe(true)
    const item = await itemFor(g.id)
    expect(item).toMatchObject({ kind: 'gap', tainted: true, options: [] })
    const html = renderToStaticMarkup(createElement(NeedsYou, { items: [item!], count: 1 }))
    expect(html).not.toContain(OWN_IT)
    expect(html).not.toContain(FILING_PACK)
    const card = await cardOf(g.id)
    for (const option of ['own', 'draft']) {
      const err = await answer(card!.id, 'approve', { option }).catch(e => e)
      expect((err as DecisionError).message).toBe(TAINTED_DECISION)
    }
    expect((await gapsOf(id))[0].state).toBe('open')
    expect((await db().from('tasks').select('id').eq('exec', 'founder').eq('directive_id', id)).data).toEqual([])
  })

  it('a card whose mark is only on its task is still refused (read again at the click)', async () => {
    const [t] = await createTasks([{ exec: 'cto', productId, task: 'TEST: gaps marked task', origin: 'night', tainted: true, taintKind: 'customer' }])
    const gid = await recordGap({ directiveId: null, taskId: t, capability: 'other_access', why: 'x', tainted: false })
    const card = await cardOf(gid)
    // The card took the task's mark when it was made; clear it to show the click reads it again.
    await db().from('decisions').update({ tainted: false }).eq('id', card!.id)
    const err = await answer(card!.id, 'approve', { option: 'own' }).catch(e => e)
    expect((err as DecisionError).message).toBe(TAINTED_DECISION)
  })
})

describe('what makes no card', () => {
  it('a policy refusal makes no gap and no card', async () => {
    deliver = { ...TASK, cannot_do: { reason: 'policy', detail: 'The team won’t do this.' } }
    const [id] = await createTasks([{ exec: 'cmo', productId, task: 'TEST: gaps something harmful', origin: 'night' }])
    await executeTask(id)
    expect((await db().from('tasks').select('status').eq('id', id).single()).data!.status).toBe('cannot_do')
    expect((await db().from('gaps').select('id').eq('task_id', id)).data).toEqual([])
  })

  it('week one: no card without an open gap, and no placeholder card anywhere in the app', async () => {
    const shown = (await inboxItems()).filter(i => i.kind === 'gap')
    const open = (await db().from('gaps').select('id').eq('state', 'open')).data!.map(g => `gap:${g.id}`)
    const keys = (await db().from('decisions').select('id, key').in('id', shown.map(i => i.decisionId!))).data!.map(d => d.key)
    expect(keys.every(k => open.includes(k))).toBe(true)
    // 6a-3's real "Add a role" (the page's heading and the card's label) isn't a placeholder.
    const REAL = ['app/(dashboard)/team/add/page.tsx', 'components/today/needs-you.tsx']
    const placeholders = sourceFiles('app', 'components', 'lib').filter(f => !REAL.includes(rel(f))).filter(f => /['"`>]\s*(?:Add Legal & Compliance|Hire the Engineer|Add a role)/.test(read(f).split('\n').filter(l => !/^\s*(?:\/\/|\*|\/\*)/.test(l)).join('\n'))).map(rel)
    expect(placeholders).toEqual([])
  })

  it('gap cards don\'t count against the 3 brief decisions a day', async () => {
    setClockForTests(Date.parse('2199-04-02T09:00:00Z'))
    const { data: n } = await db().from('nights').insert({ status: 'completed', trigger: 'schedule', started_at: '2199-04-02T02:00:00Z', finished_at: '2199-04-02T03:00:00Z' }).select('id').single()
    try {
      await recordGap({ directiveId: null, capability: 'payments', why: 'TEST: gaps today', tainted: false })
      const brief = { headline: 'TEST', top_decisions: [1, 2, 3].map(i => ({ question: `TEST gaps q${i}?`, recommendation: `R${i}`, exec: 'cfo', product: null })) } as unknown as MorningBrief
      expect(await recordBriefDecisions(n!.id as string, brief, { tainted: false })).toBe(3)
    } finally {
      await db().from('nights').delete().eq('id', n!.id)
      await db().from('gaps').delete().eq('why', 'TEST: gaps today')
    }
  })
})

describe('a draft left mid-way', () => {
  it('at boot, its gap goes back to open and its card back to Needs you', async () => {
    const gid = await recordGap({ directiveId: null, capability: 'payments', why: 'TEST: gaps stuck draft', tainted: false })
    await db().from('gaps').update({ state: 'drafting' }).eq('id', gid)
    await db().from('decisions').update({ state: 'answered', answered_by: 'founder', answer: AS_DRAFT }).eq('key', `gap:${gid}`)
    expect(await reopenStuckDrafts()).toBeGreaterThanOrEqual(1)
    expect((await db().from('gaps').select('state').eq('id', gid).single()).data!.state).toBe('open')
    expect((await cardOf(gid))).toMatchObject({ state: 'open', answered_by: null, answer: null })
  })

  it('a draft being written now is left alone, and boot reopens drafts once per process (not on every retried tick)', async () => {
    const gid = await recordGap({ directiveId: null, capability: 'payments', why: 'TEST: gaps live draft', tainted: false })
    let release: () => void = () => {}
    const gate = new Promise<void>(r => { release = r })
    setFakeHandler(async () => { await gate; return { text: JSON.stringify({ title: 'Pay it', steps: ['Open the bank', 'Pay'] }) } })
    const writing = draftForGap(gid)
    await waitFor(async () => (await db().from('gaps').select('state').eq('id', gid).single()).data!.state === 'drafting')
    await reopenStuckDrafts()
    expect((await db().from('gaps').select('state').eq('id', gid).single()).data!.state).toBe('drafting')
    release()
    await writing
    expect((await db().from('gaps').select('state').eq('id', gid).single()).data!.state).toBe('owned_by_founder')

    resetDraftCheckForTests()
    await bootSafety(new Date())
    const other = await recordGap({ directiveId: null, capability: 'payments', why: 'TEST: gaps live draft', tainted: false })
    await db().from('gaps').update({ state: 'drafting' }).eq('id', other)
    await bootSafety(new Date())
    expect((await db().from('gaps').select('state').eq('id', other).single()).data!.state).toBe('drafting')
    await reopenStuckDrafts()
    await db().from('gaps').delete().eq('why', 'TEST: gaps live draft')
  })
})
