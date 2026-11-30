import { NextRequest, NextResponse } from 'next/server'
import { answerNeedsYou, NeedsYouError } from '@/lib/company/needs-you'
import { PausedError } from '@/lib/utils/jobs'

/**
 * The founder's answer to one item in Needs you: `{key, verb}` with verb approve | edit |
 * not_now | no | seen (`directiveId` too for edit; seen is Got it on a warning). A founder click: proxy.ts's local guard requires
 * this window's nonce. Text in the body is never used; a decision is read back from its brief.
 */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({})) as { key?: unknown; verb?: unknown; directiveId?: unknown }
  try {
    return NextResponse.json(await answerNeedsYou({ key: body.key, verb: body.verb, directiveId: body.directiveId }))
  } catch (err) {
    const status = err instanceof PausedError ? 423 : err instanceof NeedsYouError ? err.status : 400
    return NextResponse.json({ error: (err as Error).message }, { status })
  }
}
