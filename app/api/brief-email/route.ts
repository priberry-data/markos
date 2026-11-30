import { NextRequest, NextResponse } from 'next/server'
import { BriefEmailError, confirmVerification, forgetAddress, startVerification, turnOff } from '@/lib/company/brief-email'
import { PausedError } from '@/lib/utils/jobs'

/**
 * The morning brief by email: `{action: 'start', address}` (Settings), `{action: 'confirm',
 * token}` (the confirm page), `{action: 'off'}` or `{action: 'forget'}`. Each one is a founder
 * click: proxy.ts's local guard requires this window's own origin and nonce, so another web
 * page or a script can't call it. Only `start` takes an address.
 */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({})) as { action?: unknown; address?: unknown; token?: unknown }
  try {
    switch (body.action) {
      case 'start': return NextResponse.json(await startVerification(body.address))
      case 'confirm': return NextResponse.json(await confirmVerification(body.token))
      case 'off': return NextResponse.json(await turnOff())
      case 'forget': return NextResponse.json(await forgetAddress())
      default: return NextResponse.json({ error: 'Unknown action.' }, { status: 400 })
    }
  } catch (err) {
    const status = err instanceof PausedError ? 423 : err instanceof BriefEmailError ? err.status : 500
    return NextResponse.json({ error: (err as Error).message }, { status })
  }
}
