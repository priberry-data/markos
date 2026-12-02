import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import type { ProviderRequest } from '@/lib/llm/types'
import type { RouterOutput } from '@/lib/engine/schemas'
import { PASTED } from '@/lib/company/marks'
import { submitAsk } from '@/lib/company/router'
import { eventText } from '@/lib/ui/ask-events'
import { getThread } from '@/lib/ui/asks'
import { ThreadView } from '@/components/asks/thread'
import { isJobRunning } from '@/lib/utils/jobs'
import { resetControls } from './controls-helpers'
import { TASK } from './work-helpers'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {}, back: () => {}, prefetch: () => {} }),
  usePathname: () => '/asks',
  useSearchParams: () => new URLSearchParams(),
}))

// Slice 3b-3: an ask's page lists what happened, in order: how it was routed, each AI call (seat,
// AI time, cost), each status change, hand-offs that weren't passed on, and your clicks.

const started = new Date(Date.now() - 1000).toISOString()
const asks: string[] = []
const props = (req: ProviderRequest) => Object.keys((req.jsonSchema?.properties ?? {}) as object)
let route: RouterOutput

function fake(req: ProviderRequest) {
  if (props(req).includes('record_question')) return { text: JSON.stringify(route) }
  if (props(req).includes('deliverable')) return { text: JSON.stringify(TASK) }
  return { text: 'notes' }
}

async function idle(job: string) {
  for (let i = 0; i < 300 && isJobRunning(job); i++) await new Promise(r => setTimeout(r, 50))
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

beforeAll(async () => { await resetControls(); setFakeHandler(fake) })
afterEach(() => setFakeHandler(fake))
afterAll(async () => {
  await db().from('decisions').delete().in('kind', ['hire', 'trial']) // 6a-3: gaps and typed asks can make hire cards
  await db().from('tasks').delete().like('task', 'TEST: events%')
  if (asks.length) await db().from('directives').delete().in('id', asks)
  await db().from('agent_runs').delete().like('run_type', 'seat:%').gte('started_at', started)
})

describe('an ask\'s What happened', () => {
  it('lists the routing, every call and every status change, in order', async () => {
    route = {
      kind: 'route', understanding: 'TEST', record_question: false, clarify: null, unowned: null,
      parts: [{ seat: 'cmo', product: null, task: 'TEST: events write the post', why: 'x', priority: 'normal', due: null, tier: 'standard', checks: ['It is done'], needs: [] }],
    }
    const id = await submitAsk({ text: 'TEST: events write a post', origin: 'founder' })
    asks.push(id)
    await idle(`directive:${id}`)
    // Every task done, and its 'done' status event written too: the event is recorded just after the
    // task row changes, so reading the thread on the status alone can miss "Marketing: Done".
    await waitFor(async () => {
      const { data } = await db().from('tasks').select('id, status').eq('directive_id', id)
      if (!(data ?? []).length || !(data ?? []).every(t => t.status === 'done')) return false
      const { data: done } = await db().from('run_events').select('task_id').eq('kind', 'status').eq('data->>to', 'done').in('task_id', data!.map(t => t.id))
      return new Set((done ?? []).map(e => e.task_id)).size === data!.length
    })
    const thread = await getThread(id)
    const lines = thread!.asks[0].events!.map(e => e.text)
    const at = (re: RegExp) => lines.findIndex(l => re.test(l))
    // The routing call, then the routing, then the part: started, its calls, review, Done.
    expect(at(/^Chief of Staff · an AI call/)).toBeGreaterThanOrEqual(0)
    expect(at(/^Your Chief of Staff passed it to Marketing$/)).toBeGreaterThan(at(/^Chief of Staff · an AI call/))
    expect(at(/^Marketing started$/)).toBeGreaterThan(at(/^Your Chief of Staff passed it to Marketing$/))
    expect(at(/^Marketing · an AI call/)).toBeGreaterThan(at(/^Marketing started$/))
    expect(at(/^Marketing: Done$/)).toBeGreaterThan(at(/^Marketing · an AI call/))
    // Every call and status change is there: one line per call event and per status event.
    const { data: tasks } = await db().from('tasks').select('id').eq('directive_id', id)
    const { count: calls } = await db().from('run_events').select('id', { count: 'exact', head: true }).eq('kind', 'call')
      .or(`directive_id.eq.${id},task_id.in.(${tasks!.map(t => t.id).join(',')})`)
    const { count: moves } = await db().from('run_events').select('id', { count: 'exact', head: true }).eq('kind', 'status').in('task_id', tasks!.map(t => t.id))
    expect(lines.filter(l => / · an AI call/.test(l))).toHaveLength(calls!)
    expect(lines.filter(l => /^Marketing( started|: )/.test(l))).toHaveLength(moves!)
    // Times are in order.
    const ats = thread!.asks[0].events!.map(e => Date.parse(e.at))
    expect(ats).toEqual([...ats].sort((a, b) => a - b))
    // And on the page.
    const html = renderToStaticMarkup(createElement(ThreadView, { thread: thread!, products: new Map() }))
    expect(html).toContain('What happened')
    expect(html).toContain('Your Chief of Staff passed it to Marketing')
  })
})

describe('each event in plain words', () => {
  it('calls, status changes, hand-offs, clicks', () => {
    expect(eventText({ kind: 'call', seat: 'cto', data: { tries: 2, run_ms: 42_000, outcome: 'cap:minutes' } }, 'about $0.02'))
      .toBe('Engineering · an AI call (2 tries) · 42 s of AI time · about $0.02 · stopped at its time limit')
    expect(eventText({ kind: 'status', seat: 'cfo', data: { to: 'cannot_do' } })).toBe('Money: Couldn\'t do it')
    expect(eventText({ kind: 'note', seat: 'cto', data: { about: 'refused', seats: ['cmo'], text: PASTED, reason: 'from pasted text' } }))
      .toBe(`Not passed on to Marketing: “${PASTED}” (from pasted text)`)
    // A 3b-3 row (before notes had `about`) still reads the same.
    expect(eventText({ kind: 'note', seat: 'cto', data: { to: 'cmo', task: PASTED, reason: 'from pasted text' } }))
      .toBe(`Not passed on to Marketing: “${PASTED}” (from pasted text)`)
    // What the team room used to show (3b-4).
    expect(eventText({ kind: 'note', seat: 'cto', data: { about: 'handoff', seats: ['cmo'], text: 'Announce it' } })).toBe('Engineering passed on to Marketing: “Announce it”')
    expect(eventText({ kind: 'note', seat: 'cmo', data: { about: 'done', text: 'Wrote the post.' } })).toBe('Marketing finished: Wrote the post.')
    expect(eventText({ kind: 'note', seat: 'cmo', data: { about: 'failed', text: 'Couldn’t finish “x”: no access' } })).toBe('Marketing · Couldn’t finish “x”: no access')
    expect(eventText({ kind: 'founder', seat: null, data: { decision: 'gap', answer: 'declined' } })).toBe('You said No to a part no one on the team can do')
    expect(eventText({ kind: 'action', seat: 'chief_of_staff', data: { action: 'route', seats: ['cto', 'cmo'], gaps: ['write_code'] } }))
      .toBe('Your Chief of Staff passed it to Engineering, Marketing · 1 part no one on the team can do')
    expect(eventText({ kind: 'action', seat: 'chief_of_staff', data: { action: 'clarify' } })).toBe('Your Chief of Staff asked you one question first')
  })
})
