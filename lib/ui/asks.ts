import { db } from '@/lib/db'
import { localZone } from '@/lib/utils/clock'
import { ITEM_STATUSES, isOpen, statusWord, type ItemStatus, type Word } from '@/lib/company/words'
import { unownedText } from '@/lib/company/router'
import { askFill, type AskEventDetail } from '@/lib/ui/keys'

// Asks: the history of what the founder asked for, one row per directive, with the work
// it became. Read straight from the database (there is no GET API for directives).

export interface AskRow {
  id: string
  text: string
  target_exec: string | null
  clarify: string | null
  status: string
  error_message: string | null
  created_at: string
  /** What MarkOS answered from its own records, when it was a question about them. */
  answer?: string | null
  /** One line per part, written once every part has finished (lib/company/router.ts synthesis). */
  outcome?: string | null
  thread_id?: string | null
  /** Built from a customer's words or pasted text. */
  tainted?: boolean
}

export interface AskTask {
  id: string
  directive_id: string | null
  root_id?: string | null
  exec: string
  product_id: string | null
  task: string
  status: string
  origin: string
  result: unknown
  result_summary: string | null
  error_message: string | null
  created_at: string
  finished_at: string | null
  parent_id?: string | null
  /** Built from outside text: 'pasted' (the founder's paste) or 'customer'. */
  tainted?: boolean
  taint_kind?: string | null
  /** What the work said on its way out, e.g. hand-offs it wasn't allowed to pass on. */
  outcome?: string | null
}

export type AskWord = 'Needs you' | 'Working' | "Couldn't do it" | 'Done'
export interface AskState { word: AskWord; reason: string | null }

/**
 * Why an ask stopped, in plain words: the stored reason when it reads as a sentence, never a
 * stack trace, a raw provider dump or an empty string.
 */
export const UNREADABLE = 'Your AI’s answer came back in a shape MarkOS couldn’t read, so nothing was started. Send it again, or choose a stronger AI in Settings.'

