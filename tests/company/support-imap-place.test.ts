import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { db } from '@/lib/db'
import { writeOutsideKey, deleteOutsideKey } from '@/lib/company/outside-keys'
import { InboxError, readInbox, setInboxTlsForTests } from '@/lib/company/support/imap'
import { SET_ASIDE_UNKEPT } from '@/lib/company/support/clean-in'
import { startImapServer, type ImapServer, type ScriptedMessage } from '../helpers/imap-server'
import { clearLeftovers, markLeftovers, type Mark } from '../leftovers'

// Review 6b: the inbox's place (last_uid) is saved after each message, so a read that stops
// half-way (here, the database refuses the third message) never reads the first two again, and a
// failure never rolls the place back.
vi.mock('@/lib/company/support/messages', async importOriginal => {
  const real = await importOriginal<typeof import('@/lib/company/support/messages')>()
  return {
    ...real,
    receiveMessage: async (m: Parameters<typeof real.receiveMessage>[0]) => {
      if (m.subject === 'BOOM') throw new Error('Could not keep the message: test refusal')
      return real.receiveMessage(m)
    },
  }
})

const USER = 'place@acme.test'
const PASS = ['fake', 'Place', 'Pass', '7'].join('')
let productId = ''
let server: ImapServer
let mark: Mark

const msg = (uid: number, subject: string): ScriptedMessage => ({
  uid,
  raw: `From: c${uid}@customer.test\nTo: ${USER}\nSubject: ${subject}\nDate: ${new Date(Date.now() - 3600_000).toUTCString()}\nMessage-ID: <place${uid}@customer.test>\nContent-Type: text/plain; charset=utf-8\n\nMessage ${uid} about my account.\n`,
})

beforeAll(async () => {
  mark = await markLeftovers()
  const { data, error } = await db().from('products').insert({ name: 'TEST support imap place', status: 'active', url: 'https://acme.test', intake_status: 'none', night_enabled: false }).select('id').single()
  if (error) throw error
  productId = data.id as string
  server = await startImapServer({ user: USER, pass: PASS, messages: [msg(1, 'One'), msg(2, 'Two'), msg(3, 'BOOM'), msg(4, 'Four')] })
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

describe('the inbox place is saved message by message', () => {
  it('a read that stops at the third message keeps the place after the second; the failure never rolls it back', async () => {
    await expect(readInbox(productId)).rejects.toBeInstanceOf(InboxError)
    const { data: state } = await db().from('support_inbox_state').select('uidvalidity, last_uid, failures').eq('product_id', productId).single()
    expect(state).toEqual({ uidvalidity: '42', last_uid: 2, failures: 1 })
    const { count } = await db().from('support_messages').select('id', { count: 'exact', head: true }).eq('product_id', productId)
    expect(count).toBe(2)
    // The next read starts after UID 2: the first two are never fetched again.
    server.commands.length = 0
    await expect(readInbox(productId)).rejects.toBeInstanceOf(InboxError)
    expect(server.commands.some(c => /UID FETCH 3:\*/i.test(c))).toBe(true)
    expect(server.commands.filter(c => /UID FETCH/i.test(c) && /BODY/i.test(c)).every(c => !/UID FETCH (1|2)[ ,]/i.test(c))).toBe(true)
  })

  it('review 6b round 2: after 3 reads that failed on it, the message is set aside with why and the place moves past it', async () => {
    expect((await db().from('support_inbox_state').select('stuck_uid, stuck_tries').eq('product_id', productId).single()).data).toEqual({ stuck_uid: 3, stuck_tries: 2 })
    const r = await readInbox(productId)
    expect(r).toMatchObject({ read: 2, kept: 1, lastUid: 4 })
    const { data: state } = await db().from('support_inbox_state').select('last_uid, failures, stuck_uid, stuck_tries').eq('product_id', productId).single()
    expect(state).toEqual({ last_uid: 4, failures: 0, stuck_uid: null, stuck_tries: 0 })
    const { data: rows } = await db().from('support_messages').select('from_address, subject, state, state_reason, message_id').eq('product_id', productId).order('received_at')
    expect(rows).toHaveLength(4)
    // Only what is safe of it: the sender and the subject, code's reason, no header id: its key is a
    // hash of its source (review 6b round 5), so a second read never makes a second record.
    expect(rows!.find(m => m.subject === 'BOOM')).toEqual({ from_address: 'c3@customer.test', subject: 'BOOM', state: 'set_aside', state_reason: SET_ASIDE_UNKEPT, message_id: expect.stringMatching(/^#source-sha256:[0-9a-f]{64}$/) })
    expect(rows!.filter(m => m.state === 'new').map(m => m.subject).sort()).toEqual(['Four', 'One', 'Two'])
  })
})
