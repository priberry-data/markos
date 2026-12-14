// The gaps ledger (Slice 3a-2) and its cards (Slice 3b-2): work nobody on the team can do yet.
// A row is written when an item ends Couldn't do it for want of a capability (writing code,
// access the team lacks) and when the router cuts off an unowned part of an ask. Each open gap
// is a card in Needs you (a decision of kind 'gap', keyed 'gap:<id>'), whose options are fixed
// here by code from the capability, never by a model (D16). The answers themselves go through
// lib/company/decisions.ts answer(), the one writer of a decision's state.
//
// A card from marked work (a customer's words or text the founder pasted) takes no one-click
// answer at all: only Not now, No, or the founder's own words in the Ask bar.
import { HIREABLE } from './templates'
import { z } from 'zod'
import { db } from '@/lib/db'
import { nowIso } from '@/lib/utils/clock'
import { generateObject } from './llm'
import { assertNotPaused } from './controls'

export interface GapInput {
  directiveId: string | null
  taskId?: string | null
  capability: string
  why: string
  /** From marked work (a customer's words or pasted text): its card offers no one-click help. */
  tainted: boolean
}

export type GapState = 'open' | 'owned_by_founder' | 'drafting' | 'declined'

export interface GapRow {
  id: string
  directive_id: string | null
  task_id: string | null
  capability: string
  why: string
  state: GapState
  tainted: boolean
  draft: string | null
  created_at: string
}

const GAP_COLS = 'id, directive_id, task_id, capability, why, state, tainted, draft, created_at'

const CAPABILITY_WORDS: Record<string, string> = {
  write_code: 'write and run code', legal_filing: 'file legal papers', payments: 'make payments',
  other_access: 'get the access this needs', calendar: 'book meetings',
}
/** A gap in plain words. The SQL markos_gap_question says the same (a test checks every code). */
export function unownedText(capability: string): string {
  const off = seatOffKey(capability)
  if (off) return `${SEAT_OFF_NAMES[off] ?? off} is off. Turn it back on in its room on Team, or have Myra draft it.`
  return `No one on the team can ${CAPABILITY_WORDS[capability] ?? capability.replace(/_/g, ' ')} yet.`
}

/** The seat a `seat_off:<key>` gap names (5a-5, D44), or null. */
export function seatOffKey(capability: string): string | null {
  return capability.startsWith('seat_off:') ? capability.slice('seat_off:'.length) || null : null
}
// The SQL question (markos_gap_question) spells these out too, so both say the same. Hired seats
// (6a-2) by their template's name.
const SEAT_OFF_NAMES: Record<string, string> = {
  gate: 'Checker', cmo: 'Marketing', sales: 'Sales', cfo: 'Money', data: 'Analytics', cpo: 'Product',
  cto: 'Engineering', cx: 'Customers', support: 'Support',
  ...Object.fromEntries(HIREABLE.map(t => [t.key, t.name])),
}

// ── the options, fixed by code ────────────────────────────────────────────────────────────────

/** What an option does. Never anything that sends, files, pays or adds a seat. */
export type GapAction = 'own' | 'draft' | 'fix' | 'self'
export interface GapOption { action: GapAction; label: string }

export const OWN_IT = 'I’ll own it'
export const FILING_PACK = 'Prepare a filing pack'
export const AS_DRAFT = 'Prepare it as a draft'
export const GIVE_FIX = 'Give the written fix to a developer or coding tool'
export const DO_IT_MYSELF = 'I’ll do it myself'

/**
 * A card's options, recommended first. The same function at the card and at the click, so the
 * index the founder clicked means the same thing. `hasFix`: for write_code, the owned part of
 * the ask wrote a fix (gapFix) the founder can hand on. gapFix never finds one today, so a
 * write_code card offers doing it yourself or a draft checklist.
 */
export function gapOptions(capability: string, hasFix: boolean): GapOption[] {
  // A seat that is off (5a-5): Myra drafts it, or you own it. Turning the seat back on is its
  // room's switch, named in the card's question, never run from the card.
  if (seatOffKey(capability)) return [{ action: 'draft', label: AS_DRAFT }, { action: 'own', label: OWN_IT }]
  if (capability === 'legal_filing') return [{ action: 'own', label: OWN_IT }, { action: 'draft', label: FILING_PACK }]
  if (capability === 'write_code') {
    return hasFix
      ? [{ action: 'fix', label: GIVE_FIX }, { action: 'self', label: DO_IT_MYSELF }]
      : [{ action: 'self', label: DO_IT_MYSELF }, { action: 'draft', label: AS_DRAFT }]
  }
  return [{ action: 'own', label: OWN_IT }, { action: 'draft', label: AS_DRAFT }]
}

