import { NextResponse } from 'next/server'
import { waitLine } from '@/lib/company/wakes'

// The Ask thread's waiting line (Slice 4b-2): what the job on this computer is, and about how
// long it has left, for the parts of one ask (?keys=directive:<id>,task:<id>,...). Reads only.
const KEY = /^(directive|task):[0-9a-f-]{36}$/

export async function GET(req: Request) {
  const keys = (new URL(req.url).searchParams.get('keys') ?? '').split(',').filter(k => KEY.test(k)).slice(0, 50)
  if (!keys.length) return NextResponse.json({ line: null })
  return NextResponse.json({ line: await waitLine(keys) })
}
