// What happened, as rows (Slice 3b-1): run_events. Every writer goes through recordEvent,
// which redacts before anything is stored:
//   1. a tainted event (built from a customer's words or text the founder pasted) has every
//      text field replaced by its placeholder (shown()), so that text never lands here;
//   2. then key-shaped text (secret-scan.ts), this install's own secret values, and email
//      addresses and phone numbers it recognises become "[removed]";
//   3. then text is cut to 500 characters.
// Rows are kept 30 days (purgeOldEvents, at boot and after each night) and never backed up.
// Recording an event never fails the work it describes: errors are logged and swallowed.
import { db } from '@/lib/db'
import { nowMs } from '@/lib/utils/clock'
import { readLocalToken } from '@/lib/utils/local-guard'
import { shown, type TaintKind } from './marks'
import { hideSecrets, liveSecrets } from './secret-scan'
import { secretsGeneration } from './outside-keys'

export type EventKind = 'call' | 'action' | 'verdict' | 'status' | 'founder' | 'note'

export interface EventInput {
  kind: EventKind
  seat?: string | null
  taskId?: string | null
  directiveId?: string | null
  nightId?: string | null
  runId?: string | null
  /** Numbers, status words and short codes; any string in it is redacted too. */
  data?: Record<string, unknown>
  /** Built from a customer's words or pasted text: its text fields hold the placeholder only. */
  tainted?: boolean
  taintKind?: TaintKind | string | null
}

/** Free-text fields: replaced by the placeholder on a tainted event. Others are codes and numbers. */
export const TEXT_FIELDS = ['text', 'detail', 'summary', 'why', 'reason', 'task', 'question', 'message', 'content', 'understanding', 'answer'] as const
export const REMOVED = '[removed]'
export const MAX_TEXT = 500
export const KEEP_DAYS = 30

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
// A phone number: an optional +country code, then at least 9 digits in groups of 2-4 with
// spaces, dots, dashes or brackets between them. Dates (2026-11-30) and times don't match.
const PHONE = /(?<![\w+])(?:\+\d{1,3}[\s.-]?)?(?:\(\d{1,4}\)[\s.-]?)?\d{2,4}(?:[\s.-]?\d{2,4}){2,4}(?![\w])/g
const digits = (s: string) => s.replace(/\D/g, '').length

let secretsCache: { at: number; gen: number; values: string[] } | null = null
function secrets(): string[] {
  const now = performance.now()
  // A key connected or removed just now (6b-0) clears the cache at once.
  const gen = secretsGeneration()
  if (!secretsCache || secretsCache.gen !== gen || now - secretsCache.at > 60_000) secretsCache = { at: now, gen, values: liveSecrets(process.env, readLocalToken()) }
  return secretsCache.values
}

/** One string, redacted: keys, this install's secret values, email addresses, phone numbers; cut to 500. */
export function redact(text: string, live: string[] = secrets()): string {
  let t = hideSecrets(text, REMOVED)
  for (const s of live) if (s && t.includes(s)) t = t.split(s).join(REMOVED)
  t = t.replace(EMAIL, REMOVED)
  // Only runs of 9 or more digits: a count or a year never looks like a phone number.
  t = t.replace(PHONE, m => (digits(m) >= 9 ? REMOVED : m))
  return t.length > MAX_TEXT ? `${t.slice(0, MAX_TEXT - 1)}…` : t
}

/** The data as stored: tainted text replaced first, then every string redacted and cut. */
export function redactData(data: Record<string, unknown>, tainted: boolean, kind?: TaintKind | string | null, live: string[] = secrets()): Record<string, unknown> {
  const walk = (v: unknown, key: string | null, depth: number): unknown => {
    if (depth > 4) return null
    if (typeof v === 'string') {
      const t = tainted && key !== null && (TEXT_FIELDS as readonly string[]).includes(key) ? shown(v, true, kind) : v
      return redact(t, live)
    }
    if (Array.isArray(v)) return v.slice(0, 20).map(x => walk(x, key, depth + 1))
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k, depth + 1)]))
    return v
  }
  return walk(data, null, 0) as Record<string, unknown>
}

