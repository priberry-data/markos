import Link from 'next/link'
import { db } from '@/lib/db'
import { getActiveProduct } from '@/lib/products/active'
import { RunWatcher } from '@/components/engine/run-watcher'
import { ContentPiece, mayHaveGoneOut, type ContentPieceData } from '@/components/engine/content-piece'
import { OutreachCard, type OutreachTarget } from '@/components/engine/outreach-card'
import { BulkApproveButton } from '@/components/engine/bulk-approve-button'
import { hrefFor } from '@/lib/ui/route-map'
import { cn } from '@/lib/utils'

export const dynamic = 'force-dynamic'

const pill = 'rounded-lg px-3 py-1.5 text-sm focus-visible:outline-2 focus-visible:outline-mk-accent'

type Row = ContentPieceData & { product_id: string; performance_json?: { last_error?: unknown } | null }

// Review: every draft waiting for you, from every product, grouped by product and shown as it
// will go out. The counts are the same ones Today shows. Nothing is posted or sent until you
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

  const [{ data: pieces }, { data: targets }, { data: brains }] = await Promise.all([
    supabase.from('content_items').select('id, product_id, platform, content_type, title, hook, body, hashtags, cta, goal, visual_idea, scheduled_at, status, edited, updated_at, rejected_reason, performance_json')
      .in('product_id', ids).eq('status', 'draft').order('scheduled_at'),
    supabase.from('outreach_targets').select('*').in('product_id', ids).eq('status', 'identified').order('verified', { ascending: false }),
    supabase.from('product_brains').select('product_id, strategy_status').in('product_id', ids),
  ])
  const drafts = ((pieces ?? []) as Row[]).map(({ performance_json, ...p }) => ({
    ...p, last_error: typeof performance_json?.last_error === 'string' ? performance_json.last_error : null,
  }))
  const outreach = (targets ?? []) as Array<OutreachTarget & { product_id: string }>
  const canEmail = Boolean(process.env.RESEND_API_KEY && process.env.RESEND_FROM_EMAIL)
  const shownProducts = live.filter(p => ids.includes(p.id))
  const tabs = [
    { key: 'content', label: 'Posts', n: drafts.length },
    { key: 'outreach', label: 'Outreach messages', n: outreach.length },
  ]
  const keep = only?.id
  const groups = shownProducts.map(p => ({
    product: p,
    posts: drafts.filter(d => d.product_id === p.id),
    outreach: outreach.filter(t => t.product_id === p.id),
    strategyWaiting: (brains ?? []).some(b => b.product_id === p.id && b.strategy_status === 'draft'),
  }))
  const visible = groups.filter(g => (tab === 'content' ? g.posts.length : g.outreach.length) > 0)
  const many = live.length > 1

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-4 py-8 md:px-8">
      {shownProducts.map(p => <RunWatcher key={p.id} productId={p.id} />)}
      <header>
        <h1 className="text-2xl font-bold text-mk-text">Review</h1>
        <p className="mt-1 text-mk-body">
          {only ? `Drafts for ${only.name}` : many ? 'Drafts from every product' : `Drafts for ${live[0].name}`}, each shown as it will go out. Nothing is posted or sent until you approve it.
        </p>
      </header>

      {groups.filter(g => g.strategyWaiting).map(g => (
        <Link key={g.product.id} href={hrefFor('strategy')} className="block rounded-2xl border border-mk-warn/40 bg-mk-card px-5 py-4 hover:border-mk-warn focus-visible:outline-2 focus-visible:outline-mk-accent">
          <p className="font-medium text-mk-text">{many ? `${g.product.name}: the` : 'The'} marketing strategy is waiting for your approval</p>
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

      {visible.length === 0
        ? <Nothing what={tab === 'content' ? 'posts' : 'outreach messages'} />
        : visible.map(g => (
          <section key={g.product.id} aria-labelledby={`review-${g.product.id}`} className="space-y-3">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <h2 id={`review-${g.product.id}`} className="text-lg font-semibold text-mk-text">
                {g.product.name} <span className="font-normal text-mk-muted">· {tab === 'content' ? g.posts.length : g.outreach.length}</span>
              </h2>
              {tab === 'content' && (() => {
                // A post that may already be live needs its own click, after checking.
                const safe = g.posts.filter(p => !mayHaveGoneOut(p))
                return safe.length > 0 ? <BulkApproveButton productId={g.product.id} items={safe.map(p => ({ id: p.id, version: p.updated_at }))} /> : null
              })()}
            </div>
            {tab === 'content'
              ? <div className="grid gap-3">{g.posts.map(p => <ContentPiece key={p.id} piece={p} />)}</div>
              : <div className="grid gap-3">{g.outreach.map(t => <OutreachCard key={t.id} target={t} canEmail={canEmail} />)}</div>}
          </section>
        ))}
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