/** On an unmarked write_code gap card, while the AI Engineer is ready: "Have the AI Engineer try it" (7b-2, D93). */
export const ENGINEER_TRY = 'Have the AI Engineer try it'

/** Whether a gap card offers the AI Engineer (pure). Never on marked work. */
export function engineerCanTry(g: Pick<GapRow, 'capability' | 'state'>, o: { marked: boolean; engineerReady: boolean; started?: boolean }): boolean {
  // `started`: a change for this gap is already live (review 7b-2, S13), so Start would make a second.
  return g.capability === 'write_code' && g.state === 'open' && !o.marked && o.engineerReady && !o.started
}

/** On an unmarked calendar gap card: "Make a calendar file" from your own typed words (7c-1, D106). */
export const CALENDAR_FILE = 'Make a calendar file'

/**
 * Whether a gap card offers "Make a calendar file" (pure): a calendar gap, open, never on marked
 * work. Nothing from the gap or its ask is filled in: the title, date, time and length are typed.
 */
export function calendarCanMake(g: Pick<GapRow, 'capability' | 'state'>, o: { marked: boolean }): boolean {
  return g.capability === 'calendar' && g.state === 'open' && !o.marked
}

// ── the ledger ─────────────────────────────────────────────────────────────────────────────────

/** Records a gap and gives it its card in Needs you. */
export async function recordGap(g: GapInput): Promise<string> {
  const { data, error } = await db().from('gaps').insert({
    directive_id: g.directiveId,
    task_id: g.taskId ?? null,
    capability: g.capability.slice(0, 80),
    why: (g.why.trim() || 'No one on the team can do this yet.').slice(0, 1000),
    tainted: g.tainted,
    created_at: nowIso(),
  }).select('id').single()
  if (error) throw new Error(`Could not record what the team can't do: ${error.message}`)
  const { error: cardErr } = await db().rpc('markos_gap_card', { p_gap: data.id })
  if (cardErr) throw new Error(`Could not put the gap in Needs you: ${cardErr.message}`)
  // 3 gaps with one role tag in 14 days make a hire proposal (6a-3, D63). Never fails the gap.
  await import('./hiring').then(h => h.maybePropose()).catch(err => console.error('[markos] could not check for a hire proposal:', (err as Error).message))
  return data.id as string
}

/**
 * The backfill (markos_ensure_gap_cards, also run after both restores): a card for each live gap
 * (markos_gap_live: open, its task not done or cancelled, its ask not declined; a gap with no ask
 * counts), counted as already listed
 * in the morning email. Idempotent; never reopens an answered card. A new gap gets its own card
 * in recordGap.
 */
export async function ensureGapCards(): Promise<number> {
  const { data, error } = await db().rpc('markos_ensure_gap_cards')
  if (error) throw new Error(`Could not put the gap in Needs you: ${error.message}`)
  return Number(data ?? 0)
}

export async function getGap(id: string): Promise<GapRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null
  const { data } = await db().from('gaps').select(GAP_COLS).eq('id', id).maybeSingle()
  return (data as GapRow | null) ?? null
}

export async function gapsByIds(ids: string[]): Promise<GapRow[]> {
  if (!ids.length) return []
  const { data, error } = await db().from('gaps').select(GAP_COLS).in('id', ids)
  if (error) throw new Error(`Could not read the gaps: ${error.message}`)
  return (data ?? []) as GapRow[]
}

/** The gap id behind a card's key ('gap:<id>'), or null. */
export function gapIdOf(key: string): string | null {
  const m = /^gap:([0-9a-f-]{36})$/i.exec(key)
  return m ? m[1].toLowerCase() : null
}

/** The open gaps behind an ask (by its directive). */
export async function openGaps(directiveIds: string[]): Promise<Array<{ id: string; directive_id: string; task_id: string | null; capability: string; why: string }>> {
  if (!directiveIds.length) return []
  const { data, error } = await db().from('gaps').select('id, directive_id, task_id, capability, why')
    .in('directive_id', directiveIds).eq('state', 'open').order('created_at')
  if (error) throw new Error(`Could not read the gaps: ${error.message}`)
  return (data ?? []) as Array<{ id: string; directive_id: string; task_id: string | null; capability: string; why: string }>
}

/**
 * Whether the gap or anything it came from is marked: checked again at every click, never
 * trusted from the card alone.
 */
