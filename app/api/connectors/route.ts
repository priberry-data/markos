import { NextResponse } from 'next/server'
import { readConnections, watchMetric } from '@/lib/company/connectors/snapshots'

/**
 * GitHub and Stripe (Slice 6b-3), and the AI Engineer's pull requests (7b-3, D114): Refresh now and Watch on the scorecard, founder clicks behind the
 * window's nonce (proxy.ts). Refresh reads by code, 0 AI calls, and nothing while Paused. An error
 * is code's own words.
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const productId = typeof body.productId === 'string' ? body.productId.slice(0, 64) : ''
  if (!productId) return NextResponse.json({ error: 'Pick a product first.' }, { status: 400 })
  try {
    if (body.action === 'refresh') {
      const snaps = await readConnections(productId)
      // 7b-3 (D114): the AI Engineer's open pull requests too (GETs only); merged or closed ends them.
      const { hasOutsideKey } = await import('@/lib/company/outside-keys')
      const pulls = hasOutsideKey(productId, 'github_write') ? await import('@/lib/engineer/open-pr').then(m => m.readPullStatuses(productId)) : []
      if (!snaps.length && !pulls.length) return NextResponse.json({ ok: true, text: 'Nothing was read: nothing is connected, or MarkOS is paused.' })
      const bad = snaps.find(s => s.error)
      return NextResponse.json({ ok: true, text: bad ? bad.error : 'Read just now.' })
    }
    if (body.action === 'watch' && typeof body.metric === 'string') {
      await watchMetric(productId, body.metric)
      return NextResponse.json({ ok: true, text: 'Added to the scorecard. The night reads it from now on.' })
    }
    return NextResponse.json({ error: 'Nothing to change.' }, { status: 400 })
  } catch (err) {
    const msg = (err as Error).message
    return NextResponse.json({ error: msg === 'There is no such number to watch.' ? msg : 'MarkOS couldn’t do that. Try again.' }, { status: 400 })
  }
}
