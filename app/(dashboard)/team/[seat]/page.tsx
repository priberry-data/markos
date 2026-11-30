import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { db } from '@/lib/db'
import { OPEN_STATUSES } from '@/lib/company/words'
import { AutoRefresh } from '@/components/execs/brief-client'
import { TaskRow, type TaskView } from '@/components/shell/task-row'
import { ReportCard } from '@/components/execs/report-card'
import { FillAskBar } from '@/components/shell/ask-follow-up'
import { SeatWord } from '@/components/team/seat-word'
import { CAPABILITIES, ROLES } from '@/lib/engine/execs/roles'
import type { ExecReport, TaskResult } from '@/lib/engine/schemas'
import { hrefFor } from '@/lib/ui/route-map'
import { SEAT_NAMES, askExecFor, isSeat, plainRole, retiredSeatPage } from '@/lib/ui/seats'
import { teamView, todayCallsLabel } from '@/lib/ui/team'

export const dynamic = 'force-dynamic'

// One seat's desk: what it is doing, what is on its desk, what it reported and finished,
// and what it does. "Ask <seat>" fills the Ask bar; nothing is sent until you press Enter.

const card = 'rounded-2xl border border-mk-line bg-mk-card px-5 py-4'
const linkCls = 'rounded font-medium text-mk-accent-soft underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent'

