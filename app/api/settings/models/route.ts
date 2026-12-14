import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { AGENTS, AGENT_KEYS, modelFor, parseRef, refToString } from '@/lib/llm/models'
import { ENGINEER_CLAUDE_ONLY, SeatModelRefused, TripError, clearTrip, listSeats, loadModelOverrides, setSeatModel, splitModelChoices } from '@/lib/company/seats'
import { answerSeatHealth } from '@/lib/company/decisions'
import { CapReached } from '@/lib/company/call'
import { customerProviderLine } from '@/lib/ui/settings'
import { ENGINEER_KEY } from '@/lib/engine/schemas'

/**
 * Save the per-agent model choices from Settings. Only known models, or a sane
 * model id on an AI set up in Settings → Your AI, are accepted. A pick that
 * matches the team-wide choice isn't stored, so switching the team's AI later
 * moves every agent that wasn't deliberately set apart. Each seat's pick is saved on
 * the seat (lib/company/seats.ts); the marketing agents stay in profiles.
 *
 * { clearTrip: seat } is Turn it back on (Slice 4b-4), from Settings or the health card: the
 * full-size Test runs on the seat's model first, and a failing Test leaves the seat off (409).
 * Paused refuses it (423), like every AI call.
 *
 * Moving the Customer team to another provider sends the customers' emails there (FINAL A5), so it
 * needs its own click: { confirmCustomerProvider: true }, else 409 with the words to show.
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  if (typeof body.clearTrip === 'string') {
    try {
      const seat = body.clearTrip
      const cleared = await clearTrip(seat)
      await answerSeatHealth(seat)
      return NextResponse.json({ success: true, cleared })
    } catch (err) {
      if (err instanceof CapReached && err.cap === 'paused') return NextResponse.json({ error: 'Paused. Resume to run the Test.' }, { status: 423 })
      if (err instanceof TripError) return NextResponse.json({ error: err.message }, { status: 409 })
      return NextResponse.json({ error: (err as Error).message }, { status: 500 })
    }
  }
  try {
    await loadModelOverrides()
    const cx = typeof body.cx === 'string' ? parseRef(body.cx) : null
    if (cx && cx.provider !== modelFor('cx').provider && body.confirmCustomerProvider !== true) {
      return NextResponse.json({ error: customerProviderLine(cx.provider), confirm: 'cx' }, { status: 409 })
    }
    const [{ data: profile }, seats] = await Promise.all([
      db().from('profiles').select('agent_models').eq('id', 1).single(),
      listSeats(),
    ])
    const split = splitModelChoices(
      body,
      (profile?.agent_models ?? {}) as Record<string, string>,
      seats.map(s => s.key),
      AGENT_KEYS.map(k => ({ key: k, defaultRef: refToString(AGENTS[k].model) })),
      Object.fromEntries(seats.map(s => [s.key, s.runs_as])),
    )
    // Refused before anything is saved, so a refused pick never leaves half a form saved (7c-2).
    const engineer = split.seats[ENGINEER_KEY]
    if (typeof engineer === 'string' && !engineer.startsWith('claude-code:')) return NextResponse.json({ error: ENGINEER_CLAUDE_ONLY }, { status: 400 })
    for (const s of seats) {
      // A hired seat with no field of its own in the form is left as it is (6a-2).
      if (!Object.hasOwn(split.seats, s.key)) continue
      if ((s.model ?? null) !== split.seats[s.key]) await setSeatModel(s.key, split.seats[s.key])
    }
    const { error } = await db().from('profiles').update({ agent_models: split.profile }).eq('id', 1)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ success: true, models: { ...split.profile, ...Object.fromEntries(Object.entries(split.seats).filter(([, v]) => v)) } })
  } catch (err) {
    if (err instanceof SeatModelRefused) return NextResponse.json({ error: err.message }, { status: 400 })
    return NextResponse.json({ error: (err as Error).message }, { status: 500 })
  }
}

