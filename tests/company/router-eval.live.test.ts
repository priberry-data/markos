// The router's real accuracy: a MANUAL run, never CI (scripts/router-eval.mjs starts it). Skipped
// unless MARKOS_ROUTER_EVAL names a model, e.g. claude-code:sonnet or ollama:qwen3:8b. It sends
// each of the 30 asks in router-eval.json through the routing call and the code rules after it
// (decide), and scores the result against each case's `expect`. No task runs and nothing is
// written to the database. This test process keeps its own MarkOS folder (tests/setup-env.ts),
// so only an AI that needs no saved key here (Claude Code, Ollama) can be scored this way.
// Nothing public may cite the score.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, it } from 'vitest'
import { configureAccounting, generateObject } from '@/lib/llm'
import { setModelOverrides } from '@/lib/llm/models'
import { RouterSchema, type RouterOutput } from '@/lib/engine/schemas'
import { askBlock, decide, routerSystem, type Routed } from '@/lib/company/router'
import { toRegistry } from '@/lib/company/registry'
import { isTaskSeat, listSeats } from '@/lib/company/seats'

const model = process.env.MARKOS_ROUTER_EVAL
interface EvalCase { id: number; ask: string; after?: number; expect: { kind: string; owners: string[]; capability: string | null } }
const CASES = (JSON.parse(fs.readFileSync(path.join(__dirname, 'router-eval.json'), 'utf8')) as { cases: EvalCase[] }).cases

/** Did the router decide what the case expects? */
function scored(r: Routed, e: EvalCase['expect']): boolean {
  const seats = [...new Set(r.parts.map(p => p.seat))].sort()
  const owners = [...e.owners].sort()
  const hasCap = !e.capability || r.gaps.some(g => g.capability === e.capability)
  switch (e.kind) {
    case 'record': return r.kind === 'route' && r.records && r.parts.length === 0
    case 'clarify': return r.kind === 'clarify'
    case 'unowned': return r.kind === 'unowned' && hasCap
    default: return r.kind === 'route' && JSON.stringify(seats) === JSON.stringify(owners) && hasCap
  }
}

const saved = process.env.MARKOS_FORCE_MODEL

describe.skipIf(!model)('router accuracy on a real AI (manual)', () => {
  beforeAll(() => {
    delete process.env.MARKOS_FORCE_MODEL
    configureAccounting({ record: async () => {}, lookupSpent: async () => 0 })
    setModelOverrides({ _default: model! })
  })
  afterAll(() => {
    setModelOverrides({})
    if (saved !== undefined) process.env.MARKOS_FORCE_MODEL = saved
  })

  it('scores the 30 cases', async () => {
    const seats = await listSeats()
    const reg = toRegistry(seats)
    const taskSeatKeys = seats.filter(s => isTaskSeat(seats, s.key)).map(s => s.key)
    const results: Array<{ id: number; ok: boolean; kind: string; seats: string[]; gaps: string[]; error?: string }> = []
    for (const c of CASES) {
      const earlier = c.after ? CASES.find(x => x.id === c.after) : undefined
      const thread = earlier ? `THE CONVERSATION SO FAR (earlier asks in this thread, oldest first):\n- The founder asked: """${earlier.ask}"""\n\nThis follows up on work by ${earlier.expect.owners.join(', ')}.\n` : ''
      try {
        const { data } = await generateObject<RouterOutput>({ agent: 'chief_of_staff' }, {
          system: routerSystem(reg, taskSeatKeys),
          prompt: `PRODUCTS:\n- Lumen Forms: an online form builder\n- Harbor CRM: a small-team CRM\n\n${thread}${askBlock({ text: c.ask, tainted: false, pasted: [], target_exec: null }, '2026-12-14')}`,
          schema: RouterSchema,
          purpose: 'route',
        })
        const r = decide(data, { tainted: false, reg, taskSeatKeys, follow: earlier?.expect.owners.length === 1 ? earlier.expect.owners : undefined })
        results.push({ id: c.id, ok: scored(r, c.expect), kind: r.kind, seats: r.parts.map(p => p.seat), gaps: r.gaps.map(g => g.capability) })
      } catch (err) {
        results.push({ id: c.id, ok: false, kind: 'error', seats: [], gaps: [], error: (err as Error).message.slice(0, 200) })
      }
    }
    const out = process.env.MARKOS_ROUTER_EVAL_OUT
    if (out) fs.writeFileSync(out, JSON.stringify({ model, passed: results.filter(r => r.ok).length, total: results.length, results }, null, 2))
  }, 3_600_000)
})
