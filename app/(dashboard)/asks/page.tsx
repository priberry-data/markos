import Link from 'next/link'
import { AutoRefresh } from '@/components/execs/brief-client'
import { StatusWordChip } from '@/components/shell/status-word'
import { seatName } from '@/lib/ui/seats'
import { askedAt, listThreads } from '@/lib/ui/asks'
import { askHref } from '@/lib/ui/route-map'

export const dynamic = 'force-dynamic'

// Asks: one row per conversation (its first ask), the one with the newest reply first, each
// with the latest ask's status word.
export default async function AsksPage() {
  const threads = await listThreads(100)
  return (
    <div className="mx-auto max-w-3xl space-y-6 px-4 py-8 md:px-8">
      <AutoRefresh active={threads.some(t => t.state.word === 'Working')} every={6000} />
      <header>
        <h1 className="text-2xl font-bold text-mk-text">Asks</h1>
        <p className="mt-1 text-mk-muted">Everything you asked the team for, one row per conversation, newest first.</p>
      </header>
      {threads.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-mk-line bg-mk-card p-10 text-center">
          <p className="font-medium text-mk-text">No asks yet</p>
          <p className="mt-1 text-mk-muted">Type one in the bar at the top, or press / to jump there.</p>
        </div>
      ) : (
        <ul className="divide-y divide-mk-line overflow-hidden rounded-2xl border border-mk-line bg-mk-card">
          {threads.map(t => {
            const to = seatName(t.target_exec)
            return (
              <li key={t.root}>
                <Link href={askHref(t.root)} className="flex items-start gap-4 px-5 py-4 transition-colors hover:bg-mk-bg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-mk-accent">
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-2 text-mk-text">{t.text}</p>
                    <p className="mt-1 text-sm text-mk-muted">
                      {askedAt(t.updated_at)}{to ? ` · to ${to}` : ''}{t.count > 1 ? ` · ${t.count} asks` : ''}
                      {t.state.word === "Couldn't do it" && t.state.reason ? ` · ${t.state.reason}` : ''}
                    </p>
                  </div>
                  <StatusWordChip word={t.state.word} />
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
