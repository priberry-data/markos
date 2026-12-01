import Link from 'next/link'
import { db } from '@/lib/db'
import { getActiveProduct } from '@/lib/products/active'
import { RunWatcher } from '@/components/engine/run-watcher'
import { ContentPiece, mayHaveGoneOut, type ContentPieceData } from '@/components/engine/content-piece'
import { OutreachCard, type OutreachTarget } from '@/components/engine/outreach-card'
import { BulkApproveButton } from '@/components/engine/bulk-approve-button'
import { hrefFor } from '@/lib/ui/route-map'
import { cn } from '@/lib/utils'
import { FROM_OFF_SEAT, batchable, checkView, draftSeat, wordsOf } from '@/lib/company/checker'
import { isWorking, listSeats } from '@/lib/company/seats'
import { offSeatLine } from '@/lib/ui/review-keys'
import { CheckedPanel } from '@/components/review/checked-panel'
import { ReviewKeys } from '@/components/review/keys'
import { nowMs } from '@/lib/utils/clock'

const taskOf = (key: string | null | undefined) => /^task:([0-9a-f-]{36}):/i.exec(key ?? '')?.[1] ?? null

/** The tasks among these that are marked (built from a customer's words or pasted text). */
async function markedTasks(ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set()
  const { data } = await db().from('tasks').select('id').in('id', [...new Set(ids)]).eq('tainted', true)
  return new Set((data ?? []).map(t => t.id as string))
}

export const dynamic = 'force-dynamic'

const CARD = 'rounded-2xl space-y-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent data-[selected=true]:ring-2 data-[selected=true]:ring-mk-accent'

const pill = 'rounded-lg px-3 py-1.5 text-sm focus-visible:outline-2 focus-visible:outline-mk-accent'

type Row = ContentPieceData & { product_id: string; performance_json?: { last_error?: unknown } | null; checked?: unknown; source_key?: string | null; snoozed_until?: string | null }

/** Snoozed with S (5a-4): hidden until its morning. */
const snoozed = (r: { snoozed_until?: string | null }) => !!r.snoozed_until && Date.parse(r.snoozed_until) > nowMs()

