import { db } from '@/lib/db'
import { localZone } from '@/lib/utils/clock'
import { ITEM_STATUSES, isOpen, statusWord, type ItemStatus, type Word } from '@/lib/company/words'
import { unownedText } from '@/lib/company/router'
import { askFill, type AskEventDetail } from '@/lib/ui/keys'
import type { AskEventLine } from './ask-events'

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
  /** Who asked: 'founder', 'decision' or 'routine' (a run of one of your repeats, 4a-5). */
  origin?: string | null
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
  /** Built from outside text: 'pasted' (the founder's paste), 'customer', or 'notes' (made by a run that read your notes folder). */
  tainted?: boolean
  taint_kind?: string | null
  /** Read your notes folder and stayed unmarked (a root you asked for): a light label only (review 6b round 2). */
  used_notes?: boolean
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

/** The reason an ask reads Done when you took on the part nobody on the team can do. */
export const WITH_YOU = 'The rest is with you.'

/** A gap behind an ask: its capability and where it stands (lib/company/gaps.ts). */
export interface AskGap { capability: string; state: string }

/** "1 part needs you" / "2 parts need you". */
export const partsNeedYou = (n: number) => `${n} part${n === 1 ? ' needs' : 's need'} you`

/**
 * The one status word for an ask, from the directive, its tasks (hand-offs included) and the
 * parts nobody on the team can do (its gaps). A gap still open has a card in Needs you, so the
 * ask reads Needs you, never a false Done; one you took on (owned_by_founder) is with you; one
 * you said No to is left out.
 */
export function askState(d: Pick<AskRow, 'status' | 'clarify' | 'error_message'>, tasks: Pick<AskTask, 'status' | 'error_message'>[], gaps: AskGap[] = []): AskState {
  const open = gaps.filter(g => g.state === 'open' || g.state === 'drafting')
  const owned = gaps.filter(g => g.state === 'owned_by_founder')
  if (d.status === 'needs_clarity') return { word: 'Needs you', reason: d.clarify }
  if (d.status === 'failed') return { word: "Couldn't do it", reason: plainReason(d.error_message) }
  // Nobody on the team can do any of it: its card waits for you, or you took it on, or said No.
  if (d.status === 'unowned') {
    if (open.length) return { word: 'Needs you', reason: unownedText(open[0].capability) }
    if (owned.length) return { word: 'Done', reason: WITH_YOU }
    if (gaps.length) return { word: 'Done', reason: 'You said no.' }
    return { word: "Couldn't do it", reason: plainReason(d.error_message, 'No one on the team can do this yet.') }
  }
  // Answered from MarkOS's own records, or you answered its question (the answer is a new ask).
  if (d.status === 'answered') return { word: 'Done', reason: null }
  // You picked one of its answers or wrote your own; the work goes on in the follow-up.
  if (d.status === 'clarified') return { word: 'Done', reason: CLARIFIED }
  if (d.status === 'declined') return { word: 'Done', reason: 'You said no.' }
  const words = tasks.map(t => ({ t, w: taskWord(t) }))
  // Open work (lib/company/words.ts OPEN_STATUSES) that isn't waiting on you is still Working.
  if (d.status === 'routing' || words.some(x => isOpen(x.t.status) && x.w.word === 'Working')) return { word: 'Working', reason: null }
  if (words.some(x => x.w.word === 'Needs you')) return { word: 'Needs you', reason: null }
  // The parts the team could do are finished; the part nobody can do waits for you in Needs you.
  if (open.length) return { word: 'Needs you', reason: partsNeedYou(open.length) }
  const failed = words.find(x => x.w.word === "Couldn't do it")
  if (failed) return { word: "Couldn't do it", reason: plainReason(failed.t.error_message ?? failed.w.reason, 'One piece of the work failed.') }
  if (owned.length) return { word: 'Done', reason: WITH_YOU }
  // Routed with nothing to do, or every task finished (cancelled counts as finished).
  return { word: 'Done', reason: null }
}

