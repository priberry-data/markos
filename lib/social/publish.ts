import { db } from '@/lib/db'
import { findPlaceholder } from '@/lib/engine/sources'
import { notify } from '@/lib/engine/store'
import { bootSafety, safetySweep } from '@/lib/company/boot'
import { nowMs } from '@/lib/utils/clock'
import { settingsHref } from '@/lib/ui/settings'
import { hrefFor } from '@/lib/ui/route-map'
import { outboxSettleItem } from '@/lib/company/outbox'

// Posting to X and LinkedIn — only ever what the founder approved.
//
// The founder's one-tap approval is the OK to go public; nothing an agent
// drafts is posted without it, and an AI rewrite of an approved piece sends it
// back to draft (lib/engine/items.ts). An approved piece goes out when its scheduled
// time arrives, if that platform is connected. If MarkOS isn't running at that
// time it goes out the next time it is, and the post records when it really
// went out — but never stale: an approval expires 7 days after the click, nothing
// posts more than 12 hours past its send time without a fresh click, and nothing
// posts while sends are held (Pause, Away, a restored backup). Those rules live in
// the claim (claim_post in the database), and boot applies them before the
// first tick (lib/company/boot.ts).

export type SocialPlatform = 'twitter' | 'linkedin'

interface TokenRow {
  platform: string
  access_token: string
  refresh_token: string | null
  token_expires_at: string | null
  platform_user_id: string | null
}

/**
 * A clear no: the post did not go out. `waits` (the connection, before anything was sent: not
 * connected, expired, or X's renewal couldn't run) keeps the approval, so it goes out once you
 * reconnect; anything else (the platform refused it with a 4xx, or the words can't go out) goes
 * back to drafts with the reason, and is never tried again by itself (review 4b).
 */
export class PostError extends Error {
  constructor(message: string, readonly reconnect = false, readonly waits = reconnect) {
    super(message)
    this.name = 'PostError'
  }
}

/**
 * The post request was sent and no clear answer came back (the connection dropped, or it timed
 * out). It may already be public, so it is never retried automatically: it could post twice.
 */
export class UnsurePostError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UnsurePostError'
  }
}

/** How long a platform gets to answer one request. A hung request never holds the queue. */
const REQUEST_TIMEOUT_MS = 60_000

/** The post request itself: any failure to get an answer means it may have gone out. */
async function sendPost(where: string, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
  } catch (err) {
    throw new UnsurePostError(`No clear answer from ${where} (${(err as Error).message}), so it may have gone out.`)
  }
}

/** A 5xx from the post request: the platform failed partway, so the post may have gone out. */
async function unsureOn5xx(where: string, res: Response): Promise<void> {
  if (res.status < 500) return
  const body = (await res.text().catch(() => '')).slice(0, 120)
  throw new UnsurePostError(`${where} answered with an error (${res.status}${body ? `: ${body}` : ''}), so it may have gone out.`)
}

const expiringAt = (row: Pick<TokenRow, 'token_expires_at'>, now: number) => !!row.token_expires_at && Date.parse(row.token_expires_at) < now + 60_000

/**
 * Why posts to this platform wait for you to reconnect, judged without the network, or null: not
 * connected, LinkedIn expired or missing your user id, X expired with nothing to renew it. The
 * publisher keeps those posts approved (they go out once you reconnect), and next-post.json skips
 * them, so one can't hide a later post on another platform from the hourly check (review 4b).
 */
export function reconnectReason(
  platform: string,
  row: Pick<TokenRow, 'token_expires_at' | 'refresh_token' | 'platform_user_id'> | null,
  now: number = nowMs(),
  env: Record<string, string | undefined> = process.env,
): string | null {
  if (!row) return `${platform === 'twitter' ? 'X' : 'LinkedIn'} isn't connected. Connect it in Settings.`
  const expiring = expiringAt(row, now)
  if (platform === 'linkedin' && expiring) return 'The LinkedIn connection expired. Reconnect it in Settings.'
  if (platform === 'linkedin' && !row.platform_user_id) return 'The LinkedIn connection is missing your user id. Reconnect it in Settings.'
  if (platform === 'twitter' && expiring && (!row.refresh_token || !env.TWITTER_CLIENT_ID || !env.TWITTER_CLIENT_SECRET)) return 'The X connection expired. Reconnect it in Settings.'
  return null
}

