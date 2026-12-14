'use client'

import { useId, useState } from 'react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'

// Slice 7c-1 (D106): "Make a calendar file" on a calendar gap card. Every field is typed by you:
// nothing comes from the card, the gap or the ask. Code builds the file; the click downloads it,
// and the event joins the combined calendar file in MarkOS's folder (Settings → Calendar).

const btn = 'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm transition-colors disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent'
const plain = cn(btn, 'border border-mk-control-line text-mk-text hover:bg-mk-line')
const primary = cn(btn, 'bg-mk-accent-strong font-medium text-white hover:opacity-90')
const field = 'rounded-lg border border-mk-control-line bg-mk-bg px-3 py-1.5 text-sm text-mk-text focus-visible:outline-2 focus-visible:outline-mk-accent'
const LENGTHS = [15, 30, 45, 60, 90, 120]

/**
 * Asks MarkOS for a calendar file first (fix round 1, review F11): only an answer that is a calendar
 * file comes back as one; anything else (the date is gone, MarkOS couldn't build it) is a message, so
 * an error is never saved as a file.
 */
export async function fetchCalendarFile(href: string, fetcher: (href: string) => Promise<Response> = h => fetch(h)): Promise<{ ok: true; blob: Blob; name: string } | { ok: false; error: string }> {
  const failed = 'MarkOS couldn’t make the calendar file. Try again.'
  let res: Response
  try { res = await fetcher(href) } catch { return { ok: false, error: 'MarkOS didn’t answer. Is it still running?' } }
  if (!res.ok || !(res.headers.get('content-type') ?? '').startsWith('text/calendar')) {
    const json = await res.json().catch(() => ({})) as { error?: unknown }
    return { ok: false, error: !res.ok && res.status === 404 && typeof json.error === 'string' ? json.error : failed }
  }
  const name = /filename="([\w.-]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'markos.ics'
  return { ok: true, blob: await res.blob(), name }
}

/** Saves a calendar file MarkOS built, or says why it couldn't. True when it was saved. */
export async function downloadCalendar(href: string): Promise<boolean> {
  const got = await fetchCalendarFile(href)
  if (!got.ok) { toast.error(got.error); return false }
  const url = URL.createObjectURL(got.blob)
  const a = document.createElement('a')
  a.href = url
  a.download = got.name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
  return true
}

/** "Add to calendar" (and Settings' whole file): a button that saves the file, or shows why not. */
export function CalendarDownload({ href, className, children }: { href: string; className?: string; children: React.ReactNode }) {
  const [busy, setBusy] = useState(false)
  return (
    <button type="button" data-add-calendar className={className} disabled={busy} onClick={async () => { setBusy(true); try { await downloadCalendar(href) } finally { setBusy(false) } }}>
      {children}
    </button>
  )
}

export function CalendarGapForm({ gapId }: { gapId: string }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [title, setTitle] = useState('')
  const [date, setDate] = useState('')
  const [time, setTime] = useState('')
  const [minutes, setMinutes] = useState(30)
  const base = useId()
  if (!open) return <button type="button" className={plain} onClick={() => setOpen(true)}>Make a calendar file</button>
  async function submit(e: React.FormEvent) {
    e.preventDefault()
    // Your date and time on this computer's clock, sent as one instant.
    const start = new Date(`${date}T${time}`)
    if (!title.trim() || Number.isNaN(start.getTime())) { toast.error('Give it a title, a date and a time.'); return }
    setBusy(true)
    try {
      const res = await fetch('/api/calendar/events', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title, startsAt: start.toISOString(), minutes, gapId }) })
      const json = await res.json().catch(() => ({})) as { error?: string; download?: string }
      if (!res.ok || !json.download) { toast.error(json.error ?? 'That didn’t go through. Try again.'); return }
      if (await downloadCalendar(json.download)) toast.success('Calendar file made. Open it to add the event to the calendar app you use.')
      setOpen(false)
    } finally { setBusy(false) }
  }
  return (
    <form onSubmit={submit} aria-label="Make a calendar file" className="flex w-full flex-wrap items-end gap-2">
      <label htmlFor={`${base}-t`} className="flex min-w-48 flex-1 flex-col gap-1 text-sm text-mk-body">Title
        <input id={`${base}-t`} className={field} value={title} maxLength={200} onChange={e => setTitle(e.target.value)} required />
      </label>
      <label htmlFor={`${base}-d`} className="flex flex-col gap-1 text-sm text-mk-body">Date
        <input id={`${base}-d`} type="date" className={field} value={date} onChange={e => setDate(e.target.value)} required />
      </label>
      <label htmlFor={`${base}-h`} className="flex flex-col gap-1 text-sm text-mk-body">Time
        <input id={`${base}-h`} type="time" className={field} value={time} onChange={e => setTime(e.target.value)} required />
      </label>
      <label htmlFor={`${base}-m`} className="flex flex-col gap-1 text-sm text-mk-body">Length
        <select id={`${base}-m`} className={field} value={minutes} onChange={e => setMinutes(Number(e.target.value))}>
          {LENGTHS.map(n => <option key={n} value={n}>{n < 60 ? `${n} min` : n === 60 ? '1 hour' : `${n / 60} hours`}</option>)}
        </select>
      </label>
      <button type="submit" className={primary} disabled={busy}>Make the file</button>
      <button type="button" className={plain} disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
    </form>
  )
}
