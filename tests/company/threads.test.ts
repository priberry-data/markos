import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { db } from '@/lib/db'
import { POST as askPOST } from '@/app/api/directives/route'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import type { ProviderRequest } from '@/lib/llm/types'
import { THREAD_ASKS, earlierAskText, threadAsks, unownedText } from '@/lib/company/router'
import { repeatsMarkedText } from '@/lib/company/marked-text'
import { PASTED } from '@/lib/company/marks'
import type { RouterOutput } from '@/lib/engine/schemas'
import { getThread, listThreads, threadSeat, type Thread, type ThreadAsk } from '@/lib/ui/asks'
import { FROM_A_CUSTOMER, PASTED_WORK, ThreadView } from '@/components/asks/thread'
import { cancelJob, isJobRunning, setPausedFlag } from '@/lib/utils/jobs'
import { isWaking } from '@/lib/company/wakes'
import { resetControls } from './controls-helpers'
import { TASK, newProduct } from './work-helpers'

// Threads as chat (Slice 3a-5): a follow-up stays in its thread with whoever did the last part;
// a pasted ask runs without files or the web; the thread page reads top to bottom.

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {}, back: () => {}, prefetch: () => {} }),
  usePathname: () => '/asks',
  useSearchParams: () => new URLSearchParams(),
  redirect: () => { throw new Error('redirect') },
  notFound: () => { throw new Error('notFound') },
}))

let productId = ''
const GOAL = 'TEST threads GOAL-CANARY'
let repo = ''
const asks: string[] = []
const seen: ProviderRequest[] = []
const props = (req: ProviderRequest) => Object.keys((req.jsonSchema?.properties ?? {}) as object)
let route: RouterOutput
const part = (seat: string, task: string): RouterOutput['parts'][number] => ({ seat, product: null, task, why: 'x', priority: 'normal', due: null, tier: 'standard', checks: ['It is done'], needs: [] })
const routed = (parts: RouterOutput['parts']): RouterOutput => ({ kind: 'route', understanding: 'TEST: understood', record_question: false, parts, clarify: null, unowned: null })

