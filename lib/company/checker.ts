// The Checker (Slice 5a-2, D37-D41): every draft reaches you with a check, or "Not checked yet".
//
// 1. Code checks first (codeChecks, 0 AI calls), in two groups (D39):
//    blocking: a placeholder, anything shaped like a key or one of this install's secrets, a post
//              over its platform's hard length limit. Approve (one and all) and every send refuse
//              a draft with one of these until an edit makes code pass;
//    flags:    a number found nowhere in the product's facts or the ask, and a link to the
//              product's own site that doesn't answer. Code can be wrong about these, so they
//              only keep the draft out of Approve all.
// 2. Then the Checker, a seat of its own (`gate`, running as `director`), reads the drafts in one
//    tool-less call: no web, no files, no database, only the drafts, the product's public facts
//    and the house rules. A must-fix asks the writing seat for ONE revision, which code checks
//    again and the Checker reads once more; that second read is the verdict. A pass on the first
//    version never carries over to the revision.
// 3. The verdict is stored on the draft (`checked`, `draft_checked` on customers), bound to the
//    words it checked (`version`, a hash of them): any change to the words makes it stale, and
//    stale reads "Not checked yet". When the Checker can't run (it is off, Paused, a cap, Keep
//    everything on this computer refusing its AI, a failed call), the draft is `not_checked` with
//    one plain line why: out of Approve all, approvable one at a time.
//
// A pass never lifts a mark: a draft built from a customer's words stays out of Approve all.
// Nothing here sends, posts or approves anything.
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { db } from '@/lib/db'
import { findPlaceholder } from '@/lib/engine/sources'
import { ReviewNotesSchema } from '@/lib/engine/schemas'
import { refToString, type AgentKey } from '@/lib/llm/models'
import { nowIso, nowMs } from '@/lib/utils/clock'
import { readLocalToken } from '@/lib/utils/local-guard'
import { postText } from '@/lib/social/post-text'
import type { ModelRef } from '@/lib/llm/types'
import { IssueSchema, type Issue } from './actions'
import { recordEvent } from './events'
import { hideSecrets, liveSecrets } from './secret-scan'
import { OPEN_STATUSES } from './words'
import { isSeatOff, trackSeatWork } from './seat-of'

// ── The stored check ─────────────────────────────────────────────────────────

export const CHECK_STATES = ['passed', 'flagged', 'code_failed', 'not_checked'] as const
export type CheckState = (typeof CHECK_STATES)[number]

export const CheckedSchema = z.object({
  version: z.string(),
  state: z.enum(CHECK_STATES),
  code: z.array(IssueSchema),
  checker: z.array(IssueSchema),
  /** Who checked it, against who wrote it (aiPair): a second AI only on proof. */
  by: z.enum(['same_ai', 'second_ai', 'same_maker', 'maybe_same']).nullable(),
  model: z.string().nullable(),
  at: z.string(),
  why_not: z.string().optional(),
  /** Your own edit after a check: code checks ran again, the Checker didn't. */
  edited: z.boolean().optional(),
  /** Reads that ended not checked for a reason other than the Checker off or Paused: 3 and it waits for a click. */
  tries: z.number().int().nonnegative().optional(),
  /** 2: `version` covers the hashtags. Checks stored before have none (sameWords reads them as they were made). */
  v: z.literal(2).optional(),
})
export type Checked = z.infer<typeof CheckedSchema>

export interface DraftWords { title?: string | null; body?: string | null; platform?: string | null; hashtags?: string[] | null }

/** The words a post goes out with (the body and its hashtags, lib/social/post-text.ts); other drafts' body. */
export const sentText = (w: DraftWords): string => (w.hashtags?.length ? postText({ body: w.body ?? '', hashtags: w.hashtags }) : w.body ?? '')

/**
 * The version a check is bound to: a hash of the words it checked, hashtags included when there
 * are any (a draft with none hashes as before), so a hashtag edit makes the check stale too.
 */
export function draftVersion(w: DraftWords): string {
  const tags = w.hashtags?.length ? `\u0000${w.hashtags.join(' ')}` : ''
  return createHash('sha256').update(`${w.title ?? ''}\u0000${w.body ?? ''}${tags}`).digest('hex').slice(0, 16)
}

/** The version as it was hashed before hashtags counted: title and body only. */
function wordsOnlyVersion(w: DraftWords): string {
  return createHash('sha256').update(`${w.title ?? ''}\u0000${w.body ?? ''}`).digest('hex').slice(0, 16)
}

/**
 * Is a stored check for these words? A check stored before hashtags counted (no `v`) was bound to
 * the title and body only, so a post that already had hashtags then doesn't read "Edited by you
 * after the check" now; a check stored since covers the hashtags too (5a review, round 2).
 */
export function sameWords(c: Pick<Checked, 'version' | 'v'>, w: DraftWords): boolean {
  return c.version === draftVersion(w) || (c.v !== 2 && c.version === wordsOnlyVersion(w))
}

/** A stored check, validated; anything that doesn't fit reads as null ("Not checked yet"). */
export function readChecked(v: unknown): Checked | null {
  const r = CheckedSchema.safeParse(v)
  return r.success ? r.data : null
}

export const NOT_CHECKED = 'Not checked yet'
export const EDITED_AFTER = 'Edited by you after the check'
export const SAME_AI = 'Checked by the same AI that wrote it'
export const SAME_MAKER = 'Checked by another model from the company whose AI wrote it'
export const MAYBE_SAME = 'Checked by an AI that may be the same one that wrote it'
export const secondAiLabel = (model: string | null) => `Checked by a second AI${model ? ` (${model})` : ''}`

/** The words for who checked a draft. Null when no AI read it. */
export function byLabel(by: Checked['by'], model: string | null): string | null {
  return by === 'second_ai' ? secondAiLabel(model) : by === 'same_ai' ? SAME_AI : by === 'same_maker' ? SAME_MAKER : by === 'maybe_same' ? MAYBE_SAME : null
}

/**
 * Who makes each AI. Claude Code and an Anthropic key are both Anthropic. An OpenAI-compatible
 * address or Ollama can serve anyone's model (a router, a proxy, an open model of a big company's),
 * so they name no maker: such an AI is told apart only by its address and model.
 */
const MAKER: Partial<Record<ModelRef['provider'], string>> = { 'claude-code': 'anthropic', anthropic: 'anthropic', gemini: 'google', fake: 'fake' }

/**
 * The Checker's AI against the writer's (D38, review of 5a). Pure. "A second AI" only when both
 * makers are known and differ. The same maker and model is the same AI; the same maker with
 * another model says so. An address-only AI (OpenAI-compatible, Ollama) is the same AI at the same
 * address and model, and otherwise may be the same: MarkOS can't see whose model it serves.
 */
export function aiPair(checker: ModelRef, writer: ModelRef, bases: { compat?: string | null; ollama?: string | null } = {}): 'same_ai' | 'second_ai' | 'same_maker' | 'maybe_same' {
  const where = (r: ModelRef) => (r.provider === 'openai-compat' ? `compat|${bases.compat ?? ''}` : r.provider === 'ollama' ? `ollama|${bases.ollama ?? ''}` : null)
  const a = MAKER[checker.provider]
  const b = MAKER[writer.provider]
  if (a && b) return a !== b ? 'second_ai' : checker.model === writer.model ? 'same_ai' : 'same_maker'
  const wa = where(checker)
  const wb = where(writer)
  if (wa && wb && wa === wb && checker.model === writer.model) return 'same_ai'
  return 'maybe_same'
}

