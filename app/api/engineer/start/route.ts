import { NextResponse } from 'next/server'
import { assertNotPaused } from '@/lib/company/controls'

/**
 * The one Start route for the AI Engineer (Slice 7b-2, D93): every way work reaches it is a founder
 * click here, behind the nonce (proxy.ts guards every change; the night's local token doesn't
 * reach this path). The only caller of lib/engineer/sources.ts (tests/company/authority.test.ts).
 *   { source: 'ask', changeId, productId? }   Start on "The AI Engineer can try this" (7b-3: the card's product pick)
 *   { source: 'gap', gapId }             "Have the AI Engineer try it" on a write_code gap card
 *   { source: 'issue', issueId, words, page, expected }   "Ask the AI Engineer" on an issue
 *   { source: 'suggestion', changeId, productId? }   Start on "Engineering suggests a code change"
 * Starting queues the change; a run takes it on Run now or as the night's last step.
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const str = (k: string) => (typeof body[k] === 'string' ? (body[k] as string) : '')
  try {
    await assertNotPaused()
    const s = await import('@/lib/engineer/sources')
    const started = body.source === 'ask' ? await s.fromAsk(str('changeId'), str('productId') || undefined)
      : body.source === 'gap' ? await s.fromGap(str('gapId'))
      : body.source === 'issue' ? await s.fromIssue(str('issueId'), { words: body.words, page: body.page, expected: body.expected, pasted: body.pasted })
      : body.source === 'suggestion' ? await s.fromSuggestion(str('changeId'), str('productId') || undefined)
      : null
    if (!started) return NextResponse.json({ error: 'Say ask, gap, issue or suggestion.' }, { status: 400 })
    if (!started.ok) return NextResponse.json({ error: started.reason }, { status: 409 })
    return NextResponse.json({ ok: true, changeId: started.changeId })
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 409 })
  }
}
