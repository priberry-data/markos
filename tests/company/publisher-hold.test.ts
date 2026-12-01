import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '@/lib/db'
import { bootSafety, restoredMarkerPath } from '@/lib/company/boot'
import { pause, recordFounderVisit, release, resume, setAway } from '@/lib/company/controls'
import { publishDue } from '@/lib/social/publish'
import { setClockForTests } from '@/lib/utils/clock'
import { resetControls } from './controls-helpers'
import { readSource } from '../source'

// The publisher's hold (design A6.2 and A6.3): an approval lasts 7 days, nothing posts more
// than 12 hours late without a fresh click, a hold beats any send time, and a computer left
// off for two weeks posts nothing stale when it wakes.

const H = 3600_000
const DAY = 24 * H
let productId = ''
let savedTokens: unknown[] = []
const posted: string[] = []
const realFetch = globalThis.fetch

beforeAll(async () => {
  const { data: tokens } = await db().from('social_tokens').select('*')
  savedTokens = tokens ?? []
  await db().from('social_tokens').delete().neq('platform', '')
  await db().from('social_tokens').insert({ platform: 'twitter', access_token: 'tok', platform_user_id: '1' })
  const { data, error } = await db().from('products').insert({ name: 'TEST: publisher hold', url: 'https://hold.example.test', night_enabled: false }).select('id').single()
  if (error) throw error
  productId = data.id
})

beforeEach(async () => {
  await resetControls()
  await visit(Date.now() - 60_000)
  stubX()
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await resetControls()
  fs.rmSync(restoredMarkerPath(), { force: true })
  await db().from('content_items').delete().eq('product_id', productId)
  await db().from('notifications').delete().eq('product_id', productId)
})

afterAll(async () => {
  await db().from('products').delete().eq('id', productId)
  await db().from('social_tokens').delete().neq('platform', '')
  if (savedTokens.length) await db().from('social_tokens').insert(savedTokens)
})

/** Fake X only; the local database goes through untouched. */
function stubX(status = 200) {
  posted.length = 0
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    if (!url.startsWith('https://api.twitter.com') && !url.startsWith('https://api.linkedin.com')) return realFetch(input, init)
    posted.push(url)
    return new Response(JSON.stringify({ data: { id: '777' } }), { status })
  })
}

async function visit(ms: number) {
  await db().from('founder_events').insert({ kind: 'visit', at: new Date(ms).toISOString() })
}

async function item(fields: Record<string, unknown> = {}) {
  const { data, error } = await db().from('content_items').insert({
    product_id: productId, platform: 'twitter', title: 't', body: 'Hello', status: 'approved',
    scheduled_at: new Date(Date.now() - 60_000).toISOString(), ...fields,
  }).select('id').single()
  if (error) throw error
  return data.id as string
}

const row = async (id: string) =>
  (await db().from('content_items').select('status, approved_at, held_reason, rejected_reason, edited').eq('id', id).single()).data!

describe('approval time', () => {
  it('is stamped when a draft is approved, cleared when it leaves, and fresh on a second approval', async () => {
    const id = await item({ status: 'draft' })
    expect((await row(id)).approved_at).toBeNull()
    await db().from('content_items').update({ status: 'approved' }).eq('id', id)
    const first = (await row(id)).approved_at
    expect(first).not.toBeNull()
    await db().from('content_items').update({ status: 'draft' }).eq('id', id)
    expect((await row(id)).approved_at).toBeNull()
    await new Promise(r => setTimeout(r, 20))
    await db().from('content_items').update({ status: 'approved' }).eq('id', id)
    expect(Date.parse((await row(id)).approved_at)).toBeGreaterThan(Date.parse(first))
  })
})

