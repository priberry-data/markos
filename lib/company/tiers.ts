// Effort tiers (Slice 4a-7): how many AI calls one part of an ask may make. The router writes
// tasks.tier for every part; an older task (null) is standard.
//   quick: one deliver call, with no web search or file reading first.
//   standard: 6 calls. deep: 12.
// On a model on this computer, where each call can take minutes: 1, 2 and 4.

export type Tier = 'quick' | 'standard' | 'deep'

export const TIER_ATTEMPTS: Record<Tier, number> = { quick: 1, standard: 6, deep: 12 }
export const LOCAL_TIER_ATTEMPTS: Record<Tier, number> = { quick: 1, standard: 2, deep: 4 }

/** The tier a task runs at. A Data part can't answer in one call (it plans its queries, then reads them), so quick runs as standard. */
export function tierOf(task: { tier?: string | null; exec?: string }): Tier {
  const t: Tier = task.tier === 'quick' || task.tier === 'deep' ? task.tier : 'standard'
  return t === 'quick' && task.exec === 'data' ? 'standard' : t
}

/** The AI calls a task at this tier may make. `local`: its model runs on this computer. */
export function tierAttempts(tier: Tier, local: boolean): number {
  return (local ? LOCAL_TIER_ATTEMPTS : TIER_ATTEMPTS)[tier]
}

/**
 * The router's tier, made safe: a part that needs the web or files is never quick (quick reads
 * neither), and a marked part (pasted or customer text) is never deep (review 4a): text pasted into
 * an ask can't buy itself twice the calls.
 */
export function routedTier(tier: Tier, needs: readonly string[], marked = false): Tier {
  if (marked && tier === 'deep') return 'standard'
  return tier === 'quick' && needs.some(n => n === 'web' || n === 'files') ? 'standard' : tier
}
