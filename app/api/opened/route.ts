import { NextResponse } from 'next/server'
import { allowWakes } from '@/lib/company/leases'

// `markos.mjs open` (and start, and the night shift) on a server the hourly post check started
// (scripts/adopt.mjs): from now on it is a normal server. Local token only (lib/utils/local-guard.ts).
export const dynamic = 'force-dynamic'

// { night: true } from the night shift: the flag is cleared, and tonight's plan takes the queued
// work and runs the night, so nothing is woken or picked up here.
export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => ({}))) as { night?: unknown }
    return NextResponse.json(await allowWakes(undefined, { night: body.night === true }))
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 })
  }
}
