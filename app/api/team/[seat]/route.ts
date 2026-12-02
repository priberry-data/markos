import { NextResponse } from 'next/server'
import { LimitError, MYRA_STAYS_ON, SeatRetired, setSeatLimit, turnSeatOff, turnSeatOn } from '@/lib/company/seats'

/**
 * Turn off / Turn on one seat (Slice 5a-5, D43), and its night limit (Slice 5b-4, D54): founder
 * clicks in the seat room. The founder nonce guard (proxy.ts) stands in front of every /api route.
 * Off means the seat makes no AI calls and its open work is cancelled; Myra can't be turned off.
 * A limit is a whole number from 1 to 40, or null for none; it starts and stops nothing by itself.
 * A retired seat takes none of the three (409): Approve on a new hire card is the only way back.
 */
export async function POST(req: Request, { params }: { params: Promise<{ seat: string }> }) {
  const { seat } = await params
  const body = (await req.json().catch(() => ({}))) as { action?: string; calls?: unknown }
  const { action } = body
  try {
    if (action === 'off') return NextResponse.json({ ok: true, cancelled: await turnSeatOff(seat) })
    if (action === 'on') { await turnSeatOn(seat); return NextResponse.json({ ok: true }) }
    if (action === 'limit') {
      const calls = body.calls === null ? null : typeof body.calls === 'number' ? body.calls : NaN
      await setSeatLimit(seat, calls)
      return NextResponse.json({ ok: true, calls })
    }
    return NextResponse.json({ error: 'Say off, on or limit.' }, { status: 400 })
  } catch (err) {
    const msg = (err as Error).message
    if (err instanceof LimitError) return NextResponse.json({ error: msg }, { status: 400 })
    if (err instanceof SeatRetired) return NextResponse.json({ error: msg }, { status: 409 })
    return NextResponse.json({ error: msg }, { status: msg === MYRA_STAYS_ON ? 403 : 409 })
  }
}
