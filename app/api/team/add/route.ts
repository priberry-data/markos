import { NextResponse } from 'next/server'
import { addRoleStates, proposeTemplate } from '@/lib/company/hiring'
import { templateFor } from '@/lib/company/templates'
import { PausedError } from '@/lib/utils/jobs'

/**
 * "Make the card" on "+ Add a role" (Slice 6a-3): a founder click (proxy.ts's nonce guard stands in
 * front of every /api route). It makes a hire proposal, a card in Needs you; it adds no seat. Only
 * the five fixed role keys are taken; anything else is refused.
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { key?: unknown }
  const key = typeof body.key === 'string' ? body.key : ''
  const t = templateFor(key)
  if (!t) return NextResponse.json({ error: 'That isn’t a role you can add.' }, { status: 400 })
  if (t.planned) return NextResponse.json({ error: 'That role is planned for a later release.' }, { status: 400 })
  try {
    const id = await proposeTemplate(t.key)
    if (id) return NextResponse.json({ ok: true, made: true })
    return NextResponse.json({ ok: true, made: false, state: (await addRoleStates())[t.key] })
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: err instanceof PausedError ? 423 : 409 })
  }
}
