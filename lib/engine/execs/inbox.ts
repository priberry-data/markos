import { db } from '@/lib/db'
import type { MorningBrief } from '../schemas'
import { settingsHref } from '@/lib/ui/settings'
import { askHref, hrefFor, nightHref } from '@/lib/ui/route-map'
import { hideSecrets } from '@/lib/company/secret-scan'
import { nowMs } from '@/lib/utils/clock'

// Everything waiting for the founder, across every product, in one list —
// ordered by what unblocks the most. Each item says what it is, why it
// matters and where to act on it.

export interface InboxItem {
  key: string
  kind: 'goals' | 'decision' | 'clarify' | 'warning' | 'profile' | 'strategy' | 'posts' | 'outreach' | 'pitches' | 'customer_emails' | 'todo' | 'bug' | 'setup'
  title: string
  detail: string
  product: { id: string; name: string } | null
  count: number
  href: string
  /** Decisions only: the seat that recommends, and what it recommends. */
  exec?: string
  recommendation?: string
  /** An ask waiting for your answer: its id, so the Ask bar can answer it. */
  directiveId?: string
}

/** The warnings that show in Needs you until you press Got it (they used to sit in the bell). */
export const WARNING_TYPES = ['post_failed', 'approvals_expired', 'agent_error'] as const

/** Warnings older than this leave Needs you by themselves. At most MAX_WARNINGS show. */
export const WARNING_DAYS = 14
export const MAX_WARNINGS = 5
/** The data-connection card shows only after an ask for numbers in this many days. */
export const DATA_ASK_DAYS = 7

/** A notice's link, when it is a page of this app; else null. */
function localHref(url: unknown): string | null {
  return typeof url === 'string' && /^\/(?!\/)/.test(url) ? url : null
}

/** A brief decision's key in Needs you: `decision:<night id>:<index>`. */
export function decisionKey(nightId: string, index: number): string {
  return `decision:${nightId}:${index}`
}

