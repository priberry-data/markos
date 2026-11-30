import Link from 'next/link'
import { GoToProduct } from '@/components/execs/go-to-product'
import type { InboxItem } from '@/lib/engine/execs/inbox'
import { hrefFor } from '@/lib/ui/route-map'
import { seatLabel } from '@/lib/ui/what-happened'
import { ClarifyActions, DecisionActions, SetupActions, TodoActions, WarningActions } from './actions'

// Needs you: one ranked list with one count (the same number as the nav badge). Up to three
// decisions from the morning brief come first, then one row for drafts, then the rest.

const SHOWN_DECISIONS = 3
const DRAFT_KINDS = new Set<InboxItem['kind']>(['posts', 'outreach'])

const linkCls = 'rounded font-medium text-mk-accent-soft underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent'

export function NeedsYou({ items, count }: { items: InboxItem[]; count: number }) {
  const decisions = items.filter(i => i.kind === 'decision')
  const drafts = items.filter(i => DRAFT_KINDS.has(i.kind))
  const draftCount = drafts.reduce((n, i) => n + i.count, 0)
  const rest = items.filter(i => i.kind !== 'decision' && !DRAFT_KINDS.has(i.kind))
  const more = decisions.length - SHOWN_DECISIONS

  return (
    <section data-surface="needs-you" aria-labelledby="needs-you-heading" className="space-y-3">
      <h2 id="needs-you-heading" className="text-lg font-semibold text-mk-text">
        Needs you{count > 0 && <span className="font-normal text-mk-muted"> · {count}</span>}
      </h2>

      {items.length === 0 ? (
        <p className="rounded-2xl border border-mk-line bg-mk-card px-5 py-6 text-mk-body">
          Nothing is waiting for you. The team puts things here when only you can decide.
        </p>
      ) : (
        <div className="space-y-3">
          {decisions.slice(0, SHOWN_DECISIONS).map(d => <DecisionCard key={d.key} d={d} />)}
          {more > 0 && (
            <p className="px-1 text-sm text-mk-body">
              {more} more waiting · <Link href={decisions[0].href} className={linkCls}>Read them in the brief</Link>
            </p>
          )}

          {draftCount > 0 && (
            <Link href={reviewHref(drafts)} data-surface="review-row"
              className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-mk-line bg-mk-card px-5 py-4 transition-colors hover:border-mk-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent">
              <span className="text-mk-text"><span className="font-medium">Review {draftCount} draft{draftCount === 1 ? '' : 's'}</span>
                <span className="text-mk-muted"> · nothing goes out until you approve it</span></span>
              <span className="text-sm font-medium text-mk-accent-soft">Open Review</span>
            </Link>
          )}

          {rest.length > 0 && (
            <ul className="divide-y divide-mk-line overflow-hidden rounded-2xl border border-mk-line bg-mk-card">
              {rest.map(i => <Row key={i.key} i={i} />)}
            </ul>
          )}
        </div>
      )}
    </section>
  )
}

/**
 * Where "Review (n) drafts" opens: Review lists every product's drafts, so no product is
 * picked; only the tab, Outreach when there are outreach messages and no posts.
 */
export function reviewHref(drafts: Pick<InboxItem, 'kind' | 'count'>[]): string {
  const posts = drafts.filter(d => d.kind === 'posts').reduce((n, d) => n + d.count, 0)
  return posts === 0 && drafts.some(d => d.kind === 'outreach') ? hrefFor('drafts', { tab: 'outreach' }) : hrefFor('drafts')
}

function DecisionCard({ d }: { d: InboxItem }) {
  const who = seatLabel(d.exec)
  return (
    <article aria-label="A decision for you" className="space-y-3 rounded-2xl border border-mk-line bg-mk-card px-5 py-4">
      <p className="text-sm text-mk-muted">Decision{who ? ` · ${who}` : ''}{d.product ? ` · ${d.product.name}` : ''}</p>
      <h3 className="font-medium leading-snug text-mk-text">{d.title}</h3>
      {d.recommendation && (
        <p className="rounded-xl border border-mk-accent/30 bg-mk-accent/5 px-3 py-2 text-mk-body">
          <span className="font-medium text-mk-text">Recommended:</span> {d.recommendation}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <DecisionActions itemKey={d.key} recommendation={d.recommendation ?? ''} exec={d.exec ?? null} question={d.title} />
        <Link href={d.href} className={`${linkCls} text-sm`}>What happened</Link>
      </div>
    </article>
  )
}

function Row({ i }: { i: InboxItem }) {
  const text = (
    <span className="min-w-0 flex-1">
      <span className="block font-medium text-mk-text">{i.title}</span>
      <span className="block text-sm text-mk-muted">{i.product ? `${i.product.name} · ` : ''}{i.detail}</span>
    </span>
  )
  if (i.kind === 'todo') {
    return (
      <li className="flex flex-wrap items-center gap-3 px-5 py-4">
        {text}
        <TodoActions itemKey={i.key} taskId={i.key.slice('todo-'.length)} title={i.title} />
      </li>
    )
  }
  // Warnings, asks waiting for your answer and setup cards: their own verbs, plus Open.
  const verbs = i.kind === 'warning' ? <WarningActions itemKey={i.key} title={i.title} />
    : i.kind === 'clarify' && i.directiveId ? <ClarifyActions itemKey={i.key} directiveId={i.directiveId} title={i.title} />
    : i.kind === 'setup' ? <SetupActions itemKey={i.key} title={i.title} />
    : null
  if (verbs) {
    return (
      <li className="flex flex-wrap items-center gap-3 px-5 py-4">
        {text}
        <span className="flex flex-wrap items-center gap-3">
          {verbs}
          <Link href={i.href} className={`${linkCls} text-sm`}>Open</Link>
        </span>
      </li>
    )
  }
  const open = <span className="flex items-center gap-4 px-5 py-4 text-left">{text}<span className="whitespace-nowrap text-sm font-medium text-mk-accent-soft">Open</span></span>
  const cls = 'block w-full transition-colors hover:bg-mk-bg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-mk-accent'
  return (
    <li>
      {i.product
        ? <GoToProduct productId={i.product.id} href={i.href} className={cls}>{open}</GoToProduct>
        : <Link href={i.href} className={cls}>{open}</Link>}
    </li>
  )
}
