'use client'

import { useEffect, useState } from 'react'

// The Ask thread's line while your ask (or a part of it) waits for the job holding the place on
// this computer (Slice 4b-2): "Waiting for the current job, about 6 min · Stop it". Stop it moves
// that job aside (it goes back in the queue and runs after your ask); it is never cancelled. The
// line asks the server every few seconds while it is on screen, as the thread does.
const POLL_MS = 5000

interface Line { minutes: number; stoppable: boolean; text: string }

export function WaitingLine({ keys }: { keys: string[] }) {
  const [line, setLine] = useState<Line | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const query = keys.join(',')

  useEffect(() => {
    let live = true
    const read = async () => {
      try {
        const res = await fetch(`/api/wakes?keys=${encodeURIComponent(query)}`, { cache: 'no-store' })
        const out = await res.json().catch(() => ({})) as { line?: Line | null }
        if (live) setLine(res.ok ? out.line ?? null : null)
      } catch { /* the next poll tries again */ }
    }
    void read()
    const t = setInterval(read, POLL_MS)
    return () => { live = false; clearInterval(t) }
  }, [query])

  async function stop() {
    setBusy(true)
    setNote(null)
    try {
      const res = await fetch('/api/wakes/stop', { method: 'POST' })
      const out = await res.json().catch(() => ({})) as { stopped?: boolean; error?: string }
      if (!res.ok) setNote(out.error ?? 'That didn’t work. Try again.')
      else if (!out.stopped) setNote('That job can’t be moved aside; your ask runs as soon as it finishes.')
      else setLine(l => (l ? { ...l, stoppable: false } : l))
    } finally {
      setBusy(false)
    }
  }

  if (!line) return null
  return (
    <p className="flex flex-wrap items-center gap-2 px-1 text-sm text-mk-muted" data-surface="ask-waiting-line">
      <span>{line.text}</span>
      {line.stoppable && (
        <>
          <span aria-hidden="true">·</span>
          <button type="button" className="text-mk-accent hover:underline disabled:opacity-60" disabled={busy} onClick={stop}>Stop it</button>
        </>
      )}
      {note && <span role="status" className="w-full">{note}</span>}
    </p>
  )
}