export default async function DeskPage({ params }: { params: Promise<{ seat: string }> }) {
  const { seat } = await params
  const moved = retiredSeatPage(seat)
  if (moved) redirect(moved)
  if (!isSeat(seat)) notFound()
  const supabase = db()
  const role = ROLES.find(r => r.key === seat)!
  const caps = CAPABILITIES[seat]
  const names = SEAT_NAMES[seat]
  const leads = seat === 'cmo' ? 'CMO' : seat === 'cto' ? 'CTO' : seat === 'chief_of_staff' ? 'Chief of Staff' : null
  const team = leads ? ROLES.filter(r => (r.group === 'teams' || r.group === 'marketing') && r.reportsTo === leads) : []
  const [{ data: products }, { data: open }, { data: done }, { data: reports }, view] = await Promise.all([
    supabase.from('products').select('id, name'),
    supabase.from('tasks').select('*').eq('exec', seat).in('status', [...OPEN_STATUSES, 'failed', 'cannot_do']).order('created_at', { ascending: false }).limit(20),
    supabase.from('tasks').select('*').eq('exec', seat).eq('status', 'done').order('finished_at', { ascending: false }).limit(10),
    supabase.from('exec_reports').select('product_id, report, created_at').eq('exec', seat).order('created_at', { ascending: false }).limit(30),
    teamView(),
  ])
  const name = new Map((products ?? []).map(p => [p.id as string, p.name as string]))
  const task = (t: Record<string, unknown>): TaskView => ({
    id: t.id as string, exec: t.exec as string, product: t.product_id ? name.get(t.product_id as string) ?? null : null,
    task: t.task as string, status: t.status as string, origin: t.origin as string, result_summary: (t.result_summary as string) ?? null,
    deliverable: (t.result as TaskResult | null)?.deliverable ?? null, error_message: (t.error_message as string) ?? null,
  })
  // The latest report per product.
  const latest = new Map<string, { product_id: string | null; report: ExecReport; created_at: string }>()
  for (const r of reports ?? []) if (!latest.has(String(r.product_id))) latest.set(String(r.product_id), r as never)
  const tile = view.bySeat[seat]
  const under = role.reportsTo === 'You' ? 'works for you' : `under ${SEAT_NAMES[role.reportsTo.toLowerCase() as keyof typeof SEAT_NAMES]?.name ?? role.reportsTo}`

  return (
    <div className="mx-auto max-w-5xl space-y-8 px-4 py-8 md:px-8">
      <AutoRefresh active={tile.running} every={6000} />
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 space-y-2">
          <h1 className="text-2xl font-bold text-mk-text sm:text-3xl">{names.name}</h1>
          <p className="text-mk-body">{names.role} · {under}</p>
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <SeatWord word={tile.word} detail={tile.detail} />
            <span className="text-sm text-mk-muted">{todayCallsLabel(tile.callsToday)}</span>
          </p>
        </div>
        <FillAskBar exec={askExecFor(seat)}
          className="inline-flex items-center rounded-lg bg-mk-accent px-4 py-2 font-medium text-white hover:bg-mk-accent-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent">
          Ask {names.short}
        </FillAskBar>
      </header>

      <section aria-labelledby="desk-heading" className="space-y-3">
        <h2 id="desk-heading" className="text-lg font-semibold text-mk-text">On the desk</h2>
        {(open ?? []).length === 0
          ? <p className={`${card} text-mk-body`}>Nothing on the desk. Press Ask {names.short} to give them something.</p>
          : <div className="space-y-2">{(open ?? []).map(t => <TaskRow key={t.id as string} t={task(t)} />)}</div>}
      </section>

      {latest.size > 0 && (
        <section aria-labelledby="reports-heading" className="space-y-3">
          <h2 id="reports-heading" className="text-lg font-semibold text-mk-text">Latest reports</h2>
          <div className="space-y-2">
            {[...latest.values()].map((r, i) => (
              <ReportCard key={i} open={i === 0} product={r.product_id ? name.get(r.product_id) ?? '' : 'All products'} report={r.report} at={r.created_at} />
            ))}
          </div>
        </section>
      )}

      {(done ?? []).length > 0 && (
        <section aria-labelledby="done-heading" className="space-y-3">
          <h2 id="done-heading" className="text-lg font-semibold text-mk-text">Finished recently</h2>
          <div className="space-y-2">{(done ?? []).map(t => <TaskRow key={t.id as string} t={task(t)} />)}</div>
        </section>
      )}

      {team.length > 0 && (
        <section aria-labelledby="team-heading" className="space-y-3">
          <h2 id="team-heading" className="text-lg font-semibold text-mk-text">{names.short}’s team</h2>
          {seat === 'cmo' && (
            <p className="text-mk-body">Marketing runs these specialists for each product. Research and strategy come first; you approve the strategy; then the rest work from it, and ARIA checks their drafts before you see them.</p>
          )}
          <ul className="divide-y divide-mk-line overflow-hidden rounded-2xl border border-mk-line bg-mk-card">
            {team.map(t => {
              const body = (
                <>
                  <span className="block font-medium text-mk-text">{isSeat(t.key) ? SEAT_NAMES[t.key].name : t.name} <span className="text-sm font-normal text-mk-muted">· {plainRole(t.title)}</span></span>
                  <span className="block text-sm text-mk-body">{plainRole(t.purpose)}</span>
                </>
              )
              return (
                <li key={t.key}>
                  {isSeat(t.key)
                    ? <Link href={`/team/${t.key}`} className="block px-5 py-3 transition-colors hover:bg-mk-bg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-mk-accent">{body}</Link>
                    : <div className="px-5 py-3">{body}</div>}
                </li>
              )
            })}
          </ul>
        </section>
      )}

      <section aria-labelledby="job-heading" className="space-y-3">
        <h2 id="job-heading" className="text-lg font-semibold text-mk-text">What {names.short} does</h2>
        <div className={`${card} space-y-4`}>
          <p className="text-mk-body">{plainRole(role.purpose)}</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <List label="What it does" items={role.duties.map(plainRole)} />
            <div className="space-y-4">
              {caps && <List label="Can do on its own" items={caps.actions.map(plainRole)} />}
              <List label="Always comes to you" items={role.needsYou.map(plainRole)} />
            </div>
          </div>
          <p className="text-sm"><Link href={hrefFor('teamMore')} className={linkCls}>How we work, and every playbook</Link></p>
        </div>
      </section>
    </div>
  )
}

function List({ label, items }: { label: string; items: string[] }) {
  if (!items.length) return null
  return (
    <div>
      <h3 className="text-sm font-medium text-mk-text">{label}</h3>
      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-mk-body">{items.map((d, i) => <li key={i}>{d}</li>)}</ul>
    </div>
  )
}
