import { NextResponse } from 'next/server'
import { recordMinute } from '@/lib/company/attention'

/**
 * The attention meter (Slice 4b-6): one minute in use, sent by components/shell/attention.tsx only
 * while the page is visible and the founder used the keyboard or pointer in the last minute.
 * It counts a minute and nothing else. It is never a visit: it records no founder event, so it
 * can't end automatic Away or mark a countdown as seen.
 */
export async function POST() {
  try {
    await recordMinute()
    return NextResponse.json({ ok: true })
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 })
  }
}