/** Writes one event. Never throws. */
export async function recordEvent(e: EventInput): Promise<void> {
  try {
    const tainted = e.tainted === true
    const { error } = await db().from('run_events').insert({
      at: new Date(nowMs()).toISOString(),
      kind: e.kind,
      seat: e.seat ?? null,
      task_id: e.taskId ?? null,
      directive_id: e.directiveId ?? null,
      night_id: e.nightId ?? null,
      run_id: e.runId ?? null,
      data: redactData(e.data ?? {}, tainted, e.taintKind),
      tainted,
    })
    if (error) console.error('[markos] could not record what happened:', error.message)
  } catch (err) {
    console.error('[markos] could not record what happened:', (err as Error).message)
  }
}

/** What a note is about (the old team room's message kinds, and hand-offs that weren't passed on). */
export type NoteAbout = 'report' | 'handoff' | 'move' | 'done' | 'failed' | 'issue' | 'meeting' | 'refused' | 'test'

/**
 * A note on the event log (Slice 3b-4): what the team room used to show, now in the thread and
 * What happened. The mark is worked out here, so no caller can forget it (the team room's old
 * rule): a note about a marked task is marked with the task's kind, every Customer team note
 * (report, hand-off, move, refused hand-off, anything) is marked as a customer's words, and a task whose mark can't be read
 * counts as marked. A note about a task is stamped with its ask and night. Never throws.
 */
export async function recordNote(n: {
  seat: string
  about: NoteAbout
  text: string
  /** The seats it was for (a hand-off's receiver, the seat a finished task reports back to). */
  seats?: string[]
  taskId?: string | null
  directiveId?: string | null
  nightId?: string | null
  tainted?: boolean
  taintKind?: TaintKind | null
  /** Extra codes for the line (a refused hand-off's reason and task). */
  extra?: Record<string, unknown>
  /** The seat run it belongs to, so the seat's room shows it while the run is live (7c-2). */
  runId?: string | null
}): Promise<void> {
  let tainted = n.tainted === true
  let taintKind: TaintKind | string | null = n.taintKind ?? null
  let directiveId = n.directiveId ?? null
  let nightId = n.nightId ?? null
  if (n.taskId) {
    try {
      const { data, error } = await db().from('tasks').select('tainted, taint_kind, directive_id, night_id').eq('id', n.taskId).maybeSingle()
      if (error) tainted = true
      else if (data) {
        if (data.tainted) { tainted = true; taintKind = taintKind ?? (data.taint_kind as string | null) }
        directiveId = directiveId ?? (data.directive_id as string | null)
        nightId = nightId ?? (data.night_id as string | null)
      }
    } catch { tainted = true }
  }
  // Every Customer team note can carry a customer's words, whatever it is about (a refused
  // hand-off from its report included): all of them are marked.
  if (n.seat === 'cx') { tainted = true; taintKind = taintKind ?? 'customer' }
  await recordEvent({
    kind: 'note', seat: n.seat, taskId: n.taskId ?? null, directiveId, nightId, runId: n.runId ?? null,
    data: { ...(n.extra ?? {}), about: n.about, text: n.text, ...(n.seats?.length ? { seats: n.seats } : {}) },
    tainted, taintKind: tainted ? taintKind ?? 'customer' : null,
  })
}

/** Deletes events older than KEEP_DAYS. Returns how many went. */
export async function purgeOldEvents(now: number = nowMs()): Promise<number> {
  const { count, error } = await db().from('run_events').delete({ count: 'exact' }).lt('at', new Date(now - KEEP_DAYS * 86400_000).toISOString())
  if (error) throw new Error(`Could not clear old records: ${error.message}`)
  return count ?? 0
}