export function plainReason(raw: string | null | undefined, fallback = 'Your Chief of Staff couldn’t pass it on. Try sending it again.'): string {
  const text = (raw ?? '').replace(/\s+/g, ' ').trim()
  if (!text || text === 'Routing failed') return fallback
  // An AI's answer that failed the schema check (lib/llm InvalidOutputError) carries validator
  // detail ("Invalid input: expected string…"): say what it means and what to do instead.
  if (/match the expected format|\bInvalid input\b|\bexpected \w+, received \w+/i.test(text)) return UNREADABLE
  const looksRaw = /\bat\s+\S+\s*\(|\n\s*at\s|^\s*[{[]|\b(?:TypeError|ReferenceError|SyntaxError|ECONN\w+|ETIMEDOUT)\b|"\w+"\s*:/.test(raw ?? '')
  if (looksRaw) return fallback
  return text.length > 280 ? `${text.slice(0, 277)}…` : text
}

/** One task's word (lib/company/words.ts). A status this code doesn't know reads as finished. */
export function taskWord(t: Pick<AskTask, 'status' | 'error_message'>): Word {
  return (ITEM_STATUSES as readonly string[]).includes(t.status)
    ? statusWord({ status: t.status as ItemStatus, reason: t.error_message })
    : { word: 'Done', reason: null }
}

/**
 * What "Send it again" puts in the Ask bar: the ask's own words, to the same seat. A marked ask's
 * words stay marked as pasted, so resending them unchanged never gains your authority.
 */
export function resendFill(ask: { text: string; tainted?: boolean }, exec: string | null): AskEventDetail {
  return askFill({ text: ask.text, exec }, ask.tainted === true)
}

/** The reason a clarified ask reads Done: its follow-up, in the same thread, carries the work. */
export const CLARIFIED = 'You answered its question. The work goes on in the follow-up.'

/**
 * The one status word for an ask, from the directive, its tasks (hand-offs included) and the
 * capabilities nobody on the team has that a part of it needed (its gaps).
 */
export function askState(d: Pick<AskRow, 'status' | 'clarify' | 'error_message'>, tasks: Pick<AskTask, 'status' | 'error_message'>[], gaps: string[] = []): AskState {
  if (d.status === 'needs_clarity') return { word: 'Needs you', reason: d.clarify }
  if (d.status === 'failed') return { word: "Couldn't do it", reason: plainReason(d.error_message) }
  // Nobody on the team can do any of it.
  if (d.status === 'unowned') return { word: "Couldn't do it", reason: plainReason(d.error_message, gaps[0] ? unownedText(gaps[0]) : 'No one on the team can do this yet.') }
  // Answered from MarkOS's own records, or you answered its question (the answer is a new ask).
  if (d.status === 'answered') return { word: 'Done', reason: null }
  // You picked one of its answers or wrote your own; the work goes on in the follow-up.
  if (d.status === 'clarified') return { word: 'Done', reason: CLARIFIED }
  if (d.status === 'declined') return { word: 'Done', reason: 'You said no.' }
  const words = tasks.map(t => ({ t, w: taskWord(t) }))
  // Open work (lib/company/words.ts OPEN_STATUSES) that isn't waiting on you is still Working.
  if (d.status === 'routing' || words.some(x => isOpen(x.t.status) && x.w.word === 'Working')) return { word: 'Working', reason: null }
  if (words.some(x => x.w.word === 'Needs you')) return { word: 'Needs you', reason: null }
  const failed = words.find(x => x.w.word === "Couldn't do it")
  if (failed) return { word: "Couldn't do it", reason: plainReason(failed.t.error_message ?? failed.w.reason, 'One piece of the work failed.') }
  // The parts the team could do are finished; the part nobody can do is named.
  if (gaps.length) return { word: "Couldn't do it", reason: unownedText(gaps[0]) }
  // Routed with nothing to do, or every task finished (cancelled counts as finished).
  return { word: 'Done', reason: null }
}

const ASK_COLS = 'id, text, target_exec, clarify, status, error_message, created_at, answer, outcome, thread_id'
const TASK_COLS = 'id, directive_id, root_id, exec, product_id, task, status, origin, result, result_summary, error_message, created_at, finished_at'

export interface Ask extends AskRow { tasks: AskTask[]; state: AskState }

function withTasks(rows: AskRow[], tasks: AskTask[], gaps: Array<{ directive_id: string; capability: string }>): Ask[] {
  const dirOf = new Map(tasks.filter(t => t.directive_id).map(t => [t.id, t.directive_id as string]))
  return rows.map(d => {
    // An ask's work: its own tasks and their hand-offs (a hand-off has no directive, only a root).
    const mine = tasks.filter(t => t.directive_id === d.id || (t.root_id && dirOf.get(t.root_id) === d.id))
    const missing = gaps.filter(g => g.directive_id === d.id).map(g => g.capability)
    return { ...d, tasks: mine, state: askState(d, mine, missing) }
  })
}

/** The tasks of these asks, hand-offs included, and the gaps they ran into. */
async function workOf(ids: string[]): Promise<{ tasks: AskTask[]; gaps: Array<{ directive_id: string; capability: string }> }> {
  if (!ids.length) return { tasks: [], gaps: [] }
  const supabase = db()
  const [{ data: roots }, { data: gaps }] = await Promise.all([
    supabase.from('tasks').select(`${TASK_COLS}, parent_id, tainted, taint_kind, outcome`).in('directive_id', ids).order('created_at'),
    supabase.from('gaps').select('directive_id, capability').in('directive_id', ids).neq('state', 'declined'),
  ])
  const rootIds = (roots ?? []).map(t => t.id as string)
  const { data: kids } = rootIds.length ? await supabase.from('tasks').select(`${TASK_COLS}, parent_id, tainted, taint_kind, outcome`).in('root_id', rootIds).order('created_at') : { data: [] }
  const seen = new Set<string>()
  const tasks = [...(roots ?? []), ...(kids ?? [])].filter(t => !seen.has(t.id as string) && seen.add(t.id as string)) as AskTask[]
  return { tasks, gaps: (gaps ?? []) as Array<{ directive_id: string; capability: string }> }
}

/** The newest asks first, each with its tasks. */
export async function listAsks(limit = 50): Promise<Ask[]> {
  const { data: rows, error } = await db().from('directives').select(`${ASK_COLS}, tainted`).order('created_at', { ascending: false }).limit(limit)
  if (error) throw new Error(`Could not read your asks: ${error.message}`)
  const { tasks, gaps } = await workOf((rows ?? []).map(r => r.id as string))
  return withTasks((rows ?? []) as AskRow[], tasks, gaps)
}

/** One ask with its tasks, or null when there's no such ask. */
export async function getAsk(id: string): Promise<Ask | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null
  const { data: row } = await db().from('directives').select(`${ASK_COLS}, tainted`).eq('id', id).maybeSingle()
  if (!row) return null
  const { tasks, gaps } = await workOf([id])
  return withTasks([row as AskRow], tasks, gaps)[0]
}

/** "30 Nov, 14:05" in this computer's time zone. */
export function askedAt(iso: string): string {
  return new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: localZone() })
}

// ── threads (Slice 3a-5): an ask and its follow-ups, read top to bottom like a chat ─────────────

/** An open question for an ask, shown in its thread. */
export interface ThreadDecision { id: string; kind: 'clarify' | 'question'; question: string; options: string[]; tainted: boolean }

export interface ThreadAsk extends Ask {
  /** How the Chief of Staff read it. */
  understanding: string | null
  /** The call band the Ask bar showed when it was sent. */
  price: { calls?: unknown; label?: unknown; usd?: unknown } | null
  /** Character ranges that were pasted. */
  pasted: Array<{ start: number; end: number }>
  decisions: ThreadDecision[]
}

export interface Thread {
  root: string
  asks: ThreadAsk[]
  /** Who a reply goes to: the seat of the thread's last part, else the seat the first ask named. */
  seat: string | null
}

