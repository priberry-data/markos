import { NextResponse } from 'next/server'
import { CalendarInputError, addCalendarEvent, removeCalendarEvent } from '@/lib/company/calendar-file'

/**
 * Events you type (Slice 7c-1, D106). POST: "Make a calendar file" on a calendar gap card, with
 * your title, start and length; DELETE: Remove in Settings → Calendar. Both are changes, so both
 * need the MarkOS window's nonce (proxy.ts): a founder click only. No AI call.
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  try {
    const id = await addCalendarEvent({ title: body.title, startsAt: body.startsAt, minutes: body.minutes, gapId: body.gapId })
    return NextResponse.json({ success: true, id, download: `/api/calendar/file?event=typed:${id}` })
  } catch (err) {
    if (err instanceof CalendarInputError) return NextResponse.json({ error: err.message }, { status: 400 })
    return NextResponse.json({ error: (err as Error).message }, { status: 500 })
  }
}

export async function DELETE(req: Request) {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  try {
    const removed = typeof body.id === 'string' ? await removeCalendarEvent(body.id) : false
    if (!removed) return NextResponse.json({ error: 'That event was already removed.' }, { status: 404 })
    return NextResponse.json({ success: true })
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 })
  }
}
