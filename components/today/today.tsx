import type { TodayView } from '@/lib/ui/today'
import { minutesTodayLine } from '@/lib/ui/attention'
import { NeedsYou } from './needs-you'
import { Overnight } from './overnight'
import { StatusLine } from './status-line'
import { Tonight } from './tonight'
import { YourAsks } from './your-asks'

// The Today screen from a view. Synchronous, so a test can render it without a database.
export function TodayScreen({ view, tz }: { view: TodayView; tz?: string }) {
  return (
    <div className="mx-auto max-w-5xl space-y-8 px-4 py-8 md:px-8">
      <header className="space-y-2">
        <h1 className="text-2xl font-bold text-mk-text sm:text-3xl">{view.greeting}</h1>
        <StatusLine line={view.status} />
        <Tonight view={view.tonight} />
      </header>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-8 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <NeedsYou items={view.items} count={view.count} />
        <div className="min-w-0 space-y-8">
          <YourAsks asks={view.asks} />
          <Overnight view={view.overnight} tz={tz} first={view.firstResults} week={view.week ?? null} />
        </div>
      </div>
      {/* The attention meter (Slice 4b-6): part of the status line's region, not a new surface. */}
      {minutesTodayLine(view.minutesToday) && (
        <footer data-surface="status-line" className="text-sm text-mk-muted">{minutesTodayLine(view.minutesToday)}</footer>
      )}
    </div>
  )
}
