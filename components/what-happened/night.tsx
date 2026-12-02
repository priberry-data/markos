import Link from 'next/link'
import { WEEK_HREF } from '@/lib/ui/palette'
import { StatusWordChip, type StatusWord } from '@/components/shell/status-word'
import { clockTime } from '@/lib/company/night-health'
import { localZone } from '@/lib/utils/clock'
import { callsLabel, costLabel, runTimeLabel, type CallRow } from '@/lib/ui/calls'
import type { Night, NightListItem } from '@/lib/ui/nights'
import { nightHref } from '@/lib/ui/route-map'
import type { NightRow } from '@/lib/ui/what-happened'
import { FullBrief, Scoreboard } from './brief'

// One night in What happened: what it did step by step, then the full morning brief, then
// the nights before it.

const NIGHT_WORD: Record<string, { word: StatusWord; note?: string }> = {
  running: { word: 'Working' },
  completed: { word: 'Done' },
  partial: { word: 'Done', note: 'part of it' },
  failed: { word: "Couldn't do it" },
  cancelled: { word: 'Off', note: 'stopped before it finished' },
}

export function nightDate(iso: string, tz: string): string {
  return new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: tz })
}

const link = 'rounded font-medium text-mk-accent-soft underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent'

export function NightView({ night, rows, calls, nights, exact = false, runMs = 0, tz = localZone(), attention = null }: {
  night: Night; rows: NightRow[]; calls: CallRow[]; nights: NightListItem[]; exact?: boolean; runMs?: number; tz?: string
  /** The attention meter's line (Slice 4b-6), only when this week's average is above 30 minutes. */
  attention?: string | null
}) {
  const time = exact ? runTimeLabel(runMs) : null
  const w = NIGHT_WORD[night.status] ?? { word: 'Done' as const }
  const cost = costLabel(calls)
  const board = night.analytics?.portfolio ?? null
  return (
    <div className="mx-auto max-w-4xl space-y-10 px-4 py-8 md:px-8">
      <header className="space-y-2">
        <h1 className="text-2xl font-bold text-mk-text">What happened</h1>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-mk-body">
          <span>{night.trigger === 'manual' ? 'Shift you started' : 'Night shift'}, {nightDate(night.started_at, tz)}</span>
          <StatusWordChip word={w.word} />
          {w.note && <span>{w.note}</span>}
          <span aria-hidden="true" className="text-mk-muted">·</span>
          <span>{[callsLabel(calls.length, exact), time, cost].filter(Boolean).join(' · ')}</span>
        </p>
        {night.paused_reason && <p className="text-sm text-mk-body">Why it stopped: {night.paused_reason}</p>}
        {attention && <p className="text-sm text-mk-body">{attention}</p>}
        <p className="text-sm"><Link href={WEEK_HREF} className="rounded font-medium text-mk-accent-soft underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent">This week, counted by MarkOS</Link></p>
      </header>

      <section aria-labelledby="steps-heading" className="space-y-3">
        <h2 id="steps-heading" className="text-lg font-semibold text-mk-text">Step by step</h2>
        {rows.length === 0 ? (
          <p className="text-mk-body">No steps yet.</p>
        ) : (
          <ol className="divide-y divide-mk-line overflow-hidden rounded-2xl border border-mk-line bg-mk-card">
            {rows.map((r, i) => (
              <li key={i} className="flex flex-wrap items-start gap-x-4 gap-y-1 px-5 py-3">
                <time dateTime={r.at} className="w-11 shrink-0 pt-0.5 text-sm tabular-nums text-mk-muted">{clockTime(Date.parse(r.at), tz)}</time>
                <div className="min-w-0 flex-1 basis-56">
                  <p className="text-mk-text">{r.step}</p>
                  {r.detail && <p className="mt-0.5 text-sm text-mk-body">{r.detail}</p>}
                  <p className="mt-0.5 text-sm text-mk-muted">
                    {[r.seatLabel, r.calls ? callsLabel(r.calls, r.exact) : 'no AI calls', r.exact ? runTimeLabel(r.runMs) : null, r.cost].filter(Boolean).join(' · ')}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  {r.word === 'Skipped' ? <span className="text-sm text-mk-body">Skipped</span> : <StatusWordChip word={r.word} />}
                  {r.href && <Link href={r.href} className={`${link} text-sm`}>Open</Link>}
                </div>
              </li>
            ))}
          </ol>
        )}
        <p className="text-sm text-mk-muted">{exact
          ? 'Each AI call is counted once, however many tries it took. AI time leaves out the wait for a turn.'
          : 'AI calls are counted by the time each step ran, so they’re close, not exact.'}</p>
      </section>

      <section id="brief" aria-labelledby="brief-heading" className="scroll-mt-28 space-y-3">
        <h2 id="brief-heading" className="text-lg font-semibold text-mk-text">Morning brief <span className="font-normal text-mk-muted">· from your Chief of Staff</span></h2>
        {night.brief
          ? <div className="rounded-2xl border border-mk-line bg-mk-card p-5"><FullBrief brief={night.brief} /></div>
          : <p className="text-mk-body">{night.status === 'running' ? 'The brief is written at the end of the shift.' : 'This shift ended without a brief.'}</p>}
      </section>

      {board && <Scoreboard a={board} />}

      {nights.length > 1 && (
        <nav aria-labelledby="nights-heading" className="space-y-3">
          <h2 id="nights-heading" className="text-lg font-semibold text-mk-text">Other nights</h2>
          <ul className="flex flex-wrap gap-2">
            {nights.map(n => (
              <li key={n.id}>
                {n.id === night.id
                  ? <span aria-current="page" className="inline-block rounded-lg border border-mk-accent bg-mk-accent/5 px-3 py-1.5 text-sm text-mk-text">{nightDate(n.started_at, tz)}</span>
                  : <Link href={nightHref(n.id)} className="inline-block rounded-lg border border-mk-line bg-mk-card px-3 py-1.5 text-sm text-mk-text hover:border-mk-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent">{nightDate(n.started_at, tz)}</Link>}
              </li>
            ))}
          </ul>
        </nav>
      )}
    </div>
  )
}

export function NoNights() {
  return (
    <div className="mx-auto max-w-4xl space-y-3 px-4 py-8 md:px-8">
      <h1 className="text-2xl font-bold text-mk-text">What happened</h1>
      <p className="text-mk-body">The team hasn’t worked a night yet. After its first one, every step and the morning brief show up here.</p>
    </div>
  )
}
