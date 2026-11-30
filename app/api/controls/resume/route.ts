import { NextResponse } from 'next/server'
import { holdState, resume, toView } from '@/lib/company/controls'

/** The founder's click. Returns the new state for the header. */
export async function POST() {
  try {
    await resume()
    return NextResponse.json(toView(await holdState()))
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 })
  }
}
