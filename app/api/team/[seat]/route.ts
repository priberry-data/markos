import { NextResponse } from 'next/server'
import { MYRA_STAYS_ON, turnSeatOff, turnSeatOn } from '@/lib/company/seats'

/**
 * Turn off / Turn on one seat (Slice 5a-5, D43): a founder click in the seat room. The founder
 * nonce guard (proxy.ts) stands in front of every /api route. Off means the seat makes no AI calls
 * and its open work is cancelled; Myra can't be turned off.
 */
export async function POST(req: Request, { params }: { params: Promise<{ seat: string }> }) {
  const { seat } = await params
  const { action } = (await req.json().catch(() => ({}))) as { action?: string }
  try {
    if (action === 'off') return NextResponse.json({ ok: true, cancelled: await turnSeatOff(seat) })
    if (action === 'on') { await turnSeatOn(seat); return NextResponse.json({ ok: true }) }
    return NextResponse.json({ error: 'Say off or on.' }, { status: 400 })
  } catch (err) {
    const msg = (err as Error).message
    return NextResponse.json({ error: msg }, { status: msg === MYRA_STAYS_ON ? 403 : 409 })
  }
}
