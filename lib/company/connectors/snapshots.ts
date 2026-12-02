// Connector snapshots (Slice 6b-3, D82): code reads each connected service once a night (the
// "Read connections" step, 0 AI calls) and on Refresh now, and keeps what it read. The seats get
// the numbers through execFacts (connectorFacts below), dated; a broken connection says so in
// code's words and the seat carries on. Never while Paused.
import { db } from '@/lib/db'
import { nowIso, nowMs } from '@/lib/utils/clock'
import { readOutsideKey } from '../outside-keys'
import { OutsideError } from '../outside-fetch'
import { readGithub, type GithubNumbers } from './github'
import { activeAtLeast, liveKnown, newAtLeast, readStripe, stripeLabel, MRR_CAVEAT, THREE_DECIMAL, type StripeNumbers } from './stripe'

export type ConnectorSource = 'github' | 'stripe'

export interface Snapshot { source: ConnectorSource; taken_at: string; numbers: GithubNumbers | StripeNumbers | null; titles: string[]; label: string | null; error: string | null }

const errorText = (source: ConnectorSource, err: unknown) =>
  err instanceof OutsideError ? err.message : `MarkOS couldn’t read ${source === 'github' ? 'GitHub' : 'Stripe'}.`

/** Reads one connected service now and keeps a snapshot. Null when it isn't connected. */
export async function readConnection(productId: string, source: ConnectorSource): Promise<Snapshot | null> {
  const key = readOutsideKey(productId, source)
  if (!key) return null
  const at = nowIso()
  let snap: Snapshot
  try {
    if (source === 'github') {
      const repo = key.config.repo
      if (!repo) return null
      const r = await readGithub(repo, key.secret, nowMs())
      snap = { source, taken_at: at, numbers: r.numbers, titles: r.titles, label: null, error: null }
    } else {
      if (!key.secret) return null
      const n = await readStripe(key.secret, nowMs())
      snap = { source, taken_at: at, numbers: n, titles: [], label: stripeLabel(n), error: null }
    }
  } catch (err) {
    snap = { source, taken_at: at, numbers: null, titles: [], label: null, error: errorText(source, err) }
  }
  const { error } = await db().from('connector_snapshots').insert({ product_id: productId, ...snap })
  if (error) throw new Error(`Could not keep what MarkOS read: ${error.message}`)
  return snap
}

/** Reads every connected service for a product (the night step and Refresh now). Nothing while Paused. */
export async function readConnections(productId: string): Promise<Snapshot[]> {
  const { isPaused } = await import('../controls')
  if (await isPaused()) return []
  const out: Snapshot[] = []
  for (const s of ['github', 'stripe'] as const) {
    const snap = await readConnection(productId, s)
    if (snap) out.push(snap)
  }
  return out
}

/** The latest snapshot of a source, or null. */
export async function latestSnapshot(productId: string, source: ConnectorSource): Promise<Snapshot | null> {
  const { data } = await db().from('connector_snapshots').select('source, taken_at, numbers, titles, label, error')
    .eq('product_id', productId).eq('source', source).order('taken_at', { ascending: false }).limit(1).maybeSingle()
  return (data as Snapshot | null) ?? null
}

const day = (iso: string) => iso.slice(0, 10)
/** Said when the default branch's checks couldn't be read (review 6b): never "0 failed". */
export const CHECKS_UNREAD = 'checks on the default branch couldn’t be read'
const money = (n: number, currency = '') => {
  const places = THREE_DECIMAL.has(currency) ? 3 : 2
  return n.toLocaleString('en-US', { minimumFractionDigits: places, maximumFractionDigits: places })
}

/** GitHub's facts line: numbers and the checked release tag only. Pure. */
export function githubLine(s: Snapshot | null, connected: boolean): string {
  if (!connected) return 'GitHub: not connected'
  if (!s) return 'GitHub: connected, not read yet'
  if (s.error || !s.numbers) return `GitHub: couldn’t read · ${s.error ?? 'no numbers'}`
  const n = s.numbers as GithubNumbers
  return `GitHub (read ${day(s.taken_at)}): ${n.open_issues} open issues, ${n.open_prs} open pull requests; in 7 days ${n.issues_opened_7d} issues opened, ${n.issues_closed_7d} closed, ${n.prs_merged_7d} pull requests merged; ${n.checks ? `checks on the default branch: ${n.checks.passed} passed, ${n.checks.failed} failed` : CHECKS_UNREAD}${n.latest_release ? `; latest release ${n.latest_release}` : ''}`
}

