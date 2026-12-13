import { NextResponse } from 'next/server'
import { assertNotPaused } from '@/lib/company/controls'

/**
 * One AI Engineer change's buttons (Slice 7b-2, D99, D104): founder clicks behind the nonce.
 *   run-now  runs this change if it is queued (a scheduler wake, ranked below your asks), else the oldest queued
 *   stop     stops its round and tests now; the change ends Couldn't do it with its copy kept
 *   no       removes its copy and ends it Declined (a waiting card, a queued change or a finished one)
 *   start-again  a change whose copy was removed after 30 days goes back to the queue (review 7b-4, S8)
 *   see      what "See the change" shows: the files and the change as text, read from the copy
 *   open-pr  Open pull request on a ready change (7b-3, D97): the only caller of openPullRequest
 *            (tests/company/outbox-paths.test.ts). { includeNote: true } puts the AI Engineer's
 *            note in it, only when you ticked "Include its note". { readIt } is the "I read it" typed on
 *            a change to MarkOS's own core (review 7b-3, S1); openPullRequest checks it.
 * There is no merge action: you merge on GitHub.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const body = (await req.json().catch(() => ({}))) as { action?: string; includeNote?: unknown; readIt?: unknown }
  try {
    const m = await import('@/lib/engineer/actions')
    if (body.action === 'run-now') {
      await assertNotPaused()
      const r = await m.runNowClick(id)
      return r.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: r.reason }, { status: 409 })
    }
    if (body.action === 'stop') return NextResponse.json({ ok: true, stopped: await m.stopClick(id) })
    if (body.action === 'start-again') {
      const r = await m.startAgainClick(id)
      return r.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: r.reason }, { status: 409 })
    }
    if (body.action === 'no') {
      const r = await m.declineClick(id)
      return r.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: r.reason }, { status: 409 })
    }
    if (body.action === 'see') {
      const seen = await m.seeChange(id)
      return seen ? NextResponse.json(seen) : NextResponse.json({ error: 'That change isn’t here.' }, { status: 404 })
    }
    if (body.action === 'open-pr') {
      const { openPullRequest } = await import('@/lib/engineer/open-pr')
      const r = await openPullRequest(id, { includeNote: body.includeNote === true, readIt: body.readIt })
      return r.ok ? NextResponse.json({ ok: true, number: r.number, url: r.url }) : NextResponse.json({ error: r.reason }, { status: 409 })
    }
    return NextResponse.json({ error: 'Say run-now, stop, no, see, open-pr or start-again.' }, { status: 400 })
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 409 })
  }
}
