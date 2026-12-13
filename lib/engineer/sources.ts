import { db } from '@/lib/db'
import { gapMarked, getGap } from '@/lib/company/gaps'
import { repeatsMarkedText, sharesMarkedText } from '@/lib/company/marked-text'
import { ALREADY_STARTED, ChangeExists, createChange, getChange, liveChangeFor, moveChange, type Evidence } from './changes'
import { ownAsk, productForChange } from './proposals'

// Slice 7b-2 (D93): where the AI Engineer's work comes from. Every export here is a FOUNDER-CLICK
// HANDLER, called only from app/api/engineer/start/route.ts (behind the nonce): a Start or an
// "Ask the AI Engineer" click. tests/company/authority.test.ts pins that, so a night step, a
// model's move, a brief, a scorecard row, a support message or a GitHub issue can never start one.
//   fromAsk(changeId, product?)  Start on "The AI Engineer can try this" (an ask you typed); refuses a marked ask
//   fromGap(gapId)               "Have the AI Engineer try it" on a write_code gap card; refuses a marked gap
//   fromIssue(issueId, form)     "Ask the AI Engineer" on an issue; refuses an empty sentence of yours
//   fromSuggestion(changeId, product?)  Start on "Engineering suggests a code change"
// Each makes (or moves) a `queued` change; only then can a run take it. Outside text (an issue,
// Engineering's words) goes in only as marked evidence, never as the instruction.

export { ASK_MARKED } from './proposals'
export { ALREADY_STARTED } from './changes'
/** The issue form held pasted text, or words that repeat the issue's or a customer's (review 7b-2, S7). */
export const ISSUE_PASTED = 'The AI Engineer works only from words you typed. Clear the box and say what should change in your own words.'
export const GAP_MARKED = 'This came from a customer’s words or text you pasted, so the AI Engineer can’t take it. Ask in your own words.'
export const NEED_WORDS = 'Say in your own words what should change.'
export const NOT_WAITING = 'This card isn’t waiting any more.'
export const NOT_CODE_GAP = 'Only a card about writing code can go to the AI Engineer.'
export const NO_ISSUE = 'That issue isn’t on this computer any more.'

export type Started = { ok: true; changeId: string } | { ok: false; reason: string }

export const PICK_PRODUCT = 'Pick a product whose code folder is on this computer.'

/**
 * 7b-3: the product picked on a waiting card at Start, checked: it must exist and have a code
 * folder. No pick keeps the card's own (the one named, else the first with a code folder).
 */
async function pickedProduct(picked: string | undefined): Promise<{ ok: true; patch: Record<string, unknown> } | { ok: false; reason: string }> {
  if (!picked) return { ok: true, patch: {} }
  if (!/^[0-9a-f-]{36}$/i.test(picked)) return { ok: false, reason: PICK_PRODUCT }
  // Review 7b-3, N5: only an active product (an archived one's folder is no longer yours to work on).
  const { data } = await db().from('products').select('id, repo_paths').eq('id', picked).eq('status', 'active').maybeSingle()
  if (!data || !((data.repo_paths ?? []) as string[]).length) return { ok: false, reason: PICK_PRODUCT }
  return { ok: true, patch: { product_id: data.id } }
}

/** A change made by a click: a second live one for the same source is refused (S13). */
async function created(make: () => Promise<string>): Promise<Started> {
  try { return { ok: true, changeId: await make() } } catch (err) {
    if (err instanceof ChangeExists) return { ok: false, reason: ALREADY_STARTED }
    throw err
  }
}

/** Start on "The AI Engineer can try this": your typed, unmarked ask only; `productId` is the card's pick (7b-3). */
export async function fromAsk(changeId: string, productId?: string): Promise<Started> {
  const c = await getChange(changeId)
  if (!c || c.source !== 'ask' || c.state !== 'waiting') return { ok: false, reason: NOT_WAITING }
  const ask = await ownAsk(c.source_ref)
  if (!ask.ok) return ask
  const pick = await pickedProduct(productId)
  if (!pick.ok) return pick
  return (await moveChange(c.id, 'waiting', 'queued', pick.patch)) ? { ok: true, changeId: c.id } : { ok: false, reason: NOT_WAITING }
}

