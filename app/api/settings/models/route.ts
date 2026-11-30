import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { AGENTS, AGENT_KEYS, refToString } from '@/lib/llm/models'
import { listSeats, setSeatModel, splitModelChoices } from '@/lib/company/seats'

/**
 * Save the per-agent model choices from Settings. Only known models, or a sane
 * model id on an AI set up in Settings → Your AI, are accepted. A pick that
 * matches the team-wide choice isn't stored, so switching the team's AI later
 * moves every agent that wasn't deliberately set apart. Each seat's pick is saved on
 * the seat (lib/company/seats.ts); the marketing agents stay in profiles.
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  try {
    const [{ data: profile }, seats] = await Promise.all([
      db().from('profiles').select('agent_models').eq('id', 1).single(),
      listSeats(),
    ])
    const split = splitModelChoices(
      body,
      (profile?.agent_models ?? {}) as Record<string, string>,
      seats.map(s => s.key),
      AGENT_KEYS.map(k => ({ key: k, defaultRef: refToString(AGENTS[k].model) })),
    )
    for (const s of seats) {
      if ((s.model ?? null) !== split.seats[s.key]) await setSeatModel(s.key, split.seats[s.key])
    }
    const { error } = await db().from('profiles').update({ agent_models: split.profile }).eq('id', 1)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ success: true, models: { ...split.profile, ...Object.fromEntries(Object.entries(split.seats).filter(([, v]) => v)) } })
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 })
  }
}