const ASK_COLS = 'id, text, target_exec, clarify, status, error_message, created_at, answer, outcome, thread_id, origin'
const TASK_COLS = 'id, directive_id, root_id, exec, product_id, task, status, origin, result, result_summary, error_message, created_at, finished_at'

export interface Ask extends AskRow { tasks: AskTask[]; gaps: GapOfAsk[]; state: AskState }

function withTasks(rows: AskRow[], tasks: AskTask[], gaps: GapOfAsk[]): Ask[] {
  const dirOf = new Map(tasks.filter(t => t.directive_id).map(t => [t.id, t.directive_id as string]))
  return rows.map(d => {
    // An ask's work: its own tasks and their hand-offs (a hand-off has no directive, only a root).
    const mine = tasks.filter(t => t.directive_id === d.id || (t.root_id && dirOf.get(t.root_id) === d.id))
    const missing = gaps.filter(g => g.directive_id === d.id)
    return { ...d, tasks: mine, gaps: missing, state: askState(d, mine, missing) }
  })
}

/** A gap of an ask, as the ask page shows it: a draft prepared for it, if any. */
export interface GapOfAsk extends AskGap { id: string; directive_id: string; draft: string | null }

/** The tasks of these asks, hand-offs included, and the gaps they ran into. */
async function workOf(ids: string[]): Promise<{ tasks: AskTask[]; gaps: GapOfAsk[] }> {
  if (!ids.length) return { tasks: [], gaps: [] }
  const supabase = db()
  const [{ data: roots }, { data: gaps }] = await Promise.all([
    supabase.from('tasks').select(`${TASK_COLS}, parent_id, tainted, taint_kind, used_notes, outcome`).in('directive_id', ids).order('created_at'),
    supabase.from('gaps').select('id, directive_id, capability, state, draft').in('directive_id', ids).order('created_at'),
  ])
  const rootIds = (roots ?? []).map(t => t.id as string)
  const { data: kids } = rootIds.length ? await supabase.from('tasks').select(`${TASK_COLS}, parent_id, tainted, taint_kind, used_notes, outcome`).in('root_id', rootIds).order('created_at') : { data: [] }
  const seen = new Set<string>()
  const tasks = [...(roots ?? []), ...(kids ?? [])].filter(t => !seen.has(t.id as string) && seen.add(t.id as string)) as AskTask[]
  return { tasks, gaps: (gaps ?? []) as GapOfAsk[] }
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

/** "14:05:09" in this computer's time zone: when one step of an ask happened. */
export function eventTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZone: localZone() })
}

/** "30 Nov, 14:05" in this computer's time zone. */
export function askedAt(iso: string): string {
  return new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: localZone() })
}

// ── threads (Slice 3a-5): an ask and its follow-ups, read top to bottom like a chat ─────────────

/** An open question for an ask, shown in its thread. */
export interface ThreadDecision { id: string; kind: 'clarify' | 'question' | 'gap'; question: string; options: string[]; /** A seat's decision (5a-1): the option it recommends, by its place. */ recommendation?: number | null; /** A gap card: each option's key, sent by its button. */ optionKeys?: string[]; tainted: boolean; /** A gap card's written fix, to copy. */ fix?: string; /** A gap card: why nobody on the team can do it. */ why?: string }

export interface ThreadAsk extends Ask {
  /** How the Chief of Staff read it. */
  understanding: string | null
  /** The call band the Ask bar showed when it was sent. */
  price: { calls?: unknown; label?: unknown; usd?: unknown } | null
  /** Character ranges that were pasted. */
  pasted: Array<{ start: number; end: number }>
  decisions: ThreadDecision[]
  /** What happened on it, in order (lib/ui/ask-events.ts). */
  events?: AskEventLine[]
  /** The repeat made from this ask, if any (Slice 4a-5). */
  repeat?: { id: string; words: string } | null
}

/**
 * Can this ask become a repeat ("Repeat this", Slice 4a-5)? One you typed, not marked or pasted,
 * finished, with exactly one part for one seat. lib/company/routines.ts makeRoutine checks again.
 */