/** What a screen and a route read: the current check for these words, or not checked with why. */
export interface CheckView {
  state: CheckState
  code: Issue[]
  checker: Issue[]
  /** "Checked by the same AI that wrote it", or by a second AI; null when no AI read it. */
  label: string | null
  /** Why it wasn't checked, in one line; null when it was. */
  why: string | null
  /** The stored check is for other words: an edit since. */
  stale: boolean
}

export function checkView(raw: unknown, words: DraftWords): CheckView {
  const c = readChecked(raw)
  if (!c) return { state: 'not_checked', code: blockingIssues(words), checker: [], label: null, why: NOT_CHECKED, stale: false }
  if (!sameWords(c, words)) {
    // Words changed since: only code's blocking checks are certain now.
    return { state: blockingIssues(words).length ? 'code_failed' : 'not_checked', code: blockingIssues(words), checker: [], label: null, why: EDITED_AFTER, stale: true }
  }
  const label = byLabel(c.by, c.model)
  return { state: c.state, code: c.code, checker: c.checker, label, why: c.state === 'not_checked' ? (c.why_not ?? NOT_CHECKED) : null, stale: false }
}

/** What Approve and every send answer (409) while code's blocking check fails on the stored words. */
export const codeFailedText = (i: Issue) => `Fix what the automatic checks found first: ${i.what}`

/** The first blocking issue in the stored words, or null: re-run on every approve and send, never read from a stored check. */
export function firstBlock(kind: DraftKind, row: Record<string, unknown>): Issue | null {
  return blockingIssues(wordsOf(kind, row))[0] ?? null
}

/**
 * What else keeps a draft out of Approve all: built from a customer's words or pasted text, "may
 * have gone out", written by a team member that is off now (5a review: you turned it off, so its
 * drafts get your own look), or snoozed until tomorrow.
 */
export interface BatchOpts { tainted?: boolean; mayHaveGoneOut?: boolean; seatOff?: boolean; snoozed?: boolean }

/** May this draft go into Approve all (and Approve selected)? Only a current pass with none of BatchOpts. */
export function batchable(view: CheckView, opts: BatchOpts = {}): boolean {
  return view.state === 'passed' && !opts.tainted && !opts.mayHaveGoneOut && !opts.seatOff && !opts.snoozed
}

export const FROM_OFF_SEAT = 'From a team member that’s off: approve it on its own'

/** Why a draft isn't in Approve all, in one line; null when it is. */
export function batchWhy(view: CheckView, opts: BatchOpts = {}): string | null {
  if (opts.mayHaveGoneOut) return 'It may have gone out already: check before approving it again'
  if (view.state === 'code_failed') return `Fix what the automatic checks found first: ${view.code.find(i => i.severity === 'block')?.what ?? 'see the card'}`
  if (opts.snoozed) return 'Snoozed until tomorrow'
  if (opts.tainted) return 'Built from a customer’s words: approve it on its own'
  if (opts.seatOff) return FROM_OFF_SEAT
  if (view.state === 'flagged') return `Flagged: ${[...view.code, ...view.checker][0]?.what ?? 'see the card'}`
  if (view.state === 'not_checked') return view.why ?? NOT_CHECKED
  return null
}

/**
 * The seat that wrote a post or pitch, from its source_key: a task's seat (`task:<id>:<seat>:…`),
 * else Marketing, whose runs write the rest. Pure.
 */
export function draftSeat(sourceKey: string | null | undefined): string {
  return /^task:[0-9a-f-]{36}:([a-z_]+):/i.exec(sourceKey ?? '')?.[1] ?? 'cmo'
}

// ── Code checks (0 AI calls) ─────────────────────────────────────────────────

const X_LIMIT = 280
const isThread = (body: string) => /^\s*1[/.)]/m.test(body) && /^\s*2[/.)]/m.test(body)

/** The checks code is certain of. Pure (this install's secrets are read from the environment). */
export function blockingIssues(w: DraftWords, live: string[] = liveSecrets(process.env, readLocalToken())): Issue[] {
  const out: Issue[] = []
  const title = w.title ?? ''
  const body = w.body ?? ''
  // What will be posted: the body with its hashtags (lib/social/post-text.ts), not the body alone.
  const sent = sentText(w)
  const gap = findPlaceholder(sent) ?? findPlaceholder(title)
  if (gap) out.push({ what: `It still contains ${gap}`, severity: 'block' })
  const text = `${title}\n${sent}`
  if (hideSecrets(text, '\u0000') !== text || live.some(s => s && s.length >= 8 && text.includes(s))) {
    out.push({ what: 'It contains something shaped like a key or password', severity: 'block' })
  }
  if (w.platform === 'twitter' && sent.length > X_LIMIT && !isThread(body)) {
    out.push({ what: `It is ${sent.length} characters with its hashtags, over X’s ${X_LIMIT}`, severity: 'block' })
  }
  return out
}

/**
 * Numbers in the draft found nowhere in the facts: years (1900-2100), counts under 10 and the
 * draft's own list markers are ignored. Pure.
 */
export function numbersNotInFacts(text: string, facts: string): string[] {
  const norm = (s: string) => s.replace(/,/g, '')
  const known = new Set((norm(facts).match(/\d+(?:\.\d+)?/g) ?? []))
  const out: string[] = []
  const body = text.split('\n').map(l => l.replace(/^\s*\d+[.)/]\s+/, '')).join('\n')
  for (const m of norm(body).matchAll(/(?<![\w.])(\d+(?:\.\d+)?)(%|x\b|k\b)?/gi)) {
    const n = m[1]
    const v = Number(n)
    if (!m[2] && Number.isInteger(v) && v < 10) continue
    if (!m[2] && Number.isInteger(v) && v >= 1900 && v <= 2100) continue
    if (known.has(n)) continue
    if (!out.includes(m[0])) out.push(m[0])
  }
  return out
}

/** One own-site page fetch's answer: 'ok', 'broken' (with why) or 'unknown' (bot protection, never "broken"). */
export type PageAnswer = { state: 'ok' } | { state: 'broken'; why: string } | { state: 'unknown' }
type PageCheck = (url: string) => Promise<PageAnswer>

const shared = globalThis as { __markosPageCache?: Map<string, { at: number; a: PageAnswer }>; __markosPageCheck?: PageCheck | null }
const pageCache = (shared.__markosPageCache ??= new Map())
const HOUR = 3600_000

/** Tests only: answer own-site fetches without the network (null puts the real fetch back). */
export function setPageCheckForTests(fn: PageCheck | null): void {
  shared.__markosPageCheck = fn
  pageCache.clear()
}

async function fetchPage(url: string): Promise<PageAnswer> {
  if (shared.__markosPageCheck) return shared.__markosPageCheck(url)
  const { check } = await import('@/lib/engine/execs/qa')
  const c = await check(url)
  if (c.ok) return /bot protection/.test(c.problem ?? '') ? { state: 'unknown' } : { state: 'ok' }
  return { state: 'broken', why: c.problem ?? 'no answer' }
}

/** Own-site links only, each fetched by this computer at most once an hour (D41). */
async function pageAnswer(url: string): Promise<PageAnswer> {
  const hit = pageCache.get(url)
  if (hit && nowMs() - hit.at < HOUR) return hit.a
  const a = await fetchPage(url).catch((): PageAnswer => ({ state: 'unknown' }))
  pageCache.set(url, { at: nowMs(), a })
  return a
}

