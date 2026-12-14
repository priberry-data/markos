// Your clicks on Support's work (Slice 6b-1, D74, D79). Every one is a founder click from
// app/api/support/route.ts, behind the window's nonce. None sends anything: a reply leaves only
// from your own mail app, through a mailto: link your click opens in your browser
// (lib/ui/mailto.ts). MarkOS records what you tell it ("Yes, done", "I'll handle it").
import { db } from '@/lib/db'
import { nowIso } from '@/lib/utils/clock'
import { SUPPORT_KEY } from '@/lib/engine/schemas'
import { connectSupport } from '../seats'
import { receiveMessage, type Received } from './messages'
import { NO_TEXT_REASONS, SET_ASIDE_NO_SENDER, SET_ASIDE_UNREADABLE, addressOf } from './clean-in'
import { anyErased, erasedBefore, recordErased } from './erased'

export class SupportError extends Error {}

/**
 * Paste an email (a founder click): keeps it as a message and turns Support on if it was waiting
 * for its first click (D72). It is triaged by the next pass, inside Support's limit and the caps.
 */
export async function pasteMessage(productId: string, input: { from: string; subject: string; text: string }): Promise<Received & { turnedOn: boolean }> {
  const from = addressOf(input.from)
  if (!from) throw new SupportError('Type the customer’s email address.')
  if (input.text.trim().length < 10) throw new SupportError('Paste the email’s text.')
  const { data: product } = await db().from('products').select('id').eq('id', productId).maybeSingle()
  if (!product) throw new SupportError('Pick a product first.')
  const r = await receiveMessage({ productId, source: 'paste', from, subject: input.subject.slice(0, 300), receivedAt: nowIso(), text: input.text.slice(0, 200_000) })
  const turnedOn = await connectSupport()
  return { ...r, turnedOn }
}

async function message(id: string) {
  const { data } = await db().from('support_messages').select('id, product_id, state, state_reason, from_address, draft_subject, draft_body, opened_mail_at, privacy_request').eq('id', id).maybeSingle()
  if (!data) throw new SupportError('That message is gone.')
  return data
}

/** Send from my mail app (a click): MarkOS only notes that your mail app was opened; the card then asks "Did you send it?". */
export async function noteMailOpened(id: string): Promise<void> {
  const m = await message(id)
  if (m.state !== 'triaged') throw new SupportError('That message isn’t waiting for a reply.')
  await db().from('support_messages').update({ opened_mail_at: nowIso(), updated_at: nowIso() }).eq('id', id).eq('state', 'triaged')
}

/** "Yes, done" (you sent it) or "I'll handle it" (you will, your own way): the message is handled. */
export async function markHandled(id: string, how: 'sent' | 'self'): Promise<void> {
  const m = await message(id)
  if (m.state === 'handled') return
  if (m.state !== 'triaged' && m.state !== 'set_aside' && m.state !== 'new' && m.state !== 'waiting') throw new SupportError('That message can’t be marked handled.')
  await db().from('support_messages').update({ state: 'handled', handled_how: how, updated_at: nowIso() }).eq('id', id).neq('state', 'erased')
  // A handled privacy request leaves the calendar file (7c-1). Never throws.
  if (m.privacy_request) await import('../calendar-file').then(c => c.refreshCalendarFile())
}

/** "Not yet": the card goes back to Send from my mail app. */
export async function notSentYet(id: string): Promise<void> {
  await db().from('support_messages').update({ opened_mail_at: null, updated_at: nowIso() }).eq('id', id).eq('state', 'triaged')
}

/** Edit (a click): your own words replace the draft. They are yours, so code leaves them as written. */
export async function editDraft(id: string, draft: { subject: string; body: string }): Promise<void> {
  const m = await message(id)
  if (m.state !== 'triaged') throw new SupportError('That message isn’t waiting for a reply.')
  const subject = draft.subject.replace(/[\r\n]+/g, ' ').trim().slice(0, 200)
  const body = draft.body.slice(0, 20_000)
  if (!body.trim()) throw new SupportError('The reply is empty.')
  await db().from('support_messages').update({ draft_subject: subject, draft_body: body, updated_at: nowIso() }).eq('id', id).eq('state', 'triaged')
}

/**
 * Why a set-aside message has no text, in words (review 6b round 5): one MarkOS couldn't read or
 * keep says so and sends you to your inbox; any other (back from a backup, which never holds text)
 * says backups.
 */
export function noTextWords(reason: string | null): string {
  if (reason === SET_ASIDE_UNREADABLE) return 'MarkOS couldn’t read its text, so Support can’t sort it: open it in your inbox.'
  if (reason === SET_ASIDE_NO_SENDER) return 'It has no sender address MarkOS could read, and its text isn’t kept, so Support can’t sort it: open it in your inbox.'
  if (reason && NO_TEXT_REASONS.includes(reason)) return 'MarkOS couldn’t keep its text, so Support can’t sort it: open it in your inbox.'
  return 'Its text isn’t here (backups never hold it), so Support can’t sort it.'
}

/**
 * Sort it (a click, review 6b): a message that was set aside (from before you connected, a
 * newsletter, or one Support couldn't sort) goes back in line, with its tries counted from zero.
 * One whose text isn't here can't be sorted.
 */