/** Stripe's facts lines: totals per currency only. Pure. */
export function stripeLine(s: Snapshot | null, connected: boolean): string {
  if (!connected) return 'Stripe: not connected'
  if (!s) return 'Stripe: connected, not read yet'
  if (s.error || !s.numbers) return `Stripe: couldn’t read · ${s.error ?? 'no numbers'}`
  const n = s.numbers as StripeNumbers
  // Unknown cancellations are said as unknown, never as a number (review 6b round 3).
  // Churn unknown and new in 30 days "at least" when not every active subscription was read (review 6b round 4).
  const live = liveKnown(n)
  // MRR and the active count "at least" when active or past-due ones were only partly read (review 6b round 5).
  const least = activeAtLeast(n) ? 'at least ' : ''
  const per = Object.entries(n.currencies).map(([cur, c]) => {
    const fresh = `${newAtLeast(n, c) ? 'at least ' : ''}${c.new_30d} new in 30 days`
    const ended = typeof c.cancelled_30d !== 'number' ? 'cancellations and churn unknown'
      : live && typeof c.churn_pct === 'number' ? `${c.cancelled_30d} cancelled in 30 days, churn ${c.churn_pct}%`
        : `${c.cancelled_30d} cancelled in 30 days, churn unknown (${CHURN_UNKNOWN})`
    return `- ${cur.toUpperCase()}: MRR ${least}${money(c.mrr, cur)}, ${least}${c.active} active subscriptions, ${fresh}, ${ended}`
  })
  return `Stripe (read ${day(s.taken_at)}${s.label ? `, ${s.label}` : ''}; ${MRR_CAVEAT}):\n${per.join('\n') || '- no subscriptions'}`
}

/** The connector facts for a seat: Stripe for Money and Analytics, GitHub for Engineering and Product. */
export async function connectorFacts(exec: string, productId: string): Promise<string | null> {
  const { hasOutsideKey } = await import('../outside-keys')
  if (exec === 'cto' || exec === 'cpo') return githubLine(await latestSnapshot(productId, 'github'), hasOutsideKey(productId, 'github'))
  if (exec === 'cfo' || exec === 'data') return stripeLine(await latestSnapshot(productId, 'stripe'), hasOutsideKey(productId, 'stripe'))
  return null
}

/** The value a connector scorecard row watches, from a snapshot; null when it isn't there. Pure. */
export function metricValue(metric: string, s: Snapshot | null): number | null {
  if (!s?.numbers) return null
  if (metric.startsWith('github_')) {
    const n = s.numbers as GithubNumbers
    const v: Record<string, number | undefined> = { github_open_issues: n.open_issues, github_open_prs: n.open_prs, github_issues_opened_7d: n.issues_opened_7d, github_issues_closed_7d: n.issues_closed_7d, github_prs_merged_7d: n.prs_merged_7d, github_checks_failed: n.checks?.failed }
    return typeof v[metric] === 'number' ? v[metric] : null
  }
  const n = s.numbers as StripeNumbers
  const mrr = /^stripe_mrr_([a-z]{3})$/.exec(metric)
  if (mrr) return n.currencies?.[mrr[1]]?.mrr ?? null
  const keys: Record<string, 'active' | 'new_30d' | 'cancelled_30d' | 'churn_pct'> = { stripe_active: 'active', stripe_new_30d: 'new_30d', stripe_cancelled_30d: 'cancelled_30d', stripe_churn_pct: 'churn_pct' }
  const key = keys[metric]
  if (!key) return null
  const all = Object.values(n.currencies ?? {})
  // Cancellations not all read: unknown, never 0 (review 6b round 3).
  if ((key === 'churn_pct' || key === 'cancelled_30d') && all.some(c => typeof c.cancelled_30d !== 'number')) return null
  // Active ones not all read: churn would be overstated and new in 30 days short (review 6b round 4).
  if (key === 'churn_pct' && (!liveKnown(n) || all.some(c => c.churn_pct === null))) return null
  // New in 30 days only partly counted (review 6b rounds 4 and 5): no number, never a short one.
  if (key === 'new_30d' && all.some(c => newAtLeast(n, c))) return null
  if (key === 'churn_pct') {
    const active = all.reduce((a, c) => a + c.active, 0)
    const cancelled = all.reduce((a, c) => a + (c.cancelled_30d ?? 0), 0)
    return active + cancelled ? Math.round((cancelled / (active + cancelled)) * 10000) / 100 : 0
  }
  return all.reduce((a, c) => a + (c[key] ?? 0), 0)
}

/** Whether a connector row's value is a lower bound (review 6b round 5): MRR and active subscriptions when active or past-due ones were only partly read. Pure. */
export function metricAtLeast(metric: string, s: Snapshot | null): boolean {
  if (!s?.numbers || !(metric === 'stripe_active' || /^stripe_mrr_[a-z]{3}$/.test(metric))) return false
  return activeAtLeast(s.numbers as StripeNumbers) && metricValue(metric, s) !== null
}

