import { NextResponse } from 'next/server'
import { holdState, toView } from '@/lib/company/controls'

/** Pause and Away, for the header. */
export async function GET() {
  try {
    return NextResponse.json(toView(await holdState()))
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 })
  }
}