describe('the claim', () => {
  it('posts a fresh approval that is due', async () => {
    await item()
    expect(await publishDue()).toEqual({ posted: 1, failed: 0 })
  })

  it('does not post an approval 8 days old', async () => {
    const id = await item({ approved_at: new Date(Date.now() - 8 * DAY).toISOString() })
    expect(await publishDue()).toEqual({ posted: 0, failed: 0 })
    expect(posted).toEqual([])
    expect((await row(id)).status).toBe('approved')
  })

  it('does not post a send time 13 hours past', async () => {
    await item({ scheduled_at: new Date(Date.now() - 13 * H).toISOString(), approved_at: new Date(Date.now() - DAY).toISOString() })
    expect(await publishDue()).toEqual({ posted: 0, failed: 0 })
    expect(posted).toEqual([])
  })

  it('does not post a send time 13 hours past even when the click came after it', async () => {
    const id = await item({ scheduled_at: new Date(Date.now() - 13 * H).toISOString(), approved_at: new Date(Date.now() - H).toISOString() })
    expect(await publishDue()).toEqual({ posted: 0, failed: 0 })
    expect((await row(id)).status).toBe('approved')
  })

  it('the claim itself refuses each stale or held row, and leaves it approved', async () => {
    // claim_post, the publisher's own claim (claim_due_post is gone, review 4b): rows back = claimed.
    const claim = async (id: string) => {
      const { data, error } = await db().rpc('claim_post', { p_id: id, p_now: new Date().toISOString(), p_due: true })
      expect(error).toBeNull()
      return ((data ?? []) as unknown[]).length === 1
    }
    const rows = [
      await item({ approved_at: new Date(Date.now() - 8 * DAY).toISOString() }),
      await item({ scheduled_at: new Date(Date.now() - 13 * H).toISOString() }),
      await item({ held_reason: 'away' }),
      await item({ scheduled_at: new Date(Date.now() + H).toISOString() }),
    ]
    for (const id of rows) {
      expect(await claim(id)).toBe(false)
      expect((await row(id)).status).toBe('approved')
    }
    const ok = await item()
    expect(await claim(ok)).toBe(true)
    // The claim wrote the post's outbox row; this test sends nothing, so it removes it.
    await db().from('outbox').delete().eq('item_id', ok)
    await pause()
    const another = await item()
    expect(await claim(another)).toBe(false)
    expect((await db().from('outbox').select('key').in('item_id', [...rows, another])).data).toEqual([])
  })

  it('claim_due_post is gone: nothing can write an outbox row that nothing settles', async () => {
    const { error } = await db().rpc('claim_due_post', { p_id: '00000000-0000-0000-0000-000000000000', p_now: new Date().toISOString() })
    expect(error).not.toBeNull()
  })

  it('Pause does not hide Away: paused, 4 days without a visit, then a visit and Resume posts nothing', async () => {
    await resetControls()
    await visit(Date.now() - 4 * DAY)
    const id = await item({ approved_at: new Date(Date.now() - DAY).toISOString() })
    await pause()
    await recordFounderVisit('/')
    expect((await row(id)).held_reason).toBe('away')
    await resume()
    expect(await publishDue()).toEqual({ posted: 0, failed: 0 })
    expect(posted).toEqual([])
  })

  it('does not post a row approved before approvals were dated', async () => {
    const id = await item()
    // Simulate a pre-migration row: approved with no approval time.
    await db().from('content_items').update({ approved_at: null }).eq('id', id)
    expect((await row(id)).approved_at).toBeNull()
    expect(await publishDue()).toEqual({ posted: 0, failed: 0 })
  })

  it('does not post a held row', async () => {
    await item({ held_reason: 'away' })
    expect(await publishDue()).toEqual({ posted: 0, failed: 0 })
    expect(posted).toEqual([])
  })

  it('does not post while Paused, while Away, or with no visit in 3 days', async () => {
    const id = await item()
    await pause()
    expect(await publishDue()).toEqual({ posted: 0, failed: 0 })
    await resetControls()
    await setAway(new Date(Date.now() + 2 * DAY))
    await db().from('content_items').update({ held_reason: null }).eq('id', id)   // the dated Away alone still holds
    expect(await publishDue()).toEqual({ posted: 0, failed: 0 })
    await resetControls()
    await visit(Date.now() - 4 * DAY)
    expect(await publishDue()).toEqual({ posted: 0, failed: 0 })
    expect(posted).toEqual([])
  })

  it('a failed post keeps its original approval time', async () => {
    // A post waiting on the connection (X's token expired, nothing sent) keeps its approval
    // (review 4b: any other failure goes back to drafts), and the approval never gets younger.
    stubX(200)
    await db().from('social_tokens').update({ token_expires_at: new Date(Date.now() - 1000).toISOString() }).eq('platform', 'twitter')
    try {
      const approvedAt = new Date(Date.now() - 2 * DAY).toISOString()
      const id = await item({ approved_at: approvedAt })
      expect((await publishDue()).failed).toBe(1)
      const r = await row(id)
      expect(r.status).toBe('approved')
      expect(Date.parse(r.approved_at)).toBe(Date.parse(approvedAt))
      expect(posted).toEqual([])
    } finally {
      await db().from('social_tokens').update({ token_expires_at: null }).eq('platform', 'twitter')
    }
  })

  it('Release does not make an approval younger', async () => {
    const approvedAt = new Date(Date.now() - 8 * DAY).toISOString()
    const id = await item({ approved_at: approvedAt, held_reason: 'away' })
    expect(await release()).toBe(1)
    expect(Date.parse((await row(id)).approved_at)).toBe(Date.parse(approvedAt))
    expect(await publishDue()).toEqual({ posted: 0, failed: 0 })
  })
})

