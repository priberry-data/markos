import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { db } from '@/lib/db'
import { OPEN_STATUSES } from '@/lib/company/words'
import { AutoRefresh } from '@/components/execs/brief-client'
import { CalendarDownload } from '@/components/today/calendar-file'
import { TaskRow, type TaskView } from '@/components/shell/task-row'
import { ReportCard } from '@/components/execs/report-card'
import { FillAskBar } from '@/components/shell/ask-follow-up'
import { SeatWord } from '@/components/team/seat-word'
import { CAPABILITIES, ROLES, hiredRole } from '@/lib/engine/execs/roles'
import { SUPPORT_KEY, isHireKey } from '@/lib/engine/schemas'
import { supportView } from '@/lib/ui/support-view'
import { BUG_CATEGORIES, BUG_PAGES } from '@/lib/company/support/actions'
import { SupportRoom } from '@/components/team/support-room'
import { ConnectorPanel } from '@/components/team/connector-panel'
import { connectorPanels } from '@/lib/company/connectors/snapshots'
import type { ExecReport, TaskResult } from '@/lib/engine/schemas'
import { hrefFor } from '@/lib/ui/route-map'
import { SEAT_NAMES, askExecFor, isSeat, plainRole, retiredSeatPage } from '@/lib/ui/seats'
import { teamView, todayCallsLabel } from '@/lib/ui/team'
import { windowsEngineerLabel } from '@/lib/ui/windows-label'
import { listSeats, preflightLive } from '@/lib/company/seats'
import { CALLS_UNIT, LIMIT_HELP, limitFor, liveRun, seatWeek, switchFor } from '@/lib/ui/seat-room'
import { LiveRun } from '@/components/team/live-run'
import { changeCard } from '@/lib/ui/code-change'
import { SeatSwitch } from '@/components/team/seat-switch'
import { SeatLimit } from '@/components/team/seat-limit'
import { asOfDay, scorecardStatus } from '@/lib/company/scorecard'
import { roomShowsLines, seatMemory } from '@/lib/company/memory'
import { SeatMemory } from '@/components/team/seat-memory'

export const dynamic = 'force-dynamic'

// One seat's room (5a-6): what it is doing now (live), what is on its desk, its week in AI calls
// and money, its switch, what it reported and finished, and what it does. "Ask <seat>" fills the Ask bar; nothing is sent until you press Enter.

const card = 'rounded-2xl border border-mk-line bg-mk-card px-5 py-4'
const linkCls = 'rounded font-medium text-mk-accent-soft underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent'

