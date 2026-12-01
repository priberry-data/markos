import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { publishDue } from '@/lib/social/publish'
import { MAY_HAVE_GONE_OUT, SEND_UNSURE, safeDetail, sweepOutbox } from '@/lib/company/outbox'
import { recoverInterruptedWork } from '@/lib/utils/recover-runs'
import { resetControls } from './controls-helpers'

// Slice 4b-3 (F6): the outbox ledger. Every post and email MarkOS sends is recorded inside its own
// claim: claimed, then sent, failed or unsure. Never a queue, never retried. X and Resend are
// faked, and Resend's key here is a fake one, so nothing can leave this machine.

const saved = { key: process.env.RESEND_API_KEY, from: process.env.RESEND_FROM_EMAIL }
process.env.RESEND_API_KEY = 're_test_not_a_real_key'
process.env.RESEND_FROM_EMAIL = 'markos@example.test'
const { POST: sendOutreach } = await import('@/app/api/outreach/[id]/send/route')
const { POST: sendCustomer } = await import('@/app/api/customers/[id]/send/route')
const { POST: sendPitch } = await import('@/app/api/pipeline/[id]/send/route')

let productId = ''
let savedTokens: unknown[] = []
const realFetch = globalThis.fetch
type SendRoute = (req: NextRequest, ctx: { params: Promise<{ id: string }> }) => Promise<Response>
const post = (route: SendRoute, id: string, body: Record<string, unknown>) =>
  route(new Request(`http://localhost/api/x/${id}/send`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) as unknown as NextRequest,
    { params: Promise.resolve({ id }) })

/** Fake X and Resend: `x` and `resend` say how each answers. Seen states are recorded mid-flight. */
let seenWhileSending: string[] = []
function stub(o: { x?: number | 'drop'; resend?: number | 'drop' }) {
  seenWhileSending = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    const answer = url.startsWith('https://api.twitter.com') ? o.x : url.startsWith('https://api.resend.com') ? o.resend : undefined
    if (answer === undefined) return realFetch(input, init)
    // The ledger says claimed while the request is out.
    const { data } = await db().from('outbox').select('state').eq('state', 'claimed')
    seenWhileSending.push(...(data ?? []).map(r => r.state as string))
    if (answer === 'drop') throw new TypeError('fetch failed')
    if (answer !== 200) return new Response('no', { status: answer })
    return new Response(JSON.stringify(url.includes('twitter') ? { data: { id: '777' } } : { id: 'email_1' }), { status: 200 })
  })
}
const rows = async (itemId: string) => (await db().from('outbox').select('*').eq('item_id', itemId)).data ?? []

beforeAll(async () => {
  const { data: tokens } = await db().from('social_tokens').select('*')
  savedTokens = tokens ?? []
  await db().from('social_tokens').delete().neq('platform', '')
  await db().from('social_tokens').insert({ platform: 'twitter', access_token: 'tok', platform_user_id: '1' })
  const { data } = await db().from('products').insert({ name: 'TEST outbox', url: 'https://outbox.example.test', night_enabled: false }).select('id').single()
  productId = data!.id
})

beforeEach(async () => {
  await resetControls()
  await db().from('founder_events').insert({ kind: 'visit', at: new Date(Date.now() - 60_000).toISOString() })
})

afterEach(() => vi.unstubAllGlobals())

afterAll(async () => {
  await db().from('outbox').delete().neq('key', '')
  await db().from('notifications').delete().eq('type', SEND_UNSURE)
  await db().from('pipeline').delete().eq('product_id', productId)
  await db().from('customers').delete().eq('product_id', productId)
  await db().from('outreach_targets').delete().eq('product_id', productId)
  await db().from('content_items').delete().eq('product_id', productId)
  await db().from('products').delete().eq('id', productId)
  await db().from('social_tokens').delete().neq('platform', '')
  if (savedTokens.length) await db().from('social_tokens').insert(savedTokens)
  await resetControls()
  process.env.RESEND_API_KEY = saved.key
  process.env.RESEND_FROM_EMAIL = saved.from
})

async function postItem(body: string) {
  const { data } = await db().from('content_items').insert({
    product_id: productId, platform: 'twitter', title: 't', body, status: 'approved', scheduled_at: new Date(Date.now() - 60_000).toISOString(),
  }).select('id').single()
  return data!.id as string
}

describe('posts', () => {
  it('the claim writes `claimed` in the same statement; a post that went out is `sent`', async () => {
    stub({ x: 200 })
    const id = await postItem('TEST outbox sent')
    expect((await publishDue()).posted).toBe(1)
    expect(seenWhileSending).toEqual(['claimed'])
    const [r] = await rows(id)
    expect(r).toMatchObject({ kind: 'post', state: 'sent', detail: 'twitter' })
    expect(r.key).toMatch(new RegExp(`^post:${id}:`))
    expect(r.settled_at).not.toBeNull()
  })

  it('a refusal is `failed` and the post goes back to draft with the reason; a post with no clear answer is `unsure` and goes back to draft', async () => {
    stub({ x: 403 })
    const refused = await postItem('TEST outbox refused')
    await publishDue()
    expect((await rows(refused))[0].state).toBe('failed')
    // Nothing is retried by itself (review 4b): a refusal goes back to drafts too.
    expect((await db().from('content_items').select('status').eq('id', refused).single()).data!.status).toBe('draft')

    stub({ x: 'drop' })
    const dropped = await postItem('TEST outbox dropped')
    await publishDue()
    expect((await rows(dropped))[0].state).toBe('unsure')
    expect((await db().from('content_items').select('status').eq('id', dropped).single()).data!.status).toBe('draft')
    // Never retried by itself.
    stub({ x: 200 })
    expect(await publishDue()).toEqual({ posted: 0, failed: 0 })
  })
})