async function token(platform: SocialPlatform): Promise<TokenRow> {
  const { data } = await db().from('social_tokens').select('*').eq('platform', platform).maybeSingle()
  const why = reconnectReason(platform, (data as TokenRow | null) ?? null)
  if (why) throw new PostError(why, true)
  const row = data as TokenRow
  if (platform === 'twitter' && expiringAt(row, nowMs())) return refreshTwitter(row)
  return row
}

/** X access tokens last two hours; the refresh token keeps posting working overnight. */
async function refreshTwitter(row: TokenRow): Promise<TokenRow> {
  const id = process.env.TWITTER_CLIENT_ID
  const secret = process.env.TWITTER_CLIENT_SECRET
  if (!row.refresh_token || !id || !secret) throw new PostError('The X connection expired. Reconnect it in Settings.', true)
  // Before the post: nothing has gone out, so a failure here is safe to try again.
  const res = await fetch('https://api.twitter.com/2/oauth2/token', {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`,
    },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: row.refresh_token }),
  }).catch(err => { throw new PostError(`Couldn’t reach X to renew the connection (${(err as Error).message}). It will try again.`, false, true) })
  if (!res.ok) throw new PostError('The X connection expired. Reconnect it in Settings.', true)
  const t = await res.json() as { access_token: string; refresh_token?: string; expires_in?: number }
  const next = {
    ...row,
    access_token: t.access_token,
    refresh_token: t.refresh_token ?? row.refresh_token,
    token_expires_at: t.expires_in ? new Date(nowMs() + t.expires_in * 1000).toISOString() : null,
  }
  await db().from('social_tokens').update({
    access_token: next.access_token, refresh_token: next.refresh_token, token_expires_at: next.token_expires_at,
  }).eq('platform', 'twitter')
  return next
}

export async function postTo(platform: SocialPlatform, text: string): Promise<{ id: string; url: string | null }> {
  if (platform !== 'twitter' && platform !== 'linkedin') throw new PostError('Only X and LinkedIn posts can go out from MarkOS.')
  const gap = findPlaceholder(text)
  if (gap) throw new PostError(`The post still contains ${gap}.`)
  const t = await token(platform)

  if (platform === 'twitter') {
    if (text.length > 280) throw new PostError(`This post is ${text.length} characters; X allows 280. Shorten it first.`)
    const res = await sendPost('X', 'https://api.twitter.com/2/tweets', {
      method: 'POST',
      headers: { Authorization: `Bearer ${t.access_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    })
    await unsureOn5xx('X', res)
    if (res.status === 401) throw new PostError('X rejected the connection. Reconnect it in Settings.', true, false)
    if (!res.ok) throw new PostError(`X refused the post: ${(await res.text().catch(() => '')).slice(0, 200)}`)
    // X said yes: it is posted, even if the reply's body can't be read.
    const id = await res.json().then((j: { data?: { id?: string } }) => j?.data?.id ?? '', () => '')
    return { id, url: id ? `https://x.com/i/web/status/${id}` : null }
  }

  if (!t.platform_user_id) throw new PostError('The LinkedIn connection is missing your user id. Reconnect it in Settings.', true)
  const res = await sendPost('LinkedIn', 'https://api.linkedin.com/v2/ugcPosts', {
    method: 'POST',
    headers: { Authorization: `Bearer ${t.access_token}`, 'Content-Type': 'application/json', 'X-Restli-Protocol-Version': '2.0.0' },
    body: JSON.stringify({
      author: `urn:li:person:${t.platform_user_id}`,
      lifecycleState: 'PUBLISHED',
      specificContent: { 'com.linkedin.ugc.ShareContent': { shareCommentary: { text }, shareMediaCategory: 'NONE' } },
      visibility: { 'com.linkedin.ugc.MemberNetworkVisibility': 'PUBLIC' },
    }),
  })
  await unsureOn5xx('LinkedIn', res)
  if (res.status === 401) throw new PostError('LinkedIn rejected the connection. Reconnect it in Settings.', true, false)
  if (!res.ok) throw new PostError(`LinkedIn refused the post: ${(await res.text().catch(() => '')).slice(0, 200)}`)
  const id = res.headers.get('x-restli-id') ?? ''
  return { id, url: id ? `https://www.linkedin.com/feed/update/${id}` : null }
}

