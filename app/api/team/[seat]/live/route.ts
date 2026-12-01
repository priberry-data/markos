import { NextResponse } from 'next/server'
import { isSeat } from '@/lib/ui/seats'
import { liveRun } from '@/lib/ui/seat-room'

export const dynamic = 'force-dynamic'

/** The seat room's live run (5a-6): the seat's running seat run and its last 20 events, or null. Read-only. */
export async function GET(_req: Request, { params }: { params: Promise<{ seat: string }> }) {
  const { seat } = await params
  if (!isSeat(seat)) return NextResponse.json({ error: 'Unknown seat' }, { status: 404 })
  try {
    return NextResponse.json({ run: await liveRun(seat) })
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 })
  }
}
