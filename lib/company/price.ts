// What an ask takes, shown in the Ask bar before you send (Slice 3a-5, gap B). Server only, no
// AI call: the call count is a bound from code until 5 asks have finished, then the middle half
// of what finished asks really took. The label says who pays, from every active seat's model
// and the AI that would do its web searches. No minutes in 3a. The words: ./price-text.ts.
import { db } from '@/lib/db'
import { searchModelFor } from '@/lib/llm'
import { compatConnection, ollamaUrl } from '@/lib/llm/connection'
import { modelFor } from '@/lib/llm/models'
import { isLocalUrl } from '@/lib/llm/presets'
import type { ModelRef } from '@/lib/llm/types'
import { seatRuns } from '@/lib/engine/runs'
import { nowMs } from '@/lib/utils/clock'
import { activeSeats } from './seats'
import { priceUnknown } from './spend'
import { MEASURE_AFTER, TYPICAL, middleHalf, type AskPrice } from './price-text'

export { priceText, type AskPrice } from './price-text'

/** The latest finished asks it reads, from the last 30 days. */
const SAMPLE = 50
const WINDOW_DAYS = 30

/** On this computer: Ollama or an OpenAI-compatible server on a loopback host, never one elsewhere. */
function onThisComputer(ref: ModelRef): boolean {
  if (ref.provider === 'ollama') return isLocalUrl(ollamaUrl())
  if (ref.provider !== 'openai-compat') return false
  const c = compatConnection()
  return !!c && isLocalUrl(c.baseUrl)
}

/** Who pays, from the models every active seat runs on and searches with. */
export function labelFor(refs: ModelRef[]): 'plan' | 'local' | null {
  if (!refs.length) return null
  if (refs.every(r => r.provider === 'claude-code')) return 'plan'
  if (refs.every(onThisComputer)) return 'local'
  return null
}

interface CallRow { run_id: string | null; provider: string; model: string; cost_usd: number | string | null; status: string }

/** Successful calls and their cost per finished ask, from its seat runs: the router's and record calls, every part's and every hand-off's. */
async function finishedAsks(): Promise<Array<{ calls: number; usd: number; priced: boolean }>> {
  const supabase = db()
  const now = nowMs()
  const { data: asks } = await supabase.from('directives').select('id')
    .or('status.eq.answered,outcome.not.is.null')
    .gte('created_at', new Date(now - WINDOW_DAYS * 86400_000).toISOString()).lte('created_at', new Date(now).toISOString())
    .order('created_at', { ascending: false }).limit(SAMPLE)
  const ids = (asks ?? []).map(a => a.id as string)
  if (ids.length < MEASURE_AFTER) return []
  const { data: roots } = await supabase.from('tasks').select('id, directive_id').in('directive_id', ids)
  const rootIds = (roots ?? []).map(t => t.id as string)
  const { data: kids } = rootIds.length ? await supabase.from('tasks').select('id, root_id').in('root_id', rootIds) : { data: [] }
  const askOfTask = new Map<string, string>()
  for (const t of roots ?? []) askOfTask.set(t.id as string, t.directive_id as string)
  for (const t of kids ?? []) { const a = askOfTask.get(t.root_id as string); if (a) askOfTask.set(t.id as string, a) }
  const taskIds = [...askOfTask.keys()]
  const [{ data: byAsk }, { data: byTask }] = await Promise.all([
    seatRuns(supabase.from('agent_runs').select('id, directive_id').in('directive_id', ids)),
    taskIds.length ? seatRuns(supabase.from('agent_runs').select('id, task_id').in('task_id', taskIds)) : Promise.resolve({ data: [] as Array<{ id: string; task_id: string }> }),
  ])
  const askOfRun = new Map<string, string>()
  for (const r of byAsk ?? []) askOfRun.set(r.id as string, r.directive_id as string)
  for (const r of byTask ?? []) { const a = askOfTask.get(r.task_id as string); if (a) askOfRun.set(r.id as string, a) }
  const runIds = [...askOfRun.keys()]
  const { data: calls } = runIds.length
    ? await supabase.from('llm_calls').select('run_id, provider, model, cost_usd, status').in('run_id', runIds).eq('status', 'ok')
    : { data: [] as CallRow[] }
  const per = new Map<string, { calls: number; usd: number; priced: boolean }>()
  for (const c of (calls ?? []) as CallRow[]) {
    const a = c.run_id ? askOfRun.get(c.run_id) : undefined
    if (!a) continue
    const p = per.get(a) ?? { calls: 0, usd: 0, priced: true }
    p.calls++
    p.usd += Number(c.cost_usd ?? 0)
    if (priceUnknown(c)) p.priced = false
    per.set(a, p)
  }
  // An ask with no successful call (say, routing failed) took nothing to count.
  return [...per.values()].filter(p => p.calls > 0)
}

/** Server only; no AI call. Call applyModelSettings() first so seat models are current. */
export async function askPrice(): Promise<AskPrice> {
  const seats = await activeSeats()
  const refs = seats.flatMap(s => [modelFor(s.runs_as), searchModelFor(s.runs_as)].filter((r): r is ModelRef => !!r))
  const asks = await finishedAsks().catch(() => [])
  const measured = asks.length >= MEASURE_AFTER
  const calls = measured ? middleHalf(asks.map(a => a.calls)) : TYPICAL
  const who = labelFor(refs)
  if (who) return { calls, minutes: null, label: who, measured }
  const priced = asks.filter(a => a.priced)
  if (priced.length >= MEASURE_AFTER) return { calls, minutes: null, label: 'priced', usd: middleHalf(priced.map(a => a.usd)), measured }
  return { calls, minutes: null, label: 'unknown', measured }
}