/** The text that goes out: the body, with hashtags if the piece has them and they aren't already in it. */
export function postText(item: { body: string | null; hashtags?: string[] | null }): string {
  const body = (item.body ?? '').trim()
  const tags = (item.hashtags ?? []).map(h => (h.startsWith('#') ? h : `#${h}`)).filter(h => !body.includes(h))
  return tags.length ? `${body}\n\n${tags.join(' ')}` : body
}

/** A row exactly as its claim returned it (approved -> posting). */
interface ClaimedPost {
  id: string
  product_id: string
  platform: string
  title: string | null
  body: string | null
  hashtags: string[] | null
  performance_json: unknown
}

/**
 * Claim one due post for sending, under the publisher's rules: due now and at most 12 hours
 * late, approved less than 7 days ago, not held, not posted, no Pause or Away. Returns the
 * claimed row, whose words and platform are what goes out, or null. The publisher is the only
 * thing that posts: there is no Post now route (nothing in MarkOS called it), so the claim's
 * any-send-time mode (p_due = false) is never used.
 */
async function claimPost(id: string): Promise<ClaimedPost | null> {
  const { data, error } = await db().rpc('claim_post', { p_id: id, p_now: new Date(nowMs()).toISOString(), p_due: true })
  if (error) throw new Error(`Could not claim a post: ${error.message}`)
  return ((data ?? []) as ClaimedPost[])[0] ?? null
}

/**
 * Post a claimed row and record what happened.
 * - Posted: the row says so, with the exact text that went out.
 * - Refused (PostError): nothing went out. Back to drafts with the reason (review 4b: nothing is
 *   retried by itself), except a post waiting on the connection (not connected, expired, X's
 *   renewal couldn't run, nothing sent), which keeps its approval and goes out once you
 *   reconnect. Only if it is still going out: a reject while the post was in flight wins.
 *   approved_at is left alone: a failure never makes an approval younger.
 * - A 5xx from the post request counts as unsure, like a timeout: it may have gone out.
 * - Unsure (the request went out and no clear answer came back): back to draft for the founder
 *   to check, never retried automatically (it could post twice), as after a crash
 *   (lib/utils/recover-runs.ts).
 */
async function postClaimed(item: ClaimedPost): Promise<{ posted: true; url: string | null } | { posted: false; error: Error }> {
  const supabase = db()
  const text = postText(item)
  try {
    const result = await postTo(item.platform as SocialPlatform, text)
    // The outbox row claim_post wrote (Slice 4b-3): it went out.
    await outboxSettleItem('post', item.id, 'sent')
    const at = new Date(nowMs()).toISOString()
    await supabase.from('content_items').update({
      status: 'posted', published_at: at, updated_at: at,
      performance_json: { ...(item.performance_json as object ?? {}), post_id: result.id, post_url: result.url, posted_text: text },
    }).eq('id', item.id)
    return { posted: true, url: result.url }
  } catch (err) {
    const error = err as Error
    const performance_json = { ...(item.performance_json as object ?? {}), last_error: error.message, last_error_at: new Date(nowMs()).toISOString() }
    if (err instanceof PostError) {
      await outboxSettleItem('post', item.id, 'failed')
      // Nothing went out. Waiting on the connection keeps the approval (it goes out once you
      // reconnect); a refusal goes back to drafts with the reason, never tried again by itself.
      await supabase.from('content_items').update(err.waits
        ? { status: 'approved', performance_json }
        : { status: 'draft', edited: true, performance_json, rejected_reason: `Not posted: ${error.message}` },
      ).eq('id', item.id).eq('status', 'posting')
      await notify(item.product_id, {
        type: 'post_failed', title: `Couldn’t post “${item.title ?? 'a post'}”`,
        message: err.waits ? error.message : `${error.message} It is back in drafts.`,
        actionUrl: err.reconnect ? settingsHref('connections') : hrefFor('content'),
      })
    } else {
      // No clear answer: unsure in the outbox; the notice below is its Needs-you item.
      await outboxSettleItem('post', item.id, 'unsure')
      await supabase.from('content_items').update({
        status: 'draft', edited: true, performance_json,
        rejected_reason: `This may have gone out: ${error.message} Check ${item.platform === 'twitter' ? 'X' : 'LinkedIn'} before approving it again.`,
      }).eq('id', item.id).eq('status', 'posting')
      await notify(item.product_id, {
        type: 'post_failed', title: `“${item.title ?? 'A post'}” may have gone out`, actionUrl: hrefFor('content'),
        message: `${error.message} It is back in drafts and won’t be posted again by itself: check ${item.platform === 'twitter' ? 'X' : 'LinkedIn'} first.`,
      })
    }
    return { posted: false, error }
  }
}

