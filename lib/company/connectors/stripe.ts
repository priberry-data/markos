// Stripe read (Slice 6b-3, D81): MarkOS's own code reads subscriptions through outside-fetch (GET
// only, api.stripe.com only, a pinned Stripe-Version) with a restricted key, and keeps totals per
// currency. Names, emails and addresses are never read into anything kept: only each
// subscription's status, dates, prices and quantities are used.
import { outsideGet } from '../outside-fetch'

export const STRIPE_VERSION = '2024-06-20'
export const STRIPE_PAGE = 100
export const STRIPE_PAGES = 20
export const CAPPED_LABEL = 'first 2,000 subscriptions only'
export const TEST_LABEL = 'test data'
/** What MRR here is and isn't (review 6b): on the facts line, the panel and the public copy. */
export const MRR_CAVEAT = 'MRR is list prices before discounts, coupons and tax; trials and tiered or metered prices are not counted'
/** The statuses read, live ones first, so a long history of cancelled ones can't crowd them out of the 2,000 (review 6b). */
export const STRIPE_STATUSES = ['active', 'past_due', 'canceled', 'trialing', 'unpaid', 'paused', 'incomplete', 'incomplete_expired'] as const

export interface StripeSub {
  id?: string
  livemode?: boolean
  status?: string
  created?: number
  canceled_at?: number | null
  ended_at?: number | null
  currency?: string
  items?: { data?: Array<{ quantity?: number | null; price?: { unit_amount?: number | null; currency?: string; billing_scheme?: string; recurring?: { interval?: string; interval_count?: number; usage_type?: string } | null } | null }> }
}

/**
 * cancelled_30d and churn_pct are null (unknown) when not every cancelled subscription was read
 * (review 6b round 3); churn_pct is null too, and new_30d a lower bound (new_30d_at_least), when
 * not every active or past-due one was read (review 6b round 4).
 */
export interface CurrencyNumbers { mrr: number; active: number; new_30d: number; new_30d_at_least?: boolean; cancelled_30d: number | null; churn_pct: number | null }
export interface StripeNumbers {
  currencies: Record<string, CurrencyNumbers>
  subscriptions_read: number
  capped: boolean
  test: boolean
  /** Statuses whose first page was never read: the page budget ran out first (review 6b round 3). */
  statuses_unread?: string[]
  /** Statuses that still had pages left when the budget ran out. */
  statuses_partial?: string[]
  /**
   * new_30d_at_least was set by the round 5 rule (review 6b round 5): any status partly read whose
   * last subscription read is under 30 days old, or a status not read. A snapshot without it is
   * older, and any cap means "at least".
   */
  bounds_checked?: boolean
}
/** Said when cancellations can't be counted: canceled wasn't read, or not to its end. */
export const CANCELLED_UNREAD_LABEL = 'not every cancelled subscription was read, so cancellations and churn are unknown'
export const statusesUnreadLabel = (statuses: string[]) => `statuses not read: ${statuses.join(', ')}`
/** Whether every cancelled subscription was read. */
export const cancelledKnown = (n: Pick<StripeNumbers, 'statuses_unread' | 'statuses_partial'>) =>
  !(n.statuses_unread ?? []).includes('canceled') && !(n.statuses_partial ?? []).includes('canceled')
/** Said when not every active or past-due subscription was read (review 6b round 4). */
export const LIVE_UNREAD_LABEL = 'not all subscriptions were read, so churn is unknown and new in 30 days is at least the number shown'
/** Whether every active and past-due subscription was read: churn's base and new in 30 days need all of them. */
export const liveKnown = (n: Pick<StripeNumbers, 'statuses_unread' | 'statuses_partial'>) =>
  !['active', 'past_due'].some(s => (n.statuses_unread ?? []).includes(s) || (n.statuses_partial ?? []).includes(s))
/** Whether new in 30 days is a lower bound (review 6b round 5): as the read marked it, or, for a snapshot from before that rule, whenever anything wasn't read. */
export const newAtLeast = (n: StripeNumbers, c: CurrencyNumbers) =>
  !!c.new_30d_at_least || (!n.bounds_checked && (n.capped || (n.statuses_unread ?? []).length > 0 || (n.statuses_partial ?? []).length > 0))