export function canRepeat(a: Pick<ThreadAsk, 'origin' | 'tainted' | 'pasted' | 'status' | 'tasks' | 'state' | 'repeat'>): boolean {
  const parts = a.tasks.filter(t => !t.parent_id)
  return a.origin === 'founder' && !a.tainted && a.pasted.length === 0 && a.status === 'routed' && !a.repeat
    && a.state.word === 'Done' && parts.length === 1 && parts[0].exec !== 'founder' && parts[0].status === 'done'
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
    supabase.from('decisions').select('id, key, kind, directive_id, question, options, recommendation, tainted')
      .in('directive_id', ids).in('kind', ['clarify', 'question', 'gap']).in('state', ['open', 'not_now']).order('created_at'),
  ])
  // A gap card shows while its gap is open, with its options worked out by code (gaps.ts).
  const { gapFix, gapIdOf, gapOptions, gapsByIds } = await import('@/lib/company/gaps')
  const gapRows = new Map((await gapsByIds((open ?? []).filter(d => d.kind === 'gap').map(d => gapIdOf(d.key as string)).filter((x): x is string => !!x))).map(g => [g.id, g]))
  const cards = new Map<string, { options: string[]; optionKeys: string[]; fix?: string; why: string; tainted: boolean }>()
  for (const d of open ?? []) {
    if (d.kind !== 'gap') continue
    const g = gapRows.get(gapIdOf(d.key as string) ?? '')
    if (!g || g.state !== 'open') continue
    const marked = d.tainted === true || g.tainted
    const fix = marked ? null : await gapFix(g)
    const opts = marked ? [] : gapOptions(g.capability, fix !== null)
    cards.set(d.id as string, { options: opts.map(o => o.label), optionKeys: opts.map(o => o.action), ...(fix ? { fix } : {}), why: g.why, tainted: marked })
  }
  const asks = withTasks((rows ?? []) as AskRow[], tasks, gaps).map((a, i) => {
    const r = (rows ?? [])[i] as Record<string, unknown>
    return {
      ...a,
      understanding: typeof r.understanding === 'string' && r.understanding.trim() ? r.understanding : null,
      price: (r.price as ThreadAsk['price']) ?? null,
      pasted: Array.isArray(r.pasted) ? r.pasted as ThreadAsk['pasted'] : [],
      decisions: (open ?? []).filter(d => d.directive_id === a.id && (d.kind !== 'gap' || cards.has(d.id as string))).map(d => {
        const card = cards.get(d.id as string)
        return {
          id: d.id as string, kind: d.kind as ThreadDecision['kind'], question: String(d.question),
          options: card ? card.options : Array.isArray(d.options) ? (d.options as unknown[]).map(String) : [],
          ...(card ? { optionKeys: card.optionKeys } : {}),
          ...(d.kind === 'question' && typeof d.recommendation === 'number' ? { recommendation: d.recommendation as number } : {}),
          tainted: card ? card.tainted : d.tainted === true, ...(card?.fix ? { fix: card.fix } : {}), ...(card ? { why: card.why } : {}),
        }
      }),
    }
  })
  const { askEvents } = await import('./ask-events')
  const events = await askEvents(asks.map(a => ({ id: a.id, taskIds: a.tasks.map(t => t.id) }))).catch(() => new Map<string, AskEventLine[]>())
  // The repeats made from these asks (4a-5). Read-only here; lib/company/routines.ts writes them.
  const { data: reps } = await supabase.from('routines').select('id, source_directive_id, cadence, weekday, monthday').in('source_directive_id', ids).is('deleted_at', null)
  const { cadenceWords } = await import('@/lib/company/routines')
  const repeatOf = new Map((reps ?? []).map(r => [r.source_directive_id as string, { id: r.id as string, words: cadenceWords(r as Parameters<typeof cadenceWords>[0]) }]))
  const withEvents = asks.map(a => ({ ...a, events: events.get(a.id) ?? [], repeat: repeatOf.get(a.id) ?? null }))
  return { root, asks: withEvents, seat: threadSeat(withEvents) }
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