export async function gapMarked(g: Pick<GapRow, 'tainted' | 'directive_id' | 'task_id'>): Promise<boolean> {
  if (g.tainted) return true
  const [{ data: d }, { data: t }] = await Promise.all([
    g.directive_id ? db().from('directives').select('tainted, pasted').eq('id', g.directive_id).maybeSingle() : Promise.resolve({ data: null }),
    g.task_id ? db().from('tasks').select('tainted').eq('id', g.task_id).maybeSingle() : Promise.resolve({ data: null }),
  ])
  const pasted = Array.isArray(d?.pasted) && (d!.pasted as unknown[]).length > 0
  return d?.tainted === true || pasted || t?.tainted === true
}

/**
 * The fix the owned part of the ask wrote, for a write_code gap, to copy to a developer or coding
 * tool. Not offered for now (3b review): a task's final call is given the full work context,
 * which can hold web-sourced brief sections (the research and the strategy, lib/engine/brain.ts),
 * and which sections a call used isn't recorded, so a deliverable can't be shown to hold only the
 * founder's files and the model's own words. Always null until that is tracked; the card offers
 * a draft checklist instead.
 */
export async function gapFix(g: Pick<GapRow, 'capability' | 'directive_id'>): Promise<string | null> {
  void g
  return null
}

/** Moves a gap from one state to another, only if it is still in `from`. True when it moved. */
export async function moveGap(id: string, from: GapState | GapState[], to: GapState, patch: Record<string, unknown> = {}): Promise<boolean> {
  const froms = Array.isArray(from) ? from : [from]
  const { data, error } = await db().from('gaps').update({ ...patch, state: to }).eq('id', id).in('state', froms).select('id')
  if (error) throw new Error(`Could not update the gap: ${error.message}`)
  return (data ?? []).length > 0
}

// ── the founder's own to-do ────────────────────────────────────────────────────────────────────

const TODO_WORDS: Record<string, string> = {
  write_code: 'Write and run the code yourself', legal_filing: 'File the legal papers yourself', payments: 'Make the payment yourself',
  other_access: 'Do the part that needs access yourself', calendar: 'Book the meeting yourself',
}

/**
 * The founder's own words behind a gap: the ask's text when the founder typed it (origin
 * 'founder') and nothing in it is marked, else null. Never the gap's why, which can come from a
 * task's output. Also the ask's product, if a part of it named one.
 */
async function ownAsk(g: GapRow): Promise<{ ask: string | null; productId: string | null }> {
  if (!g.directive_id) return { ask: null, productId: null }
  const [{ data: d }, { data: t }] = await Promise.all([
    db().from('directives').select('text, tainted, pasted, origin').eq('id', g.directive_id).maybeSingle(),
    db().from('tasks').select('product_id').eq('directive_id', g.directive_id).not('product_id', 'is', null).limit(1),
  ])
  const typed = d && d.origin === 'founder' && !d.tainted && !(Array.isArray(d.pasted) && d.pasted.length)
  return {
    ask: typed ? String(d.text).replace(/\s+/g, ' ').trim().slice(0, 200) || null : null,
    productId: (t?.[0]?.product_id as string | undefined) ?? null,
  }
}

/** The to-do "I'll own it" and "I'll do it myself" leave: code words, plus the founder's own ask. */
export async function founderTodoFor(g: GapRow): Promise<{ task: string; why: string; productId: string | null; directiveId: string | null }> {
  const head = TODO_WORDS[g.capability] ?? 'Do this part yourself'
  const { ask, productId } = await ownAsk(g)
  return { task: ask ? `${head}: ${ask}` : head, why: unownedText(g.capability), productId, directiveId: g.directive_id }
}

// ── Prepare it as a draft ──────────────────────────────────────────────────────────────────────

export const DRAFT_END = 'This is a draft. Check it with the right office or a professional.'
export const FILING_END = 'Classification is your call. Check it with the trademark office’s tools or a professional.'
export const MAX_DRAFT_STEPS = 12

/** Myra's draft of an off seat's work (5a-5, D44). */
const ActingDraftSchema = z.object({ title: z.string(), body: z.string() })

const DraftSchema = z.object({
  title: z.string().describe('What the draft is for, in a few words'),
  steps: z.array(z.string()).describe('The checklist, in order: what to prepare, what to check, where it goes'),
})

/**
 * "Prepare a filing pack" / "Prepare it as a draft": one guarded call by the Chief of Staff, in
 * a seat run of its own for the gap's ask. Public product facts only (publicContext), the
 * capability in code words and the founder's own unmarked ask: no tools, no web, no files, and
 * never the gap's why. It is not a task. The draft is saved on the gap; nothing is filed or sent.
 * The caller (decisions.ts answer) has checked the marks and claimed the card; this moves the gap
 * open -> drafting -> owned_by_founder, and back to open on any failure.
 */
