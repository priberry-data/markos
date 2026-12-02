import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { writeOutsideKey, deleteOutsideKey } from '@/lib/company/outside-keys'
import { readInbox, setInboxTlsForTests } from '@/lib/company/support/imap'
import { SET_ASIDE_FOLLOW_UP, SET_ASIDE_UNREADABLE } from '@/lib/company/support/clean-in'
import { sortByHand } from '@/lib/company/support/actions'
import { supportView } from '@/lib/ui/support-view'
import { startImapServer, type ImapServer, type ScriptedMessage } from '../helpers/imap-server'
import { clearLeftovers, markLeftovers, type Mark } from '../leftovers'

// Review 6b round 4: a message whose HTML shows no text MarkOS can read is never dropped. It is
// kept, set aside with why, shown in Support's room, and the inbox's place still moves past it.
// A readable message the same sender sends in the same thread is still kept.

const USER = 'unreadable@acme.test'
const PASS = ['fake', 'Unread', 'Pass', '9'].join('')
let productId = ''
let server: ImapServer
let mark: Mark

const day = () => new Date(Date.now() - 3600_000).toUTCString()
const html = (uid: number, subject: string, body: string): ScriptedMessage => ({
  uid,
  raw: [
    'From: Lee <lee@customer.test>', `To: ${USER}`, `Subject: ${subject}`, `Date: ${day()}`, `Message-ID: <u${uid}@customer.test>`,
    'References: <thread-1@customer.test>', 'MIME-Version: 1.0', 'Content-Type: text/html; charset=utf-8', '', body, '',
  ].join('\n'),
})

beforeAll(async () => {
  mark = await markLeftovers()
  const { data, error } = await db().from('products').insert({ name: 'TEST support unreadable', status: 'active', url: 'https://acme.test', intake_status: 'none', night_enabled: false }).select('id').single()
  if (error) throw error
  productId = data.id as string
  server = await startImapServer({ user: USER, pass: PASS, messages: [
    // Everything after the body tag is hidden: nothing readable.
    html(1, 'Only a picture', '<body style="display:none"><p>Hello, my invoice is wrong.</p></body>'),
    html(2, 'Again, readable', '<p>My invoice is wrong, I was charged twice.</p>'),
    // A third in the same thread within the day: kept, set aside as a follow-up to the readable one (review 6b round 5).
    html(3, 'Third time', '<p>Still waiting on my invoice.</p>'),
  ] })
  setInboxTlsForTests({ ca: server.ca, port: server.port })
  writeOutsideKey(productId, 'imap', { secret: PASS, config: { provider: 'other', address: USER, host: '127.0.0.1' } }, new Date().toISOString())
})

afterAll(async () => {
  setInboxTlsForTests(null)
  deleteOutsideKey(productId, 'imap')
  await server?.close()
  await db().from('products').delete().eq('id', productId)
  await clearLeftovers(mark)
})

describe('a message with no readable text is kept, set aside with why', () => {
  it('is kept and visible in Support’s room, the place moves past it, and a readable message sent again is still kept', async () => {
    const r = await readInbox(productId)
    expect(r).toMatchObject({ read: 3, kept: 3, lastUid: 3 })
    expect((await db().from('support_inbox_state').select('last_uid').eq('product_id', productId).single()).data).toEqual({ last_uid: 3 })
    const { data: rows } = await db().from('support_messages').select('id, subject, state, state_reason, support_bodies(text)').eq('product_id', productId).order('subject')
    expect(rows!.map(m => [m.subject, m.state, m.state_reason])).toEqual([['Again, readable', 'new', null], ['Only a picture', 'set_aside', SET_ASIDE_UNREADABLE], ['Third time', 'set_aside', SET_ASIDE_FOLLOW_UP]])
    const unreadable = rows!.find(m => m.subject === 'Only a picture')!
    // No text is kept for it (none was read).
    expect(unreadable.support_bodies).toBeNull()
    const card = (await supportView()).cards.find(c => c.id === unreadable.id)
    expect(card).toMatchObject({ state: 'set_aside', reason: SET_ASIDE_UNREADABLE, subject: 'Only a picture' })
    // Sort by hand says why it can't, in words that send you to your inbox.
    await expect(sortByHand(unreadable.id as string)).rejects.toThrow(/couldn’t read its text.*open it in your inbox/)
  })
})
