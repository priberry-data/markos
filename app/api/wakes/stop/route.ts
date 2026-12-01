import { NextResponse } from 'next/server'
import { stopCurrent } from '@/lib/company/wakes'

// Stop it (Slice 4b-2): the founder's click on the Ask thread's waiting line. The job holding the
// place on this computer is moved aside (back in the queue, never cancelled or failed), so the
// work waiting for it goes next. Behind the MarkOS window's nonce, like every change (proxy.ts).
export async function POST() {
  const stopped = stopCurrent('preempt')
  return NextResponse.json({ stopped: !!stopped })
}
