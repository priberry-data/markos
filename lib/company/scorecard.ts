// The scorecard (Slice 6a-5, D84; SLICE5 D53): numbers to watch each week, for a product with its
// database connected.
//
//   draftScorecard   in the night's Data step, once per product: Analytics drafts up to 5 rows in
//                    ONE AI call. A row whose SQL fails the read-only check (data.ts checkQuery) or
//                    doesn't return a number is never saved. The drafts wait as one card in Needs you.
//                    A draft with nothing usable leaves one 'none' marker row, so no new draft (and no
//                    AI call) is made each night; the marker is never shown, approved or rerun.
//   approveScorecard your click on Approve: approved_at. Nothing reruns before it.
//   declineScorecard your click on No: the drafts stay out of sight and no new draft is made.
//   rerunScorecards  each full night, code reruns every approved row's saved SQL through data.ts's
//                    READ ONLY transaction at 0 AI calls, and keeps the last value.
//   scorecardExceptions  pure: the rows past their watch-out line, for the Monday page.
//
// Only numbers reach the page: a row's label is the model's few words, never a customer's text,
// and a query's rows are reduced to one number.
import { db } from '@/lib/db'
import { nowIso } from '@/lib/utils/clock'
import { hideSecrets } from './secret-scan'

export const SCORECARD_MAX = 5

/** Which outside service a connector row's metric is read from. */
// Which service a connector row reads (7c-3: Plausible too), said outright for each: a metric no
// service names is left out, never read from Stripe by default.
const connectorSource = (metric: string): 'github' | 'stripe' | 'plausible' | null => {
  const m = String(metric)
  return m.startsWith('github_') ? 'github' : m.startsWith('stripe_') ? 'stripe' : m.startsWith('plausible_') ? 'plausible' : null
}
const SERVICE_NAMES = { github: 'GitHub', stripe: 'Stripe', plausible: 'Plausible' } as const

/** A number from a query's first row's first column, or null. */
export function firstNumber(rows: Record<string, unknown>[]): number | null {
  const row = rows[0]
  if (!row) return null
  const v = Object.values(row)[0]
  const n = typeof v === 'number' ? v : typeof v === 'bigint' ? Number(v) : typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : NaN
  return Number.isFinite(n) ? n : null
}

/**
 * Past the watch-out line? Higher is better unless the target sits below the line (then lower is
 * better). With no line, or no value, never.
 */
export function pastWatchOut(value: number | null, target: number | null, watchOut: number | null): boolean {
  if (value === null || watchOut === null) return false
  return target !== null && target < watchOut ? value > watchOut : value < watchOut
}

export interface ScorecardRow {
  product: string
  label: string
  value: number | null
  target: number | null
  watchOut: number | null
  /** When the night's rerun read the value (6a review): the line says "as of" it. */
  at?: string | null
  /** The value is a lower bound (review 6b round 5): the line says "at least". */
  atLeast?: boolean
}

/** A connector row's note when its value is a lower bound (review 6b round 5): kept with the value, never instead of it. */
export const AT_LEAST_NOTE = 'At least this many: not all subscriptions were read'

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2))
/** "2 Dec": the day a value was read, on this computer's calendar. */
export const asOfDay = (at: string) => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })

/** The Monday page's lines: each approved number past its watch-out line, with the day it was read. Pure. */
export function scorecardExceptions(rows: ScorecardRow[]): string[] {
  // A lower bound past a "too high" line is past it; one under a "too low" line may not be (review 6b round 5).
  const past = (r: ScorecardRow) => pastWatchOut(r.value, r.target, r.watchOut) && (!r.atLeast || (r.target !== null && r.target < r.watchOut!))
  return rows.filter(past)
    .map(r => `${r.product} · ${r.label}: ${r.atLeast ? 'at least ' : ''}${fmt(r.value!)} (watch-out line ${fmt(r.watchOut!)}${r.target !== null ? `, target ${fmt(r.target)}` : ''})${r.at ? ` · as of ${asOfDay(r.at)}` : ''}`)
}

