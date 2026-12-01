'use client'

// Check again (5a review): the one control on the Checked panel, shown only when the Checker
// couldn't read a draft after its tries. It sends the draft back to the Checker; nothing else.
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'

export function CheckAgain({ kind, id }: { kind: 'post' | 'outreach' | 'pitch' | 'customer'; id: string }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  return (
    <button type="button" disabled={busy} onClick={async () => {
      setBusy(true)
      const res = await fetch('/api/checks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, id }) })
      const out = await res.json().catch(() => ({}))
      setBusy(false)
      if (!res.ok) { toast.error(out.error ?? 'Something went wrong'); return }
      toast.success('Sent back to the Checker')
      router.refresh()
    }} className="rounded-lg border border-mk-control-line px-2.5 py-1 text-sm text-mk-text hover:border-mk-accent disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent">
      Check again
    </button>
  )
}
