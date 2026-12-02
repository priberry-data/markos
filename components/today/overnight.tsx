import Link from 'next/link'
import { clockTime } from '@/lib/company/night-health'
import { localZone } from '@/lib/utils/clock'
import { hrefFor, nightHref } from '@/lib/ui/route-map'
import type { Overnight as View } from '@/lib/ui/today'
import type { FirstResult } from '@/lib/company/onboarding'
import type { WeekView } from '@/lib/company/week'
import { WeekSummary } from '@/components/week/week'

// What happened overnight: the brief's headline and a few lines from the night's steps.
// The whole brief and every step live in What happened.
export function Overnight({ view, tz = localZone(), first = [], week = null }: { view: View | null; tz?: string; first?: FirstResult[]; week?: WeekView | null }) {
  const link = 'rounded text-sm font-medium text-mk-accent-soft underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent'
  return (
    <section data-surface="overnight" aria-labelledby="overnight-heading" className="space-y-3">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="overnight-heading" className="text-lg font-semibold text-mk-text">Overnight</h2>
        {view && <Link href={nightHref(view.nightId, 'brief')} className={link}>Read the whole brief</Link>}
      </div>
      {!view ? (
        <>
          {first.length > 0 && (
            <ol className="space-y-2">
              {first.map((r, i) => (
                <li key={i} className="flex gap-3 text-sm">
                  <time dateTime={r.at} className="w-11 shrink-0 tabular-nums text-mk-muted">{clockTime(Date.parse(r.at), tz)}</time>
                  <span className="min-w-0 text-mk-body">{r.text}</span>
                </li>
              ))}
            </ol>
          )}
          <p className="text-mk-body">The team hasn’t worked a night yet. Its first one shows up here in the morning.</p>
        </>
      ) : (
        <>
          {view.headline && <p className="text-mk-text">{view.headline}</p>}
          {view.lines.length > 0 && (
            <ol className="space-y-2">
              {view.lines.map((r, i) => (
                <li key={i} className="flex gap-3 text-sm">
                  <time dateTime={r.at} className="w-11 shrink-0 tabular-nums text-mk-muted">{clockTime(Date.parse(r.at), tz)}</time>
                  <span className="min-w-0 text-mk-body">
                    {r.seatLabel && <span className="font-medium text-mk-text">{r.seatLabel} </span>}
                    {r.word === 'Done' ? (r.detail ?? r.step) : <>Couldn’t do it: {r.detail ?? r.step}</>}
                  </span>
                </li>
              ))}
            </ol>
          )}
          <Link href={hrefFor('whatHappened')} className={link}>Everything that happened</Link>
          {week?.ready && <WeekSummary week={week} compact />}
        </>
      )}
    </section>
  )
}
