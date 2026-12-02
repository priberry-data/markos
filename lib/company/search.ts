// Search for the palette (Slice 5b-1, D48): asks, tasks, decisions, drafts, team members and
// products. No AI call and no write: reads only, with `ilike`, newest first, at most 5 of each
// kind and 20 in all. No index is built and nothing is kept in memory between searches.
//
// Each result carries the words its own card shows, so a search never shows more, or other,
// words than the page it links to. Every founder-facing card shows a row's own words (a marked ask
// or decision included: the founder sees everything on their own pages, lib/company/marks.ts), so
// a marked row's result shows its words too, with the same "from a customer" note beside it.
import { db } from '@/lib/db'
import { SEAT_NAMES, isSeat } from '@/lib/ui/seats'
import { askHref, VIEWS } from '@/lib/ui/route-map'
import { MARKED_NOTE, productHref } from '@/lib/ui/palette'

export type ResultKind = 'ask' | 'task' | 'decision' | 'draft' | 'seat' | 'product'

export interface SearchResult {
  kind: ResultKind
  id: string
  /** The words the card shows. */
  title: string
  /** One small line under it: what it is. */
  detail: string
  href: string
  /** Built from a customer's words or pasted text: the note its card shows. */
  marked: boolean
  at: string | null
}

export const PER_KIND = 5
export const MAX_RESULTS = 20
/** Longer queries are cut here: a search box, not a document. */
export const MAX_QUERY = 100
export { MARKED_NOTE }

const KIND_WORD: Record<ResultKind, string> = { ask: 'Ask', task: 'Work', decision: 'Decision', draft: 'Draft', seat: 'Team', product: 'Product' }

/**
 * The query as an `ilike` pattern: `\`, `%` and `_` are escaped, so they match themselves.
 * PostgREST also reads `*` as `%` in a like pattern, so `*` becomes `_` (any one character) and
 * every row is checked again in code against the real words (`matches`).
 */
export function likePattern(q: string): string {
  const esc = q.replace(/[\\%_]/g, c => `\\${c}`).replace(/\*/g, '_')
  return `%${esc}%`
}

/** The query as typed, trimmed and cut to MAX_QUERY. */
export function cleanQuery(raw: string | null | undefined): string {
  return (raw ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_QUERY)
}

/** The real check: the words contain the query, ignoring case. */
export function matches(q: string, ...texts: Array<string | null | undefined>): boolean {
  const needle = q.toLowerCase()
  return texts.some(t => typeof t === 'string' && t.toLowerCase().includes(needle))
}

const short = (s: string, n = 160) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

/** Newest first within each kind, at most PER_KIND each, then at most MAX_RESULTS in the order of the kinds. */
export function pickResults(groups: SearchResult[][]): SearchResult[] {
  const out: SearchResult[] = []
  for (const g of groups) {
    const seen = new Set<string>()
    const sorted = [...g].sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))
    for (const r of sorted) {
      if (seen.has(r.id)) continue
      seen.add(r.id)
      out.push(r)
      if (seen.size >= PER_KIND) break
    }
  }
  return out.slice(0, MAX_RESULTS)
}

type Row = Record<string, unknown>
const str = (v: unknown) => (typeof v === 'string' ? v : '')

/** One read per column, so no value ever reaches PostgREST's `or=(…)` grammar. */
async function rows(table: string, cols: string, column: string, q: string, activeOnly = false): Promise<Row[]> {
  const base = db().from(table).select(cols).ilike(column, likePattern(q))
  const { data, error } = await (activeOnly ? base.eq('status', 'active') : base).order('created_at', { ascending: false }).limit(PER_KIND * 2)
  if (error) throw new Error(`Search couldn’t read ${table}: ${error.message}`)
  return (data ?? []) as unknown as Row[]
}

