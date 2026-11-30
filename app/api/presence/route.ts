import { NextRequest, NextResponse } from 'next/server'
import { holdState, recordFounderVisit, toView } from '@/lib/company/controls'

/**
 * The founder opened MarkOS: the dashboard calls this once per page load. Only this POST
 * counts as a visit (a page GET never does: a prefetch or a stray tab isn't the founder).
 * Returns the state after the visit, so the header can show "Release (n) held sends".
 */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({})) as { path?: string }
  try {
    await recordFounderVisit(typeof body.path === 'string' ? body.path.slice(0, 200) : null)
    return NextResponse.json(toView(await holdState()))
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 })
  }
}
