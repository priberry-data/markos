import { NextResponse } from 'next/server'
import { CheckRefused, checkAgain } from '@/lib/company/checker'

/**
 * Check again (5a review): a founder click on a draft the Checker couldn't read after its tries.
 * { kind: 'post' | 'outreach' | 'pitch' | 'customer', id }. The founder nonce guard (proxy.ts)
 * stands in front of every /api route. Nothing is approved or sent.
 */
export async function POST(req: Request) {
  const { kind, id } = (await req.json().catch(() => ({}))) as { kind?: unknown; id?: unknown }
  if (typeof kind !== 'string' || typeof id !== 'string' || !id) return NextResponse.json({ error: 'Say which draft.' }, { status: 400 })
  try {
    await checkAgain(kind, id)
    return NextResponse.json({ ok: true })
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: err instanceof CheckRefused ? 409 : 500 })
  }
}