describe('emails', () => {
  async function target() {
    const { data, error } = await db().from('outreach_targets').insert({
      product_id: productId, type: 'creator', name: 'TEST outbox creator', status: 'approved', handle_or_email: 'creator@example.test',
      contact_confirmed: true, draft_subject: 'Hello', outreach_draft: 'The words on the card',
    }).select('*').single()
    if (error) throw error
    return data as Record<string, string>
  }
  const shown = (t: Record<string, string>) => ({ version: t.updated_at, to: t.handle_or_email, subject: t.draft_subject, body: t.outreach_draft })

  it('each send route writes `claimed`, then `sent`; the detail never holds an address', async () => {
    stub({ resend: 200 })
    const t = await target()
    expect((await post(sendOutreach, t.id, shown(t))).status).toBe(200)
    expect(seenWhileSending).toEqual(['claimed'])
    expect(await rows(t.id)).toEqual([expect.objectContaining({ kind: 'email_outreach', state: 'sent', detail: 'email' })])

    const { data: c } = await db().from('customers').insert({
      product_id: productId, name: 'TEST outbox customer', email: 'customer@example.test', draft_subject: 'Hi', draft_body: 'A question for you',
    }).select('*').single()
    expect((await post(sendCustomer, c!.id, { version: c!.updated_at, to: c!.email, subject: c!.draft_subject, body: c!.draft_body })).status).toBe(200)
    expect(await rows(c!.id)).toEqual([expect.objectContaining({ kind: 'email_customer', state: 'sent' })])

    const { data: p } = await db().from('pipeline').insert({
      product_id: productId, kind: 'partner', name: 'TEST outbox partner', contact: 'partner@example.test', contact_confirmed: true,
      pitch_subject: 'A partnership', pitch_body: 'Shall we?',
    }).select('*').single()
    expect((await post(sendPitch, p!.id, { version: p!.updated_at, to: p!.contact, subject: p!.pitch_subject, body: p!.pitch_body })).status).toBe(200)
    expect(await rows(p!.id)).toEqual([expect.objectContaining({ kind: 'email_pipeline', state: 'sent' })])
    const { data: all } = await db().from('outbox').select('detail')
    expect((all ?? []).some(r => String(r.detail).includes('@'))).toBe(false)
    expect(safeDetail('someone@example.test')).toBe('an address')
  })

  it('a 500 from Resend is `failed`, and the item’s own unclaim still runs', async () => {
    stub({ resend: 500 })
    const t = await target()
    expect((await post(sendOutreach, t.id, shown(t))).status).toBe(502)
    expect((await rows(t.id))[0].state).toBe('failed')
    expect((await db().from('outreach_targets').select('sent_at').eq('id', t.id).single()).data!.sent_at).toBeNull()
  })

  it('no answer from Resend is `unsure`, with one Needs-you item', async () => {
    stub({ resend: 'drop' })
    const before = (await db().from('notifications').select('id', { count: 'exact', head: true }).eq('type', SEND_UNSURE)).count ?? 0
    const t = await target()
    expect((await post(sendOutreach, t.id, shown(t))).status).toBe(502)
    expect((await rows(t.id))[0].state).toBe('unsure')
    const { data: notes } = await db().from('notifications').select('title, message').eq('type', SEND_UNSURE)
    expect(notes!.length).toBe(before + 1)
    expect(notes!.every(n => n.title === MAY_HAVE_GONE_OUT && !String(n.message).includes('@'))).toBe(true)
  })
})

describe('at boot', () => {
  it('a `claimed` row older than 10 minutes becomes `unsure` with one Needs-you item; a newer one is left alone', async () => {
    const old = new Date(Date.now() - 11 * 60_000).toISOString()
    await db().from('outbox').insert([
      { key: 'email:TEST:old', kind: 'email_outreach', state: 'claimed', claimed_at: old, detail: 'email' },
      { key: 'email:TEST:new', kind: 'email_outreach', state: 'claimed', claimed_at: new Date().toISOString(), detail: 'email' },
    ])
    const before = (await db().from('notifications').select('id', { count: 'exact', head: true }).eq('type', SEND_UNSURE)).count ?? 0
    expect(await sweepOutbox()).toBe(1)
    const { data } = await db().from('outbox').select('key, state').like('key', 'email:TEST:%').order('key')
    expect(data).toEqual([{ key: 'email:TEST:new', state: 'claimed' }, { key: 'email:TEST:old', state: 'unsure' }])
    expect((await db().from('notifications').select('id', { count: 'exact', head: true }).eq('type', SEND_UNSURE)).count).toBe(before + 1)
    // A second sweep finds nothing new.
    expect(await sweepOutbox()).toBe(0)
  })

  it('a post cut off while posting goes back to draft and its row is `unsure` at once', async () => {
    const id = await postItem('TEST outbox cut off')
    const { data: claimed } = await db().rpc('claim_post', { p_id: id, p_now: new Date().toISOString(), p_due: true })
    expect(claimed).toHaveLength(1)
    const prev = process.env.MARKOS_NO_WAKE
    process.env.MARKOS_NO_WAKE = '1'
    try { await recoverInterruptedWork() } finally { if (prev === undefined) delete process.env.MARKOS_NO_WAKE; else process.env.MARKOS_NO_WAKE = prev }
    expect((await db().from('content_items').select('status').eq('id', id).single()).data!.status).toBe('draft')
    expect((await rows(id))[0].state).toBe('unsure')
  })
})