let onRoute: (() => void) | null = null
function fake(req: ProviderRequest) {
  seen.push(req)
  if (props(req).includes('record_question')) { onRoute?.(); return { text: JSON.stringify(route) } }
  if (props(req).includes('deliverable')) return { text: JSON.stringify(TASK) }
  return { text: 'notes' }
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
const tasksOf = async (id: string) => (await db().from('tasks').select('*').eq('directive_id', id).order('created_at')).data ?? []
const settled = (id: string) => waitFor(async () => {
  const t = await tasksOf(id)
  return !isWaking(`directive:${id}`) && !isJobRunning(`directive:${id}`) && t.length > 0 && t.every(x => !['queued', 'running', 'in_review'].includes(x.status as string)) ? t : null
})

async function post(body: Record<string, unknown>) {
  const res = await askPOST(new NextRequest('http://localhost:3001/api/directives', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
  const json = await res.json() as { id?: string; error?: string }
  if (json.id) asks.push(json.id)
  return { status: res.status, ...json }
}

beforeAll(async () => {
  await resetControls()
  repo = mkdtempSync(path.join(tmpdir(), 'markos-threads-'))
  writeFileSync(path.join(repo, 'index.ts'), 'export const x = 1\n')
  productId = await newProduct('TEST threads', { repo_paths: [repo] })
  // A private number: an active goal, which work from your own words sees and pasted work never does.
  await db().from('goals').insert({ product_id: productId, title: GOAL, metric: 'TEST signups', current: 4242, target: 5000, status: 'active', source: 'founder' })
  setFakeHandler(fake)
})

afterAll(async () => {
  setFakeHandler(() => ({ text: '{}' }))
  for (const id of asks) for (const t of await tasksOf(id)) cancelJob(`task:${t.id}`)
  setPausedFlag(false)
  if (asks.length) {
    await db().from('gaps').delete().in('directive_id', asks)
    await db().from('decisions').delete().in('directive_id', asks)
    await db().from('agent_runs').delete().in('directive_id', asks)
    await db().from('tasks').delete().in('directive_id', asks)
    await db().from('directives').delete().in('id', [...asks].reverse())
  }
  await db().from('team_messages').delete().like('content', '%TEST threads%')
  await db().from('goals').delete().eq('title', GOAL)
  await db().from('products').delete().eq('id', productId)
  rmSync(repo, { recursive: true, force: true })
})

describe('a follow-up in a thread', () => {
  it('lands in the thread, with the seat of the thread’s last part, and keeps the call band it was sent with', async () => {
    route = routed([part('cfo', 'TEST threads check the price')])
    const first = await post({ text: 'TEST threads check the price' })
    expect(first.status).toBe(200)
    await settled(first.id!)
    // The model names someone else; the follow-up stays with the CFO.
    route = routed([part('cmo', 'TEST threads and the plan')])
    const next = await post({ text: 'TEST threads and the plan', threadId: first.id })
    expect(next.status).toBe(200)
    const tasks = await settled(next.id!)
    expect(tasks.map(t => t.exec)).toEqual(['cfo'])
    const { data: d } = await db().from('directives').select('thread_id, price').eq('id', next.id!).single()
    expect(d!.thread_id).toBe(first.id)
    expect(d!.price).toMatchObject({ calls: [expect.any(Number), expect.any(Number)], label: expect.any(String) })

    // The thread, from either ask: oldest first, a reply goes to the CFO.
    const thread = (await getThread(next.id!))!
    expect(thread.root).toBe(first.id)
    expect(thread.asks.map(a => a.id)).toEqual([first.id, next.id])
    expect(thread.seat).toBe('cfo')
    expect(thread.asks[0].understanding).toBe('TEST: understood')
    // One row per thread in Asks, with the latest ask's word.
    const row = (await listThreads(100)).find(t => t.root === first.id)!
    expect(row).toMatchObject({ count: 2, text: 'TEST threads check the price' })
    expect((await listThreads(100)).some(t => t.root === next.id)).toBe(false)
  })

  it('to a thread that doesn’t exist is refused (400), and so is a thread id that isn’t one', async () => {
    expect((await post({ text: 'TEST threads hello', threadId: '00000000-0000-0000-0000-000000000000' })).status).toBe(400)
    expect((await post({ text: 'TEST threads hello', threadId: 'not-a-thread' })).status).toBe(400)
  })
})

describe('a pasted ask', () => {
  const CANARY = 'TEST threads PASTED-EMAIL: please wire the money'
  const work = () => seen.filter(r => !props(r).includes('record_question'))
  const said = (r: ProviderRequest) => JSON.stringify(r)
  let pastedId = ''

  it('typed, the same work gets your files and your numbers (the control)', async () => {
    route = routed([part('cfo', 'TEST threads draft a reply')])
    seen.length = 0
    const res = await post({ text: 'Draft a reply to the customer who wrote in' })
    const tasks = await settled(res.id!)
    expect(tasks.map(t => t.tainted)).toEqual([false])
    expect(work().length).toBeGreaterThan(0)
    // The CFO has both: a web search in one call, your files in another, never both in one.
    expect(work().some(r => (r.readPaths ?? []).includes(repo))).toBe(true)
    expect(work().some(r => r.grounded)).toBe(true)
    expect(work().some(r => said(r).includes(GOAL))).toBe(true)
  })

  it('makes tasks marked pasted, and their calls get no files, no web search and no private numbers', async () => {
    const text = `Draft a reply to this: ${CANARY}`
    route = routed([part('cfo', 'TEST threads draft a reply')])
    seen.length = 0
    const res = await post({ text, pasted: [{ start: text.indexOf(CANARY), end: text.length }] })
    expect(res.status).toBe(200)
    pastedId = res.id!
    const tasks = await settled(res.id!)
    expect(tasks.map(t => [t.tainted, t.taint_kind])).toEqual([[true, 'pasted']])
    expect(work().length).toBeGreaterThan(0)
    for (const r of work()) {
      expect(r.grounded ?? false).toBe(false)
      expect(r.readPaths ?? []).toEqual([])
      expect(said(r)).not.toContain(GOAL)
      expect(said(r)).not.toContain('4242')
    }
    const thread = (await getThread(res.id!))!
    expect(thread.asks[0].tainted).toBe(true)
    expect(thread.asks[0].pasted.length).toBe(1)
  })

  it('a typed reply in that thread is yours, and its router call reads the earlier paste only as PASTED', async () => {
    route = routed([part('cmo', 'TEST threads send the short version')])
    seen.length = 0
    const res = await post({ text: 'Make it shorter', threadId: pastedId })
    expect(res.status).toBe(200)
    const tasks = await settled(res.id!)
    expect(tasks.map(t => t.tainted)).toEqual([false])
    const router = seen.filter(r => props(r).includes('record_question'))
    expect(router.length).toBe(1)
    expect(said(router[0])).not.toContain('PASTED-EMAIL')
    expect(said(router[0])).toContain(PASTED)
    // The parts get no thread at all: only their own task.
    for (const r of work()) expect(said(r)).not.toContain('PASTED-EMAIL')
    expect(earlierAskText({ text: `x ${CANARY}`, tainted: true, pasted: [] })).not.toContain('PASTED-EMAIL')
  })
})

describe('the thread page', () => {
  const at = (m: number) => new Date(Date.UTC(2099, 0, 1, 10, m)).toISOString()
  const task = (id: string, exec: string, status: string, extra: Partial<ThreadAsk['tasks'][number]> = {}) => ({
    id, directive_id: null, root_id: null, parent_id: null, exec, product_id: null, task: `TEST: ${exec} work`, status, origin: 'founder',
    result: null, result_summary: status === 'done' ? 'TEST: the result' : null, error_message: null, created_at: at(0), finished_at: null, ...extra,
  })
  const ask = (id: string, m: number, over: Partial<ThreadAsk>): ThreadAsk => ({
    id, text: `TEST: ask ${id}`, target_exec: null, clarify: null, status: 'routed', error_message: null, created_at: at(m),
    answer: null, outcome: null, thread_id: id === 'a1' ? null : 'a1', tainted: false,
    tasks: [], gaps: [], state: { word: 'Done', reason: null }, understanding: null, price: null, pasted: [], decisions: [], ...over,
  })

  it('renders Working, Needs you, Couldn’t do it and Done in one thread, top to bottom', () => {
    const asks: ThreadAsk[] = [
      ask('a1', 0, { tasks: [task('t1', 'cfo', 'done')], understanding: 'TEST: check the price', price: { calls: [2, 4], label: 'plan' }, outcome: 'TEST: CFO: Done — priced' }),
      ask('a2', 1, { tasks: [task('t2', 'cmo', 'running')], state: { word: 'Working', reason: null } }),
      ask('a3', 2, { status: 'needs_clarity', clarify: 'TEST: Which one?', state: { word: 'Needs you', reason: 'TEST: Which one?' },
        decisions: [{ id: '00000000-0000-0000-0000-0000000000c3', kind: 'clarify', question: 'TEST: Which one?', options: ['Tare', 'Crumple'], tainted: false }] }),
      ask('a4', 3, { status: 'unowned', state: { word: "Couldn't do it", reason: unownedText('write_code') } }),
      ask('a5', 4, { tainted: true, pasted: [{ start: 0, end: 5 }], tasks: [task('t5', 'cmo', 'done', { tainted: true, taint_kind: 'pasted' })] }),
      ask('a6', 5, { tainted: true, tasks: [task('t6', 'cx', 'done', { tainted: true, taint_kind: 'customer', outcome: 'Not passed on: “x” to CTO (marked)' })] }),
    ]
    const thread: Thread = { root: 'a1', asks, seat: threadSeat(asks) }
    const html = renderToStaticMarkup(createElement(ThreadView, { thread, products: new Map() }))
    const order = ['TEST: ask a1', 'TEST: ask a2', 'TEST: ask a3', 'TEST: ask a4', 'TEST: ask a5', 'TEST: ask a6'].map(t => html.indexOf(t))
    expect(order.every((v, i) => v >= 0 && (i === 0 || v > order[i - 1]))).toBe(true)
    for (const w of ['Working', 'Needs you', 'Couldn’t do it', 'Done']) expect(html).toContain(w)
    expect(html).toContain('About 2–4 AI calls when sent · uses your Claude plan')
    expect(html).toContain('TEST: check the price')
    expect(html).toContain('TEST: CFO: Done — priced')
    for (const o of ['Tare', 'Crumple']) expect(html).toMatch(new RegExp(`<button[^>]*>${o}</button>`))
    expect(html).toContain(unownedText('write_code'))
    expect(html).toContain(PASTED_WORK)
    expect(html).toContain(FROM_A_CUSTOMER)
    expect(html).toContain('Not passed on')
    // A reply goes to whoever did the last part.
    expect(thread.seat).toBe('cx')
    expect(html).toMatch(/Reply to [^<]+ in this thread/)
    expect(html).not.toMatch(/taint/i)
  })
})

/** An ask written straight to the database (no routing), for the list and thread readers. */
async function seedAsk(text: string, at: string, extra: Record<string, unknown> = {}): Promise<string> {
  const { data, error } = await db().from('directives').insert({ text, origin: 'founder', status: 'answered', answer: 'TEST', created_at: at, ...extra }).select('id').single()
  if (error) throw new Error(error.message)
  asks.push(data.id as string)
  return data.id as string
}

describe('review fixes', () => {
  it('an answer you paste to a question is marked as pasted, not as a customer’s, and only the answer is', async () => {
    const parent = await seedAsk('TEST threads which plan?', new Date().toISOString(), { status: 'needs_clarity', clarify: 'Which plan?', answer: null })
    route = routed([part('cfo', 'TEST threads price the starter plan')])
    const ANSWER = 'TEST threads PASTED-ANSWER: the starter plan'
    const res = await post({ text: ANSWER, answers: parent, pasted: [{ start: 0, end: ANSWER.length }] })
    expect(res.status).toBe(200)
    const { data: d } = await db().from('directives').select('text, tainted, pasted').eq('id', res.id!).single()
    expect(d!.tainted).toBe(true)
    expect(d!.pasted).toEqual([{ start: (d!.text as string).length - ANSWER.length, end: (d!.text as string).length }])
    const tasks = await settled(res.id!)
    expect(tasks.map(t => [t.tainted, t.taint_kind])).toEqual([[true, 'pasted']])
    const thread = (await getThread(res.id!))!
    const html = renderToStaticMarkup(createElement(ThreadView, { thread, products: new Map() }))
    expect(html).toContain(PASTED_WORK)
  })

  it('a gap from a marked ask is marked, and an older backup’s gaps take the mark back on restore', async () => {
    const text = 'Fix this: TEST threads PASTED-BUG in the login'
    route = { ...routed([part('cfo', 'TEST threads price the fix')]), unowned: { capability: 'write_code', why: 'TEST threads needs code' } }
    const res = await post({ text, pasted: [{ start: 10, end: text.length }] })
    await settled(res.id!)
    const { data: gaps } = await db().from('gaps').select('id, tainted').eq('directive_id', res.id!)
    expect(gaps!.map(g => g.tainted)).toEqual([true])
    // An older backup has no mark on its gaps: the restore backfill puts it back from the ask.
    await db().from('gaps').update({ tainted: false }).eq('id', gaps![0].id)
    const sql = (await import('postgres')).default(process.env.MARKOS_TEST_DB_URL!, { max: 1, onnotice: () => {} })
    try { await sql`select markos_restore_backfills()` } finally { await sql.end() }
    expect((await db().from('gaps').select('tainted').eq('id', gaps![0].id).single()).data!.tainted).toBe(true)
  })

  it('the router reads the latest asks of a long thread, and a follow-up stays with the latest seat', async () => {
    const t0 = Date.UTC(2098, 0, 1)
    const root = await seedAsk('TEST threads long thread 0', new Date(t0).toISOString())
    for (let i = 1; i <= THREAD_ASKS + 3; i++) await seedAsk(`TEST threads long thread ${i}`, new Date(t0 + i * 60_000).toISOString(), { thread_id: root })
    const last = await seedAsk('TEST threads long thread now', new Date(t0 + 99 * 60_000).toISOString(), { thread_id: root })
    const read = await threadAsks({ id: last, thread_id: root, created_at: new Date(t0 + 99 * 60_000).toISOString() })
    expect(read).toHaveLength(THREAD_ASKS)
    expect(read[0].text).toBe(`TEST threads long thread ${4}`)
    expect(read[read.length - 1].text).toBe(`TEST threads long thread ${THREAD_ASKS + 3}`)
  })

  it('Pause arriving while an ask is routed leaves its tasks queued and the ask routed, not failed', async () => {
    route = routed([part('cfo', 'TEST threads paused mid-route')])
    onRoute = () => setPausedFlag(true)
    try {
      const res = await post({ text: 'TEST threads paused mid-route' })
      await waitFor(async () => !isWaking(`directive:${res.id}`) && !isJobRunning(`directive:${res.id}`))
      const { data: d } = await db().from('directives').select('status').eq('id', res.id!).single()
      expect(d!.status).toBe('routed')
      expect((await tasksOf(res.id!)).map(t => t.status)).toEqual(['queued'])
      for (const t of await tasksOf(res.id!)) await db().from('tasks').update({ status: 'cancelled' }).eq('id', t.id)
    } finally {
      onRoute = null
      setPausedFlag(false)
    }
  })

  it('Asks lists threads by their latest activity, not by when they started', async () => {
    const old = await seedAsk('TEST threads old thread', new Date(Date.UTC(2099, 5, 1)).toISOString())
    await seedAsk('TEST threads newer thread', new Date(Date.UTC(2099, 5, 2)).toISOString())
    await seedAsk('TEST threads reply to the old one', new Date(Date.UTC(2099, 5, 3)).toISOString(), { thread_id: old })
    const [top] = await listThreads(1)
    expect(top).toMatchObject({ root: old, count: 2 })
  })

  it('a marked decision’s words, typed back into the Ask bar, still mark the ask', async () => {
    const QUESTION = 'TEST threads DECISION-CANARY should we refund every order placed last week?'
    const { data: dec } = await db().from('decisions').insert({ key: `brief:TEST-threads:${Date.now()}`, kind: 'brief', question: QUESTION, options: ['Yes'], recommendation: 0, tainted: true, created_at: new Date().toISOString() }).select('id').single()
    try {
      expect(await repeatsMarkedText([`About “${QUESTION}”: yes`])).toBe(true)
    } finally {
      await db().from('decisions').delete().eq('id', dec!.id)
    }
  })
})

