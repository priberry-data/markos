import { NextResponse } from 'next/server'
import { SupportError, editDraft, eraseSender, fileBug, markHandled, noteMailOpened, notSentYet, pasteMessage, sortByHand, ERASED_TEXT } from '@/lib/company/support/actions'
import { nextToTriage } from '@/lib/company/support/messages'
import { triageMessage } from '@/lib/company/support/triage'
import { isSeatOff } from '@/lib/company/seat-of'
import { SET_ASIDE_FOLLOW_UP } from '@/lib/company/support/clean-in'

/**
 * Support's founder clicks (Slice 6b-1): Paste an email, Send from my mail app (noted only),
 * "Yes, done", "Not yet", "I'll handle it", Edit, File as a bug and Erase. Like every change, they
 * need the MarkOS window's nonce (proxy.ts). Nothing here sends an email: a reply leaves from your
 * own mail app. An error is code's own words, never the message's.
 */
const str = (v: unknown, max = 200_000) => (typeof v === 'string' ? v.slice(0, max) : '')

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const id = str(body.id, 64)
  try {
    switch (body.action) {
      case 'paste': {
        const productId = str(body.productId, 64)
        const r = await pasteMessage(productId, { from: str(body.from, 320), subject: str(body.subject, 300), text: str(body.text) })
        if (r.state === 'duplicate') return NextResponse.json({ ok: true, text: 'That email is already here.' })
        if (r.state === 'empty') return NextResponse.json({ error: 'There was no text to keep.' }, { status: 400 })
        if (r.state === 'erased') return NextResponse.json({ ok: true, text: 'Not kept: you erased this sender, and this email is from before that.' })
        if (r.state === 'set_aside') return NextResponse.json({ ok: true, text: r.reason === SET_ASIDE_FOLLOW_UP ? 'Kept and set aside: it follows an earlier email from this sender in the same thread today.' : 'Kept and set aside: it looks like a newsletter or automatic mail.' })
        // Your paste is the click: this one message is sorted now, inside Support's daily cap,
        // its limit and the caps. Refused (Paused, off, at the cap) means it waits for the next pass.
        const kept = r.id as string
        try {
          if ((await nextToTriage(productId)).includes(kept)) {
            // Another pass may hold it (the night or the 15-minute read): then it is sorted there.
            if ((await triageMessage(kept)).state === 'triaged') return NextResponse.json({ ok: true, text: 'Sorted. The draft is below for you to read.' })
          }
        } catch (err) {
          if (!isSeatOff(err)) return NextResponse.json({ ok: true, text: 'Kept. Support couldn’t sort it just now; it tries again tonight.' })
        }
        return NextResponse.json({ ok: true, text: 'Kept. Support sorts it on the next pass.' })
      }
      case 'opened': await noteMailOpened(id); return NextResponse.json({ ok: true })
      case 'sent': await markHandled(id, 'sent'); return NextResponse.json({ ok: true })
      case 'self': await markHandled(id, 'self'); return NextResponse.json({ ok: true })
      case 'notyet': await notSentYet(id); return NextResponse.json({ ok: true })
      case 'sort': await sortByHand(id); return NextResponse.json({ ok: true, text: 'Back in line: Support sorts it on the next pass.' })
      case 'edit': await editDraft(id, { subject: str(body.subject, 400), body: str(body.body, 40_000) }); return NextResponse.json({ ok: true })
      case 'bug': return NextResponse.json({ ok: true, issueId: await fileBug(id, { title: str(body.title, 400), category: str(body.category, 80), page: str(body.page, 80) }) })
      case 'erase': {
        const n = await eraseSender(str(body.productId, 64), str(body.from, 320))
        return NextResponse.json({ ok: true, text: `Erased ${n} message${n === 1 ? '' : 's'}. ${ERASED_TEXT}` })
      }
      default: return NextResponse.json({ error: 'Nothing to change.' }, { status: 400 })
    }
  } catch (err) {
    if (err instanceof SupportError) return NextResponse.json({ error: err.message }, { status: 400 })
    return NextResponse.json({ error: 'MarkOS couldn’t do that. Try again.' }, { status: 500 })
  }
}