describe('boot safety', () => {
  it('machine off for 14 days: nothing posts, stale approvals expire, fresh ones are held (A6.3)', async () => {
    const t0 = Date.now()
    const soon = await item({ scheduled_at: new Date(t0 + H).toISOString() })
    const later = await item({ scheduled_at: new Date(t0 + 13 * DAY + 20 * H).toISOString() })
    // Boot 14 days later, before any visit.
    setClockForTests(t0 + 14 * DAY)
    const report = await bootSafety(new Date(t0 + 14 * DAY))
    expect(report.expired).toBe(2)
    expect(await publishDue()).toEqual({ posted: 0, failed: 0 })
    expect(posted).toEqual([])
    for (const id of [soon, later]) {
      expect(await row(id)).toMatchObject({ status: 'draft', rejected_reason: 'Expired without posting', edited: true, approved_at: null })
    }
    const { data: notes } = await db().from('notifications').select('title').eq('product_id', productId).eq('type', 'approvals_expired')
    expect(notes).toEqual([{ title: '2 approved posts expired without posting' }])
  })

  it('machine off for 4 days with a recent approval: held for Away, not posted', async () => {
    const t0 = Date.now()
    setClockForTests(t0 + 4 * DAY)
    // Approved (by the clock) a day ago, due now; the last visit was 4 days ago.
    const id = await item({ approved_at: new Date(t0 + 3 * DAY).toISOString(), scheduled_at: new Date(t0 + 4 * DAY - H).toISOString() })
    const report = await bootSafety(new Date(t0 + 4 * DAY))
    expect(report).toMatchObject({ expired: 0, heldForAway: 1 })
    expect(await publishDue()).toEqual({ posted: 0, failed: 0 })
    expect((await row(id)).held_reason).toBe('away')
  })

  it('a restored backup holds every approved send until Release, and the marker is used once', async () => {
    const id = await item()
    fs.mkdirSync(path.dirname(restoredMarkerPath()), { recursive: true })
    fs.writeFileSync(restoredMarkerPath(), 'test\n')
    expect((await bootSafety(new Date())).heldForRestore).toBe(1)
    expect(fs.existsSync(restoredMarkerPath())).toBe(false)
    expect((await row(id)).held_reason).toBe('restored')
    expect(await publishDue()).toEqual({ posted: 0, failed: 0 })
    expect(await release()).toBe(1)
    expect(await publishDue()).toEqual({ posted: 1, failed: 0 })
  })
})

