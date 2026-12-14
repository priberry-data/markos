import Link from 'next/link'
import { GoToProduct } from '@/components/execs/go-to-product'
import type { InboxItem } from '@/lib/engine/execs/inbox'
import { hrefFor } from '@/lib/ui/route-map'
import { seatLabel } from '@/lib/ui/what-happened'
import { Countdown } from './countdown'
import { CalendarGapForm } from './calendar-file'
import { ChangeActions, EngineerGapButton, EngineeringQuote } from '@/components/engineer/change-card'
import { ClarifyActions, DecisionActions, GapActions, HealthActions, HireActions, MemoryActions, QuestionActions, ScorecardActions, SetupActions, TodoActions, TrialActions, WarningActions } from './actions'

// Needs you: one ranked list with one count (the same number as the nav badge). Up to three
// decisions come first (one-way doors, then the oldest: lib/engine/execs/inbox.ts), with the
// rest under "(n) more waiting", then one row for drafts, then everything else.

// Hire and trial cards are decisions too (6a-3 gave them actions and labels, but they were left out
// here, so they showed as a plain link to Team with no Approve; found and fixed in 7b-1).
const DECISION_KINDS = new Set<InboxItem['kind']>(['decision', 'clarify', 'question', 'gap', 'health', 'hire', 'trial', 'code_change'])
const DRAFT_KINDS = new Set<InboxItem['kind']>(['posts', 'outreach'])

const linkCls = 'rounded font-medium text-mk-accent-soft underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent'

