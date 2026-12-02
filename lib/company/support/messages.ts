// Support's messages (Slice 6b-1, D75): how one arrives (pasted by you, or read from the inbox in
// 6b-2), which wait, and which are triaged next. Every message is marked as a stranger's words
// (support_messages.tainted, a CHECK), and its text lives apart in support_bodies, which no backup
// holds (rule 24). Nothing here calls an AI.
import { db } from '@/lib/db'
import { nowIso, nowMs } from '@/lib/utils/clock'
import { SUPPORT_KEY } from '@/lib/engine/schemas'
import { hiredModelOf } from '../seat-of'
import { erasedBefore } from './erased'
import { bodyLate } from './triage'
import { seatModel } from '../llm'
import { onThisComputer } from '../local'
import type { ModelRef } from '@/lib/llm/types'
import { PER_SENDER_DAY, SET_ASIDE_BEFORE, SET_ASIDE_BULK, SET_ASIDE_FOLLOW_UP, SET_ASIDE_NO_TEXT, SET_ASIDE_UNREADABLE, WAITING_SENDER, addressOf, dailyCap, headerKey, isBulk, messageText, plainText, subjectText, threadKeyOf, type MailHeaders } from './clean-in'

const DAY = 86_400_000

export interface IncomingMessage {
  productId: string
  source: 'imap' | 'paste'
  from: string
  subject: string
  receivedAt: string
  text?: string | null
  html?: string | null
  messageId?: string | null
  references?: string | null
  inReplyTo?: string | null
  headers?: MailHeaders
  /** Attachment file names only: attachments are never opened. */
  attachments?: string[]
  /** Inbox mail the server had before you pressed Connect (review 6b): kept and set aside. */
  beforeConnect?: boolean
  /** When the mail server got it (IMAP INTERNALDATE), which the sender can't set; else receivedAt. */
  arrivedAt?: string | null
}

export type Received = { id: string; state: 'new' | 'set_aside'; reason?: string | null } | { id: null; state: 'duplicate' | 'empty' | 'erased' }

/** The model Support's calls reach: its own pick, else the model Customers' AI key runs on. */
export function supportModel(): ModelRef {
  return hiredModelOf(SUPPORT_KEY) ?? seatModel('cx')
}

/** Who runs a cloud model, in words, for "Customer emails will go to <provider>". */
export function providerWords(ref: ModelRef): string {
  switch (ref.provider) {
    case 'claude-code': return 'Anthropic (your Claude plan)'
    case 'anthropic': return 'Anthropic'
    case 'gemini': return 'Google'
    case 'ollama': return 'an Ollama model that isn’t on this computer'
    case 'openai-compat': return 'the AI service you set up'
    default: return 'an AI that isn’t on this computer'
  }
}

/** Said before Connect and Paste when Support's AI isn't on this computer (6b-1); null when it is. */
export function providerWarning(ref: ModelRef = supportModel()): string | null {
  if (onThisComputer(ref)) return null
  return `Customer emails will go to ${providerWords(ref)}. Keep Support on a model on this computer if you want them to stay here.`
}

/** The privacy-policy line Connect carries (FINAL decision 5). The wording of your policy stays yours. */
export const PRIVACY_POLICY_LINE = 'If you answer customers with these drafts, say in your privacy policy that an AI helps write replies.'

/**
 * Keeps one message: cleaned text, dedupe by Message-ID, a follow-up by the same sender in the same
 * thread within 24 hours set aside (review 6b round 5),
 * and bulk or automatic mail set aside. Returns its id and state, or why nothing was kept.
 */
export async function receiveMessage(m: IncomingMessage): Promise<Received> {
  const text = messageText({ text: m.text, html: m.html })
  const from = addressOf(m.from) ?? ''
  // No sender address: nothing to key or answer it by ('empty': the inbox reader keeps it set aside
  // with why, review 6b round 5). No readable text (all of it hidden, an image only): kept and set
  // aside with why, never dropped (review 6b round 4).
  if (!from) return { id: null, state: 'empty' }
  // A sender you erased: their mail from before the erase is never kept again (a second read of the
  // inbox after a restore, say). What they send after it is a new message (review 6b).
  // Dated by the mail server's own arrival time where there is one: a Date header is the sender's.
  if (erasedBefore(m.productId, from, m.arrivedAt ?? m.receivedAt)) return { id: null, state: 'erased' }
  const supabase = db()
  // Header values made safe for the database (review 6b round 2): no control character, a bounded size.
  const messageId = headerKey(m.messageId)
  const threadKey = threadKeyOf({ references: m.references, inReplyTo: m.inReplyTo, messageId: m.messageId, subject: m.subject })
  if (messageId) {
    const { data } = await supabase.from('support_messages').select('id').eq('product_id', m.productId).eq('message_id', messageId).maybeSingle()
    if (data) return { id: null, state: 'duplicate' }
  }
  // The same sender in the same thread within a day: one message is enough for a reply, so a
  // follow-up is kept with its text and set aside, never dropped (review 6b round 5). Only an
  // earlier one that wasn't set aside counts: one set aside (unreadable, a newsletter, from before
  // you connected, itself a follow-up …) never swallows the next.
  const since = new Date(Date.parse(m.receivedAt) - DAY).toISOString()
  const { data: recent } = await supabase.from('support_messages').select('id')
    .eq('product_id', m.productId).eq('from_address', from).eq('thread_key', threadKey).gte('received_at', since)
    .not('state', 'in', '(erased,set_aside)').limit(1)
  const followUp = (recent ?? []).length > 0
  const bulk = isBulk(m.headers ?? {}, from)
  // No readable text comes first (review 6b round 5): it is why Sort by hand can't sort it, whatever else is true.
  const aside = !text ? SET_ASIDE_UNREADABLE : m.beforeConnect ? SET_ASIDE_BEFORE : bulk ? SET_ASIDE_BULK : followUp ? SET_ASIDE_FOLLOW_UP : null
  const at = nowIso()
  const { data, error } = await supabase.from('support_messages').insert({
    product_id: m.productId, source: m.source, message_id: messageId, thread_key: threadKey, from_address: from,
    // Control characters out (a NUL would make the database refuse the row, and stop the inbox there).
    subject: subjectText(m.subject), received_at: m.receivedAt,
    state: aside ? 'set_aside' : 'new', state_reason: aside,
    attachments: (m.attachments ?? []).slice(0, 20).map(a => plainText(a.slice(0, 200).replace(/[\r\n]+/g, ' ')).slice(0, 200)).slice(0, 20),
    tainted: true, created_at: at, updated_at: at,
  }).select('id').single()
  if (error) {
    if (error.code === '23505') return { id: null, state: 'duplicate' }
    throw new Error(`Could not keep the message: ${error.message}`)
  }
  const id = data.id as string
  // Nothing readable: no text is kept, and Sort by hand says why it can't.
  if (!text) return { id, state: 'set_aside', reason: aside }
  const { error: bodyError } = await supabase.from('support_bodies').insert({ message_id: id, text })
  if (bodyError) {
    await supabase.from('support_messages').delete().eq('id', id)
    throw new Error(`Could not keep the message: ${bodyError.message}`)
  }
  return { id, state: aside ? 'set_aside' : 'new', reason: aside }
}