/** How long a "Drafted, nothing usable" marker stops a new draft (W2). */
export const MARKER_DAYS = 14

/**
 * The draft, in the night's Data step (its scope, so its call counts toward Analytics' limit):
 * one AI call, only when the product has its database connected and no scorecard rows yet (a
 * draft, an approval, a No, or a marker under 14 days old). Returns how many rows were saved.
 */
export async function draftScorecard(productId: string, signal?: AbortSignal): Promise<number> {
  const supabase = db()
  // A "nothing usable" marker lasts 14 days (6a verifier, W2): one bad night must not mean no
  // scorecard ever. An older marker is removed, and this night drafts again.
  const { error: expired } = await supabase.from('scorecard_rows').delete()
    .eq('product_id', productId).eq('kind', 'none').lt('created_at', new Date(Date.parse(nowIso()) - MARKER_DAYS * 86_400_000).toISOString())
  if (expired) throw new Error(`Could not read the scorecard: ${expired.message}`)
  // Analytics' own drafts and the marker only: a GitHub or Stripe number you chose to Watch is
  // not a draft, and never stops this one (review 6b).
  const { count } = await supabase.from('scorecard_rows').select('id', { count: 'exact', head: true }).eq('product_id', productId).in('kind', ['sql', 'none'])
  if ((count ?? 0) > 0) return 0
  const { data: product } = await supabase.from('products').select('name').eq('id', productId).single()
  if (!product) return 0
  const [{ dataUrlFor, describeSchema, checkQuery, runReadOnly }, { generateObject }, { ScorecardDraftSchema }, { systemFor }] = await Promise.all([
    import('@/lib/engine/execs/data'), import('./llm'), import('@/lib/engine/schemas'), import('@/lib/engine/execs/roster'),
  ])
  const url = dataUrlFor(product.name as string)
  if (!url) return 0
  const schema = await describeSchema(url)
  const { data } = await generateObject({ agent: 'data' as const, productId, signal }, {
    system: systemFor('data'),
    prompt: `Product: ${product.name}\n\nSCHEMA (the only tables and columns that exist):\n${schema}\n\nSuggest at most ${SCORECARD_MAX} numbers the founder should watch every week (sign-ups, active users, the key action, paying users, revenue: only what these tables can answer). For each: a short label, one read-only query that returns one row whose first column is the number for the last 7 days (or the current total), a weekly target and a watch-out line if you can set them sensibly from the data, else null. Exclude test and internal accounts where you can tell them apart.`,
    schema: ScorecardDraftSchema,
    purpose: 'scorecard draft',
  })
  let saved = 0
  for (const r of data.rows.slice(0, SCORECARD_MAX)) {
    const label = r.label.trim().slice(0, 80)
    const checked = checkQuery(r.sql)
    if (!label || !checked.ok) continue
    // It must run, read only, and give a number now (code, no AI call).
    const ran = await runReadOnly(url, label, checked.sql)
    if (ran.error || firstNumber(ran.rows) === null) continue
    // One row at a time (6a review): a row the table refuses is skipped, never the whole draft.
    const { error } = await supabase.from('scorecard_rows').insert({
      product_id: productId, kind: 'sql', label, sql: checked.sql, owner: 'data',
      weekly_target: r.weekly_target, watch_out: r.watch_out, created_at: nowIso(),
    })
    if (error && error.code !== '23514') throw new Error(`Could not save the scorecard: ${error.message}`)
    if (error) console.error('[markos] a scorecard row was refused by the table:', error.message)
    else saved++
  }
  if (!saved) {
    // Drafted, nothing usable: one marker, so tomorrow night doesn't make the same AI call again.
    const { error } = await supabase.from('scorecard_rows').insert({ product_id: productId, kind: 'none', label: 'Drafted, nothing usable', owner: 'data', created_at: nowIso() })
    if (error) throw new Error(`Could not save the scorecard: ${error.message}`)
  }
  return saved
}