/** "Have the AI Engineer try it" on an unmarked write_code gap card. */
export async function fromGap(gapId: string): Promise<Started> {
  const g = await getGap(gapId)
  if (!g || g.state !== 'open') return { ok: false, reason: NOT_WAITING }
  if (g.capability !== 'write_code') return { ok: false, reason: NOT_CODE_GAP }
  if (await gapMarked(g)) return { ok: false, reason: GAP_MARKED }
  if (await liveChangeFor('gap', g.id)) return { ok: false, reason: ALREADY_STARTED }
  // The instruction is your ask's own words; what the team wrote about the gap is marked evidence.
  let directiveId = g.directive_id
  let productId: string | null = null
  if (g.task_id) {
    const { data } = await db().from('tasks').select('directive_id, product_id').eq('id', g.task_id).maybeSingle()
    directiveId ??= (data?.directive_id as string | null) ?? null
    productId = (data?.product_id as string | null) ?? null
  }
  const ask = await ownAsk(directiveId)
  if (!ask.ok) return { ok: false, reason: 'Ask the AI Engineer in your own words in the Ask bar.' }
  // The gap's `why` is the router's note (Myra's words), not Engineering's: labelled as the team's.
  return created(async () => createChange({
    source: 'gap', state: 'queued', productId: await productForChange(productId), founderWords: ask.text, sourceRef: g.id,
    evidence: g.why ? [{ kind: 'team', text: g.why }] : [],
  }))
}

/** "Ask the AI Engineer" on an issue: your sentence is the instruction; the issue is marked evidence. */
export async function fromIssue(issueId: string, form: { words?: unknown; page?: unknown; expected?: unknown; pasted?: unknown }): Promise<Started> {
  const words = typeof form.words === 'string' ? form.words.trim().slice(0, 2000) : ''
  if (!words) return { ok: false, reason: NEED_WORDS }
  // Review 7b-2, S7: the form says when anything was pasted or dropped into it; code checks again.
  if (form.pasted === true || (Array.isArray(form.pasted) && form.pasted.length > 0)) return { ok: false, reason: ISSUE_PASTED }
  if (!/^[0-9a-f-]{36}$/i.test(issueId)) return { ok: false, reason: NO_ISSUE }
  const { data: issue } = await db().from('issues').select('id, product_id, title, evidence, origin, tainted').eq('id', issueId).maybeSingle()
  if (!issue) return { ok: false, reason: NO_ISSUE }
  const page = typeof form.page === 'string' ? form.page.trim().slice(0, 300) : ''
  const expected = typeof form.expected === 'string' ? form.expected.trim().slice(0, 1000) : ''
  // Words that repeat the issue's own text (shown right above the form) or any customer's are
  // outside text, not yours, however they got into the box.
  const yours = [words, expected].filter(Boolean)
  const repeatsIssue = sharesMarkedText([String(issue.title ?? ''), String(issue.evidence ?? '')])
  if (yours.some(repeatsIssue) || await repeatsMarkedText(yours)) return { ok: false, reason: ISSUE_PASTED }
  if (await liveChangeFor('issue', issue.id as string)) return { ok: false, reason: ALREADY_STARTED }
  const kind: Evidence['kind'] = issue.origin === 'customer' || issue.tainted ? 'customer' : issue.origin === 'monitor' ? 'live_check' : 'issue'
  const outside = [String(issue.title ?? ''), String(issue.evidence ?? '')].filter(Boolean).join('\n')
  return created(() => createChange({
    source: 'issue', state: 'queued', productId: issue.product_id as string,
    founderWords: [words, page && `Page: ${page}`, expected && `What should happen: ${expected}`].filter(Boolean).join('\n'),
    sourceRef: issue.id as string, evidence: outside ? [{ kind, text: outside }] : [],
  }))
}

/** Start on "Engineering suggests a code change"; `productId` is the card's pick (7b-3). */
export async function fromSuggestion(changeId: string, productId?: string): Promise<Started> {
  const c = await getChange(changeId)
  if (!c || c.source !== 'suggestion' || c.state !== 'waiting') return { ok: false, reason: NOT_WAITING }
  const pick = await pickedProduct(productId)
  if (!pick.ok) return pick
  return (await moveChange(c.id, 'waiting', 'queued', pick.patch)) ? { ok: true, changeId: c.id } : { ok: false, reason: NOT_WAITING }
}
