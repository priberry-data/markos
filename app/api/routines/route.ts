import { NextResponse } from 'next/server'
import { CADENCES, RoutineError, deleteRoutine, makeRoutine, pauseRoutine, resumeRoutine, type Cadence } from '@/lib/company/routines'

/**
 * Your repeats (Slice 4a-5): the founder's clicks only. Like every change it needs the MarkOS
 * window's nonce (proxy.ts), so no other website or script can make, resume or delete one.
 *   { action: 'make', directiveId, cadence: 'daily'|'weekly'|'monthly', day? }
 *   { action: 'pause' | 'resume' | 'delete', id }
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const id = typeof body.id === 'string' ? body.id : ''
  try {
    switch (body.action) {
      case 'make': {
        if (typeof body.directiveId !== 'string' || !CADENCES.includes(body.cadence as Cadence)) {
          return NextResponse.json({ error: 'Choose the ask and how often.' }, { status: 400 })
        }
        const day = typeof body.day === 'number' ? body.day : null
        const r = await makeRoutine(body.directiveId, body.cadence as Cadence, day)
        return NextResponse.json({ success: true, routine: { id: r.id } })
      }
      case 'pause': return NextResponse.json({ success: true, routine: { id: (await pauseRoutine(id)).id } })
      case 'resume': return NextResponse.json({ success: true, routine: { id: (await resumeRoutine(id)).id } })
      case 'delete': return NextResponse.json({ success: true, routine: { id: (await deleteRoutine(id)).id } })
      default: return NextResponse.json({ error: 'Nothing to change.' }, { status: 400 })
    }
  } catch (err) {
    if (err instanceof RoutineError) return NextResponse.json({ error: err.message }, { status: 409 })
    return NextResponse.json({ error: (err as Error).message }, { status: 500 })
  }
}