/** Whether MRR and the active count are lower bounds (review 6b round 5): active or past-due subscriptions only partly read (or, in an old snapshot that didn't say, a cap). */
export const activeAtLeast = (n: StripeNumbers) => !liveKnown(n) || (n.capped && n.statuses_partial === undefined)
/** The cap, said only as it is (review 6b round 5): "first 2,000 subscriptions only" when 2,000 were read, else how many were. */
export const cappedLabel = (n: Pick<StripeNumbers, 'subscriptions_read'>) =>
  n.subscriptions_read >= STRIPE_PAGE * STRIPE_PAGES ? CAPPED_LABEL : `${n.subscriptions_read.toLocaleString('en-US')} subscriptions read (page limit reached)`
/** The snapshot's label: test data, the cap, statuses not read, and unknown cancellations or churn. */
export function stripeLabel(n: StripeNumbers): string | null {
  const unread = n.statuses_unread ?? []
  return [n.test ? TEST_LABEL : null, n.capped ? cappedLabel(n) : null, unread.length ? statusesUnreadLabel(unread) : null, cancelledKnown(n) ? null : CANCELLED_UNREAD_LABEL, liveKnown(n) ? null : LIVE_UNREAD_LABEL]
    .filter(Boolean).join(' · ') || null
}

/** One price's amount a month (D81): day × 30, week × 52 ÷ 12, month × 1, year ÷ 12, each ÷ interval_count. */
export function monthly(amount: number, interval: string | undefined, intervalCount = 1): number {
  const per = interval === 'day' ? 30 : interval === 'week' ? 52 / 12 : interval === 'month' ? 1 : interval === 'year' ? 1 / 12 : 0
  return (amount * per) / Math.max(1, intervalCount)
}

const ZERO_DECIMAL = new Set(['bif', 'clp', 'djf', 'gnf', 'jpy', 'kmf', 'krw', 'mga', 'pyg', 'rwf', 'ugx', 'vnd', 'vuv', 'xaf', 'xof', 'xpf'])
/** Stripe's three-decimal currencies: amounts are in thousandths (review 6b). */
export const THREE_DECIMAL = new Set(['bhd', 'jod', 'kwd', 'omr', 'tnd'])
const major = (minor: number, currency: string) => (ZERO_DECIMAL.has(currency) ? minor : THREE_DECIMAL.has(currency) ? minor / 1000 : minor / 100)
const round2 = (n: number) => Math.round(n * 100) / 100
const roundFor = (n: number, currency: string) => (THREE_DECIMAL.has(currency) ? Math.round(n * 1000) / 1000 : round2(n))