export async function sortByHand(id: string): Promise<void> {
  const m = await message(id)
  if (m.state !== 'set_aside') throw new SupportError('That message isn’t set aside.')
  const { data: body } = await db().from('support_bodies').select('message_id').eq('message_id', id).maybeSingle()
  if (!body) throw new SupportError(noTextWords(m.state_reason as string | null))
  await db().from('support_messages').update({ state: 'new', state_reason: null, triage_attempts: 0, claimed_until: null, updated_at: nowIso() }).eq('id', id).eq('state', 'set_aside')
}

/** The fixed lists a filed bug picks from: your words, never the customer's, name it. */
export const BUG_CATEGORIES = ['Something is broken', 'Something is slow', 'Something is confusing', 'Sign-in or account', 'Billing'] as const
export const BUG_PAGES = ['Sign-up', 'Sign-in', 'Home', 'Settings', 'Billing', 'Other'] as const

/**
 * File as a bug (a click): an issue in your own words, with a category and a page from fixed
 * lists. The message stays linked as quoted evidence (issues.evidence_message_id), and the issue
 * is marked, so tool-holding runs see it only as "from a customer" (Phase 0's rule).
 */
export async function fileBug(id: string, input: { title: string; category: string; page: string }): Promise<string> {
  const m = await message(id)
  const title = input.title.replace(/[\r\n]+/g, ' ').trim().slice(0, 200)
  if (title.length < 4) throw new SupportError('Say in a few words what is wrong.')
  if (!(BUG_CATEGORIES as readonly string[]).includes(input.category)) throw new SupportError('Pick what kind of problem it is.')
  if (!(BUG_PAGES as readonly string[]).includes(input.page)) throw new SupportError('Pick the page.')
  const { data, error } = await db().from('issues').upsert({
    product_id: m.product_id, title, severity: 'medium', evidence: `${input.category} · ${input.page} · from a customer message`,
    area: 'reported by a customer', origin: 'customer', tainted: true, status: 'open', evidence_message_id: id, updated_at: nowIso(),
  }, { onConflict: 'product_id,title' }).select('id').single()
  if (error) throw new Error(`Could not file the bug: ${error.message}`)
  return data.id as string
}

/** Said when you erase a sender's messages (D79). */
export const ERASED_TEXT = 'Backups never hold message text, but backups made before now still hold the sender, the subject, attachment names and the AI’s drafts. Restoring one brings them back briefly, then MarkOS erases them again, and mail from this sender dated before now is never kept again.'

type EraseRow = { id: string; run_id: string | null; run_ids: string[] | null }

/** Deletes these messages (their text goes with them) and every run made for them. */
async function eraseRows(rows: EraseRow[]): Promise<number> {
  const supabase = db()
  const ids = rows.map(r => r.id)
  if (!ids.length) return 0
  // Every run made for these messages, failed and losing ones included (run_ids, review 6b).
  const runs = [...new Set(rows.flatMap(r => [r.run_id, ...(r.run_ids ?? [])]).filter((r): r is string => !!r))]
  const steps = [
    supabase.from('issues').update({ evidence_message_id: null }).in('evidence_message_id', ids),
    ...(runs.length ? [supabase.from('run_events').delete().in('run_id', runs)] : []),
  ]
  for (const r of await Promise.all(steps)) if (r.error) throw new Error(`Could not erase: ${r.error.message}`)
  // The messages (their text goes with them), then their runs (their AI call records go with them).
  const { error: delError } = await supabase.from('support_messages').delete().in('id', ids)
  if (delError) throw new Error(`Could not erase: ${delError.message}`)
  if (runs.length) {
    const { error: runError } = await supabase.from('agent_runs').delete().in('id', runs).eq('seat', SUPPORT_KEY)
    if (runError) throw new Error(`Could not erase: ${runError.message}`)
  }
  // An erased privacy request leaves the calendar file (7c-1). Never throws.
  await import('../calendar-file').then(c => c.refreshCalendarFile())
  return ids.length
}

/**
 * Erases everything of one sender for one product. The record of the erase is kept first, on this
 * computer (./erased.ts), so a restore or a second read of the inbox can't bring them back. Their
 * count for today's three goes with their messages: mail they send after this starts a fresh day.
 */
export async function eraseSender(productId: string, address: string): Promise<number> {
  const who = addressOf(address)
  if (!who) throw new SupportError('There is no such sender.')
  const { data: rows, error } = await db().from('support_messages').select('id, run_id, run_ids').eq('product_id', productId).eq('from_address', who)
  if (error) throw new Error(`Could not erase: ${error.message}`)
  if (!(rows ?? []).length) return 0
  recordErased(productId, who, nowIso())
  return eraseRows((rows ?? []) as EraseRow[])
}

/**
 * Erases again what a restore brought back (review 6b): every message from an erased sender that
 * MarkOS kept at or before their erase. Run at every start, so right after a restore. Returns how
 * many. Dated by created_at, which MarkOS set when it kept the message, never received_at, which
 * comes from the sender's Date header (review 6b round 2): mail kept after the erase stays.
 */
export async function eraseAgain(): Promise<number> {
  if (!anyErased()) return 0
  const { data, error } = await db().from('support_messages').select('id, product_id, from_address, created_at, run_id, run_ids').limit(10_000)
  if (error) throw new Error(`Could not erase again: ${error.message}`)
  const back = (data ?? []).filter(r => erasedBefore(r.product_id as string, r.from_address as string, r.created_at as string))
  return eraseRows(back as EraseRow[])
}