export default async function DeskPage({ params }: { params: Promise<{ seat: string }> }) {
  const { seat } = await params
  const moved = retiredSeatPage(seat)
  if (moved) redirect(moved)
  if (!isSeat(seat)) notFound()
  // A hired seat (6a-2) has a room only while it is on the team (a row that isn't retired).
  if (isHireKey(seat) && !(await listSeats()).some(r => r.key === seat && r.status !== 'retired')) notFound()
  const supabase = db()
  const role = ROLES.find(r => r.key === seat) ?? hiredRole(seat)
  if (!role) notFound()
  const caps = CAPABILITIES[seat]
  const names = SEAT_NAMES[seat]
  const [{ data: products }, { data: open }, { data: done }, { data: reports }, view, seats, live, week] = await Promise.all([
    supabase.from('products').select('id, name'),
    supabase.from('tasks').select('*').eq('exec', seat).in('status', [...OPEN_STATUSES, 'failed', 'cannot_do']).order('created_at', { ascending: false }).limit(20),
    supabase.from('tasks').select('*').eq('exec', seat).eq('status', 'done').order('finished_at', { ascending: false }).limit(10),
    supabase.from('exec_reports').select('product_id, report, created_at, used_notes').eq('exec', seat).order('created_at', { ascending: false }).limit(30),
    teamView(),
    listSeats(),
    liveRun(seat),
    seatWeek(seat),
  ])
  // Analytics' room: each approved number, when the night last read it, and what went wrong (6a review).
  const numbers = seat === 'data' ? await scorecardStatus() : []
  // Support's room (6b-1): its messages, their cards and drafts.
  const support = seat === SUPPORT_KEY ? await supportView() : null
  // GitHub in Engineering's room, Stripe in Money's (6b-3).
  const panels = await connectorPanels(seat)
  // What it remembers (7c-4, D109): every line you applied, with its source and Remove. None for a
  // seat that reads outside text, or for Myra and the Checker (none of them ever gets any).
  const remembers = roomShowsLines(seat) ? await seatMemory(seat).catch(() => []) : null
  const name = new Map((products ?? []).map(p => [p.id as string, p.name as string]))
  const task = (t: Record<string, unknown>): TaskView => ({
    id: t.id as string, exec: t.exec as string, product: t.product_id ? name.get(t.product_id as string) ?? null : null,
    task: t.task as string, status: t.status as string, origin: t.origin as string, result_summary: (t.result_summary as string) ?? null,
    deliverable: (t.result as TaskResult | null)?.deliverable ?? null, error_message: (t.error_message as string) ?? null,
  })
  // The latest report per product.
  const latest = new Map<string, { product_id: string | null; report: ExecReport; created_at: string; used_notes?: boolean }>()
  for (const r of reports ?? []) if (!latest.has(String(r.product_id))) latest.set(String(r.product_id), r as never)
  const tile = view.bySeat[seat]
  // Who it reports to, from seats.reports_to (5a-6); ROLES.reportsTo is only for /team/more.
  const row = seats.find(r => r.key === seat)
  const boss = row?.reports_to ?? 'founder'
  const under = boss === 'founder' ? 'works for you' : `under ${isSeat(boss) ? SEAT_NAMES[boss].name : boss}`
  const sw = switchFor(seat, row, { preflightLive: preflightLive() })
  // The AI Engineer's changes (7b-2): the run's stage while it works, and each change's card.
  const changes = seat === 'ai_engineer'
    ? await import('@/lib/engineer/changes').then(m => m.changesIn(['queued', 'running', 'ready', 'refused', 'failed'])).catch(() => [])
    : []
  const limit = limitFor(seat, row)
  // 7b-4 (D100), review 7b-4 S11: every AI Engineer screen on Windows says how it runs there.
  const windowsLabel = seat === 'ai_engineer' ? windowsEngineerLabel() : null
  // Its team: the seats that report to it (seats.reports_to), and for Marketing its specialists.
  const underIt = new Set(seats.filter(r => r.status !== 'retired' && r.reports_to === seat).map(r => r.key))
  const team = ROLES.filter(r => (r.group === 'teams' && underIt.has(r.key)) || (seat === 'cmo' && r.group === 'marketing'))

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
            {tile.trial && <span data-trial className="text-sm text-mk-body">{tile.trial} · Keep, Extend or Retire on the last night</span>}
            {/* Slice 7c-1 (D106): the trial's last night as a calendar file. */}
            {row?.origin === 'founder' && row.status !== 'retired' && row.trial_started_at && !row.trial_kept_at && (
              <CalendarDownload href={`/api/calendar/file?event=trial:${seat}`} className={`${linkCls} text-sm`}>Add to calendar</CalendarDownload>
            )}
          </p>
          {windowsLabel && <p data-windows-label className="text-sm text-mk-muted">{windowsLabel}</p>}
        </div>
        {/* Not for the AI Engineer (7b-1, D93): your words to it become a card in 7b-2, never a task. */}
        {seat !== 'ai_engineer' && (
          <FillAskBar exec={askExecFor(seat)}
            className="inline-flex items-center rounded-lg bg-mk-accent px-4 py-2 font-medium text-white hover:bg-mk-accent-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent">
            Ask {names.short}
          </FillAskBar>
        )}
      </header>

      <section aria-labelledby="now-heading" className="space-y-3">
        <h2 id="now-heading" className="text-lg font-semibold text-mk-text">Now</h2>
        <LiveRun seat={seat} name={names.short} initial={live} />
        {changes.map(c => (
          <p key={c.id} data-change={c.state} className="text-sm text-mk-body">
            <Link href={`/team/ai_engineer/change/${c.id}`} className={linkCls}>{changeCard(c).title}</Link>
          </p>
        ))}
      </section>

      {panels.length > 0 && (
        <section aria-labelledby="connector-heading" className="space-y-3">
          <h2 id="connector-heading" className="text-lg font-semibold text-mk-text">{panels[0].title}</h2>
          <div className="space-y-2">{panels.map(v => <ConnectorPanel key={v.productId} v={v} />)}</div>
        </section>
      )}

      {support && (
        <section aria-labelledby="support-heading" className="space-y-3">
          <h2 id="support-heading" className="text-lg font-semibold text-mk-text">Customer messages</h2>
          <SupportRoom view={support} bugCategories={BUG_CATEGORIES} bugPages={BUG_PAGES} />
        </section>
      )}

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
              <ReportCard key={i} open={i === 0} product={r.product_id ? name.get(r.product_id) ?? '' : 'All products'} report={r.report} at={r.created_at} usedNotes={r.used_notes === true} />
            ))}
          </div>
        </section>
      )}

      {numbers.length > 0 && (
        <section aria-labelledby="numbers-heading" className="space-y-3">
          <h2 id="numbers-heading" className="text-lg font-semibold text-mk-text">Numbers to watch</h2>
          <ul className="space-y-2">
            {numbers.map((n, i) => (
              <li key={i} className={card}>
                <p className="font-medium text-mk-text">{n.product} · {n.label}: {n.value ?? 'no number'}</p>
                <p className="text-sm text-mk-body">{n.at ? `Last read ${asOfDay(n.at)}` : 'Not read yet: it reruns on the next full night.'}</p>
                {n.error && <p className="text-sm text-mk-warn">What went wrong: {n.error}</p>}
              </li>
            ))}
          </ul>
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

      {remembers && (
        <section aria-labelledby="remembers-heading" className="space-y-3">
          <h2 id="remembers-heading" className="text-lg font-semibold text-mk-text">What {names.short} remembers</h2>
          <div className={`${card} space-y-3`} data-seat-memory>
            <SeatMemory name={names.short} lines={remembers} />
          </div>
        </section>
      )}

      <section aria-labelledby="record-heading" className="space-y-3">
        <h2 id="record-heading" className="text-lg font-semibold text-mk-text">Its record</h2>
        <div className={`${card} space-y-2`}>
          <p className="text-mk-body">{week}</p>
          {/* Today (above) and this week count the same thing: tries with the AI (5a review). */}
          <p className="text-sm text-mk-muted">{CALLS_UNIT}</p>
          <p className="text-sm text-mk-muted">{(open ?? []).filter(t => t.status === 'failed' || t.status === 'cannot_do').length} couldn’t be done lately · {(done ?? []).length} finished lately · <Link href={hrefFor('whatHappened')} className={linkCls}>What happened</Link></p>
        </div>
      </section>

      <section aria-labelledby="switch-heading" className="space-y-3">
        <h2 id="switch-heading" className="text-lg font-semibold text-mk-text">Turn off</h2>
        <div className={`${card} flex flex-wrap items-center justify-between gap-3`}>
          <p className="text-mk-body">{sw.line}{sw.href && <> <Link href={sw.href} className={linkCls}>Settings</Link></>}</p>
          {sw.button && <SeatSwitch seat={seat} name={names.short} on={sw.button === 'off'} tryAgain={sw.button === 'try_again'} />}
        </div>
        {limit && (
          <div className={`${card} space-y-2`} data-seat-limit>
            <p className="text-mk-body">{limit.line} · {week}</p>
            <SeatLimit seat={seat} name={names.short} calls={limit.calls} />
            <p className="text-sm text-mk-muted">{LIMIT_HELP}</p>
          </div>
        )}
      </section>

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