/**
 * Gaps whose draft this process is writing now (reopenStuckDrafts leaves them alone). Kept on
 * globalThis so every copy of this module in one process (Next can load it more than once) sees
 * the same set.
 */
const liveDrafts: Set<string> = ((globalThis as { __markosLiveDrafts?: Set<string> }).__markosLiveDrafts ??= new Set<string>())
export function isDraftLive(gapId: string): boolean {
  return liveDrafts.has(gapId)
}

export async function draftForGap(gapId: string, signal?: AbortSignal): Promise<string> {
  await assertNotPaused()
  const g = await getGap(gapId)
  if (!g) throw new Error('That gap is gone.')
  if (await gapMarked(g)) throw new Error('This came from marked work, so it can’t be drafted with one click.')
  liveDrafts.add(g.id)
  try {
    return await writeDraft(g, signal)
  } finally {
    liveDrafts.delete(g.id)
  }
}

async function writeDraft(g: GapRow, signal?: AbortSignal): Promise<string> {
  if (!(await moveGap(g.id, 'open', 'drafting'))) throw new Error('That one is already being handled.')
  const { openSeatRun, closeSeatRun } = await import('./work')
  const { publicContext } = await import('@/lib/engine/execs/context')
  let runId: string | null = null
  try {
    const { ask, productId } = await ownAsk(g)
    const facts = await publicContext(productId)
    runId = await openSeatRun({ seat: 'chief_of_staff', directiveId: g.directive_id, productId })
    const off = seatOffKey(g.capability)
    if (off) {
      // Myra's draft of an off seat's work (D44): no tools, no web, no files. Nothing is applied.
      const name = SEAT_OFF_NAMES[off] ?? off
      const { data: a } = await generateObject<z.infer<typeof ActingDraftSchema>>({ agent: 'chief_of_staff', runId, signal }, {
        system: `${name} is off. Write a first draft of this work from the facts given. You have no tools: mark anything that needs data or the web as not confirmed.`,
        prompt: `${facts.text}\n\n${ask ? `The founder's ask: ${ask}` : 'The founder did not say more.'}`,
        schema: ActingDraftSchema,
        purpose: 'gap-acting-draft',
      })
      const body = String(a.body ?? '').trim()
      if (!body) throw new Error('The draft came back empty. Try again.')
      const title = String(a.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 120)
      const draft = `${title ? `${title}\n\n` : ''}${body.slice(0, 6000)}\n\nA first draft by Myra while ${name} is off. Nothing was sent or changed.`
      if (!(await moveGap(g.id, 'drafting', 'owned_by_founder', { draft }))) throw new Error('That one changed while the draft was written.')
      await closeSeatRun(runId, 'completed')
      return draft
    }
    const filing = g.capability === 'legal_filing'
    const { data } = await generateObject<z.infer<typeof DraftSchema>>({ agent: 'chief_of_staff', runId, signal }, {
      system: `You are the Chief of Staff of a small company. No one on the team can ${CAPABILITY_WORDS[g.capability] ?? g.capability.replace(/_/g, ' ')}, so the founder will do it. Write a short, practical checklist the founder can follow${filing ? ' to prepare the filing (what to gather, the classes to consider, the checks to run before filing)' : ''}. Do not claim anything is filed, sent, booked or paid. Do not invent facts about the company beyond the ones given.`,
      prompt: `${facts.text}\n\n${ask ? `The founder's ask: ${ask}` : 'The founder did not say more.'}`,
      schema: DraftSchema,
      purpose: filing ? 'gap-filing-pack' : 'gap-draft',
    })
    const steps = (data.steps ?? []).map(s => String(s).replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, MAX_DRAFT_STEPS)
    if (!steps.length) throw new Error('The draft came back empty. Try again.')
    const title = String(data.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 120)
    const draft = `${title ? `${title}\n\n` : ''}${steps.map(s => `- ${s}`).join('\n')}\n\n${filing ? FILING_END : DRAFT_END}`
    if (!(await moveGap(g.id, 'drafting', 'owned_by_founder', { draft }))) throw new Error('That one changed while the draft was written.')
    await closeSeatRun(runId, 'completed')
    return draft
  } catch (err) {
    await moveGap(g.id, 'drafting', 'open').catch(() => false)
    if (runId) await closeSeatRun(runId, signal?.aborted ? 'cancelled' : 'failed', (err as Error).message)
    throw err
  }
}
