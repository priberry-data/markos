import { NextResponse } from 'next/server'
import { setFallback, setKeepLocal, updateAiPolicy, workingAgents } from '@/lib/company/privacy'
import { loadModelOverrides } from '@/lib/company/seats'
import { modelFor, refToString } from '@/lib/llm/models'

/**
 * Keep everything on this computer (Slice 4a-1): the founder's click in Settings. Like every
 * change, it needs the MarkOS window's nonce (proxy.ts), so no other website or script can flip
 * it. Saved to ai-policy.json on this computer, never in the database (D20).
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  try {
    await loadModelOverrides()
    if (typeof body.keepLocal === 'boolean') {
      const r = await setKeepLocal(body.keepLocal)
      if (!r.ok) return NextResponse.json({ error: r.error, seats: r.seats }, { status: 409 })
      return NextResponse.json({ success: true, keepLocal: r.keepLocal })
    }
    // When your Claude plan runs out at night (Slice 4a-4, F1): off until this click turns it on.
    const fb = body.fallback as { on?: unknown; model?: unknown } | undefined
    if (fb && typeof fb === 'object' && typeof fb.on === 'boolean') {
      const r = await setFallback({ on: fb.on, model: typeof fb.model === 'string' ? fb.model : undefined })
      if (!r.ok) return NextResponse.json({ error: r.error }, { status: 409 })
      return NextResponse.json({ success: true, fallback: r.fallback })
    }
    if (Array.isArray(body.simpleAnswers)) {
      // Only models a seat really uses (Slice 4a-3, Advanced).
      const inUse = new Set(workingAgents().map(k => refToString(modelFor(k))))
      const asked = [...new Set(body.simpleAnswers.filter((m): m is string => typeof m === 'string' && inUse.has(m)))]
      updateAiPolicy({ simpleAnswers: asked })
      return NextResponse.json({ success: true, simpleAnswers: asked })
    }
    return NextResponse.json({ error: 'Nothing to change.' }, { status: 400 })
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 })
  }
}
