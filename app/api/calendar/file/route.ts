import { NextResponse } from 'next/server'
import { calendarDownload } from '@/lib/company/calendar-file'

/**
 * A calendar file to download (Slice 7c-1, D106): ?event=privacy:<id>, trial:<role> or typed:<id>
 * for one date ("Add to calendar"), or ?event=all for the combined file. A read only: it builds the
 * file from the database and writes nothing. Only the MarkOS window on this computer can ask
 * (proxy.ts refuses another host name). No feed: the file subscribes to nothing.
 */
export async function GET(req: Request) {
  const ref = new URL(req.url).searchParams.get('event') ?? ''
  try {
    const file = await calendarDownload(ref)
    if (!file) return NextResponse.json({ error: 'That date isn’t in MarkOS any more.' }, { status: 404 })
    return new NextResponse(file.text, {
      headers: {
        'Content-Type': 'text/calendar; charset=utf-8',
        'Content-Disposition': `attachment; filename="${file.name}"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 })
  }
}
