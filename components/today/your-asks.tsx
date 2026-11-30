import Link from 'next/link'
import { StatusWordChip } from '@/components/shell/status-word'
import type { Ask } from '@/lib/ui/asks'
import { askHref, hrefFor } from '@/lib/ui/route-map'

// Your five latest asks, each with its one status word.
export function YourAsks({ asks }: { asks: Ask[] }) {
  return (
    <section data-surface="your-asks" aria-labelledby="your-asks-heading" className="space-y-3">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="your-asks-heading" className="text-lg font-semibold text-mk-text">Your asks</h2>
        {asks.length > 0 && <Link href={hrefFor('asks')} className="rounded text-sm font-medium text-mk-accent-soft underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent">See all</Link>}
      </div>
      {asks.length === 0 ? (
        <p className="text-mk-body">Nothing asked yet. Type in the bar at the top, or press / to jump there.</p>
      ) : (
        <ul className="divide-y divide-mk-line overflow-hidden rounded-2xl border border-mk-line bg-mk-card">
          {asks.map(a => (
            <li key={a.id}>
              <Link href={askHref(a.id)} className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-mk-bg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-mk-accent">
                <span className="min-w-0 flex-1 truncate text-mk-text">{a.text}</span>
                <StatusWordChip word={a.state.word} />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
