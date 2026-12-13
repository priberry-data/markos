'use client'

// Turn off / Turn on in the seat room (5a-5's handler, 5a-6's place). A founder click.
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { turnOffConfirm } from '@/lib/ui/seats'

export function SeatSwitch({ seat, name, on, tryAgain = false }: { seat: string; name: string; on: boolean; tryAgain?: boolean }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  async function flip() {
    if (on && !confirm(turnOffConfirm(name))) return
    setBusy(true)
    try {
      // Try again (7b-1, D90): the AI Engineer's practice run once more, after a failure.
      const action = tryAgain ? 'try_again' : on ? 'off' : 'on'
      const res = await fetch(`/api/team/${seat}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }) })
      const out = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(out.error ?? 'Something went wrong')
      toast.success(tryAgain ? `${name}’s practice run started` : on ? `${name} is off${out.cancelled ? `: ${out.cancelled} open job${out.cancelled === 1 ? '' : 's'} cancelled` : ''}` : `${name} is on`)
      router.refresh()
    } catch (err) { toast.error((err as Error).message) } finally { setBusy(false) }
  }
  return (
    <button disabled={busy} onClick={flip}
      className="rounded-lg border border-mk-control-line px-3 py-2 text-sm text-mk-text hover:border-mk-accent disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent">
      {tryAgain ? 'Try again' : on ? 'Turn off' : 'Turn on'}
    </button>
  )
}
