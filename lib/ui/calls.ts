// AI calls as Today and What happened count them: by time window (llm_calls has no night or
// step id, and lib/llm is frozen), so every figure is shown with "≈".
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
    local: isLocalModel({ provider: r.provider as never }),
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

/** "≈ 18 AI calls". */
export function callsLabel(n: number): string {
  return `≈ ${n} AI call${n === 1 ? '' : 's'}`
}