/** Post every approved piece whose time has come, on connected platforms. */
export async function publishDue(): Promise<{ posted: number; failed: number }> {
  const supabase = db()
  const { data: tokens } = await supabase.from('social_tokens').select('platform')
  const connected = (tokens ?? []).map(t => t.platform as string).filter(p => p === 'twitter' || p === 'linkedin')
  if (connected.length === 0) return { posted: 0, failed: 0 }

  // The same bounds as the claim, so a stale row never even looks due. The claim decides,
  // and what goes out comes from the row the claim returns, never from this list.
  const t = nowMs()
  const iso = (ms: number) => new Date(ms).toISOString()
  const { data: due } = await supabase.from('content_items')
    .select('id')
    .eq('status', 'approved').in('platform', connected).is('published_at', null).is('held_reason', null)
    .gt('approved_at', iso(t - APPROVAL_TTL_MS)).lte('scheduled_at', iso(t)).gte('scheduled_at', iso(t - LATE_LIMIT_MS))
    .order('scheduled_at').limit(10)

  let posted = 0
  let failed = 0
  for (const candidate of due ?? []) {
    // Claim it first, so two tickers can never post the same piece twice, and so every
    // rule (expiry, lateness, Pause, Away, held) is checked again at this instant.
    const item = await claimPost(candidate.id as string)
    if (!item) continue
    const outcome = await postClaimed(item)
    if (outcome.posted) { posted++; continue }
    failed++
    if (outcome.error instanceof PostError && outcome.error.reconnect) break   // the rest would fail the same way
  }
  return { posted, failed }
}

export const APPROVAL_TTL_MS = 7 * 86400_000
export const LATE_LIMIT_MS = 12 * 3600_000

let ticker: NodeJS.Timeout | null = null
let bootDone = false

/**
 * One publisher tick: the safety sweep (expiry, Away holds, a restore marker), then due
 * posts. If boot safety hasn't succeeded yet, it is retried first, and nothing posts
 * until it does: fail closed.
 */
export async function publisherTick(): Promise<void> {
  if (!bootDone) {
    await bootSafety(new Date(nowMs()))
    bootDone = true
  } else {
    await safetySweep(new Date(nowMs()))
  }
  await publishDue()
  // When the next post is due, for the hourly post check (Slice 4b-3); also marks that a tick ran.
  const { writeNextPost } = await import('./next-post')
  await writeNextPost()
}

/**
 * Started once with the server, after run recovery: applies expiry and the holds BEFORE
 * the first tick (A6.3: a machine left off for two weeks posts nothing stale when it wakes),
 * then checks for due posts every five minutes.
 */
export async function startPublisher(): Promise<void> {
  if (ticker) return
  try {
    await bootSafety(new Date(nowMs()))
    bootDone = true
  } catch (err) {
    // Nothing posts until a tick manages it (publisherTick retries boot safety first).
    console.error('[publisher] boot safety failed; nothing will post until it succeeds:', err)
  }
  const tick = () => publisherTick().catch(err => console.error('[publisher]', err))
  ticker = setInterval(tick, 5 * 60_000)
  ticker.unref?.()
  setTimeout(tick, 30_000).unref?.()
}
