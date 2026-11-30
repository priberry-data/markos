'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'

/** One save at a time per section: the key of the one in flight, and a runner that toasts and refreshes. */
export function useSave() {
  const router = useRouter()
  const [busy, setBusy] = useState<string | null>(null)
  async function run(key: string, fn: () => Promise<unknown>, ok: string) {
    setBusy(key)
    try {
      await fn()
      toast.success(ok)
      router.refresh()
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setBusy(null)
    }
  }
  return { busy, run }
}

/** A breathing dot while something saves (design §9 Look: no spinners). */
export function BusyDot({ on }: { on: boolean }) {
  return on ? <span aria-hidden="true" className="h-2 w-2 rounded-full bg-current mk-breathe" /> : null
}