/** Midnight today on this computer's clock, as an ISO string. */
function startOfToday(): string {
  const d = new Date(nowMs())
  d.setHours(0, 0, 0, 0)
  return d.toISOString()
}

/**
 * How many triage runs today count against the daily cap (all products): sorted ones, and failed
 * tries (each message has at most 3, review 6b). A refused or stopped run (closed 'cancelled')
 * never reached the AI's answer and doesn't count, so refusals can't eat the day.
 */
export async function triagedToday(): Promise<number> {
  const { count, error } = await db().from('agent_runs').select('id', { count: 'exact', head: true }).eq('run_type', `seat:${SUPPORT_KEY}`).eq('seat', SUPPORT_KEY).neq('status', 'cancelled').gte('started_at', startOfToday())
  if (error) throw new Error(`Could not count today’s triage: ${error.message}`)
  return count ?? 0
}

/**
 * The messages to triage now, oldest first, within the daily cap and three a sender a day. A
 * sender past three waits ("this sender's 3 for today are done") and comes back tomorrow. The
 * rest stay new: "(n) not triaged yet · oldest first".
 */
export async function nextToTriage(productId: string, cap = dailyCap(onThisComputer(supportModel()))): Promise<string[]> {
  const supabase = db()
  const today = startOfToday()
  // Waiting senders whose day has passed come back.
  await supabase.from('support_messages').update({ state: 'new', state_reason: null, updated_at: nowIso() })
    .eq('product_id', productId).eq('state', 'waiting').lt('updated_at', today)
  const { data: rows, error } = await supabase.from('support_messages').select('id, from_address, created_at').eq('product_id', productId).eq('state', 'new').order('received_at').limit(200)
  if (error) throw new Error(`Could not read Support’s messages: ${error.message}`)
  // Back from a backup without their text (backups never hold it, review 6b): set aside, visibly,
  // so they never fill the queue or count as waiting.
  const ids = (rows ?? []).map(r => r.id as string)
  const { data: bodies } = ids.length ? await supabase.from('support_bodies').select('message_id').in('message_id', ids) : { data: [] }
  const withText = new Set((bodies ?? []).map(b => b.message_id as string))
  // Only ones kept more than a moment ago (review 6b round 2): a message's text is written right after its row.
  const late = new Set((rows ?? []).filter(r => bodyLate(r.created_at as string | null)).map(r => r.id as string))
  const bare = ids.filter(id => !withText.has(id) && late.has(id))
  if (bare.length) await supabase.from('support_messages').update({ state: 'set_aside', state_reason: SET_ASIDE_NO_TEXT, updated_at: nowIso() }).in('id', bare).eq('state', 'new')
  const queue = (rows ?? []).filter(r => withText.has(r.id as string))
  const room = cap - await triagedToday()
  if (room <= 0) return []
  const { data: done } = await supabase.from('support_messages').select('from_address').eq('product_id', productId)
    .in('state', ['triaged', 'handled']).gte('updated_at', today)
  const perSender = new Map<string, number>()
  for (const r of done ?? []) perSender.set(String(r.from_address).toLowerCase(), (perSender.get(String(r.from_address).toLowerCase()) ?? 0) + 1)
  const out: string[] = []
  for (const r of queue) {
    if (out.length >= room) break
    const who = String(r.from_address).toLowerCase()
    const n = perSender.get(who) ?? 0
    if (n >= PER_SENDER_DAY) {
      await supabase.from('support_messages').update({ state: 'waiting', state_reason: WAITING_SENDER, updated_at: nowIso() }).eq('id', r.id).eq('state', 'new')
      continue
    }
    perSender.set(who, n + 1)
    out.push(r.id as string)
  }
  return out
}

/** "(n) not triaged yet · oldest first", or null with none waiting. */
export async function notTriagedLine(productId: string): Promise<string | null> {
  const { count } = await db().from('support_messages').select('id', { count: 'exact', head: true }).eq('product_id', productId).in('state', ['new', 'waiting'])
  return count ? `${count} not triaged yet · oldest first` : null
}
