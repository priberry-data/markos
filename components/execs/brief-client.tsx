'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { ChevronDown, ChevronRight } from 'lucide-react'

export { EXEC_LABELS } from '@/lib/engine/execs/people'

async function call(url: string, method: string, body?: unknown) {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.error ?? 'Something went wrong')
  return json
}

/** Keeps the page current while the team is working. */
export function AutoRefresh({ active, every = 5000 }: { active: boolean; every?: number }) {
  const router = useRouter()
  useEffect(() => {
    if (!active) return
    const t = setInterval(() => router.refresh(), every)
    return () => clearInterval(t)
  }, [active, every, router])
  return null
}

/**
 * Run now / Stop for the night shift, as a quiet text button (Today's status line).
 * While a request is on its way, a breathing dot shows instead of a spinner.
 */
export function NightControls({ running }: { running: boolean }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  async function go(method: 'POST' | 'DELETE') {
    setBusy(true)
    try {
      await call('/api/night', method)
      toast.success(method === 'POST' ? 'The night shift has started' : 'Stopping the night shift')
      router.refresh()
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <button type="button" disabled={busy} onClick={() => go(running ? 'DELETE' : 'POST')}
      className="inline-flex items-center gap-1.5 rounded font-medium text-mk-accent-soft underline-offset-4 hover:underline disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent">
      {busy && <span aria-hidden="true" className="h-2 w-2 rounded-full bg-mk-accent mk-breathe" />}
      {running ? 'Stop' : 'Run now'}
    </button>
  )
}

export function Collapsible({ title, children, defaultOpen = false, right }: {
  title: React.ReactNode; children: React.ReactNode; defaultOpen?: boolean; right?: React.ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div>
      <div className="flex items-center gap-2">
        <button className="flex items-center gap-2 text-left flex-1 min-w-0" onClick={() => setOpen(!open)}>
          {open ? <ChevronDown className="w-4 h-4 text-mk-muted shrink-0" /> : <ChevronRight className="w-4 h-4 text-mk-muted shrink-0" />}
          <span className="min-w-0 flex-1">{title}</span>
        </button>
        {right}
      </div>
      {open && <div className="mt-3">{children}</div>}
    </div>
  )
}
