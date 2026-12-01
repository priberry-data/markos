'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'

// The countdown on a question you haven't answered (Slice 4b-5, D7): "Withdraws Fri 18 Dec ·
// Keep it". Showing it is what counts: once it has been on screen, its id goes to the visit's
// POST /api/presence (never a page GET, and never stamped while the page renders on the server),
// and only a later visit and a full night can withdraw it. Keep it (once per question) moves the
// date 7 days on. Nothing is ever applied: a withdrawal only takes the question away.

/** Chips on screen whose ids haven't gone out yet; one POST for all of them. */
const pending = new Set<string>()
let timer: ReturnType<typeof setTimeout> | null = null
function seen(id: string) {
  pending.add(id)
  if (timer) return
  timer = setTimeout(() => {
    const ids = [...pending]
    pending.clear()
    timer = null
    fetch('/api/presence', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: location.pathname, countdowns: ids }) })
      .catch(() => {})
  }, 300)
}

export function Countdown({ itemKey, decisionId, label, kept }: { itemKey: string; decisionId: string; label: string; kept: boolean }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (document.visibilityState === 'visible') seen(decisionId)
  }, [decisionId])
  async function keep() {
    setBusy(true)
    try {
      const res = await fetch('/api/needs-you', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: itemKey, verb: 'keep' }) })
      const json = await res.json().catch(() => ({})) as { error?: string }
      if (!res.ok) { toast.error(json.error ?? 'That didn’t go through. Try again.'); return }
      toast.success('Kept. It stays 7 more days.')
      router.refresh()
    } catch {
      toast.error('MarkOS didn’t answer. Is it still running?')
    } finally {
      setBusy(false)
    }
  }
  return (
    <p data-countdown={decisionId} className="flex flex-wrap items-center gap-2 text-sm text-mk-body">
      <span className="rounded-full border border-mk-control-line px-2 py-0.5">{label}</span>
      {!kept && (
        <button type="button" disabled={busy} onClick={keep}
          className="rounded-lg px-2 py-0.5 font-medium text-mk-accent-soft hover:bg-mk-line disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent">
          Keep it
        </button>
      )}
    </p>
  )
}
