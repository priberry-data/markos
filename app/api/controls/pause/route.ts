import { NextResponse } from 'next/server'
import { holdState, pause, toView } from '@/lib/company/controls'

/** The founder's click. Returns the new state for the header. */
export async function POST() {
  try {
    await pause()
    return NextResponse.json(toView(await holdState()))
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 })
  }
}
