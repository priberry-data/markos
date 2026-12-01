import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { askPrice, labelFor } from '@/lib/company/price'
import { HANDOFFS, PARTS, TYPICAL, middleHalf, minutesText, priceText, sentPriceText, type AskPrice } from '@/lib/company/price-text'
import { MAX_PARTS } from '@/lib/company/router'
import { setClockForTests } from '@/lib/utils/clock'

// The Ask bar's line (Slice 3a-5): AI calls only, no minutes in 3a; a code bound until 5 asks
// have finished, then what they really took; and who pays, from every seat's model and search.

const T0 = Date.parse('2099-09-10T10:00:00Z')
const directives: string[] = []
const ollamaHost = process.env.OLLAMA_HOST

afterEach(() => {
  setClockForTests(null)
  if (ollamaHost === undefined) delete process.env.OLLAMA_HOST
  else process.env.OLLAMA_HOST = ollamaHost
})

afterAll(async () => {
  if (directives.length) {
    await db().from('run_events').delete().in('directive_id', directives)
    const { data: tasks } = await db().from('tasks').select('id').in('directive_id', directives)
    const taskIds = (tasks ?? []).map(t => t.id as string)
    await db().from('agent_runs').delete().in('directive_id', directives)
    if (taskIds.length) await db().from('agent_runs').delete().in('task_id', taskIds)
    await db().from('tasks').delete().in('directive_id', directives)
    await db().from('directives').delete().in('id', directives)
  }
})

const fresh: AskPrice = { calls: TYPICAL, minutes: null, label: 'unknown', measured: false }

describe('the words', () => {
  it('a fresh install shows calls only: a typical one-part ask, 2–4 AI calls, up to 3 tries each; never minutes', () => {
    const t = priceText(fresh)
    expect(t.line).toBe('A typical one-part ask: 2–4 AI calls, up to 3 tries each · price unknown')
    // No single "most it can take": a part's hand-offs can each gather and deliver too.
    expect(t.detail).toBe('Bigger asks take more: up to 5 parts, and each part can pass work to up to 3 teammates. Every call is tried up to 3 times.')
    expect(HANDOFFS).toBe(3)
    expect(PARTS).toBe(MAX_PARTS)
    for (const label of ['plan', 'local', 'priced', 'unknown'] as const) {
      const line = priceText({ ...fresh, label, usd: [0.02, 0.05] }).line
      expect(line).not.toMatch(/minute/i)
    }
    expect(priceText({ ...fresh, label: 'plan' }).line).toMatch(/uses your Claude plan$/)
    expect(priceText({ ...fresh, label: 'local' }).line).toMatch(/free on your computer$/)
    expect(priceText({ ...fresh, label: 'priced', usd: [0.02, 0.05] }).line).toMatch(/about \$0\.02–\$0\.05$/)
    expect(priceText({ calls: [3, 4], minutes: null, label: 'unknown', measured: true }).line).toBe('Usually 3–4 AI calls, up to 3 tries each · price unknown')
    expect(sentPriceText({ calls: [2, 4], label: 'plan' })).toBe('About 2–4 AI calls when sent · uses your Claude plan')
    expect(sentPriceText(null)).toBeNull()
    expect(sentPriceText({ calls: 'x' })).toBeNull()
    expect(middleHalf([2, 3, 3, 4, 5])).toEqual([3, 4])
  })

  it('askPrice on an install with no finished asks gives the code bound, and no minutes', async () => {
    setClockForTests(Date.parse('2097-01-01T10:00:00Z'))
    const p = await askPrice()
    expect(p).toMatchObject({ calls: TYPICAL, minutes: null, measured: false })
  })
})

describe('who pays', () => {
  it('plan only when every seat and search model is Claude Code; free only when all run on this computer', () => {
    const cc = { provider: 'claude-code' as const, model: 'sonnet' }
    expect(labelFor([cc, cc])).toBe('plan')
    // One seat on a priced provider: not "plan".
    expect(labelFor([cc, { provider: 'anthropic', model: 'claude-sonnet-5' }])).toBeNull()
    process.env.OLLAMA_HOST = 'http://127.0.0.1:11434'
    expect(labelFor([{ provider: 'ollama', model: 'qwen3:8b' }])).toBe('local')
    // A search on Claude Code isn't free on this computer.
    expect(labelFor([{ provider: 'ollama', model: 'qwen3:8b' }, cc])).toBeNull()
    // Ollama on another machine: not "free on your computer".
    process.env.OLLAMA_HOST = 'http://192.168.1.20:11434'
    expect(labelFor([{ provider: 'ollama', model: 'qwen3:8b' }])).toBeNull()
    expect(labelFor([])).toBeNull()
  })
})

