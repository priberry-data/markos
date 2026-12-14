'use client'

// What a role remembers, in its room (Slice 7c-4, D109): every line you applied, each with where
// it came from, and Remove (a founder click). Nothing here adds a line: lines come only from
// "Apply" on the card in Needs you.
import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import type { MemoryLine } from '@/lib/company/memory'

/** Under the lines: what they are and where they go (fix round 1, review F2: on every product). */
export const ROOM_NOTE = 'Only lines you applied in Needs you, at most 1,500 characters. They go with its own work on every product, never with a web search or a file read.'

const linkCls = 'rounded font-medium text-mk-accent-soft underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent'

export function SeatMemory({ name, lines }: { name: string; lines: MemoryLine[] }) {
  const router = useRouter()
  const [busy, setBusy] = useState<string | null>(null)
  async function remove(id: string) {
    setBusy(id)
    try {
      const res = await fetch('/api/memory', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'remove', id }) })
      const out = await res.json().catch(() => ({})) as { error?: string }
      if (!res.ok) { toast.error(out.error ?? 'That didn’t go through. Try again.'); router.refresh(); return }
      toast.success(`Removed. ${name} won’t remember it.`)
      router.refresh()
    } catch {
      toast.error('MarkOS didn’t answer. Is it still running?')
    } finally {
      setBusy(null)
    }
  }
  const note = <p className="text-sm text-mk-muted">{ROOM_NOTE}</p>
  if (!lines.length) return <><p className="text-mk-body">Nothing yet. When its work turns up something worth keeping, a card in Needs you asks you first.</p>{note}</>
  return (
    <>
    <ul className="space-y-3">
      {lines.map(l => (
        <li key={l.id} data-memory-line className="flex flex-wrap items-start justify-between gap-3">
          <span className="min-w-0 flex-1">
            <span className="block text-mk-text">{l.line}</span>
            <span className="block text-sm text-mk-muted">
              {l.source.href ? <Link href={l.source.href} className={linkCls}>{l.source.label}</Link> : l.source.label}
              {l.source.web ? ' · from work that used outside sources (the web, a link or your repo)' : ''}
            </span>
          </span>
          <button type="button" disabled={busy !== null} onClick={() => void remove(l.id)}
            aria-label={`Remove this line from what ${name} remembers`}
            className="rounded-lg px-3 py-1.5 text-sm text-mk-body hover:bg-mk-line hover:text-mk-text disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent">
            Remove
          </button>
        </li>
      ))}
    </ul>
    {note}
    </>
  )
}