// Review: every draft waiting for you, from every product, in one list (5a-4), each card with its
// product's name, shown as it will go out. Keys act on the focused card (components/review/keys.tsx). The counts are the same ones Today shows. Nothing is posted or sent until you
// approve it. ?product= narrows the page to one product.
export default async function ReviewPage({ searchParams }: { searchParams: Promise<{ tab?: string; product?: string }> }) {
  const { tab: asked, product: wanted } = await searchParams
  const tab = asked === 'outreach' ? 'outreach' : 'content'
  const supabase = db()
  const { products } = await getActiveProduct(supabase)
  // The same products Today counts drafts for.
  const live = products.filter(p => p.status === 'active')
  if (live.length === 0) return null
  const only = wanted ? live.find(p => p.id === wanted) ?? null : null
  const ids = only ? [only.id] : live.map(p => p.id)

  const [{ data: pieces }, { data: targets }, { data: brains }, seats] = await Promise.all([
    supabase.from('content_items').select('id, product_id, platform, content_type, title, hook, body, hashtags, cta, goal, visual_idea, scheduled_at, status, edited, updated_at, rejected_reason, performance_json, checked, source_key, snoozed_until')
      .in('product_id', ids).eq('status', 'draft').order('scheduled_at'),
    supabase.from('outreach_targets').select('*').in('product_id', ids).eq('status', 'identified').order('verified', { ascending: false }),
    supabase.from('product_brains').select('product_id, strategy_status').in('product_id', ids),
    listSeats(),
  ])
  // The team members that are off now: their drafts need your own click (5a review).
  const offSeats = new Set(seats.filter(s => !isWorking(s)).map(s => s.key))
  const allPieces = (pieces ?? []) as Row[]
  const allTargets = (targets ?? []) as Array<OutreachTarget & { product_id: string; checked?: unknown; snoozed_until?: string | null }>
  const drafts = allPieces.filter(r => !snoozed(r)).map(({ performance_json, checked, source_key, ...p }) => ({
    ...p, last_error: typeof performance_json?.last_error === 'string' ? performance_json.last_error : null,
    check: checkView(checked, wordsOf('post', p as unknown as Record<string, unknown>)), fromTask: taskOf(source_key),
    seatOff: offSeats.has(draftSeat(source_key)),
  }))
  const marked = await markedTasks(drafts.map(d => d.fromTask).filter((x): x is string => !!x))
  const outreach = allTargets.filter(t => !snoozed(t)).map(t => ({ ...t, check: checkView(t.checked, wordsOf('outreach', t as unknown as Record<string, unknown>)) }))
  const canEmail = Boolean(process.env.RESEND_API_KEY && process.env.RESEND_FROM_EMAIL)
  const shownProducts = live.filter(p => ids.includes(p.id))
  const tabs = [
    { key: 'content', label: 'Posts', n: drafts.length },
    { key: 'outreach', label: 'Outreach messages', n: outreach.length },
  ]
  const keep = only?.id
  const strategyWaiting = shownProducts.filter(p => (brains ?? []).some(b => b.product_id === p.id && b.strategy_status === 'draft'))
  const many = live.length > 1
  const nameOf = new Map(live.map(p => [p.id, p.name]))
  const isMarked = (p: { fromTask: string | null }) => !!p.fromTask && marked.has(p.fromTask)
  const canBatch = (p: (typeof drafts)[number]) => batchable(p.check, { tainted: isMarked(p), mayHaveGoneOut: mayHaveGoneOut(p), seatOff: p.seatOff })
  const onScreen = tab === 'content' ? drafts.filter(canBatch) : []
  // Passed, and left out only because the team member that wrote them is off now.
  const offLine = tab === 'content' ? offSeatLine(drafts.filter(p => p.seatOff && batchable(p.check, { tainted: isMarked(p), mayHaveGoneOut: mayHaveGoneOut(p) })).length) : null
  const snoozedCount = tab === 'content' ? allPieces.filter(snoozed).length : allTargets.filter(snoozed).length

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-4 py-8 md:px-8">
      {shownProducts.map(p => <RunWatcher key={p.id} productId={p.id} />)}
      <header>
        <h1 className="text-2xl font-bold text-mk-text">Review</h1>
        <p className="mt-1 text-mk-body">
          {only ? `Drafts for ${only.name}` : many ? 'Drafts from every product' : `Drafts for ${live[0].name}`}, each shown as it will go out. Nothing is posted or sent until you approve it.
        </p>
      </header>

      {strategyWaiting.map(p => (
        <Link key={p.id} href={hrefFor('strategy')} className="block rounded-2xl border border-mk-warn/40 bg-mk-card px-5 py-4 hover:border-mk-warn focus-visible:outline-2 focus-visible:outline-mk-accent">
          <p className="font-medium text-mk-text">{many ? `${p.name}: the` : 'The'} marketing strategy is waiting for your approval</p>
          <p className="text-sm text-mk-muted">Nothing new is written until you approve it. Open the strategy →</p>
        </Link>
      ))}

      <nav aria-label="Kinds of draft" className="flex flex-wrap gap-2">
        {tabs.map(t => (
          <Link key={t.key} href={hrefFor('drafts', { tab: t.key === 'content' ? undefined : t.key, product: keep })} aria-current={tab === t.key ? 'page' : undefined}
            className={cn(pill, tab === t.key ? 'bg-mk-line/70 font-medium text-mk-text' : 'text-mk-muted hover:text-mk-text')}>
            {t.label} <span className={tab === t.key ? undefined : 'text-mk-muted'}>{t.n}</span>
          </Link>
        ))}
      </nav>

      {many && (
        <nav aria-label="Products" className="flex flex-wrap items-center gap-2 text-sm">
          <Link href={hrefFor('drafts', { tab: tab === 'content' ? undefined : tab })} aria-current={!only ? 'page' : undefined}
            className={cn(pill, !only ? 'bg-mk-line/70 font-medium text-mk-text' : 'text-mk-muted hover:text-mk-text')}>All products</Link>
          {live.map(p => (
            <Link key={p.id} href={hrefFor('drafts', { tab: tab === 'content' ? undefined : tab, product: p.id })} aria-current={only?.id === p.id ? 'page' : undefined}
              className={cn(pill, only?.id === p.id ? 'bg-mk-line/70 font-medium text-mk-text' : 'text-mk-muted hover:text-mk-text')}>{p.name}</Link>
          ))}
        </nav>
      )}

      {(tab === 'content' ? drafts.length : outreach.length) === 0
        ? <Nothing what={tab === 'content' ? 'posts' : 'outreach messages'} />
        : (
          <ReviewKeys>
            {(onScreen.length > 0 || offLine) && (
              // Only a post whose current check passed goes in Approve all (5a-2): a flagged, unchecked or
              // marked one, one that may already be live, or one from a team member that's off needs its
              // own click and says why on its card.
              <div className="flex flex-wrap items-center justify-end gap-3">
                {offLine && <p className="text-sm text-mk-muted">{offLine}</p>}
                {onScreen.length > 0 && <BulkApproveButton items={onScreen.map(p => ({ id: p.id, version: p.updated_at, product: p.product_id }))} />}
              </div>
            )}
            <div className="grid gap-3">
              {tab === 'content'
                ? drafts.map(p => (
                  <div key={p.id} tabIndex={0} data-review-card="" data-kind="post" data-id={p.id} data-version={p.updated_at} data-product={p.product_id} data-batchable={canBatch(p) ? '1' : '0'}
                    aria-label={`${nameOf.get(p.product_id) ?? ''} post`} className={CARD}>
                    {many && <p className="text-xs font-medium text-mk-muted">{nameOf.get(p.product_id)}</p>}
                    <ContentPiece piece={p} />
                    <CheckedPanel view={p.check} draft={{ kind: 'post', id: p.id }} why={isMarked(p) ? 'Built from a customer’s words or text you pasted' : p.seatOff ? FROM_OFF_SEAT.split(':')[0] : null} />
                  </div>
                ))
                : outreach.map(t => (
                  <div key={t.id} tabIndex={0} data-review-card="" data-kind="outreach" data-id={t.id} data-version={t.updated_at ?? ''} data-product={t.product_id} data-batchable="0"
                    aria-label={`${nameOf.get(t.product_id) ?? ''} outreach message`} className={CARD}>
                    {many && <p className="text-xs font-medium text-mk-muted">{nameOf.get(t.product_id)}</p>}
                    <OutreachCard target={t} canEmail={canEmail} />
                    <CheckedPanel view={t.check} draft={{ kind: 'outreach', id: t.id }} />
                  </div>
                ))}
            </div>
          </ReviewKeys>
        )}
      {snoozedCount > 0 && <p className="text-sm text-mk-muted">({snoozedCount}) snoozed until tomorrow</p>}
    </div>
  )
}

function Nothing({ what }: { what: string }) {
  return (
    <div className="rounded-2xl border border-dashed border-mk-line bg-mk-card p-10 text-center">
      <p className="font-medium text-mk-text">No {what} waiting</p>
      <p className="mt-1 text-mk-body">You’re all caught up.</p>
    </div>
  )
}
