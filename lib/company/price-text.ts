// What the Ask bar says an ask takes (Slice 3a-5, gap B): pure text, no database, so pages and
// tests can use it. The numbers come from lib/company/price.ts askPrice(). Minutes appear from
// Slice 3b-3, once 5 finished asks have call events (AI time without the wait for a turn).

export type PriceLabel = 'plan' | 'local' | 'priced' | 'unknown'

export interface AskPrice {
  /** AI calls for a typical ask: [low, high]. */
  calls: [number, number]
  /** Minutes of AI time for a typical ask, [low, high], from call events (3b-3); null until 5 finished asks have them. */
  minutes: [number, number] | null
  label: PriceLabel
  /** Dollars [low, high], only when label is 'priced'. */
  usd?: [number, number]
  /** True once the band comes from finished asks rather than the code bound. */
  measured: boolean
}

/** The most parts one ask is split into (lib/company/router.ts MAX_PARTS). */
export const PARTS = 5
/** One routing call, then per part one deliver call and up to two gather calls (a Data part makes 2 or 3). */
export const ROUTE_CALLS = 1
export const PART_CALLS = 3
export const TRIES = 3
/** A typical one-part ask, by the code bound. */
export const TYPICAL: [number, number] = [ROUTE_CALLS + 1, ROUTE_CALLS + PART_CALLS]
/** The most teammates one part can pass work to (lib/engine/execs/tasks.ts: handoffs.slice(0, 3)). */
export const HANDOFFS = 3
/** Finished asks needed before the band (or a dollar range) comes from real ones. */
export const MEASURE_AFTER = 5

/** The 25th and 75th percentile of some numbers (nearest rank). */
export function middleHalf(values: number[]): [number, number] {
  const v = [...values].sort((a, b) => a - b)
  const at = (p: number) => v[Math.min(v.length - 1, Math.max(0, Math.ceil(p * v.length) - 1))]
  return [at(0.25), at(0.75)]
}

const dollars = (n: number) => (n < 0.01 ? '<$0.01' : `$${n < 10 ? n.toFixed(2) : n.toFixed(0)}`)

/** The Ask bar's line, and its tooltip. Pure. */
const band = ([lo, hi]: [number, number]) => (lo === hi ? `${lo}` : `${lo}–${hi}`)

/** Who pays, in words. */
export function whoPays(label: string, usd?: [number, number] | null): string {
  if (label === 'plan') return 'uses your Claude plan'
  if (label === 'local') return 'free on your computer'
  if (label === 'priced' && usd) return `about ${usd[0] === usd[1] ? dollars(usd[0]) : `${dollars(usd[0])}–${dollars(usd[1])}`}`
  return 'price unknown'
}

/** "about 2–4 min of AI time"; "under a minute of AI time" when even the high end rounds to 0. */
export function minutesText([lo, hi]: [number, number]): string {
  const l = Math.round(lo)
  const h = Math.max(l, Math.round(hi))
  if (h < 1) return 'under a minute of AI time'
  return `about ${band([Math.max(1, l), h])} min of AI time`
}

/** The Ask bar's line, and its tooltip. Pure. */
export function priceText(p: AskPrice): { line: string; detail: string } {
  const calls = p.measured
    ? `Usually ${band(p.calls)} AI call${p.calls[1] === 1 ? '' : 's'}, up to ${TRIES} tries each`
    : `A typical one-part ask: ${band(p.calls)} AI calls, up to ${TRIES} tries each`
  return {
    line: `${calls}${p.minutes ? ` · ${minutesText(p.minutes)}` : ''} · ${whoPays(p.label, p.usd)}`,
    detail: `Bigger asks take more: up to ${PARTS} parts, and each part can pass work to up to ${HANDOFFS} teammates. Every call is tried up to ${TRIES} times.`,
  }
}

/** What an ask's page says it showed when it was sent (directives.price). */
export function sentPriceText(p: { calls?: unknown; label?: unknown; usd?: unknown } | null | undefined): string | null {
  const calls = Array.isArray(p?.calls) && p.calls.length === 2 && p.calls.every(n => Number.isFinite(n)) ? p.calls as [number, number] : null
  if (!calls) return null
  const usd = Array.isArray(p?.usd) && p.usd.length === 2 ? p.usd as [number, number] : null
  return `About ${band(calls)} AI calls when sent · ${whoPays(String(p?.label ?? ''), usd)}`
}