export async function searchAll(raw: string): Promise<SearchResult[]> {
  const q = cleanQuery(raw)
  if (q.length < 2) return []
  const [asks, tasksA, tasksB, decisions, postsA, postsB, outreach, products, seats] = await Promise.all([
    rows('directives', 'id, text, tainted, created_at', 'text', q),
    rows('tasks', 'id, exec, task, result_summary, directive_id, tainted, created_at', 'task', q),
    rows('tasks', 'id, exec, task, result_summary, directive_id, tainted, created_at', 'result_summary', q),
    rows('decisions', 'id, question, directive_id, tainted, state, created_at', 'question', q),
    rows('content_items', 'id, title, body, status, platform, created_at', 'title', q),
    rows('content_items', 'id, title, body, status, platform, created_at', 'body', q),
    rows('outreach_targets', 'id, name, status, created_at', 'name', q),
    rows('products', 'id, name, url, created_at', 'name', q, true),
    db().from('seats').select('key, status, owns').then(({ data, error }) => {
      if (error) throw new Error(`Search couldn’t read the team: ${error.message}`)
      return (data ?? []) as Row[]
    }),
  ])
  const { count: productCount } = await db().from('products').select('id', { count: 'exact', head: true }).eq('status', 'active')

  const askResults = asks.filter(r => matches(q, str(r.text))).map((r): SearchResult => ({
    kind: 'ask', id: str(r.id), title: short(str(r.text)), detail: KIND_WORD.ask, href: askHref(str(r.id)), marked: r.tainted === true, at: str(r.created_at) || null,
  }))
  const taskResults = [...tasksA, ...tasksB].filter(r => matches(q, str(r.task), str(r.result_summary))).map((r): SearchResult => {
    const exec = str(r.exec)
    const href = r.directive_id ? askHref(str(r.directive_id)) : exec === 'founder' ? VIEWS.today : isSeat(exec) ? `/team/${exec}` : VIEWS.asks
    const who = exec === 'founder' ? 'Your to-do' : isSeat(exec) ? `${KIND_WORD.task} · ${SEAT_NAMES[exec].name}` : KIND_WORD.task
    return { kind: 'task', id: str(r.id), title: short(str(r.task)), detail: who, href, marked: r.tainted === true, at: str(r.created_at) || null }
  })
  const decisionResults = decisions.filter(r => matches(q, str(r.question))).map((r): SearchResult => ({
    kind: 'decision', id: str(r.id), title: short(str(r.question)),
    detail: `${KIND_WORD.decision}${r.state === 'open' || r.state === 'not_now' ? ' · waiting for you' : ''}`,
    href: r.directive_id ? askHref(str(r.directive_id)) : VIEWS.today, marked: r.tainted === true, at: str(r.created_at) || null,
  }))
  const postResults = [...postsA, ...postsB].filter(r => matches(q, str(r.title), str(r.body))).map((r): SearchResult => ({
    kind: 'draft', id: str(r.id), title: short(str(r.title) || str(r.body)),
    detail: `${KIND_WORD.draft} · ${str(r.platform) || 'post'}${r.status === 'draft' ? '' : ` · ${str(r.status)}`}`,
    href: r.status === 'draft' ? VIEWS.drafts : VIEWS.content, marked: false, at: str(r.created_at) || null,
  }))
  const outreachResults = outreach.filter(r => matches(q, str(r.name))).map((r): SearchResult => ({
    kind: 'draft', id: `outreach:${str(r.id)}`, title: short(str(r.name)), detail: `${KIND_WORD.draft} · outreach`,
    href: `${VIEWS.drafts}?tab=outreach`, marked: false, at: str(r.created_at) || null,
  }))
  const seatResults = seats.filter(r => r.status !== 'retired' && isSeat(str(r.key))).filter(r => {
    const n = SEAT_NAMES[str(r.key) as keyof typeof SEAT_NAMES]
    return matches(q, n.name, n.role, ...((Array.isArray(r.owns) ? r.owns : []) as string[]))
  }).map((r): SearchResult => {
    const n = SEAT_NAMES[str(r.key) as keyof typeof SEAT_NAMES]
    return { kind: 'seat', id: str(r.key), title: n.name, detail: `${KIND_WORD.seat} · ${n.role}`, href: `/team/${str(r.key)}`, marked: false, at: null }
  })
  const productResults = products.filter(r => matches(q, str(r.name))).map((r): SearchResult => ({
    kind: 'product', id: str(r.id), title: str(r.name), detail: KIND_WORD.product,
    href: (productCount ?? 0) >= 2 ? productHref(str(r.id)) : VIEWS.settingsProduct, marked: false, at: str(r.created_at) || null,
  }))
  return pickResults([askResults, decisionResults, taskResults, [...postResults, ...outreachResults], seatResults, productResults])
}