/** Said for churn when not every active subscription was read. */
export const CHURN_UNKNOWN = 'not all subscriptions were read'

/** Why a connector row has no number though its snapshot was read, in code's words; null when there's no special reason. Pure. */
export function metricMissing(metric: string, s: Snapshot | null): string | null {
  if (!s?.numbers || !metric.startsWith('stripe_') || metricValue(metric, s) !== null) return null
  const n = s.numbers as StripeNumbers
  const all = Object.values(n.currencies ?? {})
  if ((metric === 'stripe_churn_pct' || metric === 'stripe_cancelled_30d') && all.some(c => typeof c.cancelled_30d !== 'number')) return 'Not every cancelled subscription was read'
  if (metric === 'stripe_churn_pct' || metric === 'stripe_new_30d') return 'Not all subscriptions were read'
  return null
}

/** The fixed list a connector row picks from, with its words. */
export const CONNECTOR_METRICS: Record<string, string> = {
  github_open_issues: 'GitHub: open issues', github_open_prs: 'GitHub: open pull requests', github_issues_opened_7d: 'GitHub: issues opened in 7 days',
  github_issues_closed_7d: 'GitHub: issues closed in 7 days', github_prs_merged_7d: 'GitHub: pull requests merged in 7 days', github_checks_failed: 'GitHub: failing checks',
  stripe_active: 'Stripe: active subscriptions', stripe_new_30d: 'Stripe: new in 30 days', stripe_cancelled_30d: 'Stripe: cancelled in 30 days', stripe_churn_pct: 'Stripe: churn %',
}
export const metricLabel = (m: string) => CONNECTOR_METRICS[m] ?? (/^stripe_mrr_([a-z]{3})$/.test(m) ? `Stripe: MRR (${m.slice(-3).toUpperCase()})` : null)

/** Watch on the scorecard (a founder click): a connector row, approved by the click. */
export async function watchMetric(productId: string, metric: string): Promise<void> {
  const label = metricLabel(metric)
  if (!label) throw new Error('There is no such number to watch.')
  const supabase = db()
  const { data: had } = await supabase.from('scorecard_rows').select('id').eq('product_id', productId).eq('kind', 'connector').eq('metric', metric).is('declined_at', null).maybeSingle()
  if (had) return
  const owner = metric.startsWith('github_') ? 'cto' : 'cfo'
  const at = nowIso()
  const { error } = await supabase.from('scorecard_rows').insert({ product_id: productId, kind: 'connector', metric, label, owner, approved_at: at, created_at: at })
  if (error) throw new Error(`Could not add it to the scorecard: ${error.message}`)
}

/** Engineering's GitHub panel and Money's Stripe panel, one per product. */
export async function connectorPanels(seat: string): Promise<Array<{ productId: string; product: string; title: string; connected: boolean; lines: string[]; label: string | null; error: string | null; at: string | null; titles: string[]; metrics: Array<{ metric: string; label: string }> }>> {
  const source: ConnectorSource | null = seat === 'cto' ? 'github' : seat === 'cfo' ? 'stripe' : null
  if (!source) return []
  const { hasOutsideKey } = await import('../outside-keys')
  const { data: products } = await db().from('products').select('id, name').eq('status', 'active').order('created_at')
  return Promise.all((products ?? []).map(async p => {
    const id = p.id as string
    const connected = hasOutsideKey(id, source)
    const s = connected ? await latestSnapshot(id, source) : null
    const lines = s?.numbers ? (source === 'github' ? [githubLine(s, true)] : [...stripeLine(s, true).split('\n').slice(1).map(l => l.replace(/^- /, '')), `${MRR_CAVEAT}.`]) : []
    const metrics = source === 'github'
      ? Object.keys(CONNECTOR_METRICS).filter(m => m.startsWith('github_'))
      : [...Object.keys((s?.numbers as StripeNumbers | null)?.currencies ?? {}).map(c => `stripe_mrr_${c}`), ...Object.keys(CONNECTOR_METRICS).filter(m => m.startsWith('stripe_'))]
    return {
      productId: id, product: p.name as string, title: source === 'github' ? 'GitHub' : 'Stripe', connected, lines,
      label: s?.label ?? null, error: s?.error ?? null, at: s?.taken_at ?? null, titles: source === 'github' ? (s?.titles ?? []) : [],
      metrics: metrics.map(m => ({ metric: m, label: metricLabel(m)! })),
    }
  }))
}
