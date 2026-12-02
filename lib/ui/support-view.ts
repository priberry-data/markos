// Support's room (Slice 6b-1): the messages, their cards and their drafts, read for the founder.
// No AI call. Every line of a card that isn't the message or the draft is code's own words: the
// title comes from the triage enums (lib/company/support/triage.ts cardTitle), never the model's
// prose, so a message can't write its own card.
import { db } from '@/lib/db'
import { hasOutsideKey } from '@/lib/company/outside-keys'
import { PRIVACY_POLICY_LINE, notTriagedLine, providerWarning } from '@/lib/company/support/messages'
import { cardTitle } from '@/lib/company/support/triage'
import { AI_LINE } from '@/lib/company/support/clean-out'
import type { SupportTriage } from '@/lib/engine/schemas'

export const FLAG_TEXT: Record<'refund' | 'date', string> = {
  refund: 'The draft mentions a refund or credit: a person decides those.',
  date: 'The draft promises a date or a fix: check you can keep it.',
}

/** What a card says before Support has sorted it, by state. */
export const NOT_SORTED: Record<string, string> = {
  new: 'Not sorted yet',
  waiting: 'Waiting until tomorrow',
  set_aside: 'Set aside',
}

export interface SupportCard {
  id: string
  productId: string
  product: string
  from: string
  subject: string
  receivedAt: string
  state: string
  title: string
  /** Why it waits or was set aside (code's words), or null. */
  reason: string | null
  urgency: string | null
  injected: boolean
  /** "Reply by 2 Jan 2027": a privacy request's one-month deadline. */
  deadline: string | null
  removed: string[]
  flags: string[]
  draftSubject: string | null
  draftBody: string | null
  openedMail: boolean
  handledHow: string | null
  attachments: string[]
  text: string
}

export interface SupportProduct { id: string; name: string; inbox: boolean; waitingLine: string | null }

export interface SupportView {
  products: SupportProduct[]
  cards: SupportCard[]
  providerWarning: string | null
  privacyLine: string
  aiLine: string
}

const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

/** "Reply by 2 Jan 2027", or null. Pure. */
export function deadlineChip(at: string | null | undefined): string | null {
  return at ? `Reply by ${day(at)}` : null
}

/** The states the waiting alarm counts (lib/company/support/alarms.ts customerWaiting). */
export const OPEN_STATES = ['new', 'waiting', 'triaged'] as const
/** How many set-aside messages the room shows, newest first (enough for a first connect's older mail to sort by hand). */
export const SET_ASIDE_SHOWN = 200

/**
 * The room's messages: the newest 100 open ones (new, waiting, sorted) plus the oldest open one
 * always, so the "waited more than a day" alarm never points at a message the room doesn't show
 * (review 6b); then the newest 200 set aside and the last 20 handled, each in its own list, so
 * newsletters can never push a customer out of view.
 */
export async function supportView(): Promise<SupportView> {
  const supabase = db()
  const [{ data: products }, { data: newest }, { data: oldest }, { data: aside }, { data: handled }] = await Promise.all([
    supabase.from('products').select('id, name').order('created_at'),
    supabase.from('support_messages').select('*, support_bodies(text)').in('state', OPEN_STATES).order('received_at', { ascending: false }).limit(100),
    supabase.from('support_messages').select('*, support_bodies(text)').in('state', OPEN_STATES).order('received_at').limit(1),
    supabase.from('support_messages').select('*, support_bodies(text)').eq('state', 'set_aside').order('received_at', { ascending: false }).limit(SET_ASIDE_SHOWN),
    supabase.from('support_messages').select('*, support_bodies(text)').eq('state', 'handled').order('updated_at', { ascending: false }).limit(20),
  ])
  const shown = new Set((newest ?? []).map(m => m.id as string))
  const open = [...(newest ?? []), ...(oldest ?? []).filter(m => !shown.has(m.id as string)), ...(aside ?? [])]
  const names = new Map((products ?? []).map(p => [p.id as string, p.name as string]))
  const card = (m: Record<string, unknown>): SupportCard => {
    const checked = (m.checked ?? {}) as { removed?: string[]; flags?: Array<'refund' | 'date'> }
    const bodies = m.support_bodies as { text?: string } | Array<{ text?: string }> | null
    const text = (Array.isArray(bodies) ? bodies[0]?.text : bodies?.text) ?? ''
    const sorted = m.category && (m.state === 'triaged' || m.state === 'handled')
    return {
      id: m.id as string, productId: m.product_id as string, product: names.get(m.product_id as string) ?? '',
      from: m.from_address as string, subject: (m.subject as string) ?? '', receivedAt: m.received_at as string, state: m.state as string,
      title: sorted ? cardTitle({ category: m.category as SupportTriage['category'], suspected_injection: !!m.suspected_injection, privacy_request: !!m.privacy_request }) : NOT_SORTED[m.state as string] ?? 'Not sorted yet',
      reason: (m.state_reason as string) ?? null, urgency: (m.urgency as string) ?? null, injected: !!m.suspected_injection,
      deadline: deadlineChip(m.deadline_at as string | null),
      removed: checked.removed ?? [], flags: (checked.flags ?? []).map(f => FLAG_TEXT[f]).filter(Boolean),
      draftSubject: (m.draft_subject as string) ?? null, draftBody: (m.draft_body as string) ?? null,
      openedMail: !!m.opened_mail_at, handledHow: (m.handled_how as string) ?? null,
      attachments: (m.attachments as string[]) ?? [], text,
    }
  }
  const list = await Promise.all((products ?? []).map(async p => ({
    id: p.id as string, name: p.name as string, inbox: hasOutsideKey(p.id as string, 'imap'), waitingLine: await notTriagedLine(p.id as string),
  })))
  return {
    products: list,
    cards: [...open, ...(handled ?? [])].map(card),
    providerWarning: providerWarning(),
    privacyLine: PRIVACY_POLICY_LINE,
    aiLine: AI_LINE,
  }
}
