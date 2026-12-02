import { NextResponse } from 'next/server'
import { searchAll } from '@/lib/company/search'

// Search for the Cmd/Ctrl+K palette (Slice 5b-1). The local guard (proxy.ts) runs first, as for
// every route. A read only: no AI call, no write.
export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  try {
    const q = new URL(req.url).searchParams.get('q') ?? ''
    return NextResponse.json({ results: await searchAll(q) })
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 })
  }
}