const hostOf = (u: string | null | undefined): string | null => {
  try { return u ? new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, '').toLowerCase() : null } catch { return null }
}

export interface CheckFacts {
  /** The product's facts, the ask and anything else a number may come from. */
  facts: string
  /** The product's own site (its domain is the only one fetched). */
  site: string | null
}

/** The flags: numbers with no source, own-site links that don't answer. Never blocking. */
export async function flagIssues(w: DraftWords, f: CheckFacts): Promise<Issue[]> {
  const out: Issue[] = []
  const nums = numbersNotInFacts(`${w.title ?? ''}\n${sentText(w)}`, f.facts)
  if (nums.length) out.push({ what: `${nums.slice(0, 3).join(', ')}: found nowhere in the product’s facts or the ask`, severity: 'flag' })
  const own = hostOf(f.site)
  if (own) {
    const links = [...new Set((sentText(w).match(/https?:\/\/[^\s)<>"']+/gi) ?? []).map(u => u.replace(/[.,;:!?]+$/, '')))]
    for (const url of links.filter(u => { const h = hostOf(u); return !!h && (h === own || h.endsWith(`.${own}`)) }).slice(0, 5)) {
      const a = await pageAnswer(url)
      if (a.state === 'broken') out.push({ what: `The link ${url} doesn’t answer (${a.why})`, severity: 'flag' })
    }
  }
  return out
}

export async function codeChecks(w: DraftWords, f: CheckFacts): Promise<Issue[]> {
  return [...blockingIssues(w), ...await flagIssues(w, f)]
}

// ── Drafts, by kind ──────────────────────────────────────────────────────────

export type DraftKind = 'post' | 'outreach' | 'pitch' | 'customer'

export interface Draft extends DraftWords {
  kind: DraftKind
  id: string
  productId: string | null
  /** Built from a customer's words or pasted text. */
  tainted: boolean
  /** The row's updated_at when it was read: a revision is written only onto these words. */
  stamp?: string | null
  /** The check stored on the row when it was read (its tries carry over to the next read). */
  prior?: unknown
}

const TABLE: Record<DraftKind, { table: string; col: string; select: string }> = {
  post: { table: 'content_items', col: 'checked', select: 'id, product_id, platform, title, body, hashtags, checked, status, updated_at, source_key' },
  outreach: { table: 'outreach_targets', col: 'checked', select: 'id, product_id, name, draft_subject, outreach_draft, checked, status, updated_at' },
  pitch: { table: 'pipeline', col: 'checked', select: 'id, product_id, name, pitch_subject, pitch_body, checked, stage, updated_at, source_key' },
  customer: { table: 'customers', col: 'draft_checked', select: 'id, product_id, draft_subject, draft_body, draft_checked, updated_at' },
}

/** The words of one stored draft, as its card shows them. */
export function wordsOf(kind: DraftKind, r: Record<string, unknown>): DraftWords {
  const s = (v: unknown) => (typeof v === 'string' ? v : null)
  if (kind === 'post') return { title: s(r.title), body: s(r.body), platform: s(r.platform), hashtags: Array.isArray(r.hashtags) ? r.hashtags.filter((h): h is string => typeof h === 'string') : null }
  if (kind === 'outreach') return { title: s(r.draft_subject), body: s(r.outreach_draft), platform: 'email' }
  if (kind === 'pitch') return { title: s(r.pitch_subject), body: s(r.pitch_body), platform: 'email' }
  return { title: s(r.draft_subject), body: s(r.draft_body), platform: 'email' }
}

/** The stored check of one row, by kind. */
export const checkedOf = (kind: DraftKind, r: Record<string, unknown>): unknown => r[TABLE[kind].col]

/**
 * Still a draft the Checker may read (5a review, round 2): open (not approved, sent, dropped or
 * moved on) and not edited by you since its last check (D39: your own words aren't re-read).
 */
function stillOpen(kind: DraftKind, r: Record<string, unknown>): boolean {
  if (readChecked(r[TABLE[kind].col])?.edited) return false
  if (kind === 'post') return r.status === 'draft'
  if (kind === 'outreach') return r.status === 'identified' || r.status === 'draft_ready'
  if (kind === 'pitch') return r.stage === 'identified'
  return true
}

async function loadDrafts(kind: DraftKind, ids: string[], opts: { open?: boolean } = {}): Promise<Draft[]> {
  if (!ids.length) return []
  const t = TABLE[kind]
  const { data } = await db().from(t.table).select(t.select).in('id', ids)
  return ((data ?? []) as unknown as Array<Record<string, unknown>>)
    .filter(r => (wordsOf(kind, r).body ?? '').trim() && (!opts.open || stillOpen(kind, r)))
    .map(r => ({ kind, id: String(r.id), productId: (r.product_id as string | null) ?? null, tainted: kind === 'customer', stamp: (r.updated_at as string | null) ?? null, prior: r[t.col], ...wordsOf(kind, r) }))
}

/** Stores a check, only while the row still holds the words it checked (an edit meanwhile keeps its own). */
/** What a read saw of a row when it began: its updated_at and the time of the check stored on it. */
export interface ReadFence { stamp: string | null; at: string | null }

/** Said when a verdict came back for words, or over a check, that changed while it was being read. */
export const CHANGED_WHILE_READ = 'It changed while the Checker read it'

/**
 * Stores a check, only while the row still holds the words it checked (an edit meanwhile keeps its
 * own). With `fence` (5a review, round 3): only if nothing changed since the read began, neither
 * the row (updated_at) nor its stored check (a newer check written meanwhile). Otherwise the verdict
 * is for something else: the draft is written "Not checked yet" for its current words, so the
 * re-queue reads it cleanly, unless you edited it (your edit's own check stands, D39).
 */
async function writeChecked(d: Draft, c: Checked, fence?: ReadFence): Promise<CheckState | null> {
  const t = TABLE[d.kind]
  const { data } = await db().from(t.table).select(t.select).eq('id', d.id).maybeSingle()
  if (!data) return null
  const now = data as unknown as Record<string, unknown>
  const words = wordsOf(d.kind, now)
  const current = readChecked(now[t.col])
  if (fence && ((now.updated_at as string | null) !== fence.stamp || (current?.at ?? null) !== fence.at)) {
    if (current?.edited) return null
    // 5a item 105(b), 6a-1: a newer check is already there (its `at` isn't the fence's), so this
    // stale verdict leaves it alone and reports the check that is there.
    if ((current?.at ?? null) !== fence.at) return current?.state ?? null
    const code = blockingIssues(words)
    const why = { state: code.length ? 'code_failed' as const : 'not_checked' as const, code, checker: [], by: null, model: null }
    // Written only while the row still holds the fence's check: a check landing between the read
    // above and this write is never overwritten.
    let q = db().from(t.table).update({ [t.col]: stored(words, code.length ? why : { ...why, ...notCheckedState(now[t.col], words, CHANGED_WHILE_READ) }) }).eq('id', d.id)
    q = fence.at === null ? q.or(`${t.col}.is.null,${t.col}->>at.is.null`) : q.eq(`${t.col}->>at`, fence.at)
    const { data: wrote } = await q.select('id')
    if (wrote?.length) return why.state
    const { data: after } = await db().from(t.table).select(t.col).eq('id', d.id).maybeSingle()
    return readChecked((after as unknown as Record<string, unknown> | null)?.[t.col])?.state ?? null
  }
  if (draftVersion(words) !== c.version) return null
  await db().from(t.table).update({ [t.col]: c }).eq('id', d.id)
  return c.state
}

/** The fence of a draft as loaded: its row stamp and the check it held then. */
const fenceOf = (d: Draft): ReadFence => ({ stamp: d.stamp ?? null, at: readChecked(d.prior)?.at ?? null })

/** What a run's review is about to read (5a review, round 3): each draft's fence, by id, before the read. */
export async function fenceRunDrafts(kind: 'post' | 'outreach', outputId: string): Promise<Map<string, ReadFence>> {
  const t = TABLE[kind]
  const { data } = await db().from(t.table).select(`id, updated_at, ${t.col}`).eq('output_id', outputId)
  return new Map(((data ?? []) as unknown as Array<Record<string, unknown>>).map(r => [String(r.id), { stamp: (r.updated_at as string | null) ?? null, at: readChecked(r[t.col])?.at ?? null }]))
}

// ── A group of drafts, checked together ──────────────────────────────────────

/**
 * One check covers a group: the drafts and pitches one task kept, one customer's draft, one draft
 * made before the upgrade. Its id names it: `task:<id>`, `customer:<id>`, `post:<id>`,
 * `outreach:<id>`, `pitch:<id>`.
 */
export interface DraftGroup {
  id: string
  productId: string | null
  /** The seat (or agent) that wrote it, which revises it once. */
  writer: AgentKey
  drafts: Draft[]
  /** What a number may come from besides the product's facts: the ask, the task. */
  extraFacts?: string
  /** Built from a customer's words or pasted text: checked like any other, never lifted. */
  tainted?: boolean
}

export async function loadGroup(groupId: string): Promise<DraftGroup | null> {
  const [kind, id] = groupId.split(':')
  if (!id) return null
  if (kind === 'task') {
    const { data: t } = await db().from('tasks').select('id, exec, task, product_id, tainted').eq('id', id).maybeSingle()
    if (!t?.product_id) return null
    const like = `task:${id}:${t.exec}:`
    const [{ data: posts }, { data: pitches }] = await Promise.all([
      db().from('content_items').select('id').like('source_key', `${like}draft:%`).eq('status', 'draft'),
      db().from('pipeline').select('id').like('source_key', `${like}pipeline:%`).not('pitch_body', 'is', null),
    ])
    const drafts = [
      ...await loadDrafts('post', (posts ?? []).map(r => String(r.id)), { open: true }),
      ...await loadDrafts('pitch', (pitches ?? []).map(r => String(r.id)), { open: true }),
    ].map(d => ({ ...d, tainted: !!t.tainted }))
    return { id: groupId, productId: t.product_id as string, writer: t.exec as AgentKey, drafts, extraFacts: String(t.task ?? ''), tainted: !!t.tainted }
  }
  const k = kind as DraftKind
  if (!(k in TABLE)) return null
  // Read at run time, so a draft you edited or approved after it was queued is left alone.
  const drafts = await loadDrafts(k, [id], { open: true })
  if (!drafts.length) return null
  const writer: AgentKey = k === 'customer' ? 'cx' : k === 'pitch' ? 'sales' : k === 'outreach' ? 'distribution' : 'content'
  // A task's post or pitch checked again on its own (a re-queue): its task still wrote it, and its
  // mark and its ask's numbers still count.
  if (k === 'post' || k === 'pitch') {
    const { data: row } = await db().from(TABLE[k].table).select('source_key').eq('id', id).maybeSingle()
    const from = /^task:([0-9a-f-]{36}):/i.exec(String(row?.source_key ?? ''))?.[1]
    if (from) {
      const { data: t } = await db().from('tasks').select('exec, task, tainted').eq('id', from).maybeSingle()
      if (t) return { id: groupId, productId: drafts[0].productId, writer: t.exec as AgentKey, drafts: drafts.map(d => ({ ...d, tainted: !!t.tainted })), extraFacts: String(t.task ?? ''), tainted: !!t.tainted }
    }
  }
  return { id: groupId, productId: drafts[0].productId, writer, drafts, tainted: k === 'customer' }
}

const CHECKER_SYSTEM = `You are the Checker on a small team working for a solo founder. You read drafts before the founder sees them.
You have no tools: judge only from the drafts, the product's public facts and the house rules given here.
Mark something must_fix only if it would embarrass the founder or mislead someone:
- It states a fact about the product, a number or a claim that the facts don't support.
- It breaks a house rule, or is generic filler that could be about any product.
- It is incomplete or not ready to send or post.
Use should_fix for improvements worth making but not required.
Start every problem with the draft's number in brackets, like [1].
Verdict "revise" only if there is at least one must_fix issue; otherwise "pass".`

export const CHECKER_OFF = 'The Checker is off'
export const KEEP_LOCAL_REFUSED = 'Keep everything on this computer is on, and the Checker’s AI isn’t on this computer'
export const LIMIT_REACHED = 'A limit was reached before the Checker could read it'
export const PAUSED_DUE = 'Paused when it was due'
/** After this many reads that ended not checked, a draft waits for your click (Check again). */
export const MAX_TRIES = 3
export const TRIED_OUT = `The Checker couldn’t read it after ${MAX_TRIES} tries. Press Check again, or approve it on its own`

/** Why the Checker didn't run, in one plain line. */
export function whyNotChecked(err: unknown): string {
  const e = err as { name?: string; cap?: string; message?: string; key?: string; scope?: string }
  if (e?.name === 'SeatOff') return CHECKER_OFF
  if (e?.name === 'LocalOnlyRefused') return KEEP_LOCAL_REFUSED
  if (e?.name === 'CapReached' && e.cap === 'paused') return PAUSED_DUE
  // 'attempts' on the call itself is its own tries running out: the AI didn't answer, no limit of
  // yours. The night's call cap, or a writing seat's night limit on the revision (5b-4), is a limit.
  if (e?.name === 'CapReached' && e.cap === 'attempts' && (e.scope ?? 'call') === 'call') return 'The Checker’s AI didn’t answer'
  if (e?.name === 'CapReached' || e?.name === 'BudgetExceededError') return LIMIT_REACHED
  if (e?.name === 'PausedError') return PAUSED_DUE
  return 'The Checker’s AI didn’t answer'
}

/**
 * The not-checked check to store: a read that ended not checked counts a try, unless the Checker
 * was off or MarkOS Paused (those come back by themselves). The third try asks for your click.
 * A try from an earlier version of the words never counts. Pure.
 */
export function notCheckedState(prior: unknown, words: DraftWords, why: string): Pick<Checked, 'why_not' | 'tries'> {
  const p = readChecked(prior)
  const before = p && p.state === 'not_checked' && sameWords(p, words) ? p.tries ?? 0 : 0
  if (why === CHECKER_OFF || why === PAUSED_DUE || why === CHANGED_WHILE_READ) return { why_not: why, tries: before }
  const tries = before + 1
  return { why_not: tries >= MAX_TRIES ? TRIED_OUT : why, tries }
}

async function publicFacts(productId: string | null): Promise<{ text: string; site: string | null; rules: string[] }> {
  if (!productId) return { text: '', site: null, rules: [] }
  const [{ data: p }, { data: rules }] = await Promise.all([
    db().from('products').select('name, url, description').eq('id', productId).maybeSingle(),
    db().from('house_rules').select('rule').eq('product_id', productId).eq('active', true).limit(30),
  ])
  const text = p ? `${p.name}${p.url ? ` (${p.url})` : ''}: ${p.description ?? 'no description yet'}` : ''
  return { text, site: (p?.url as string | null) ?? null, rules: (rules ?? []).map(r => String(r.rule)) }
}

/** Is the Checker taking work? Off or turned off by the seat breaker: no. */
async function checkerWorking(): Promise<boolean> {
  const { data } = await db().from('seats').select('status, tripped_at').eq('key', 'gate').maybeSingle()
  return !!data && data.status === 'active' && !data.tripped_at
}

/** Same AI, or a second one: the Checker's provider against the writer's (D38). */
async function labelFor(writer: AgentKey): Promise<{ by: NonNullable<Checked['by']>; model: string }> {
  const [{ effectiveModel }, { compatConnection, ollamaUrl }] = await Promise.all([import('./llm'), import('@/lib/llm/connection')])
  const mine = effectiveModel('director', {})
  const theirs = effectiveModel(writer, {})
  return { by: aiPair(mine, theirs, { compat: compatConnection()?.baseUrl ?? null, ollama: ollamaUrl() }), model: refToString(mine) }
}

const forDraft = (issues: Array<{ severity: string; problem: string }>, n: number, total: number): Issue[] =>
  issues.filter(i => { const m = i.problem.match(/^\s*\[(\d+)\]/); return m ? Number(m[1]) === n : total >= 1 })
    .map(i => ({ what: i.problem.replace(/^\s*\[\d+\]\s*/, '').slice(0, 300), severity: i.severity === 'must_fix' ? 'block' as const : 'flag' as const }))

/** The Checker's one read of these drafts (as `director`, seat `gate`): issues per draft, by place. */
async function read(group: DraftGroup, drafts: DraftWords[], facts: { text: string; rules: string[] }, signal?: AbortSignal): Promise<Issue[][]> {
  const { generateObject } = await import('./llm')
  const { data } = await generateObject({ agent: 'director', productId: group.productId, signal }, {
    system: CHECKER_SYSTEM,
    schema: ReviewNotesSchema,
    maxOutputTokens: 2000,
    purpose: 'check',
    // Each draft as it will go out: a post's hashtags included.
    prompt: `## THE PRODUCT (public facts only)\n${facts.text || '- none'}\n\n## HOUSE RULES\n${facts.rules.map(r => `- ${r}`).join('\n') || '- none'}\n\n## DRAFTS\n${drafts.map((d, i) => `[${i + 1}] ${d.platform ? `(${d.platform}) ` : ''}${d.title ? `${d.title}\n` : ''}${sentText(d)}`).join('\n\n')}\n\nCheck each draft. Return your verdict and issues.`,
  })
  return drafts.map((_, i) => forDraft(data.issues, i + 1, drafts.length))
}

const ReviseSchema = z.object({ drafts: z.array(z.object({ title: z.string(), body: z.string() })) })

/** One revision by the writing seat: every must-fix applied, nothing new invented. */
async function revise(group: DraftGroup, drafts: Draft[], issues: Issue[][], signal?: AbortSignal): Promise<DraftWords[] | null> {
  const { generateObject } = await import('./llm')
  const { data } = await generateObject({ agent: group.writer, productId: group.productId, signal }, {
    system: 'The Checker read your drafts. Apply every must-fix note exactly and keep everything else as it was. Do not add facts, numbers, contacts or links that are not already there. Return every draft, in the same order.',
    schema: ReviseSchema,
    maxOutputTokens: 4000,
    purpose: 'revise:check',
    prompt: drafts.map((d, i) => `[${i + 1}] ${d.title ?? ''}\n${d.body ?? ''}\nNotes:\n${issues[i].map(x => `- [${x.severity === 'block' ? 'must_fix' : 'should_fix'}] ${x.what}`).join('\n') || '- none'}`).join('\n\n'),
  })
  if (data.drafts.length !== drafts.length) return null
  // The revision changes the title and body only; a post keeps its hashtags.
  return data.drafts.map((r, i) => ({ title: drafts[i].title === null ? null : r.title, body: r.body, platform: drafts[i].platform, hashtags: drafts[i].hashtags ?? null }))
}

/** The History reason a Checker revision leaves (lib/engine/items.ts keeps the same table). */
export const REVISED_BY_CHECKER = 'before the Checker’s revision'

/**
 * Saves a revision's words on its row, the way the draft's own writer stores them, but only onto
 * the words the Checker read: the row must be unchanged since (its updated_at) and still an open
 * draft. A draft you approved, edited, sent or dropped while the Checker read it keeps your
 * version, and false comes back: the revision is dropped and nothing is written for it.
 *
 * The words it replaces are kept in History first (item_versions), as an edit or a rewrite keeps
 * them (lib/engine/items.ts), so the version the writer made can be put back. Posts and outreach
 * messages, the two kinds History shows and restores; the copy is removed when the revision isn't
 * written after all.
 */
async function saveWords(d: Draft, w: DraftWords): Promise<boolean> {
  if (!d.stamp) return false
  const t = TABLE[d.kind]
  const kept = d.kind === 'post' || d.kind === 'outreach' ? await keepVersion(t.table, d) : null
  if (kept === false) return false
  const now = nowIso()
  const patch = d.kind === 'post' ? { title: w.title, body: w.body, updated_at: now }
    : d.kind === 'outreach' ? { draft_subject: w.title, outreach_draft: w.body, updated_at: now }
      : d.kind === 'pitch' ? { pitch_subject: w.title, pitch_body: w.body, updated_at: now }
        : { draft_subject: w.title, draft_body: w.body, updated_at: now }
  let q = db().from(t.table).update(patch).eq('id', d.id).eq('updated_at', d.stamp)
  if (d.kind === 'post') q = q.eq('status', 'draft')
  else if (d.kind === 'outreach') q = q.in('status', ['identified', 'draft_ready'])
  else if (d.kind === 'pitch') q = q.eq('stage', 'identified')
  else q = q.not('draft_body', 'is', null)
  const { data, error } = await q.select('id, updated_at')
  const saved = !error && (data ?? []).length > 0
  if (!saved && typeof kept === 'string') await db().from('item_versions').delete().eq('id', kept)
  // The row now holds the revision: its check is fenced on this stamp, not the one read before.
  if (saved) d.stamp = ((data ?? [])[0] as { updated_at?: string | null }).updated_at ?? d.stamp
  return saved
}

/** Copies the whole row, as the Checker read it, into History. The copy's id; false when the row moved on since. */
async function keepVersion(table: string, d: Draft): Promise<string | false> {
  const { data: row } = await db().from(table).select('*').eq('id', d.id).maybeSingle()
  if (!row || row.updated_at !== d.stamp) return false
  const { data: kept, error } = await db().from('item_versions').insert({ item_table: table, item_id: d.id, content: row, reason: REVISED_BY_CHECKER }).select('id').single()
  if (error || !kept) throw new Error(`Could not keep the version before the Checker’s revision: ${error?.message ?? 'no copy was made'}`)
  return kept.id as string
}

function stored(words: DraftWords, s: Omit<Checked, 'version' | 'at'>): Checked {
  return { ...s, version: draftVersion(words), v: 2, at: nowIso() }
}

/**
 * Checks one group (D40): code first, then one Checker read, at most one revision and one more
 * read. Writes each draft's check and one 'verdict' event per draft. Never throws for a Checker
 * that can't run: the drafts are written not checked, with why. Returns the states written.
 */
export async function checkGroup(group: DraftGroup, signal?: AbortSignal): Promise<CheckState[]> {
  if (!group.drafts.length) return []
  // Turn off on the Checker (5a-5) stops this read now: its drafts are written not checked, "The
  // Checker is off", and nothing more is asked of any AI for them.
  const own = new AbortController()
  const follow = () => own.abort(signal?.reason)
  if (signal?.aborted) follow()
  else signal?.addEventListener('abort', follow, { once: true })
  const untrack = trackSeatWork('gate', r => { if (!own.signal.aborted) own.abort(r) })
  // Being read now (5a review, round 2): the minute's re-queue leaves these alone however long the read takes.
  const keys = [group.id, ...group.drafts.map(d => `${d.kind}:${d.id}`)]
  for (const k of keys) reading.set(k, (reading.get(k) ?? 0) + 1)
  try {
    return await checkGroupNow(group, own.signal)
  } finally {
    for (const k of keys) { const n = (reading.get(k) ?? 1) - 1; if (n > 0) reading.set(k, n); else reading.delete(k) }
    untrack()
    signal?.removeEventListener('abort', follow)
  }
}

/** Groups and drafts the Checker is reading now, in this process (a count each, on globalThis). */
const reading: Map<string, number> = ((globalThis as { __markosChecking?: Map<string, number> }).__markosChecking ??= new Map())

/** Waiting for its place or being read: a re-queue would only spend a slot on it again. */
async function inHand(groupId: string): Promise<boolean> {
  if (reading.has(groupId)) return true
  const { checkInHand } = await import('./wakes')
  return checkInHand(groupId)
}

/** A stop that isn't a Turn off: the work is stopped, and nothing is written for it. */
const stoppedBy = (signal: AbortSignal | undefined) => !!signal?.aborted && !isSeatOff(signal.reason)

async function checkGroupNow(group: DraftGroup, signal: AbortSignal): Promise<CheckState[]> {
  const facts = await publicFacts(group.productId)
  const f: CheckFacts = { facts: `${facts.text}\n${group.extraFacts ?? ''}`, site: facts.site }
  const code = await Promise.all(group.drafts.map(d => codeChecks(d, f)))
  const states: CheckState[] = []
  const done = async (d: Draft, words: DraftWords, c: Omit<Checked, 'version' | 'at'>) => {
    // Fenced (round 3): a newer check, or other words, since this read began make it not checked.
    states.push(await writeChecked(d, stored(words, c), fenceOf(d)) ?? c.state)
    await recordEvent({
      kind: 'verdict', seat: 'gate', taskId: group.id.startsWith('task:') ? group.id.slice(5) : null,
      data: { action: 'verdict', draft: d.kind, state: c.state, code: c.code.length, checker: c.checker.length, by: c.by },
      tainted: !!group.tainted || d.tainted, taintKind: group.tainted || d.tainted ? 'customer' : null,
    })
  }
  // 1. A blocking code result: code_failed, and no Checker call for that draft.
  const toRead: number[] = []
  for (const [i, d] of group.drafts.entries()) {
    if (code[i].some(x => x.severity === 'block')) await done(d, d, { state: 'code_failed', code: code[i], checker: [], by: null, model: null })
    else toRead.push(i)
  }
  if (!toRead.length) return states
  const reading = toRead.map(i => group.drafts[i])
  const notChecked = async (why: string) => {
    for (const i of toRead) {
      const d = group.drafts[i]
      await done(d, d, { state: 'not_checked', code: code[i], checker: [], by: null, model: null, ...notCheckedState(d.prior, d, why) })
    }
    return states
  }
  if (!(await checkerWorking())) return notChecked(CHECKER_OFF)
  let label: { by: NonNullable<Checked['by']>; model: string }
  let first: Issue[][]
  try {
    label = await labelFor(group.writer)
    first = await read(group, reading, facts, signal)
  } catch (err) {
    if (stoppedBy(signal)) throw err
    return notChecked(whyNotChecked(err))
  }
  const mustFix = first.some(x => x.some(i => i.severity === 'block'))
  if (!mustFix) {
    for (const [j, i] of toRead.entries()) {
      const flagged = code[i].length > 0 || first[j].some(x => x.severity === 'block')
      await done(group.drafts[i], group.drafts[i], { state: flagged ? 'flagged' : 'passed', code: code[i], checker: first[j], ...label })
    }
    return states
  }
  // 2. One revision by the writing seat, code checks again, and one more read: that read decides.
  let revised: DraftWords[] | null = null
  try {
    revised = await revise(group, reading, first, signal)
  } catch (err) {
    if (stoppedBy(signal)) throw err
    // The Checker turned off while its revision was being written: not checked, as if off from the start.
    if (isSeatOff(signal.reason) || (isSeatOff(err) && err.seat === 'gate')) return notChecked(CHECKER_OFF)
  }
  if (!revised) {
    for (const [j, i] of toRead.entries()) await done(group.drafts[i], group.drafts[i], { state: 'flagged', code: code[i], checker: first[j], ...label })
    return states
  }
  // A draft that changed or left Review while the Checker read it keeps your version: no revision, no check.
  const saved: boolean[] = []
  for (const [j, i] of toRead.entries()) saved.push(await saveWords(group.drafts[i], revised[j]))
  const code2 = await Promise.all(revised.map(w => codeChecks(w, f)))
  const again: number[] = []
  for (const [j, i] of toRead.entries()) {
    if (!saved[j]) continue
    if (code2[j].some(x => x.severity === 'block')) await done(group.drafts[i], revised[j], { state: 'code_failed', code: code2[j], checker: [], by: null, model: null })
    else again.push(j)
  }
  if (!again.length) return states
  let second: Issue[][]
  try {
    second = await read(group, again.map(j => revised![j]), facts, signal)
  } catch (err) {
    if (stoppedBy(signal)) throw err
    // New words: no try from the earlier version carries over (notCheckedState compares versions).
    for (const j of again) await done(group.drafts[toRead[j]], revised[j], { state: 'not_checked', code: code2[j], checker: [], by: null, model: null, ...notCheckedState(null, revised[j], whyNotChecked(err)) })
    return states
  }
  for (const [k, j] of again.entries()) {
    const flagged = code2[j].length > 0 || second[k].some(x => x.severity === 'block')
    await done(group.drafts[toRead[j]], revised[j], { state: flagged ? 'flagged' : 'passed', code: code2[j], checker: second[k], ...label })
  }
  return states
}

/** Checks a group by its id (a scheduler wake, by day). */
export async function runCheck(groupId: string, signal?: AbortSignal): Promise<CheckState[]> {
  const g = await loadGroup(groupId)
  return g ? checkGroup(g, signal) : []
}

/**
 * Where a check runs (D40): at night, inside the step that made the drafts, so its calls count in
 * the night's caps; by day, as a scheduler wake behind your asks and routing. Never throws.
 */
export async function requestCheck(groupId: string, opts: { night?: boolean; signal?: AbortSignal } = {}): Promise<void> {
  try {
    const { currentNight } = await import('./call')
    if (opts.night ?? currentNight() !== null) { await runCheck(groupId, opts.signal); return }
    const { wake } = await import('./wakes')
    wake('check', groupId)
  } catch (err) {
    if (!opts.signal?.aborted) console.error('[markos] could not check drafts:', (err as Error).message)
  }
}

/** Writes "not checked" with why for drafts a writer kept while the Checker couldn't run at all. */
export async function notChecked(group: DraftGroup, why: string): Promise<void> {
  const facts = await publicFacts(group.productId)
  for (const d of group.drafts) {
    const code = await codeChecks(d, { facts: `${facts.text}\n${group.extraFacts ?? ''}`, site: facts.site })
    const blocked = code.some(x => x.severity === 'block')
    await writeChecked(d, stored(d, { state: blocked ? 'code_failed' : 'not_checked', code, checker: [], by: null, model: null, ...(blocked ? {} : notCheckedState(d.prior, d, why)) }))
  }
}

/** Your own edit: code checks run again, the Checker doesn't (D39). Reads "Edited by you after the check". */
export async function afterFounderEdit(kind: DraftKind, id: string): Promise<void> {
  const [d] = await loadDrafts(kind, [id])
  if (!d) return
  const facts = await publicFacts(d.productId)
  const code = await codeChecks(d, { facts: facts.text, site: facts.site })
  const blocked = code.some(x => x.severity === 'block')
  await writeChecked(d, stored(d, { state: blocked ? 'code_failed' : 'not_checked', code, checker: [], by: null, model: null, edited: true, ...(blocked ? {} : { why_not: EDITED_AFTER }) }))
}

// ── The marketing run's review is the check (D40) ────────────────────────────

/**
 * The drafts a marketing agent's output made (content_items or outreach_targets with its
 * output_id) get the director's review of that output as their check: nothing is read twice.
 * `review` is the review of the version those drafts came from: after a revision, the second
 * review, never the first. Null `review`: the Checker couldn't read it (`why`).
 */
export async function checkRunDrafts(
  kind: 'post' | 'outreach', outputId: string, writer: AgentKey,
  review: { issues: Array<{ severity: string; problem: string }> } | null, why: string | null = null,
  /** Each draft as the review found it before reading (fenceRunDrafts): a draft changed since is written not checked. */
  fences?: Map<string, ReadFence>,
): Promise<CheckState[]> {
  const t = TABLE[kind]
  const { data } = await db().from(t.table).select('id').eq('output_id', outputId)
  const drafts = await loadDrafts(kind, (data ?? []).map(r => String(r.id)))
  if (!drafts.length) return []
  const facts = await publicFacts(drafts[0].productId)
  const f: CheckFacts = { facts: facts.text, site: facts.site }
  const label = review ? await labelFor(writer) : null
  const judged = (review?.issues ?? []).map(i => ({ what: i.problem.slice(0, 300), severity: i.severity === 'must_fix' ? 'block' as const : 'flag' as const }))
  const states: CheckState[] = []
  for (const d of drafts) {
    const code = await codeChecks(d, f)
    const blocked = code.some(x => x.severity === 'block')
    // The review covers the whole output: a must-fix left after it flags every draft in it.
    const c: Omit<Checked, 'version' | 'at'> = blocked ? { state: 'code_failed', code, checker: [], by: null, model: null }
      : !review || !label ? { state: 'not_checked', code, checker: [], by: null, model: null, ...notCheckedState(d.prior, d, why ?? NOT_CHECKED) }
        : { state: code.length || judged.some(x => x.severity === 'block') ? 'flagged' : 'passed', code, checker: judged, ...label }
    states.push(await writeChecked(d, stored(d, c), fences ? (fences.get(d.id) ?? { stamp: null, at: null }) : undefined) ?? c.state)
    await recordEvent({ kind: 'verdict', seat: 'gate', data: { action: 'verdict', draft: kind, state: c.state, code: c.code.length, checker: c.checker.length, by: c.by } })
  }
  return states
}

/** Is the Checker taking work (not off, not turned off by the seat breaker)? */
export const checkerOn = checkerWorking

// ── Drafts from before the upgrade (D40) ─────────────────────────────────────

/** At most this many groups a day of open drafts with no check. */
export const UNCHECKED_PER_DAY = 10
const shareQ = globalThis as { __markosUnchecked?: { day: string; n: number } }

/**
 * May a draft stored not checked be read again now? Pure. Never one you edited after its check
 * (D39: your own words aren't re-read), never one at its tries; one stopped by a limit waits for
 * the next day; one refused by Keep everything on this computer waits until that allows it. The
 * Checker off and Paused come back once it is on and MarkOS runs (the queue reads only then).
 */
export function readAgain(raw: unknown, today: string, keepLocal: boolean): boolean {
  const c = readChecked(raw)
  if (!c || c.state !== 'not_checked' || c.edited || c.why_not === EDITED_AFTER) return false
  if ((c.tries ?? 0) >= MAX_TRIES) return false
  if (c.why_not === LIMIT_REACHED) return c.at.slice(0, 10) < today
  if (c.why_not === KEEP_LOCAL_REFUSED) return !keepLocal
  return true
}

/**
 * Drafts for the Checker, up to 10 groups a day, the oldest first, each checked as its own group:
 * open drafts with no check at all (from before the upgrade, or a restore), and, while the Checker
 * is on, drafts stored "Not checked yet" that may be read again (readAgain): its AI didn't answer,
 * Paused or the Checker off when they were due, a limit on an earlier day. At night inside the
 * night's step; by day as wakes, behind everything else. Returns the group ids it queued or ran.
 */
export async function queueUnchecked(opts: { night?: boolean; signal?: AbortSignal } = {}): Promise<string[]> {
  const day = new Date(nowMs()).toISOString().slice(0, 10)
  const q = shareQ.__markosUnchecked?.day === day ? shareQ.__markosUnchecked : (shareQ.__markosUnchecked = { day, n: 0 })
  const room = UNCHECKED_PER_DAY - q.n
  if (room <= 0) return []
  // Drafts with no check at all, only those no run or task is still working on (round 3, below).
  const LIMIT = 200
  const [{ data: posts }, { data: outreach }, { data: pitches }, { data: custs }] = await Promise.all([
    db().from('content_items').select('id, created_at, updated_at, output_id, source_key, body').eq('status', 'draft').is('checked', null).order('created_at').limit(LIMIT),
    db().from('outreach_targets').select('id, created_at, updated_at, output_id, outreach_draft').not('outreach_draft', 'is', null).is('checked', null).in('status', ['identified', 'draft_ready']).order('created_at').limit(LIMIT),
    db().from('pipeline').select('id, created_at, updated_at, source_key, pitch_body').not('pitch_body', 'is', null).is('checked', null).eq('stage', 'identified').order('created_at').limit(LIMIT),
    db().from('customers').select('id, created_at, updated_at, draft_body').not('draft_body', 'is', null).is('draft_checked', null).order('created_at').limit(LIMIT),
  ])
  // An empty draft is never read (loadDrafts drops it), so it is never queued either: otherwise it
  // would stay unchecked and take one of the day's slots every minute (5a review, round 4).
  const hasWords = (v: unknown) => typeof v === 'string' && v.trim().length > 0
  const unowned = await ownerless([
    ...(posts ?? []).filter(r => hasWords(r.body)).map(r => fresh('post', r)),
    ...(outreach ?? []).filter(r => hasWords(r.outreach_draft)).map(r => fresh('outreach', r)),
    ...(pitches ?? []).filter(r => hasWords(r.pitch_body)).map(r => fresh('pitch', r)),
    ...(custs ?? []).filter(r => hasWords(r.draft_body)).map(r => fresh('customer', r)),
  ])
  const candidates = [...unowned, ...await toReadAgain(day)].sort((a, b) => a.at.localeCompare(b.at))
  // A draft already waiting or being read is skipped (5a review, round 2): each one costs at most
  // one of the day's slots and one read per try, however many minutes its read takes. A task's
  // post or pitch is also in hand while its task's check (`task:<id>`) waits or reads (round 3).
  const free: typeof candidates = []
  for (const g of candidates) {
    if (free.length >= room) break
    if (await inHand(g.id) || (g.task && await inHand(`task:${g.task}`))) continue
    free.push(g)
  }
  const all = free
  for (const g of all) {
    if (opts.signal?.aborted) break
    q.n++
    await requestCheck(g.id, opts)
  }
  return all.map(g => g.id)
}

interface Candidate { id: string; at: string; task?: string | null; output?: string | null; touched?: string | null }

/** The task a draft came from, by its source_key (`task:<id>:<seat>:…`). */
const taskOf = (sourceKey: unknown): string | null => /^task:([0-9a-f-]{36}):/i.exec(String(sourceKey ?? ''))?.[1] ?? null

/** One row with no check, as a queue candidate with its owner links. */
function fresh(kind: DraftKind, r: Record<string, unknown>): Candidate {
  return { id: `${kind}:${r.id}`, at: String(r.created_at), task: taskOf(r.source_key), output: (r.output_id as string | null) ?? null, touched: (r.created_at as string | null) ?? null }
}

/** A draft with no owner link waits this long after it was made (unless made before this process started). */
export const ORPHAN_AFTER_MS = 30 * 60 * 1000

/**
 * The drafts no live owner is working on (5a review, round 3), read from the database, never from
 * this process's memory. A draft is owned while the marketing run that wrote it (its output's
 * run) is running, or the task that wrote it is still open: that run's review, or that task's own
 * check, reads it, and a read from here could rewrite it under them. A draft with neither link
 * counts once it was made before this process started or over 30 minutes ago.
 */
async function ownerless(rows: Candidate[]): Promise<Candidate[]> {
  const outputs = [...new Set(rows.map(r => r.output).filter((x): x is string => !!x))]
  const tasks = [...new Set(rows.map(r => r.task).filter((x): x is string => !!x))]
  const [{ data: outs }, { data: open }] = await Promise.all([
    outputs.length ? db().from('agent_outputs').select('id, run_id').in('id', outputs) : Promise.resolve({ data: [] as Array<{ id: string; run_id: string | null }> }),
    tasks.length ? db().from('tasks').select('id').in('id', tasks).in('status', [...OPEN_STATUSES]) : Promise.resolve({ data: [] as Array<{ id: string }> }),
  ])
  const runOf = new Map((outs ?? []).map(o => [String(o.id), (o.run_id as string | null) ?? null]))
  const runIds = [...new Set([...runOf.values()].filter((x): x is string => !!x))]
  const { data: live } = runIds.length ? await db().from('agent_runs').select('id').in('id', runIds).eq('status', 'running') : { data: [] as Array<{ id: string }> }
  const liveRuns = new Set((live ?? []).map(r => String(r.id)))
  const openTasks = new Set((open ?? []).map(t => String(t.id)))
  const startedAt = nowMs() - process.uptime() * 1000
  return rows.filter(r => {
    if (r.task) return !openTasks.has(r.task)
    if (r.output) { const run = runOf.get(r.output); return !(run && liveRuns.has(run)) }
    const last = r.touched ? Date.parse(r.touched) : 0
    return last < startedAt || last < nowMs() - ORPHAN_AFTER_MS
  })
}

/** Open drafts stored not checked that may be read again now (readAgain); none while the Checker is off. */
async function toReadAgain(day: string): Promise<Candidate[]> {
  if (!(await checkerWorking())) return []
  const { keepEverythingLocal } = await import('./privacy')
  const local = keepEverythingLocal()
  const LIMIT = 200
  const [{ data: posts }, { data: outreach }, { data: pitches }, { data: custs }] = await Promise.all([
    db().from('content_items').select('id, created_at, checked, source_key').eq('status', 'draft').eq('checked->>state', 'not_checked').order('created_at').limit(LIMIT),
    db().from('outreach_targets').select('id, created_at, checked').not('outreach_draft', 'is', null).in('status', ['identified', 'draft_ready']).eq('checked->>state', 'not_checked').order('created_at').limit(LIMIT),
    db().from('pipeline').select('id, created_at, checked, source_key').not('pitch_body', 'is', null).eq('stage', 'identified').eq('checked->>state', 'not_checked').order('created_at').limit(LIMIT),
    db().from('customers').select('id, created_at, draft_checked').not('draft_body', 'is', null).eq('draft_checked->>state', 'not_checked').order('created_at').limit(LIMIT),
  ])
  const again = (kind: DraftKind, rows: Array<Record<string, unknown>> | null) =>
    (rows ?? []).filter(r => readAgain(r[TABLE[kind].col], day, local)).map(r => ({ id: `${kind}:${r.id}`, at: String(r.created_at), task: taskOf(r.source_key) }))
  return [...again('post', posts), ...again('outreach', outreach), ...again('pitch', pitches), ...again('customer', custs)]
}

/**
 * Drafts not checked yet go back to the Checker once it can read them: every minute (the lease
 * sweep's tick, lib/company/leases.ts), so a new day or a failed call is picked up; on Resume; and
 * when the Checker is turned back on. Not in the post check's server, a night boot, after a restore
 * (until its hold is lifted) or while Paused, as at boot. Never throws.
 */
export async function requeueChecks(): Promise<string[]> {
  try {
    if (process.env.MARKOS_NO_WAKE === '1' || process.env.MARKOS_NIGHT_BOOT === '1') return []
    const [{ isPaused }, { restoredMarkerPath }, { existsSync }] = await Promise.all([import('./controls'), import('./boot'), import('node:fs')])
    if (existsSync(restoredMarkerPath())) return []
    if (await isPaused().catch(() => true)) return []
    if (!(await checkerWorking())) return []
    return await queueUnchecked()
  } catch (err) {
    console.error('[markos] could not queue drafts for the Checker:', (err as Error).message)
    return []
  }
}

/** Check again refused (the route answers 409 with the line). */
export class CheckRefused extends Error { readonly status = 409 }

/**
 * Check again (a founder click on a draft the Checker couldn't read after its tries): the count
 * starts over and the draft goes back to the Checker, by day behind your asks. Refused while Paused
 * or while the Checker is off, each with the one thing to do.
 */
export async function checkAgain(kind: string, id: string): Promise<void> {
  if (!(kind in TABLE)) throw new CheckRefused('There is no such draft.')
  const t = TABLE[kind as DraftKind]
  const { isPaused } = await import('./controls')
  if (await isPaused()) throw new CheckRefused('MarkOS is paused. Press Resume, then Check again.')
  if (!(await checkerWorking())) throw new CheckRefused('The Checker is off. Turn it back on in its room on Team, then Check again.')
  const { data: row } = await db().from(t.table).select(t.select).eq('id', id).maybeSingle()
  if (!row) throw new CheckRefused('That draft isn’t there any more.')
  const c = readChecked((row as unknown as Record<string, unknown>)[t.col])
  if (c?.state === 'not_checked') await db().from(t.table).update({ [t.col]: { ...c, tries: 0, why_not: NOT_CHECKED } }).eq('id', id)
  await requestCheck(`${kind}:${id}`)
}

/** Tests only: a new day for the upgrade queue. */
export function resetUncheckedForTests(): void { shareQ.__markosUnchecked = undefined }

/** Tests only: the day's slots spent so far. */
export function uncheckedSpentForTests(): number { return shareQ.__markosUnchecked?.n ?? 0 }

