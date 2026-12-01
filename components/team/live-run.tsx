'use client'

// The seat room's "Now" (5a-6): the seat's live run. Polls every 5 seconds only while the tab is
// visible and a run is live; otherwise every 60 seconds, and not at all while the tab is hidden.
import { useEffect, useState } from 'react'
import type { LiveRun as Run } from '@/lib/ui/seat-room'

export const LIVE_EVERY = 5_000
export const IDLE_EVERY = 60_000

/** How long to wait before the next poll. Pure. Null: don't poll (the tab is hidden). */
export function nextPoll(visible: boolean, live: boolean): number | null {
  if (!visible) return null
  return live ? LIVE_EVERY : IDLE_EVERY
}

export function LiveRun({ seat, name, initial }: { seat: string; name: string; initial: Run | null }) {
  const [run, setRun] = useState<Run | null>(initial)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let stopped = false
    const schedule = (live: boolean) => {
      clearTimeout(timer)
      const wait = nextPoll(document.visibilityState === 'visible', live)
      if (wait !== null && !stopped) timer = setTimeout(poll, wait)
    }
    const poll = async () => {
      let live = false
      try {
        const res = await fetch(`/api/team/${seat}/live`, { cache: 'no-store' })
        if (res.ok) { const { run: r } = await res.json(); setRun(r); live = !!r }
      } catch { /* try again on the next poll */ }
      schedule(live)
    }
    const onVisible = () => { if (document.visibilityState === 'visible') poll(); else clearTimeout(timer) }
    schedule(!!initial)
    document.addEventListener('visibilitychange', onVisible)
    return () => { stopped = true; clearTimeout(timer); document.removeEventListener('visibilitychange', onVisible) }
  }, [seat, initial])

  if (!run) return <p className="rounded-2xl border border-mk-line bg-mk-card px-5 py-4 text-mk-body">{name} isn’t working on anything this minute.</p>
  return (
    <div className="space-y-2 rounded-2xl border border-mk-line bg-mk-card px-5 py-4" aria-live="polite">
      <p className="font-medium text-mk-text">{run.task ?? 'Working'}</p>
      {run.lines.length > 0 && (
        <ol className="space-y-1 text-sm text-mk-body">
          {run.lines.map((l, i) => <li key={i}><span className="text-mk-muted">{new Date(l.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span> {l.text}</li>)}
        </ol>
      )}
    </div>
  )
}
