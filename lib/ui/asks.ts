import { db } from '@/lib/db'
import { localZone } from '@/lib/utils/clock'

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
}

export interface AskTask {
  id: string
  directive_id: string | null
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

/** The one status word for an ask, from the directive and its tasks. */
export function askState(d: Pick<AskRow, 'status' | 'clarify' | 'error_message'>, tasks: Pick<AskTask, 'status' | 'error_message'>[]): AskState {
  if (d.status === 'needs_clarity') return { word: 'Needs you', reason: d.clarify }
  if (d.status === 'failed') return { word: "Couldn't do it", reason: plainReason(d.error_message) }
  // You answered its question: the answer went out as a new ask.
  if (d.status === 'answered') return { word: 'Done', reason: null }
  if (d.status === 'routing' || tasks.some(t => t.status === 'queued' || t.status === 'running')) return { word: 'Working', reason: null }
  const failed = tasks.filter(t => t.status === 'failed')
  if (failed.length) return { word: "Couldn't do it", reason: plainReason(failed[0].error_message, 'One piece of the work failed.') }
  // Routed with nothing to do, or every task finished (cancelled counts as finished).
  return { word: 'Done', reason: null }
}

const ASK_COLS = 'id, text, target_exec, clarify, status, error_message, created_at'
const TASK_COLS = 'id, directive_id, exec, product_id, task, status, origin, result, result_summary, error_message, created_at, finished_at'

export interface Ask extends AskRow { tasks: AskTask[]; state: AskState }

function withTasks(rows: AskRow[], tasks: AskTask[]): Ask[] {
  return rows.map(d => {
    const mine = tasks.filter(t => t.directive_id === d.id)
    return { ...d, tasks: mine, state: askState(d, mine) }
  })
}

/** The newest asks first, each with its tasks. */
export async function listAsks(limit = 50): Promise<Ask[]> {
  const supabase = db()
  const { data: rows, error } = await supabase.from('directives').select(ASK_COLS).order('created_at', { ascending: false }).limit(limit)
  if (error) throw new Error(`Could not read your asks: ${error.message}`)
  const ids = (rows ?? []).map(r => r.id as string)
  const { data: tasks } = ids.length
    ? await supabase.from('tasks').select(TASK_COLS).in('directive_id', ids).order('created_at')
    : { data: [] }
  return withTasks((rows ?? []) as AskRow[], (tasks ?? []) as AskTask[])
}

/** One ask with its tasks, or null when there's no such ask. */
export async function getAsk(id: string): Promise<Ask | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null
  const supabase = db()
  const { data: row } = await supabase.from('directives').select(ASK_COLS).eq('id', id).maybeSingle()
  if (!row) return null
  const { data: tasks } = await supabase.from('tasks').select(TASK_COLS).eq('directive_id', id).order('created_at')
  return withTasks([row as AskRow], (tasks ?? []) as AskTask[])[0]
}

/** "30 Nov, 14:05" in this computer's time zone. */
export function askedAt(iso: string): string {
  return new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: localZone() })
}
