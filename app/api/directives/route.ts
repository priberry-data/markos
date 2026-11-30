import { NextRequest, NextResponse } from 'next/server'
import { answerAsk, NotWaitingError, submitDirective } from '@/lib/engine/execs/chief-of-staff'
import { EXEC_KEYS, type ExecKey } from '@/lib/engine/schemas'
import { PausedError } from '@/lib/utils/jobs'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * One instruction from the founder. The Chief of Staff routes it in the background.
 * `answers`: the id of an ask waiting for the founder's answer; this text is that answer.
 */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({})) as { text?: string; exec?: string; answers?: unknown }
  const exec = body.exec && (EXEC_KEYS as readonly string[]).includes(body.exec) ? (body.exec as ExecKey) : null
  try {
    const id = typeof body.answers === 'string' && UUID.test(body.answers)
      ? await answerAsk(body.answers, body.text ?? '', exec)
      : await submitDirective(body.text ?? '', exec)
    return NextResponse.json({ id })
  } catch (err) {
    const status = err instanceof PausedError ? 423 : err instanceof NotWaitingError ? 409 : 400
    return NextResponse.json({ error: (err as Error).message }, { status })
  }
}
