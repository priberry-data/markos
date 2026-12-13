// The outbox ledger (Slice 4b-3, F6): a record of every post and email MarkOS sends, written
// inside the claims that already exist. It is never a queue: nothing reads it to send anything,
// and nothing is sent again because of it.
//
//   claimed  the item was claimed for sending (a post's claim_post writes this row itself)
//   sent     the platform or Resend said yes
//   failed   it said no (the item's own claim was given back, so you can send it again)
//   unsure   the request went out and no clear answer came back, or MarkOS stopped in between:
//            it may have gone out. One Needs-you item asks you to check before sending it again.
//
// `detail` is the platform or "your own address": never a person's address, never the words.
import { db } from '@/lib/db'
import { nowIso, nowMs } from '@/lib/utils/clock'

// 7b-3 (D97): `pull_request`, the AI Engineer's pull request, opened only by your click (lib/engineer/open-pr.ts).
export type OutboxKind = 'post' | 'email_outreach' | 'email_customer' | 'email_pipeline' | 'email_brief' | 'email_confirm' | 'pull_request'
export type OutboxState = 'claimed' | 'sent' | 'unsure' | 'failed'

/** A row still claimed after this long was cut off between the claim and the answer. */
export const UNSURE_AFTER_MS = 10 * 60_000
/** The Needs-you item's words (a warning: Got it). */
export const MAY_HAVE_GONE_OUT = 'This may have gone out: check before sending it again'
/** The notification type of that item (lib/engine/execs/inbox.ts WARNING_TYPES). */
export const SEND_UNSURE = 'send_unsure'

/** Never a person's address: anything with an @ in it is replaced. */
export function safeDetail(detail: string): string {
  return /@/.test(detail) ? 'an address' : detail.slice(0, 80)
}

/** Records a claim (inside the item's own claim). A failure to record is logged, never blocks the send's checks. */
export async function outboxClaim(key: string, kind: OutboxKind, itemId: string | null, detail: string): Promise<void> {
  const row = { key, kind, item_id: itemId, state: 'claimed', claimed_at: nowIso(), settled_at: null, detail: safeDetail(detail) }
  let { error } = await db().from('outbox').insert(row)
  // The same send claimed again (it failed, and the founder sent it again): claimed once more,
  // unless it already went out.
  if (error?.code === '23505') ({ error } = await db().from('outbox').update(row).eq('key', key).neq('state', 'sent'))
  if (error) console.error('[markos] outbox: could not record a claim:', error.message)
}

/** 7b-3: a claim's state, or null when nothing was ever claimed under this key (a retry looks before sending). */
export async function outboxState(key: string): Promise<OutboxState | null> {
  const { data, error } = await db().from('outbox').select('state').eq('key', key).maybeSingle()
  if (error) throw new Error(`Could not read the outbox: ${error.message}`)
  return (data?.state as OutboxState | undefined) ?? null
}

/** Settles a claim: sent, failed or unsure. Only a row still claimed changes. */
export async function outboxSettle(key: string, state: Exclude<OutboxState, 'claimed'>): Promise<void> {
  const { error } = await db().from('outbox').update({ state, settled_at: nowIso() }).eq('key', key).eq('state', 'claimed')
  if (error) console.error('[markos] outbox: could not settle a claim:', error.message)
}

/** Settles an item's open claim (a post's row is written by claim_post, under its own key). */
export async function outboxSettleItem(kind: OutboxKind, itemId: string, state: Exclude<OutboxState, 'claimed'>): Promise<void> {
  const { error } = await db().from('outbox').update({ state, settled_at: nowIso() }).eq('kind', kind).eq('item_id', itemId).eq('state', 'claimed')
  if (error) console.error('[markos] outbox: could not settle a claim:', error.message)
}

const KIND_WORDS: Record<OutboxKind, string> = {
  post: 'A post', email_outreach: 'An outreach email', email_customer: 'An email to a customer',
  email_pipeline: 'An email to a lead', email_brief: 'The morning email', email_confirm: 'A confirm email',
  pull_request: 'A pull request',
}

/** One Needs-you item (a warning, Got it) for a send that may have gone out. */
export async function noteUnsure(kind: OutboxKind, detail: string | null): Promise<void> {
  const { notify } = await import('@/lib/engine/store')
  const { hrefFor } = await import('@/lib/ui/route-map')
  await notify(null, {
    type: SEND_UNSURE,
    title: MAY_HAVE_GONE_OUT,
    message: kind === 'pull_request'
      ? `${KIND_WORDS[kind]}${detail ? ` (${safeDetail(detail)})` : ''} was being opened when MarkOS lost track of it. Open pull request again looks for it on GitHub first, so it never opens two.`
      : `${KIND_WORDS[kind]}${detail ? ` (${safeDetail(detail)})` : ''} was being sent when MarkOS lost track of it. It won’t be sent again by itself.`,
    actionUrl: kind === 'pull_request' ? '/team/ai_engineer' : hrefFor(kind === 'post' ? 'content' : 'whatHappened'),
  })
}

/**
 * At boot and every minute: a row still claimed after 10 minutes becomes unsure, with one
 * Needs-you item each. Nothing is retried. Returns how many it marked.
 */
export async function sweepOutbox(at: number = nowMs()): Promise<number> {
  const cutoff = new Date(at - UNSURE_AFTER_MS).toISOString()
  const { data, error } = await db().from('outbox').update({ state: 'unsure', settled_at: new Date(at).toISOString() })
    .eq('state', 'claimed').lt('claimed_at', cutoff).select('key, kind, detail')
  if (error) { console.error('[markos] outbox sweep:', error.message); return 0 }
  for (const r of data ?? []) await noteUnsure(r.kind as OutboxKind, r.detail as string | null)
  return (data ?? []).length
}

/** After an email's send: sent, failed (Resend said no), or unsure (no answer came back) with its Needs-you item. */
export async function outboxAfterSend(key: string, kind: OutboxKind, result: { error?: string; unsure?: boolean }): Promise<void> {
  if (!result.error) return outboxSettle(key, 'sent')
  if (!result.unsure) return outboxSettle(key, 'failed')
  await outboxSettle(key, 'unsure')
  await noteUnsure(kind, kind === 'email_brief' || kind === 'email_confirm' ? 'your own address' : 'email')
}
