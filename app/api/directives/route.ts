import { NextRequest, NextResponse } from 'next/server'
import { answerAsk, NotWaitingError } from '@/lib/engine/execs/chief-of-staff'
import { parseRanges, submitAsk } from '@/lib/company/router'
import { isTaskSeat, listSeats } from '@/lib/company/seats'
import { PausedError } from '@/lib/utils/jobs'
import { askPrice } from '@/lib/company/price'
import { applyModelSettings } from '@/lib/engine/execs/context'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * One ask from the founder, from the Ask bar. The Chief of Staff routes it in the background.
 * This route alone says the founder asked (origin 'founder'): nothing in the body can.
 * `exec`: a seat taking work. `threadId`: the ask this follows up. `pasted`: the character
 * ranges that were pasted (at most 20). `answers`: the id of an ask waiting for the founder's
 * answer; this text is that answer.
 */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({})) as { text?: unknown; exec?: unknown; answers?: unknown; threadId?: unknown; pasted?: unknown }
  const text = typeof body.text === 'string' ? body.text : ''
  const exec = typeof body.exec === 'string' && isTaskSeat(await listSeats(), body.exec) ? body.exec : null
  const pasted = parseRanges(body.pasted)
  if (!pasted) return NextResponse.json({ error: 'The pasted parts of this ask couldn’t be read. Send it again.' }, { status: 400 })
  const threadId = typeof body.threadId === 'string' && UUID.test(body.threadId) ? body.threadId : null
  if (typeof body.threadId === 'string' && body.threadId && !threadId) return NextResponse.json({ error: 'That conversation doesn’t exist any more' }, { status: 400 })
  try {
    // The call band the Ask bar showed, kept with the ask (read on the server, never from the body).
    await applyModelSettings()
    const price = await askPrice().catch(() => null)
    const id = typeof body.answers === 'string' && UUID.test(body.answers)
      ? await answerAsk(body.answers, text, exec, pasted)
      : await submitAsk({ text, origin: 'founder', exec, threadId, pasted, price })
    return NextResponse.json({ id })
  } catch (err) {
    const status = err instanceof PausedError ? 423 : err instanceof NotWaitingError ? 409 : 400
    return NextResponse.json({ error: (err as Error).message }, { status })
  }
}