describe('after 5 finished asks', () => {
  /** A finished ask: a routing call in its Chief of Staff run, and `taskCalls` in its one part, plus one failed try. */
  async function finishedAsk(n: number, taskCalls: number, opts: { provider?: string; model?: string; cost?: number } = {}) {
    const at = new Date(T0 - (10 - n) * 3600_000).toISOString()
    const { data: d, error } = await db().from('directives').insert({ text: `TEST: price ask ${n}`, status: 'routed', origin: 'founder', outcome: 'TEST: done', created_at: at }).select('id').single()
    if (error) throw error
    directives.push(d.id as string)
    const { data: t } = await db().from('tasks').insert({ exec: 'cmo', task: `TEST: price part ${n}`, origin: 'founder', directive_id: d.id, status: 'done', created_at: at }).select('id').single()
    const runs = await db().from('agent_runs').insert([
      { run_type: 'seat:chief_of_staff', seat: 'chief_of_staff', directive_id: d.id, status: 'completed' },
      { run_type: 'seat:cmo', seat: 'cmo', task_id: t!.id, status: 'completed' },
    ]).select('id, seat')
    if (runs.error) throw runs.error
    const route = runs.data!.find(r => r.seat === 'chief_of_staff')!.id
    const work = runs.data!.find(r => r.seat === 'cmo')!.id
    const call = (run: string, purpose: string, status = 'ok') => ({ run_id: run, agent: 'cmo', purpose, provider: opts.provider ?? 'gemini', model: opts.model ?? 'TEST-unpriced-model', cost_usd: opts.cost ?? 0, status })
    const { error: ce } = await db().from('llm_calls').insert([
      call(route, 'route'),
      ...Array.from({ length: taskCalls }, () => call(work, 'task')),
      // A failed try is not a call.
      call(work, 'task', 'error'),
    ])
    if (ce) throw ce
  }

  it('the band comes from successful calls only, the route call counted; an unpriced AI stays "price unknown"', async () => {
    setClockForTests(T0)
    // 2, 3, 3, 4, 5 calls (route + part).
    for (const [n, k] of [[1, 1], [2, 2], [3, 2], [4, 3], [5, 4]]) await finishedAsk(n, k)
    const p = await askPrice()
    expect(p).toMatchObject({ calls: [3, 4], measured: true, label: 'unknown', minutes: null })
    expect(priceText(p).line).toBe('Usually 3–4 AI calls, up to 3 tries each · price unknown')
  })

  it('priced calls give "about $a–$b" once 5 priced asks have finished', async () => {
    setClockForTests(T0 + 86400_000)
    for (const [n, cost] of [[11, 0.01], [12, 0.02], [13, 0.02], [14, 0.03], [15, 0.04]]) {
      await finishedAsk(n, 1, { provider: 'anthropic', model: 'claude-sonnet-5', cost })
    }
    const p = await askPrice()
    expect(p.label).toBe('priced')
    // Each ask: two priced calls (route + part) at `cost` each.
    expect(p.usd).toEqual([0.04, 0.06])
  })
})

describe('Slice 3b-3: minutes, and calls from call events', () => {
  const T1 = T0 + 60 * 86400_000
  /** A finished ask whose call events say what it took (stamped with the ask, as call.ts does). */
  async function eventAsk(n: number, events: Array<{ runMs: number; queueMs: number; tries?: number; cost?: number }>) {
    const at = new Date(T1 - (10 - n) * 3600_000).toISOString()
    const { data: d, error } = await db().from('directives').insert({ text: `TEST: price events ask ${n}`, status: 'routed', origin: 'founder', outcome: 'TEST: done', created_at: at }).select('id').single()
    if (error) throw error
    directives.push(d.id as string)
    const { error: ee } = await db().from('run_events').insert(events.map(e => ({
      at, kind: 'call', seat: 'cmo', directive_id: d.id,
      data: { outcome: 'ok', tries: e.tries ?? 1, queue_ms: e.queueMs, run_ms: e.runMs, cost_usd: e.cost ?? 0, priced: false, provider: 'gemini', model: 'TEST-unpriced-model' },
    })))
    if (ee) throw ee
  }

  it('minutes leave out the wait for a turn, and a call that took 3 tries is one call', async () => {
    setClockForTests(T1)
    for (const n of [1, 2, 3, 4, 5]) {
      // Each ask: two calls of 30 s, one after 3 tries; the last ask also waited 20 minutes for a turn.
      await eventAsk(n, [{ runMs: 30_000, queueMs: n === 5 ? 20 * 60_000 : 0, tries: 3 }, { runMs: 30_000, queueMs: 0 }])
    }
    const p = await askPrice()
    expect(p.calls).toEqual([2, 2])
    expect(p.minutes).toEqual([1, 1])
    expect(p.measured).toBe(true)
    expect(priceText(p).line).toBe('Usually 2 AI calls, up to 3 tries each · about 1 min of AI time · price unknown')
  })

  it('no minutes until 5 finished asks have call events', async () => {
    setClockForTests(T1 + 40 * 86400_000)
    for (const n of [11, 12, 13, 14]) await eventAsk(n, [{ runMs: 30_000, queueMs: 0 }])
    const p = await askPrice()
    expect(p.minutes).toBeNull()
  })

  it('the words for minutes', () => {
    expect(minutesText([0.2, 0.4])).toBe('under a minute of AI time')
    expect(minutesText([0.6, 3.4])).toBe('about 1–3 min of AI time')
    expect(minutesText([2, 2])).toBe('about 2 min of AI time')
  })
})

describe('Slice 4a-1: the one rule for "on this computer"', () => {
  it('a cloud Ollama model and an Ollama elsewhere on the network are never "free on your computer"', () => {
    process.env.OLLAMA_HOST = 'http://127.0.0.1:11434'
    expect(labelFor([{ provider: 'ollama', model: 'gpt-oss:120b-cloud' }])).toBeNull()
    process.env.OLLAMA_HOST = 'http://192.168.1.20:11434'
    expect(labelFor([{ provider: 'ollama', model: 'qwen3:8b' }])).toBeNull()
    delete process.env.OLLAMA_HOST
  })
})
