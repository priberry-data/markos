import Link from 'next/link'
import { hrefFor } from '@/lib/ui/route-map'
import { chartList, todayCallsLabel, type SeatTile, type TeamView } from '@/lib/ui/team'
import { SeatWord } from './seat-word'

// Team from a view: the seats working this week as tiles (a list below 1024px), the
// Chief of Staff always first, then "(n) more join when there's work". Synchronous, so a
// test can render it without a database.

const linkCls = 'rounded font-medium text-mk-accent-soft underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent'

export function TeamScreen({ view }: { view: TeamView }) {
  const n = view.resting.length
  return (
    <div className="mx-auto max-w-5xl space-y-8 px-4 py-8 md:px-8">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold text-mk-text sm:text-3xl">Team</h1>
        <p className="text-mk-body">Who is doing what right now.</p>
      </header>

      <section data-surface="team-working" aria-labelledby="team-working-heading" className="space-y-3">
        <h2 id="team-working-heading" className="text-lg font-semibold text-mk-text">
          Working this week{view.activeCount > 0 && <span className="font-normal text-mk-muted"> · {view.activeCount}</span>}
        </h2>
        {view.paused && (
          <p className="text-mk-body">Everything is paused, so every seat is off. Resume to give the team work again.</p>
        )}
        {view.activeCount === 0 && !view.paused && (
          <p className="text-mk-body">Nobody has had work yet. Ask for something in the bar at the top, or wait for tonight’s shift.</p>
        )}
        <ul className="divide-y divide-mk-line overflow-hidden rounded-2xl border border-mk-line bg-mk-card lg:grid lg:grid-cols-3 lg:gap-3 lg:divide-y-0 lg:overflow-visible lg:rounded-none lg:border-0 lg:bg-transparent">
          {view.tiles.map(t => <Tile key={t.seat} t={t} />)}
          {view.addable > 0 && (
            <li className="lg:rounded-2xl lg:border lg:border-dashed lg:border-mk-line lg:bg-mk-card">
              <Link href={hrefFor('teamAdd')} data-tile="add-role"
                className="flex items-center px-5 py-4 font-medium text-mk-accent-soft transition-colors hover:bg-mk-bg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-mk-accent lg:h-full lg:rounded-2xl">
                + Add a role
              </Link>
            </li>
          )}
        </ul>
      </section>

      <section data-surface="team-more" aria-label="The rest of the team" className="space-y-3">
        {/* Who works for whom (5a-6): folded, inside the rest-of-the-team region, so week one is unchanged. */}
        <OrgChart view={view} />
        {n > 0 && (
          <details className="group rounded-2xl border border-mk-line bg-mk-card">
            <summary className="cursor-pointer list-none rounded-2xl px-5 py-4 text-mk-text focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-mk-accent">
              <span className="font-medium">{n} more join when there’s work</span>
              {view.addable > 0 && <span className="text-mk-body"> · {rolesYouCanAdd(view.addable)}</span>}
              <span className="text-mk-muted"> · </span>
              <span className="text-sm text-mk-accent-soft group-open:hidden">Show them</span>
              <span className="hidden text-sm text-mk-accent-soft group-open:inline">Hide them</span>
            </summary>
            <ul className="divide-y divide-mk-line border-t border-mk-line">
              {view.resting.map(t => (
                <li key={t.seat}>
                  <Link href={t.href} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-3 transition-colors hover:bg-mk-bg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-mk-accent">
                    <span><span className="font-medium text-mk-text">{t.name}</span> <span className="text-sm text-mk-muted">· {t.role}</span></span>
                    <SeatWord word={t.word} detail={t.detail} />
                  </Link>
                </li>
              ))}
            </ul>
          </details>
        )}
        {n === 0 && view.addable > 0 && (
          <p className="px-1 text-mk-body">{rolesYouCanAdd(view.addable)}</p>
        )}
        <p className="px-1 text-sm text-mk-body">
          What each seat does and the playbooks they follow are under{' '}
          <Link href={hrefFor('teamMore')} className={linkCls}>More</Link>.
        </p>
      </section>
    </div>
  )
}

/** "5 roles you can add" (6a-3). */
export function rolesYouCanAdd(n: number): string {
  return `${n} role${n === 1 ? '' : 's'} you can add`
}

function Tile({ t }: { t: SeatTile }) {
  return (
    <li className="lg:rounded-2xl lg:border lg:border-mk-line lg:bg-mk-card">
      <Link href={t.href}
        className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-4 transition-colors hover:bg-mk-bg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-mk-accent lg:h-full lg:flex-col lg:items-start lg:justify-start lg:rounded-2xl">
        <span className="min-w-0">
          <span className="block font-medium text-mk-text">{t.name}</span>
          <span className="block text-sm text-mk-muted">{t.role}</span>
          {t.trial && <span data-trial className="block text-sm text-mk-body">{t.trial}</span>}
          {t.waiting && <span data-waiting className="block text-sm text-mk-body">{t.waiting}</span>}
        </span>
        <span className="flex flex-col items-end gap-1 lg:items-start">
          <SeatWord word={t.word} detail={t.detail} />
          <span className="text-sm text-mk-muted">{todayCallsLabel(t.callsToday)}</span>
        </span>
      </Link>
    </li>
  )
}

/**
 * Who works for whom (5a-6): boxes in rows with a line down between them at 1024px and wider,
 * an indented list below that. From seats.reports_to (lib/ui/team.ts chartFrom).
 */
function OrgChart({ view }: { view: TeamView }) {
  if (!view.chart.length) return null
  const label = (key: string) => key === 'founder' ? 'You' : view.bySeat[key as SeatTile['seat']]?.name ?? key
  const box = 'block rounded-xl border border-mk-line bg-mk-card px-3 py-2 text-sm font-medium text-mk-text hover:border-mk-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent'
  const cell = (key: string) => key === 'founder'
    ? <span className={box}>You</span>
    : <Link href={`/team/${key}`} className={box}>{label(key)}</Link>
  return (
    <details className="group rounded-2xl border border-mk-line bg-mk-card">
      <summary className="cursor-pointer list-none rounded-2xl px-5 py-4 font-medium text-mk-text focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-mk-accent">Who works for whom</summary>
      <div className="space-y-3 border-t border-mk-line px-5 py-4">
      <div data-chart="boxes" className="hidden space-y-0 lg:block">
        {view.chart.map((row, i) => (
          <div key={i}>
            {i > 0 && <div aria-hidden="true" className="mx-auto h-4 w-px bg-mk-line" />}
            <ul className="flex flex-wrap justify-center gap-3 border-t border-mk-line pt-3 first:border-t-0 first:pt-0">
              {row.nodes.map(n => (
                <li key={n.key} className="text-center">
                  {cell(n.key)}
                  {i > 2 && n.under && <span className="mt-1 block text-xs text-mk-muted">under {label(n.under)}</span>}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <ul data-chart="list" className="space-y-1 lg:hidden">
        {chartList(view.chart).map(n => (
          <li key={n.key} style={{ paddingLeft: `${n.depth * 1.25}rem` }}>{cell(n.key)}</li>
        ))}
      </ul>
      </div>
    </details>
  )
}