/** Approve on the card (a founder click from the Needs-you route): the drafts start to rerun. */
export async function approveScorecard(productId: string): Promise<number> {
  const { data, error } = await db().from('scorecard_rows').update({ approved_at: nowIso() })
    .eq('product_id', productId).neq('kind', 'none').is('approved_at', null).is('declined_at', null).select('id')
  if (error) throw new Error(`Could not approve the scorecard: ${error.message}`)
  return (data ?? []).length
}

/** No on the card (a founder click): the drafts never rerun, and no new draft is made. */
export async function declineScorecard(productId: string): Promise<number> {
  const { data, error } = await db().from('scorecard_rows').update({ declined_at: nowIso() })
    .eq('product_id', productId).neq('kind', 'none').is('approved_at', null).is('declined_at', null).select('id')
  if (error) throw new Error(`Could not save your answer: ${error.message}`)
  return (data ?? []).length
}

/** The drafts waiting for you, per product: the Needs-you card. */
export async function scorecardDrafts(): Promise<Array<{ productId: string; rows: Array<{ label: string; weekly_target: number | null; watch_out: number | null }> }>> {
  const { data, error } = await db().from('scorecard_rows').select('product_id, label, weekly_target, watch_out, created_at')
    .neq('kind', 'none').is('approved_at', null).is('declined_at', null).order('created_at')
  if (error) throw new Error(`Could not read the scorecard: ${error.message}`)
  const by = new Map<string, Array<{ label: string; weekly_target: number | null; watch_out: number | null }>>()
  for (const r of data ?? []) {
    const k = r.product_id as string
    by.set(k, [...(by.get(k) ?? []), { label: r.label as string, weekly_target: r.weekly_target === null ? null : Number(r.weekly_target), watch_out: r.watch_out === null ? null : Number(r.watch_out) }])
  }
  return [...by].map(([productId, rows]) => ({ productId, rows }))
}

/**
 * Each night: every approved SQL row reruns, read only, at 0 AI calls (data.ts runReadOnly checks
 * the saved SQL again before it runs). Returns how many rows got a value.
 */
export async function rerunScorecards(): Promise<number> {
  const supabase = db()
  const { data, error } = await supabase.from('scorecard_rows').select('id, label, sql, product_id, products(name)')
    .eq('kind', 'sql').not('approved_at', 'is', null).is('declined_at', null)
  if (error) throw new Error(`Could not read the scorecard: ${error.message}`)
  const { dataUrlFor, runReadOnly } = await import('@/lib/engine/execs/data')
  let n = 0
  for (const r of data ?? []) {
    const name = (r.products as unknown as { name?: string } | null)?.name ?? ''
    const url = dataUrlFor(name)
    const ran = url ? await runReadOnly(url, r.label as string, r.sql as string) : null
    const value = ran && !ran.error ? firstNumber(ran.rows) : null
    const lastError = !url ? 'The database isn’t connected' : ran?.error ? ran.error.slice(0, 200) : value === null ? 'The query gave no number' : null
    await supabase.from('scorecard_rows').update({ last_value: value, last_run_at: nowIso(), last_error: lastError }).eq('id', r.id)
    if (value !== null) n++
  }
  // Connector rows (6b-3): the value from the latest snapshot the night read, at 0 calls.
  const { data: connectorRows, error: cError } = await supabase.from('scorecard_rows').select('id, metric, product_id')
    .eq('kind', 'connector').not('approved_at', 'is', null).is('declined_at', null)
  if (cError) throw new Error(`Could not read the scorecard: ${cError.message}`)
  if ((connectorRows ?? []).length) {
    const { latestSnapshot, metricAtLeast, metricMissing, metricValue, sourceConnected } = await import('./connectors/snapshots')
    for (const r of connectorRows ?? []) {
      const source = connectorSource(r.metric as string)
      if (!source) continue
      const service = SERVICE_NAMES[source]
      // Disconnected: no number, and the old one is never read again as this week's (review 6b).
      if (!sourceConnected(r.product_id as string, source)) {
        await supabase.from('scorecard_rows').update({ last_value: null, last_error: `${service} isn’t connected` }).eq('id', r.id)
        continue
      }
      const snap = await latestSnapshot(r.product_id as string, source)
      const value = metricValue(r.metric as string, snap)
      const lastError = !snap ? `${service} hasn’t been read yet` : snap.error ? snap.error.slice(0, 200) : value === null ? metricMissing(r.metric as string, snap) ?? 'That number isn’t in the last read'
        : metricAtLeast(r.metric as string, snap) ? AT_LEAST_NOTE : null
      // When the number was read, not now: an old snapshot is never shown as this week's (review 6b).
      await supabase.from('scorecard_rows').update({ last_value: value, last_run_at: snap?.taken_at ?? null, last_error: lastError }).eq('id', r.id)
      if (value !== null) n++
    }
  }
  return n
}

