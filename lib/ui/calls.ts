// AI calls as Today and What happened count them. A night from before Slice 3b has only
// llm_calls rows (no night or step id, and lib/llm is frozen), counted by time window and shown
// with "≈". From 3b every guarded call writes a call event carrying its night (call.ts), so a
// night with events is counted from them, exactly.
import { isLocalModel, priceUnknown, spendLabel } from '@/lib/company/spend'

/** An llm_calls row, tagged once with what the live AI settings say about it. */
export interface CallRow {
  provider: string
  model: string
  cost_usd: number | string | null
  status: string | null
  created_at: string
  /** On this computer or the local network: no bill. */
  local: boolean
  /** Answered at $0 on a model MarkOS can't price. */
  unknown: boolean
}

export const CALL_COLS = 'provider, model, cost_usd, status, created_at'

/** Tags raw llm_calls rows. Not pure (it reads the AI connection), so pages call it, never the pure views. */
export function tagCalls(rows: Array<Omit<CallRow, 'local' | 'unknown'>> | null | undefined): CallRow[] {
  return (rows ?? []).map(r => ({
    ...r,
    local: isLocalModel({ provider: r.provider as never, model: r.model }),
    unknown: priceUnknown({ provider: r.provider, model: r.model, cost_usd: r.cost_usd, status: r.status }),
  }))
}

/** Calls made in [start, end): half-open, so a call never lands in two windows. */
export function callsIn(calls: CallRow[], start: number, end: number): CallRow[] {
  return calls.filter(c => { const t = Date.parse(c.created_at); return t >= start && t < end })
}

/**
 * What these calls cost, in the founder's words: "uses your Claude plan", "free on your
 * computer", or a dollar figure that names calls MarkOS can't price. Null for no calls.
 */
export function costLabel(calls: CallRow[]): string | null {
  if (!calls.length) return null
  if (calls.every(c => c.provider === 'claude-code')) return 'uses your Claude plan'
  if (calls.every(c => c.local)) return 'free on your computer'
  let usd = 0
  let unknownCalls = 0
  for (const c of calls) {
    if (c.unknown) unknownCalls++
    else usd += Number(c.cost_usd ?? 0)
  }
  return spendLabel({ usd, unknownCalls })
}

/** "≈ 18 AI calls" counted by time window, or "18 AI calls" counted from call events (exact). */
export function callsLabel(n: number, exact = false): string {
  return `${exact ? '' : '≈ '}${n} AI call${n === 1 ? '' : 's'}`
}

/** "40 s of AI time" / "3 min of AI time": run time without the wait for a turn. Null for none. */
export function runTimeLabel(ms: number): string | null {
  if (!(ms > 0)) return null
  if (ms < 60_000) return `${Math.max(1, Math.round(ms / 1000))} s of AI time`
  return `${Math.round(ms / 60_000)} min of AI time`
}

/**
 * A call event (lib/company/events.ts) as a call row, for counting and pricing a night exactly:
 * one row per guarded call (its tries are one call), with its seat and run time.
 */
export interface EventCall extends CallRow { seat: string | null; runMs: number }

/** Tags call events like llm_calls rows. Not pure (it reads the AI connection), like tagCalls. */
export function tagEventCalls(rows: Array<{ at: string; seat: string | null; data: Record<string, unknown> | null }> | null | undefined): EventCall[] {
  // A guarded call that never reached the AI (stopped by a cap or Pause first) isn't counted.
  return (rows ?? []).filter(r => Number((r.data ?? {}).tries ?? 1) > 0).map(r => {
    const d = r.data ?? {}
    const [tagged] = tagCalls([{
      provider: String(d.provider ?? ''), model: String(d.model ?? ''), cost_usd: Number(d.cost_usd ?? 0),
      status: d.outcome === 'ok' ? 'ok' : 'error', created_at: r.at,
    }])
    return { ...tagged, unknown: tagged.unknown || d.priced === false, seat: r.seat, runMs: Math.max(0, Number(d.run_ms ?? 0)) }
  })
}
