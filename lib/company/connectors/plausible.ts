// Plausible read (Slice 7c-3, D108): MarkOS's own code reads a site's visitor numbers through
// outside-fetch (GET only, plausible.io or the self-hosted host you typed, https) with a Stats API
// key, and keeps numbers only: visitors, visits, pageviews, bounce rate and visit duration, for the
// last 7 and 30 days. Plausible holds aggregates and no person data, so nothing here is about a
// person. The top sources (referrer names) are outside text: kept for you alone (Analytics' room,
// labelled "from Plausible"), marked like GitHub's issue titles, and never read by a seat.
//
// The reads are Plausible's GET endpoints (/api/v1/stats/aggregate and /breakdown). Its newer
// /api/v2/query takes POST only, and connectors stay GET-only (departures-7c item 26).
import { outsideGet } from '../outside-fetch'
import { PLAUSIBLE_HOST } from '../key-shapes'

export const PLAUSIBLE_METRICS = ['visitors', 'visits', 'pageviews', 'bounce_rate', 'visit_duration'] as const
export type PlausibleMetric = (typeof PLAUSIBLE_METRICS)[number]
export const PLAUSIBLE_PERIODS = ['7d', '30d'] as const
export type PlausiblePeriod = (typeof PLAUSIBLE_PERIODS)[number]
/** At most this many top sources are kept for you. */
export const PLAUSIBLE_SOURCES = 10

/** One period's numbers. Null: Plausible didn't send that number as a number (never a made-up 0). */
export type PlausiblePeriodNumbers = Record<PlausibleMetric, number | null>
export interface PlausibleNumbers { d7: PlausiblePeriodNumbers; d30: PlausiblePeriodNumbers }

/** The raw answers plausibleNumbers works from (hand-written fixtures in tests). */
export interface PlausibleResponses { d7: unknown; d30: unknown }

/** A number Plausible sent: finite and not negative, else null. Counts and seconds are whole; bounce rate is a % from 0 to 100. */
function metric(v: unknown, m: PlausibleMetric): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return null
  if (m === 'bounce_rate') return v > 100 ? null : Math.round(v * 10) / 10
  return Math.round(v)
}

/** One aggregate answer ({ results: { visitors: { value: n }, … } }) as numbers only. Pure. */
function period(body: unknown): PlausiblePeriodNumbers {
  const results = (body && typeof body === 'object' ? (body as { results?: unknown }).results : null)
  const r = (results && typeof results === 'object' && !Array.isArray(results) ? results : {}) as Record<string, unknown>
  const value = (m: PlausibleMetric) => {
    const cell = r[m]
    return metric(cell && typeof cell === 'object' ? (cell as { value?: unknown }).value : undefined, m)
  }
  return Object.fromEntries(PLAUSIBLE_METRICS.map(m => [m, value(m)])) as PlausiblePeriodNumbers
}

/** The numbers, pure: only the five metrics, as numbers, for 7 and 30 days. Nothing else in an answer is kept. */
export function plausibleNumbers(r: PlausibleResponses): PlausibleNumbers {
  return { d7: period(r.d7), d30: period(r.d30) }
}

/** Top sources for your eyes only: names, one line each, cut, never more than 10. Pure. */
export function topSources(body: unknown): string[] {
  const rows = body && typeof body === 'object' ? (body as { results?: unknown }).results : null
  if (!Array.isArray(rows)) return []
  return rows.map(row => (row && typeof row === 'object' ? (row as { source?: unknown }).source : null))
    .filter((s): s is string => typeof s === 'string')
    .map(s => s.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim().slice(0, 120)).filter(Boolean).slice(0, PLAUSIBLE_SOURCES)
}

/**
 * Reads one site. `host` is plausible.io or the self-hosted host Connect saved; outsideGet checks
 * it again. The key goes in the Authorization header only, never the address. Throws OutsideError
 * with code's words.
 */
export async function readPlausible(site: string, key: string, host: string = PLAUSIBLE_HOST): Promise<{ numbers: PlausibleNumbers; sources: string[] }> {
  const headers = { Authorization: `Bearer ${key}`, Accept: 'application/json', 'User-Agent': 'MarkOS' }
  const typed = host === PLAUSIBLE_HOST ? {} : { host }
  const get = <T>(path: string) => outsideGet<T>({ service: 'plausible', path, headers, ...typed }).then(r => r.body)
  const site_id = encodeURIComponent(site)
  const aggregate = (p: PlausiblePeriod) => get<unknown>(`/api/v1/stats/aggregate?site_id=${site_id}&period=${p}&metrics=${PLAUSIBLE_METRICS.join(',')}`)
  const [d7, d30, sources] = await Promise.all([
    aggregate('7d'),
    aggregate('30d'),
    // The sources are for you only; a failed read of them never fails the numbers.
    get<unknown>(`/api/v1/stats/breakdown?site_id=${site_id}&period=30d&property=visit:source&metrics=visitors&limit=${PLAUSIBLE_SOURCES}`).catch(() => null),
  ])
  return { numbers: plausibleNumbers({ d7, d30 }), sources: topSources(sources) }
}