/**
 * The approved rows with their last values, for the Monday page. With `week`, only values the
 * night read inside that week (6a review): a number last read before it is old, never shown as
 * this week's.
 */
export async function scorecardRows(week?: { since: string; until: string }): Promise<ScorecardRow[]> {
  let q = db().from('scorecard_rows').select('kind, metric, product_id, label, last_value, last_run_at, last_error, weekly_target, watch_out, products(name)')
    .neq('kind', 'none').not('approved_at', 'is', null).is('declined_at', null)
  if (week) q = q.gte('last_run_at', week.since).lte('last_run_at', week.until)
  const { data, error } = await q
  if (error) throw new Error(`Could not read the scorecard: ${error.message}`)
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v))
  const { sourceConnected } = await import('./connectors/snapshots')
  // A GitHub, Stripe or Plausible number whose service you disconnected is left out (review 6b).
  const live = (data ?? []).filter(r => {
    if (r.kind !== 'connector') return true
    const source = connectorSource(r.metric as string)
    return !!source && sourceConnected(r.product_id as string, source)
  })
  return live.map(r => ({
    product: (r.products as unknown as { name?: string } | null)?.name ?? '',
    label: r.label as string, value: num(r.last_value), target: num(r.weekly_target), watchOut: num(r.watch_out),
    at: (r.last_run_at as string | null) ?? null,
    ...(r.kind === 'connector' && r.last_error === AT_LEAST_NOTE ? { atLeast: true } : {}),
  }))
}

/**
 * Whether the product's drafted numbers were already answered (Approve or No): a second click is
 * `already` (6a review). Analytics' drafts only: a number you chose to Watch is approved by that
 * click, and is no answer to the drafts (review 6b).
 */
export async function scorecardAnswered(productId: string): Promise<boolean> {
  const { count, error } = await db().from('scorecard_rows').select('id', { count: 'exact', head: true })
    .eq('product_id', productId).eq('kind', 'sql').or('approved_at.not.is.null,declined_at.not.is.null')
  if (error) throw new Error(`Could not read the scorecard: ${error.message}`)
  return (count ?? 0) > 0
}

/** Each approved number with its last read and what went wrong, for Analytics' room (6a review). */
export async function scorecardStatus(): Promise<Array<{ product: string; label: string; value: number | null; at: string | null; error: string | null }>> {
  const { data, error } = await db().from('scorecard_rows').select('label, last_value, last_run_at, last_error, products(name)')
    .eq('kind', 'sql').not('approved_at', 'is', null).is('declined_at', null).order('created_at')
  if (error) throw new Error(`Could not read the scorecard: ${error.message}`)
  return (data ?? []).map(r => ({
    product: (r.products as unknown as { name?: string } | null)?.name ?? '',
    label: r.label as string,
    value: r.last_value === null || r.last_value === undefined ? null : Number(r.last_value),
    at: (r.last_run_at as string | null) ?? null,
    error: r.last_error ? errorText(r.last_error as string) : null,
  }))
}

/** A rerun's error as the founder sees it: no key-shaped text and no login in a connection string. Pure. */
export function errorText(raw: string): string {
  return hideSecrets(raw.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1[hidden]@')).slice(0, 200)
}