describe('the restore marker', () => {
  it('is written by the restore scripts, in the same support folder the app reads', () => {
    expect(path.basename(restoredMarkerPath())).toBe('restored')
    const native = readSource(path.join(__dirname, '../../scripts/native-db.mjs'))
    // After the commit: a restore that fails changes nothing, so it holds nothing either.
    expect(native).toMatch(/async function restore\(file\) \{[\s\S]*'commit'[\s\S]*writeFileSync\(path\.join\(SUPPORT, 'restored'\)/)
    expect(readSource(path.join(__dirname, '../../scripts/restore-data.sh'))).toMatch(/supportDir\(\), "restored"/)
  })
})

describe('next-post.json skips a platform waiting for you to reconnect (review 4b)', () => {
  const twitter = async (fields: Record<string, unknown>) => {
    await db().from('social_tokens').delete().neq('platform', '')
    await db().from('social_tokens').insert([
      { platform: 'twitter', access_token: 'tok', platform_user_id: '1', ...fields },
      { platform: 'linkedin', access_token: 'tok-li', platform_user_id: 'li-1' },
    ])
  }
  afterAll(async () => {
    await db().from('social_tokens').delete().neq('platform', '')
    await db().from('social_tokens').insert({ platform: 'twitter', access_token: 'tok', platform_user_id: '1' })
  })

  it('an expired X post with nothing to renew it no longer hides a later LinkedIn post', async () => {
    const { nextPost } = await import('@/lib/social/next-post')
    const now = Date.now()
    const x = new Date(now + 10 * 60_000).toISOString()
    const li = new Date(now + 40 * 60_000).toISOString()
    await item({ platform: 'twitter', scheduled_at: x })
    await item({ platform: 'linkedin', scheduled_at: li })
    // X expired an hour ago, with no refresh token: it waits for you to reconnect.
    await twitter({ token_expires_at: new Date(now - H).toISOString(), refresh_token: null })
    expect(Date.parse((await nextPost(now)).next_due_at!)).toBe(Date.parse(li))
    // X still good: its post is next again.
    await twitter({ token_expires_at: new Date(now + 2 * H).toISOString() })
    expect(Date.parse((await nextPost(now)).next_due_at!)).toBe(Date.parse(x))
    // Not connected at all: the same as waiting.
    await db().from('social_tokens').delete().eq('platform', 'twitter')
    expect(Date.parse((await nextPost(now)).next_due_at!)).toBe(Date.parse(li))
  })

  it('the rule is the publisher\'s own: not connected, expired, LinkedIn without your id, X with nothing to renew it', async () => {
    const { reconnectReason } = await import('@/lib/social/publish')
    const now = Date.now()
    const past = new Date(now - H).toISOString()
    const keys = { TWITTER_CLIENT_ID: 'test-id', TWITTER_CLIENT_SECRET: 'test-secret' }
    const row = (f: Record<string, unknown> = {}) => ({ token_expires_at: null, refresh_token: null, platform_user_id: '1', ...f })
    expect(reconnectReason('twitter', null, now, keys)).toMatch(/isn't connected/)
    expect(reconnectReason('linkedin', row({ token_expires_at: past }), now, keys)).toMatch(/LinkedIn connection expired/)
    expect(reconnectReason('linkedin', row({ platform_user_id: null }), now, keys)).toMatch(/missing your user id/)
    expect(reconnectReason('twitter', row({ token_expires_at: past }), now, keys)).toMatch(/X connection expired/)
    expect(reconnectReason('twitter', row({ token_expires_at: past, refresh_token: 'r' }), now, {})).toMatch(/X connection expired/)
    // X expired but renewable: it may go out now (the renewal runs at the claim).
    expect(reconnectReason('twitter', row({ token_expires_at: past, refresh_token: 'r' }), now, keys)).toBeNull()
    expect(reconnectReason('linkedin', row(), now, keys)).toBeNull()
  })
})
