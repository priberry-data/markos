import { NextResponse } from 'next/server'
import { isConnectService, KEYS_FILE_REFUSED, KEYS_FILE_UNREADABLE } from '@/lib/company/outside-keys'
import { connectService, disconnectService, testService } from '@/lib/company/connections'

/**
 * Settings → Connections (Slice 6b-0): Connect, Test and Disconnect for the Support inbox, GitHub
 * and Stripe, and (7b-3) the AI Engineer's write access. Founder clicks: like every change, they need the MarkOS window's nonce (proxy.ts),
 * so no other website or script can connect a service. There is no GET: no answer from here ever
 * carries a key, and an error is code's own words, never the service's or the request's.
 */
const KNOWN = new Set([KEYS_FILE_REFUSED, KEYS_FILE_UNREADABLE])

export async function POST(req: Request, { params }: { params: Promise<{ service: string }> }) {
  const { service } = await params
  // 7b-3: the AI Engineer's write access (github_write) is connected here too (D105).
  if (!isConnectService(service)) return NextResponse.json({ error: 'There is no such connection.' }, { status: 404 })
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const productId = typeof body.productId === 'string' ? body.productId : ''
  if (!productId) return NextResponse.json({ error: 'Pick a product first.' }, { status: 400 })
  try {
    const r = body.action === 'connect' ? await connectService(productId, service, body)
      : body.action === 'test' ? await testService(productId, service)
      : body.action === 'disconnect' ? await disconnectService(productId, service)
      : { ok: false as const, error: 'Nothing to change.' }
    return r.ok ? NextResponse.json({ success: true, text: r.text }) : NextResponse.json({ error: r.error }, { status: 400 })
  } catch (err) {
    const msg = (err as Error).message
    return NextResponse.json({ error: KNOWN.has(msg) ? msg : 'MarkOS couldn’t save that connection. Try again.' }, { status: 500 })
  }
}
