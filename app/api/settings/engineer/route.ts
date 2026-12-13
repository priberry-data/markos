import { NextResponse } from 'next/server'
import { db } from '@/lib/db'

/**
 * Settings → AI Engineer (Slice 7b-3, D98): "Say in each pull request that an AI prepared it", off
 * unless you tick it. 7b-4 (D100), Windows: { distro } picks the WSL2 distro it runs in, checked
 * here: it must be listed by wsl.exe as WSL2, and its home folder is read from inside it. A founder
 * click behind the window's nonce (proxy.ts), like every change.
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { saysAi?: unknown; distro?: unknown }
  if (typeof body.distro === 'string') return pickDistro(body.distro)
  if (typeof body.saysAi !== 'boolean') return NextResponse.json({ error: 'Nothing to change.' }, { status: 400 })
  const { error } = await db().from('profiles').update({ engineer_says_ai: body.saysAi }).eq('id', 1)
  if (error) return NextResponse.json({ error: 'MarkOS couldn’t save that. Try again.' }, { status: 500 })
  return NextResponse.json({ success: true })
}

/** Picks the WSL2 distro (Windows only): listed as WSL2 now, with a home folder inside it. */
async function pickDistro(distro: string) {
  const w = await import('@/lib/engineer/wsl')
  if (!w.viaWsl()) return NextResponse.json({ error: 'Only on Windows.' }, { status: 400 })
  const list = await w.listDistros()
  if (list.problem) return NextResponse.json({ error: list.problem }, { status: 400 })
  const d = list.distros.find(x => x.name === distro)
  if (!d) return NextResponse.json({ error: 'That distro isn’t installed.' }, { status: 400 })
  if (d.version !== 2) return NextResponse.json({ error: `${d.name} ${w.NEEDS_WSL2}.` }, { status: 400 })
  const home = await w.linuxHome(d.name)
  if (!home) return NextResponse.json({ error: `MarkOS couldn’t read the home folder inside ${d.name}.` }, { status: 400 })
  w.saveWslChoice({ distro: d.name, home })
  w.forgetWslTools()
  // Review 7b-4, S3: the last probe was for the old distro (ensureProbe also keys it by distro).
  ;(await import('@/lib/engineer/sandbox')).forgetProbe()
  return NextResponse.json({ success: true })
}
