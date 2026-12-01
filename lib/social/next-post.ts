// next-post.json (Slice 4b-3, F6): what the hourly post check (scripts/markos.mjs publish) reads
// so it can exit without starting anything when nothing is due. Written after every publisher
// tick and every approval, in this install's support folder. It holds a time and a yes/no only:
// never a post's words, platform or id.
import fs from 'node:fs'
import path from 'node:path'
import { db } from '@/lib/db'
import { nowMs } from '@/lib/utils/clock'
import { supportDir } from '@/lib/utils/app-dirs'

export const NEXT_POST_FILE = 'next-post.json'
export interface NextPost { next_due_at: string | null; held: boolean; at: string }

/**
 * The earliest approved post that could go out now (the claim still decides), and whether sends
 * are held. A platform waiting for you to reconnect (not connected, expired: publish.ts
 * reconnectReason) is skipped, so its posts can't hide a later post on another platform.
 */
export async function nextPost(at: number = nowMs()): Promise<NextPost> {
  const { APPROVAL_TTL_MS, LATE_LIMIT_MS, reconnectReason } = await import('./publish')
  const iso = (ms: number) => new Date(ms).toISOString()
  const { data: tokens } = await db().from('social_tokens').select('platform, token_expires_at, refresh_token, platform_user_id')
  const connected = (tokens ?? [])
    .filter(t => (t.platform === 'twitter' || t.platform === 'linkedin') && reconnectReason(t.platform as string, t as { token_expires_at: string | null; refresh_token: string | null; platform_user_id: string | null }, at) === null)
    .map(t => t.platform as string)
  let next: string | null = null
  if (connected.length) {
    const { data } = await db().from('content_items').select('scheduled_at')
      .eq('status', 'approved').in('platform', connected).is('published_at', null).is('held_reason', null)
      .gt('approved_at', iso(at - APPROVAL_TTL_MS)).gte('scheduled_at', iso(at - LATE_LIMIT_MS))
      .order('scheduled_at').limit(1)
    next = (data?.[0]?.scheduled_at as string | null | undefined) ?? null
  }
  const { data: hold } = await db().rpc('company_hold', { p_now: iso(at) })
  return { next_due_at: next, held: hold != null, at: iso(at) }
}

/** Writes next-post.json. Never throws: the hourly check then starts MarkOS, as it would without it. */
export async function writeNextPost(at: number = nowMs()): Promise<void> {
  try {
    const dir = supportDir()
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, NEXT_POST_FILE)
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(await nextPost(at)) + '\n')
    fs.renameSync(`${file}.tmp`, file)
  } catch (err) {
    console.error('[publisher] could not write next-post.json:', (err as Error).message)
  }
}

/** Rewrites next-post.json only when it still says sends are held (a visit ended an automatic Away). */
export async function refreshIfHeld(): Promise<void> {
  try {
    const raw = fs.readFileSync(path.join(supportDir(), NEXT_POST_FILE), 'utf8')
    if ((JSON.parse(raw) as Partial<NextPost>).held !== true) return
  } catch { return }
  await writeNextPost()
}
