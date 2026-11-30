import { NextRequest, NextResponse } from 'next/server'
import { endAway, holdState, setAway, toView } from '@/lib/company/controls'

/** Away until a date ({ until }), or back now ({ until: null }). Returns the new state. */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({})) as { until?: string | null }
  try {
    if (body.until) await setAway(body.until)
    else await endAway()
    return NextResponse.json(toView(await holdState()))
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 })
  }
}
