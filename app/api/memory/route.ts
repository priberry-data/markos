import { NextRequest, NextResponse } from 'next/server'
import { MemoryError, removeMemoryLine } from '@/lib/company/memory'

/**
 * Remove one line from what a role remembers (Slice 7c-4, D109): `{ action: 'remove', id }`. A
 * founder click: proxy.ts's local guard requires this window's nonce on every non-GET request.
 * Nothing here adds a line; Apply on the card in Needs you is the only way one is added.
 */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({})) as { action?: unknown; id?: unknown }
  if (body.action !== 'remove') return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  try {
    return NextResponse.json(await removeMemoryLine(body.id))
  } catch (err) {
    const status = err instanceof MemoryError ? err.status : 500
    return NextResponse.json({ error: err instanceof MemoryError ? err.message : 'Could not remove the line' }, { status })
  }
}
