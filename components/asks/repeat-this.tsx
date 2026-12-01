'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { now } from '@/lib/utils/clock'

// "Repeat this" on a finished ask you typed (Slice 4a-5): every night, every <weekday> or every
// month on the <n>, from today. Repeats run in the night shift, inside the same limits, and never
// act on your behalf. Saved only by this click (the route needs the MarkOS window's nonce).
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const ordinal = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`

export function RepeatThis({ directiveId, className }: { directiveId: string; className: string }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const today = now()
  const monthday = Math.min(today.getDate(), 28)
  const choices = [
    { label: 'Every night', cadence: 'daily', day: null },
    { label: `Every ${WEEKDAYS[today.getDay()]}`, cadence: 'weekly', day: today.getDay() },
    { label: `Every month on the ${ordinal(monthday)}`, cadence: 'monthly', day: monthday },
  ] as const
  async function make(c: typeof choices[number]) {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/routines', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'make', directiveId, cadence: c.cadence, day: c.day }) })
      const out = await res.json().catch(() => ({})) as { error?: string }
      if (!res.ok) { setError(out.error ?? 'That didn’t work. Try again.'); return }
      setOpen(false)
      router.refresh()
    } finally {
      setBusy(false)
    }
  }
  if (!open) return <button type="button" className={className} onClick={() => setOpen(true)}>Repeat this</button>
  return (
    <div role="group" aria-label="How often" className="flex flex-wrap items-center gap-2">
      {choices.map(c => (
        <button key={c.cadence} type="button" className={className} disabled={busy} onClick={() => make(c)}>{c.label}</button>
      ))}
      <button type="button" className="text-sm text-mk-muted hover:underline" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
      <p className="w-full text-sm text-mk-muted">Repeats run in the night shift, inside the same limits, and never act on your behalf.</p>
      {error && <p role="alert" className="w-full text-sm text-mk-bad">{error}</p>}
    </div>
  )
}
