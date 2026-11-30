import Link from 'next/link'
import { hrefFor } from '@/lib/ui/route-map'
import { todayCallsLabel, type SeatTile, type TeamView } from '@/lib/ui/team'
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
        </ul>
      </section>

      <section data-surface="team-more" aria-label="The rest of the team" className="space-y-3">
        {n > 0 && (
          <details className="group rounded-2xl border border-mk-line bg-mk-card">
            <summary className="cursor-pointer list-none rounded-2xl px-5 py-4 text-mk-text focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-mk-accent">
              <span className="font-medium">{n} more join when there’s work</span>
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
        <p className="px-1 text-sm text-mk-body">
          What each seat does, the playbooks they follow, the team room and your calendar are under{' '}
          <Link href={hrefFor('teamMore')} className={linkCls}>More</Link>.
        </p>
      </section>
    </div>
  )
}

function Tile({ t }: { t: SeatTile }) {
  return (
    <li className="lg:rounded-2xl lg:border lg:border-mk-line lg:bg-mk-card">
      <Link href={t.href}
        className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-4 transition-colors hover:bg-mk-bg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-mk-accent lg:h-full lg:flex-col lg:items-start lg:justify-start lg:rounded-2xl">
        <span className="min-w-0">
          <span className="block font-medium text-mk-text">{t.name}</span>
          <span className="block text-sm text-mk-muted">{t.role}</span>
        </span>
        <span className="flex flex-col items-end gap-1 lg:items-start">
          <SeatWord word={t.word} detail={t.detail} />
          <span className="text-sm text-mk-muted">{todayCallsLabel(t.callsToday)}</span>
        </span>
      </Link>
    </li>
  )
}