export function NeedsYou({ items, count }: { items: InboxItem[]; count: number }) {
  const decisions = items.filter(i => DECISION_KINDS.has(i.kind))
  const top = decisions.filter(i => i.top)
  const waiting = decisions.filter(i => !i.top)
  const drafts = items.filter(i => DRAFT_KINDS.has(i.kind))
  const draftCount = drafts.reduce((n, i) => n + i.count, 0)
  const rest = items.filter(i => !DECISION_KINDS.has(i.kind) && !DRAFT_KINDS.has(i.kind))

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
          {top.map(d => <DecisionCard key={d.key} d={d} />)}
          {waiting.length > 0 && (
            <details className="rounded-2xl border border-mk-line bg-mk-card px-5 py-3">
              <summary className="cursor-pointer text-sm text-mk-body">{waiting.length} more waiting</summary>
              <div className="mt-3 space-y-3">{waiting.map(d => <DecisionCard key={d.key} d={d} />)}</div>
            </details>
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

const DECISION_LABEL: Partial<Record<InboxItem['kind'], string>> = { decision: 'Decision', clarify: 'One question first', question: 'Left open', gap: 'Only you can do this', health: 'Team health', hire: 'Add a role', trial: 'Trial', code_change: 'AI Engineer' }

function DecisionCard({ d }: { d: InboxItem }) {
  const who = seatLabel(d.exec)
  const tainted = d.tainted === true
  const actions = d.kind === 'code_change' && d.change
    ? <ChangeActions changeId={d.change.id} source={d.change.source} buttons={d.change.buttons} title={d.title} link={d.change.link} note={d.change.note} points={d.change.points} readIt={d.change.readIt} products={d.change.products} productId={d.change.productId} />
    : d.kind === 'clarify' && d.directiveId
    ? <ClarifyActions itemKey={d.key} directiveId={d.directiveId} title={d.title} options={d.options} tainted={tainted} />
    : d.kind === 'gap'
      ? <GapActions itemKey={d.key} title={d.title} options={d.options} optionKeys={d.optionKeys} fix={d.fix} directiveId={d.directiveId ?? null} tainted={tainted} />
    : d.kind === 'hire'
      ? <HireActions itemKey={d.key} title={d.title} planned={d.planned === true} start={d.start === true} blocked={!!d.checks && d.checks.some(c => !c.ok)} />
    : d.kind === 'trial'
      ? <TrialActions itemKey={d.key} title={d.title} extended={(d.lines ?? []).some(l => l.startsWith('It was extended'))} />
    : d.kind === 'health'
      ? <HealthActions itemKey={d.key} title={d.title} seat={d.healthSeat ?? null} href={d.href} />
    : d.kind === 'question'
      ? <QuestionActions itemKey={d.key} exec={d.exec ?? null} title={d.title} directiveId={d.directiveId ?? null} tainted={tainted} options={d.options} recommended={d.recommendedIndex ?? null} />
      : <DecisionActions itemKey={d.key} recommendation={d.recommendation ?? ''} exec={d.exec ?? null} question={d.title} tainted={tainted} />
  return (
    <article aria-label="A decision for you" className="space-y-3 rounded-2xl border border-mk-line bg-mk-card px-5 py-4">
      <p className="text-sm text-mk-muted">{DECISION_LABEL[d.kind] ?? 'Decision'}{who ? ` · ${who}` : ''}{d.product ? ` · ${d.product.name}` : ''}</p>
      <h3 className="font-medium leading-snug text-mk-text">{d.title}</h3>
      {d.source && <p className="text-sm text-mk-muted">From: <Link href={d.source.href} className={linkCls}>{d.source.label}</Link></p>}
      {(d.kind === 'gap' || d.kind === 'health') && d.detail && <p className="text-sm text-mk-body">{d.detail}</p>}
      {d.kind === 'hire' && !!d.checks?.length && (
        // The AI Engineer's five checks (7b-1, D89): each passed, or its reason in plain words.
        <ul data-checks aria-label="Checks before it can join" className="space-y-1 text-sm text-mk-body">
          {d.checks.map(c => <li key={c.label} data-ok={c.ok ? 'yes' : 'no'}>{c.ok ? '✓' : '✗'} {c.label}{c.ok ? '' : `: ${c.reason}`}</li>)}
        </ul>
      )}
      {d.kind === 'code_change' && d.change?.quote && <EngineeringQuote text={d.change.quote} />}
      {d.engineerGap && <EngineerGapButton gapId={d.engineerGap} />}
      {d.calendarGap && <CalendarGapForm gapId={d.calendarGap} />}
      {(d.kind === 'hire' || d.kind === 'trial' || d.kind === 'code_change') && !!d.lines?.length && (
        <ul className="space-y-1 text-sm text-mk-body">{d.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
      )}
      {d.kind === 'code_change' && !!d.change?.red?.length && (
        // Review 7b-3 (D96, D104): MarkOS's own core, and workflows on pull_request_target, in red.
        <ul role="alert" className="space-y-1 text-sm font-medium text-mk-bad">{d.change.red.map((l, i) => <li key={i}>{l}</li>)}</ul>
      )}
      {d.countdown && d.decisionId && <Countdown itemKey={d.key} decisionId={d.decisionId} label={d.countdown.label} kept={d.countdown.kept} />}
      {d.recommendation && (
        <p className="rounded-xl border border-mk-accent/30 bg-mk-accent/5 px-3 py-2 text-mk-body">
          <span className="font-medium text-mk-text">Recommended:</span> {d.recommendation}
        </p>
      )}
      {tainted && (
        <p className="text-sm text-mk-body">This came from a customer’s words or text you pasted, so it can’t be answered with one click. Write it in your own words to send it.</p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        {actions}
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
  // Warnings and setup cards: their own verbs, plus Open.
  const verbs = i.kind === 'warning' ? <WarningActions itemKey={i.key} title={i.title} />
    : i.kind === 'setup' && !i.key.startsWith('setup-goal:') ? <SetupActions itemKey={i.key} title={i.title} />
    : i.kind === 'scorecard' ? <ScorecardActions itemKey={i.key} title={i.title} />
    : i.kind === 'memory' && i.memory ? <MemoryActions itemKey={i.key} title={i.title} version={i.memory.version} />
    : null
  if (verbs) {
    return (
      <li className="flex flex-wrap items-center gap-3 px-5 py-4">
        {text}
        {i.kind === 'scorecard' && !!i.lines?.length && (
          <ul className="w-full space-y-1 text-sm text-mk-body">{i.lines.map((l, n) => <li key={n}>{l}</li>)}</ul>
        )}
        {i.kind === 'memory' && !!i.memory?.changes.length && <MemoryChanges changes={i.memory.changes} />}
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

/**
 * The changes a memory card would make (7c-4, D109), all of them, open by default: Apply applies
 * exactly these. Each says the role, the line and where it came from (a web search said so).
 */
function MemoryChanges({ changes }: { changes: NonNullable<InboxItem['memory']>['changes'] }) {
  return (
    <details open className="w-full text-sm text-mk-body">
      <summary className="cursor-pointer font-medium text-mk-text">See the changes</summary>
      <ul className="mt-2 space-y-2">
        {changes.map((c, n) => (
          <li key={n}>
            <span className="block">
              <span className="font-medium text-mk-text">{c.kind === 'add' ? `${c.seat} remembers: ` : `${c.seat} forgets: `}</span>
              “{c.line}”
            </span>
            <span className="block text-mk-muted">
              {c.href ? <Link href={c.href} className={linkCls}>{c.source}</Link> : c.source}
              {c.web ? ' · from work that used outside sources (the web, a link or your repo)' : ''}
            </span>
          </li>
        ))}
      </ul>
    </details>
  )
}
