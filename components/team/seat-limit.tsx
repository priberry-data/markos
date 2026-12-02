'use client'

// The night limit in the seat room (Slice 5b-4, D54). A founder click: Save sets it, No limit
// removes it. It starts, stops and sends nothing; the night reads it before each step.
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'

export function SeatLimit({ seat, name, calls }: { seat: string; name: string; calls: number | null }) {
  const router = useRouter()
  const [value, setValue] = useState(calls ? String(calls) : '')
  const [busy, setBusy] = useState(false)
  async function save(next: number | null) {
    setBusy(true)
    try {
      const res = await fetch(`/api/team/${seat}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'limit', calls: next }) })
      const out = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(out.error ?? 'Something went wrong')
      toast.success(next === null ? `${name} has no nightly limit of its own` : `${name}: at most ${next} AI call${next === 1 ? '' : 's'} a night`)
      if (next === null) setValue('')
      router.refresh()
    } catch (err) { toast.error((err as Error).message) } finally { setBusy(false) }
  }
  const n = Number(value)
  const ok = value.trim() !== '' && Number.isInteger(n) && n >= 1 && n <= 40
  return (
    <form className="flex flex-wrap items-center gap-2" onSubmit={e => { e.preventDefault(); if (ok) void save(n) }}>
      <label className="flex items-center gap-2 text-sm text-mk-body">
        At most
        <input type="number" inputMode="numeric" min={1} max={40} step={1} value={value} onChange={e => setValue(e.target.value)}
          aria-label={`${name}: most AI calls a night`}
          className="w-20 rounded-lg border border-mk-control-line bg-mk-card px-2 py-1 text-mk-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent" />
        AI calls a night
      </label>
      <button type="submit" disabled={busy || !ok}
        className="rounded-lg border border-mk-control-line px-3 py-1.5 text-sm text-mk-text hover:border-mk-accent disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent">
        Save
      </button>
      {calls !== null && (
        <button type="button" disabled={busy} onClick={() => void save(null)}
          className="rounded-lg px-3 py-1.5 text-sm text-mk-accent-soft hover:underline disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent">
          No limit
        </button>
      )}
    </form>
  )
}