export async function inboxItems(): Promise<InboxItem[]> {
  const supabase = db()
  const [{ data: products }, { data: night }, { data: brains }, { data: drafts }, { data: outreach }, { data: pitches }, { data: custs }, { data: todos }, { data: bugs }] = await Promise.all([
    supabase.from('products').select('id, name, intake_status').eq('status', 'active').order('created_at'),
    supabase.from('nights').select('id, brief').not('brief', 'is', null).order('started_at', { ascending: false }).limit(1).maybeSingle(),
    supabase.from('product_brains').select('product_id, strategy_status'),
    supabase.from('content_items').select('product_id').eq('status', 'draft'),
    supabase.from('outreach_targets').select('product_id').eq('status', 'identified'),
    supabase.from('pipeline').select('product_id').eq('stage', 'identified').not('pitch_body', 'is', null),
    supabase.from('customers').select('product_id').not('draft_body', 'is', null),
    supabase.from('tasks').select('id, task, due, product_id').eq('exec', 'founder').eq('status', 'queued').order('due', { nullsFirst: false }),
    supabase.from('issues').select('product_id').eq('status', 'open').in('severity', ['critical', 'high']),
  ])
  const ps = products ?? []
  const byId = new Map(ps.map(p => [p.id as string, { id: p.id as string, name: p.name as string }]))
  const count = (rows: Array<{ product_id: unknown }> | null, id: string) => (rows ?? []).filter(r => r.product_id === id).length
  const items: InboxItem[] = []

  const brief = night?.brief as MorningBrief | null
  // Keyed by night and position, so what the founder did with one (needs_you_marks) sticks to it.
  for (const [i, d] of (brief?.top_decisions ?? []).entries()) {
    const p = d.product ? ps.find(x => x.name === d.product) : null
    items.push({ key: decisionKey(night!.id as string, i), kind: 'decision', title: d.question, detail: `Recommended: ${d.recommendation}`, product: p ? byId.get(p.id as string)! : null, count: 1, href: nightHref(night!.id as string, 'brief'), exec: d.exec, recommendation: d.recommendation })
  }
  // Asks your Chief of Staff couldn't route without one answer from you.
  const { data: unclear } = await supabase.from('directives').select('id, text, clarify').eq('status', 'needs_clarity')
    .order('created_at', { ascending: false }).limit(10)
  for (const d of unclear ?? []) {
    const text = String(d.text)
    items.push({
      key: `clarify-${d.id}`, kind: 'clarify', title: (d.clarify as string | null) || 'Your Chief of Staff needs one answer first',
      detail: `About your ask: “${text.length > 80 ? `${text.slice(0, 77)}…` : text}”`, product: null, count: 1,
      href: askHref(d.id as string), directiveId: d.id as string,
    })
  }
  // Warnings that used to sit in the bell: a post that couldn't go out (or may have), approved
  // posts that expired, a run that failed. They stay until Got it.
  const { data: warnings } = await supabase.from('notifications').select('id, product_id, title, message, action_url')
    .eq('read', false).in('type', [...WARNING_TYPES]).gte('created_at', new Date(nowMs() - WARNING_DAYS * 86400_000).toISOString())
    .order('created_at', { ascending: false }).limit(MAX_WARNINGS)
  for (const w of warnings ?? []) {
    items.push({
      key: `warning-${w.id}`, kind: 'warning', title: String(w.title), detail: hideSecrets(String(w.message ?? '')) || 'Open it to see what happened',
      product: w.product_id ? byId.get(w.product_id as string) ?? null : null, count: 1, href: localHref(w.action_url) ?? hrefFor('drafts'),
    })
  }
  for (const t of todos ?? []) {
    items.push({ key: `todo-${t.id}`, kind: 'todo', title: t.task as string, detail: t.due ? `Due ${t.due}` : 'Your action item', product: t.product_id ? byId.get(t.product_id as string) ?? null : null, count: 1, href: hrefFor('meetings') })
  }
  for (const p of ps) {
    const prod = byId.get(p.id as string)!
    if (p.intake_status === 'draft') items.push({ key: `profile-${p.id}`, kind: 'profile', title: 'Confirm what the team read about this product', detail: 'Its profile is a draft until you confirm it', product: prod, count: 1, href: hrefFor('products') })
    if ((brains ?? []).some(b => b.product_id === p.id && b.strategy_status === 'draft')) items.push({ key: `strategy-${p.id}`, kind: 'strategy', title: 'Approve the marketing strategy', detail: 'Nothing gets written until you approve it', product: prod, count: 1, href: hrefFor('strategy') })
    const n = {
      posts: count(drafts, p.id as string), outreach: count(outreach, p.id as string), pitches: count(pitches, p.id as string),
      customer_emails: count(custs, p.id as string), bug: count(bugs, p.id as string),
    }
    if (n.posts) items.push({ key: `posts-${p.id}`, kind: 'posts', title: `${n.posts} post${n.posts > 1 ? 's' : ''} to approve`, detail: 'Approving schedules them', product: prod, count: n.posts, href: hrefFor('drafts', { product: prod.id }) })
    if (n.outreach) items.push({ key: `outreach-${p.id}`, kind: 'outreach', title: `${n.outreach} outreach message${n.outreach > 1 ? 's' : ''} to review`, detail: 'Communities, creators, publications', product: prod, count: n.outreach, href: hrefFor('drafts', { tab: 'outreach', product: prod.id }) })
    if (n.pitches) items.push({ key: `pitches-${p.id}`, kind: 'pitches', title: `${n.pitches} pitch${n.pitches > 1 ? 'es' : ''} ready to send`, detail: 'From Sales — each with a source', product: prod, count: n.pitches, href: hrefFor('pipeline') })
    if (n.customer_emails) items.push({ key: `cx-${p.id}`, kind: 'customer_emails', title: `${n.customer_emails} customer email${n.customer_emails > 1 ? 's' : ''} drafted`, detail: 'From the Customer team', product: prod, count: n.customer_emails, href: hrefFor('customers') })
    if (n.bug) items.push({ key: `bug-${p.id}`, kind: 'bug', title: `${n.bug} serious bug${n.bug > 1 ? 's' : ''} open`, detail: 'Found by QA or customers', product: prod, count: n.bug, href: hrefFor('quality') })
  }
  // Goals the team is waiting on, and the data connection that turns "unknown" into numbers.
  const { data: goalRows } = await supabase.from('goals').select('status').in('status', ['proposed', 'active'])
  if ((goalRows ?? []).length && !(goalRows ?? []).some(g => g.status === 'active')) {
    items.push({ key: 'goals', kind: 'goals', title: 'Confirm what the company is working toward', detail: `${goalRows!.length} goals drafted from your docs — edit, then confirm`, product: null, count: 1, href: hrefFor('goals') })
  }
  // A setup card only when something asked for it (design §9): here, an ask of yours that went to
  // the Data seat in the last week while no product database is connected.
  const { dataConnections } = await import('./data-team')
  const unconnected = (await dataConnections()).filter(c => !c.connected)
  if (unconnected.length === ps.length && ps.length > 0) {
    const { count: dataAsks } = await supabase.from('tasks').select('id', { count: 'exact', head: true })
      .eq('exec', 'data').not('directive_id', 'is', null).gte('created_at', new Date(nowMs() - DATA_ASK_DAYS * 86400_000).toISOString())
    if ((dataAsks ?? 0) > 0) {
      items.push({ key: 'setup-data', kind: 'setup', title: 'Connect a product database for real numbers', detail: 'You asked for numbers. Read-only, about 5 minutes; until then revenue, users and sign-ups stay “unknown”', product: null, count: 1, href: settingsHref('connections') })
    }
  }

  const order: InboxItem['kind'][] = ['goals', 'decision', 'clarify', 'warning', 'strategy', 'todo', 'profile', 'bug', 'setup', 'pitches', 'customer_emails', 'posts', 'outreach']
  return items.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))
}