/** The totals, per currency, pure. MRR counts active and past_due subscriptions. */
export function stripeNumbers(subs: StripeSub[], nowMs: number, opts: { capped?: boolean; test?: boolean; unread?: string[]; partial?: string[] } = {}): StripeNumbers {
  const known = cancelledKnown({ statuses_unread: opts.unread, statuses_partial: opts.partial })
  // Active subscriptions only partly read: churn's base is short, so churn would be overstated (review 6b round 4).
  const live = liveKnown({ statuses_unread: opts.unread, statuses_partial: opts.partial })
  const since = nowMs / 1000 - 30 * 86_400
  // Stripe lists newest first: a status partly read whose last subscription read is under 30 days
  // old may have more new ones unread, as may a status not read at all (review 6b round 5).
  const oldest = new Map<string, number>()
  for (const s of subs) {
    const at = typeof s.created === 'number' ? s.created : Infinity
    if (s.status) oldest.set(s.status, Math.min(oldest.get(s.status) ?? Infinity, at))
  }
  const newPartial = (opts.unread ?? []).length > 0 || (opts.partial ?? []).some(st => (oldest.get(st) ?? Infinity) >= since)
  const out: Record<string, { mrrMinor: number; active: number; new_30d: number; cancelled_30d: number }> = {}
  for (const s of subs) {
    const items = s.items?.data ?? []
    const currency = String(s.currency ?? items[0]?.price?.currency ?? '').toLowerCase()
    if (!/^[a-z]{3}$/.test(currency)) continue
    const c = (out[currency] ??= { mrrMinor: 0, active: 0, new_30d: 0, cancelled_30d: 0 })
    if (s.status === 'active' || s.status === 'past_due') {
      c.active++
      for (const it of items) {
        // Metered and tiered prices have no one price a month: not counted (MRR_CAVEAT).
        if (it.price?.recurring?.usage_type === 'metered' || it.price?.billing_scheme === 'tiered') continue
        const amount = Number(it.price?.unit_amount ?? 0) * Math.max(0, Number(it.quantity ?? 1))
        c.mrrMinor += monthly(amount, it.price?.recurring?.interval, Number(it.price?.recurring?.interval_count ?? 1))
      }
    }
    if (typeof s.created === 'number' && s.created >= since) c.new_30d++
    // When it ended, else when it was cancelled (canceled_at can be a request for a later end).
    const cancelledAt = s.ended_at ?? s.canceled_at ?? null
    if (s.status === 'canceled' && typeof cancelledAt === 'number' && cancelledAt >= since) c.cancelled_30d++
  }
  const currencies: Record<string, CurrencyNumbers> = {}
  for (const [cur, c] of Object.entries(out).sort(([a], [b]) => a.localeCompare(b))) {
    const base = c.active + c.cancelled_30d
    currencies[cur] = {
      mrr: roundFor(major(c.mrrMinor, cur), cur), active: c.active, new_30d: c.new_30d, ...(live && !newPartial ? {} : { new_30d_at_least: true }),
      cancelled_30d: known ? c.cancelled_30d : null, churn_pct: known && live ? (base ? round2((c.cancelled_30d / base) * 100) : 0) : null,
    }
  }
  return { currencies, subscriptions_read: subs.length, capped: !!opts.capped, test: !!opts.test, statuses_unread: opts.unread ?? [], statuses_partial: opts.partial ?? [], bounds_checked: true }
}

/** Test data, by what Stripe says (livemode false on what it sent), else by the key's prefix when nothing came back. */
export function isTestData(subs: StripeSub[], key: string): boolean {
  const said = subs.filter(s => typeof s.livemode === 'boolean')
  return said.length ? said.some(s => s.livemode === false) : /^rk_test_/.test(key)
}

/**
 * Reads subscriptions, 100 a page, at most 20 pages in all (review 6b round 3): first one page of
 * every status (live ones first), so every status is counted, then deeper pages, status by status,
 * while the budget lasts. `capped` when a status still had pages left; a status never reached is
 * recorded in statuses_unread and said on the panel and the facts line, and cancellations and churn
 * are unknown unless every cancelled subscription was read. `budget` is for tests. Throws
 * OutsideError with code's words.
 */
export async function readStripe(key: string, nowMs: number, budget = STRIPE_PAGES): Promise<StripeNumbers> {
  const headers = { Authorization: `Bearer ${key}`, 'Stripe-Version': STRIPE_VERSION }
  const subs: StripeSub[] = []
  let pages = 0
  /** Reads one page; the cursor for the next, or null when the status is done. */
  const page = async (status: string, after: string | null): Promise<string | null> => {
    pages++
    const path: string = `/v1/subscriptions?status=${status}&limit=${STRIPE_PAGE}${after ? `&starting_after=${encodeURIComponent(after)}` : ''}`
    const { body }: { body: { data?: StripeSub[]; has_more?: boolean } } = await outsideGet<{ data?: StripeSub[]; has_more?: boolean }>({ service: 'stripe', path, headers })
    const data: StripeSub[] = Array.isArray(body.data) ? body.data : []
    subs.push(...data)
    const last: string | undefined = data[data.length - 1]?.id
    return body.has_more && last && /^sub_[A-Za-z0-9]+$/.test(last) ? last : null
  }
  const unread: string[] = []
  const more = new Map<string, string>()
  for (const status of STRIPE_STATUSES) {
    if (pages >= budget) { unread.push(status); continue }
    const after = await page(status, null)
    if (after) more.set(status, after)
  }
  for (const status of STRIPE_STATUSES) {
    let after = more.get(status) ?? null
    while (after && pages < budget) after = await page(status, after)
    if (after) more.set(status, after)
    else more.delete(status)
  }
  const partial = STRIPE_STATUSES.filter(s => more.has(s))
  return stripeNumbers(subs, nowMs, { capped: partial.length > 0, test: isTestData(subs, key), unread, partial })
}
