// Text marked as a customer's, read back so code can recognise it when it turns up again in
// words a model wrote (the morning brief, its decisions). Two users:
//   - the morning email hides any line that repeats it (lib/company/brief-email.ts);
//   - an ask that repeats it is marked too, so its tasks get no files, web or private context
//     (submitDirective in lib/engine/execs/chief-of-staff.ts, which Approve and Edit both reach).
//
// The check is word-for-word: SHARED_CHARS characters in a row. A model that rewords a
// customer's text in its own words gets past it; the Customer team's seat is handled by its
// own rule in lib/company/needs-you.ts.
import { db } from '@/lib/db'
import { nowMs } from '@/lib/utils/clock'

/** A line sharing this many characters in a row with marked text counts as repeating it. */
export const SHARED_CHARS = 40
export const LOOKBACK_DAYS = 14
/** Newest rows per source. Newest first, so the text a brief most likely repeats is never cut. */
export const MARKED_ROWS = 500
/** Longest stretch of one text that is kept (a pasted conversation can be 20,000 characters). */
const MAX_TEXT = 20_000

const DAY = 86400_000

const squash = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim()

/**
 * A checker for text marked as a customer's: true when a line shares SHARED_CHARS characters in
 * a row with any of `marked` (case and spacing ignored). A marked text shorter than that (but at
 * least 16 characters) counts when the whole of it appears in the line.
 *
 * The line's windows go in a set and the marked texts are scanned, not the other way round:
 * lines are few and short, marked text can run to megabytes.
 */
export function sharesMarkedText(marked: string[]): (line: string) => boolean {
  const long: string[] = []
  const short: string[] = []
  for (const raw of marked) {
    const t = squash(raw.slice(0, MAX_TEXT))
    if (t.length >= SHARED_CHARS) long.push(t)
    else if (t.length >= 16) short.push(t)
  }
  return (line: string) => {
    const l = squash(line)
    if (short.some(t => l.includes(t))) return true
    if (l.length < SHARED_CHARS) return false
    const windows = new Set<string>()
    for (let i = 0; i + SHARED_CHARS <= l.length; i++) windows.add(l.slice(i, i + SHARED_CHARS))
    for (const t of long) {
      for (let i = 0; i + SHARED_CHARS <= t.length; i++) if (windows.has(t.slice(i, i + SHARED_CHARS))) return true
    }
    return false
  }
}

/** Every string inside a JSON value (a report, a synthesis), depth-first. */
export function stringsIn(v: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 8) return out
  if (typeof v === 'string') { if (v) out.push(v) }
  else if (Array.isArray(v)) for (const x of v) stringsIn(x, out, depth + 1)
  else if (v && typeof v === 'object') for (const x of Object.values(v)) stringsIn(x, out, depth + 1)
  return out
}

/**
 * Text marked as a customer's from the last LOOKBACK_DAYS days, newest first in each source:
 * marked tasks, issues, asks, gaps and decisions; the pasted conversations themselves and what
 * was made of them; the Customer team's reports; drafted customer emails; and Support's
 * messages, their text and their reply drafts (6b-1); GitHub issue titles (6b-3) and Plausible's top
 * sources (7c-3). Never the event log
 * (run_events), which holds the placeholder only, nor the old team room's rows (3b-4: nothing
 * writes them any more).
 */
export async function markedTexts(): Promise<string[]> {
  const since = new Date(nowMs() - LOOKBACK_DAYS * DAY).toISOString()
  const supabase = db()
  const [tasks, issues, gaps, asks, notes, reports, customers, decisions, support, connectors] = await Promise.all([
    supabase.from('tasks').select('task, why, result_summary, error_message').eq('tainted', true).gte('created_at', since)
      .order('created_at', { ascending: false }).limit(MARKED_ROWS),
    supabase.from('issues').select('title, evidence').eq('tainted', true).gte('updated_at', since)
      .order('updated_at', { ascending: false }).limit(MARKED_ROWS),
    supabase.from('gaps').select('why, draft').eq('tainted', true).gte('created_at', since)
      .order('created_at', { ascending: false }).limit(MARKED_ROWS),
    supabase.from('directives').select('text').eq('tainted', true).gte('created_at', since)
      .order('created_at', { ascending: false }).limit(MARKED_ROWS),
    supabase.from('customer_notes').select('content, synthesis').gte('created_at', since)
      .order('created_at', { ascending: false }).limit(MARKED_ROWS),
    supabase.from('exec_reports').select('report').eq('exec', 'cx').gte('created_at', since)
      .order('created_at', { ascending: false }).limit(MARKED_ROWS),
    supabase.from('customers').select('draft_subject, draft_body').not('draft_body', 'is', null).gte('updated_at', since)
      .order('updated_at', { ascending: false }).limit(MARKED_ROWS),
    // A marked decision's words: filled into the Ask bar, cleared and typed back, still marked.
    supabase.from('decisions').select('question, options').eq('tainted', true).gte('created_at', since)
      .order('created_at', { ascending: false }).limit(MARKED_ROWS),
    // Support (6b-1): every customer message's subject and its reply draft, and the message text.
    supabase.from('support_messages').select('subject, draft_body, support_bodies(text)').gte('created_at', since)
      .order('created_at', { ascending: false }).limit(MARKED_ROWS),
    // GitHub's issue titles (6b-3) and Plausible's top sources (7c-3): shown only on your panel,
    // never in a prompt; marked all the same.
    supabase.from('connector_snapshots').select('titles').in('source', ['github', 'plausible']).gte('taken_at', since)
      .order('taken_at', { ascending: false }).limit(MARKED_ROWS),
  ])
  for (const r of [tasks, issues, gaps, asks, notes, reports, customers, decisions, support, connectors]) {
    if (r.error) throw new Error(`Could not read marked text: ${r.error.message}`)
  }
  return [
    ...(tasks.data ?? []).flatMap(t => [t.task, t.why, t.result_summary, t.error_message]),
    ...(issues.data ?? []).flatMap(i => [i.title, i.evidence]),
    ...(gaps.data ?? []).flatMap(g => [g.why, g.draft]),
    ...(asks.data ?? []).map(a => a.text),
    ...(notes.data ?? []).flatMap(n => [n.content, ...stringsIn(n.synthesis)]),
    ...(reports.data ?? []).flatMap(r => stringsIn(r.report)),
    ...(customers.data ?? []).flatMap(c => [c.draft_subject, c.draft_body]),
    ...(decisions.data ?? []).flatMap(d => [d.question, ...stringsIn(d.options)]),
    ...(support.data ?? []).flatMap(m => [m.subject, m.draft_body, ...stringsIn(m.support_bodies)]),
    ...(connectors.data ?? []).flatMap(c => stringsIn(c.titles)),
  ].filter((t): t is string => typeof t === 'string' && t.length > 0)
}

/** True when any of `lines` repeats text marked as a customer's. */
export async function repeatsMarkedText(lines: string[]): Promise<boolean> {
  const wanted = lines.filter(l => l && l.trim().length >= 16)
  if (!wanted.length) return false
  const isMarked = sharesMarkedText(await markedTexts())
  return wanted.some(isMarked)
}
