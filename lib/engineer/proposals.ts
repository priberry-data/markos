import { db } from '@/lib/db'
import { engineerReady } from '@/lib/company/seats'
import { createChange, waitingFor } from './changes'

/** Said when an ask isn't wholly your own typed words. */
export const ASK_MARKED = 'The AI Engineer works only from words you typed.'

/**
 * The ask behind a card, when it is yours: typed by you in the Ask bar, unmarked, nothing pasted,
 * and not a follow-up in a thread with marked asks in it (D93). Its text is only the words that are
 * your own: an answer to Myra's question carries her model-written question, which never counts
 * (directives.own_words, review 7b-2 S8). Read from the database, never from a caller.
 */
export async function ownAsk(directiveId: string | null): Promise<{ ok: true; text: string } | { ok: false; reason: string }> {
  if (!directiveId) return { ok: false, reason: ASK_MARKED }
  const { data } = await db().from('directives').select('text, own_words, origin, tainted, pasted, thread_id').eq('id', directiveId).maybeSingle()
  const pasted = Array.isArray(data?.pasted) && (data!.pasted as unknown[]).length > 0
  if (!data || data.origin !== 'founder' || data.tainted || pasted) return { ok: false, reason: ASK_MARKED }
  if (data.thread_id) {
    const thread = String(data.thread_id)
    const { data: marked } = await db().from('directives').select('id').or(`id.eq.${thread},thread_id.eq.${thread}`).eq('tainted', true).limit(1)
    if (marked?.length) return { ok: false, reason: ASK_MARKED }
  }
  const text = String(data.own_words ?? data.text).trim()
  return text ? { ok: true, text } : { ok: false, reason: ASK_MARKED }
}

// Slice 7b-2 (D93): the cards that wait for your Start. Nothing here starts work: each makes a
// `waiting` change, a card in Needs you with Start · No, and only Start (lib/engineer/sources.ts,
// a founder click) makes it `queued`.
//   proposeFromAsk      the router's write_code part of an ask you typed, unmarked ("The AI Engineer can try this")
//   proposeSuggestion   Engineering's hand-off to ai_engineer ("Engineering suggests a code change")
// A marked ask makes no card (the router says "The AI Engineer works only from words you typed").

/** What Start on Engineering's card asks for: Engineering's words are evidence, never the instruction. */
export const SUGGESTION_WORDS = 'Engineering suggested the change quoted below. Make it if it is right for this code; otherwise change nothing and say why.'

/** The product a change works on: the one named, else the first with a code folder (as the runtime check reads it). */
export async function productForChange(named: string | null): Promise<string | null> {
  if (named) return named
  const { data } = await db().from('products').select('id, repo_paths').order('created_at')
  return ((data ?? []).find(p => ((p.repo_paths ?? []) as string[]).length)?.id as string | undefined) ?? null
}

/**
 * The router's part for the AI Engineer: a card with your words, only for an ask you typed with
 * nothing pasted or marked, and only while the Engineer is ready. Returns the card's id, or null.
 */
export async function proposeFromAsk(d: { directiveId: string; text: string; origin: string; tainted: boolean; productId: string | null }): Promise<string | null> {
  if (d.origin !== 'founder' || d.tainted) return null
  // The words come from the stored ask (S8): only those that are yours, never the caller's text.
  const ask = await ownAsk(d.directiveId)
  if (!ask.ok) return null
  if (!(await engineerReady())) return null
  if (await waitingFor('ask', d.directiveId)) return null
  return createChange({ source: 'ask', state: 'waiting', productId: await productForChange(d.productId), founderWords: ask.text, sourceRef: d.directiveId })
}

/** Engineering's hand-off to the AI Engineer: a card quoting Engineering's words, marked. */
export async function proposeSuggestion(s: { task: string; why?: string | null; productId: string | null; fromTaskId: string | null }): Promise<string | null> {
  if (!(await engineerReady())) return null
  if (s.fromTaskId && await waitingFor('suggestion', s.fromTaskId)) return null
  const text = [s.task, s.why].filter(Boolean).join('\n')
  return createChange({
    source: 'suggestion', state: 'waiting', productId: await productForChange(s.productId), founderWords: SUGGESTION_WORDS,
    sourceRef: s.fromTaskId, evidence: [{ kind: 'engineering', text }],
  })
}