/** Built from text the founder pasted (rather than a customer's words). */
export const isPastedWork = (a: Pick<ThreadAsk, 'pasted'>) => a.pasted.length > 0

/** The seat of the thread's last part (hand-offs aside), else the seat the first ask named. */
export function threadSeat(asks: Array<Pick<Ask, 'target_exec' | 'tasks'>>): string | null {
  for (let i = asks.length - 1; i >= 0; i--) {
    const parts = asks[i].tasks.filter(t => !t.parent_id && t.exec !== 'founder')
    if (parts.length) return parts[parts.length - 1].exec
  }
  return asks.find(a => a.target_exec)?.target_exec ?? null
}

/** A whole thread from any ask in it, oldest first, or null when there's no such ask. */
export async function getThread(id: string): Promise<Thread | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null
  const supabase = db()
  const { data: one } = await supabase.from('directives').select('id, thread_id').eq('id', id).maybeSingle()
  if (!one) return null
  const root = (one.thread_id as string | null) ?? (one.id as string)
  const { data: rows, error } = await supabase.from('directives').select(`${ASK_COLS}, pasted, price, understanding:routing->>understanding, tainted`)
    .or(`id.eq.${root},thread_id.eq.${root}`).order('created_at')
  if (error) throw new Error(`Could not read this conversation: ${error.message}`)
  const ids = (rows ?? []).map(r => r.id as string)
  const [{ tasks, gaps }, { data: open }] = await Promise.all([
    workOf(ids),
    supabase.from('decisions').select('id, kind, directive_id, question, options, tainted')
      .in('directive_id', ids).in('kind', ['clarify', 'question']).in('state', ['open', 'not_now']).order('created_at'),
  ])
  const asks = withTasks((rows ?? []) as AskRow[], tasks, gaps).map((a, i) => {
    const r = (rows ?? [])[i] as Record<string, unknown>
    return {
      ...a,
      understanding: typeof r.understanding === 'string' && r.understanding.trim() ? r.understanding : null,
      price: (r.price as ThreadAsk['price']) ?? null,
      pasted: Array.isArray(r.pasted) ? r.pasted as ThreadAsk['pasted'] : [],
      decisions: (open ?? []).filter(d => d.directive_id === a.id).map(d => ({
        id: d.id as string, kind: d.kind as ThreadDecision['kind'], question: String(d.question),
        options: Array.isArray(d.options) ? (d.options as unknown[]).map(String) : [], tainted: d.tainted === true,
      })),
    }
  })
  return { root, asks, seat: threadSeat(asks) }
}

export interface ThreadRow {
  root: string
  /** The first ask's words. */
  text: string
  target_exec: string | null
  /** How many asks the thread holds. */
  count: number
  /** When the latest ask in it was sent. */
  updated_at: string
  /** The latest ask's status word. */
  state: AskState
}

/** One row per thread (its first ask), the one with the newest ask first. */
/** Newest asks read per thread wanted when picking threads by latest activity. */
const RECENT_PER_THREAD = 20

export async function listThreads(limit = 50): Promise<ThreadRow[]> {
  const supabase = db()
  // The threads with the latest activity: the newest asks (replies included), each counted
  // under the thread it belongs to, until `limit` threads are found.
  const { data: recent, error } = await supabase.from('directives').select('id, thread_id')
    .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(Math.max(limit, 1) * RECENT_PER_THREAD)
  if (error) throw new Error(`Could not read your asks: ${error.message}`)
  const rootIds: string[] = []
  for (const r of recent ?? []) {
    const root = (r.thread_id as string | null) ?? (r.id as string)
    if (!rootIds.includes(root)) rootIds.push(root)
    if (rootIds.length >= limit) break
  }
  const { data: roots } = rootIds.length
    ? await supabase.from('directives').select(`${ASK_COLS}, tainted`).in('id', rootIds)
    : { data: [] }
  const { data: replies } = rootIds.length
    ? await supabase.from('directives').select(`${ASK_COLS}, tainted`).in('thread_id', rootIds).order('created_at')
    : { data: [] }
  const latest = new Map<string, AskRow>()
  const count = new Map<string, number>()
  for (const r of (roots ?? []) as AskRow[]) { latest.set(r.id, r); count.set(r.id, 1) }
  for (const r of (replies ?? []) as AskRow[]) {
    const root = r.thread_id as string
    count.set(root, (count.get(root) ?? 1) + 1)
    if (Date.parse(r.created_at) >= Date.parse(latest.get(root)!.created_at)) latest.set(root, r)
  }
  const lastAsks = [...latest.values()]
  const { tasks, gaps } = await workOf(lastAsks.map(a => a.id))
  const states = new Map(withTasks(lastAsks, tasks, gaps).map(a => [a.id, a.state]))
  return ((roots ?? []) as AskRow[]).map(r => {
    const last = latest.get(r.id)!
    return { root: r.id, text: r.text, target_exec: r.target_exec, count: count.get(r.id) ?? 1, updated_at: last.created_at, state: states.get(last.id)! }
  }).sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
}
