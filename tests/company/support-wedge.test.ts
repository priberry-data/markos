import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { writeOutsideKey, deleteOutsideKey } from '@/lib/company/outside-keys'
import { readInbox, setInboxTlsForTests } from '@/lib/company/support/imap'
import { receiveMessage } from '@/lib/company/support/messages'
import { MAX_KEY_BYTES, addressOf, headerKey, plainText, threadKeyOf } from '@/lib/company/support/clean-in'
import { startImapServer, type ImapServer } from '../helpers/imap-server'
import { clearLeftovers, markLeftovers, type Mark } from '../leftovers'

// Review 6b round 2: one email could wedge the inbox forever. A NUL in a Message-ID or References
// (even MIME-encoded) made the database refuse the row, and a 998-character CJK Message-ID was too
// big for its index; the read stopped at that message every time. Header values are now made safe
// before they reach the database (headerKey), and imap.ts sets a message aside after 3 failed reads
// (support-imap-place.test.ts).

const USER = 'wedge@acme.test'
const PASS = ['fake', 'Wedge', 'Pass', '9'].join('')
const CJK = Array.from({ length: 998 }, (_, i) => String.fromCodePoint(0x4e00 + ((i * 7919) % 20000))).join('')
let productId = ''
let server: ImapServer | null = null
let mark: Mark

beforeAll(async () => {
  mark = await markLeftovers()
  const { data, error } = await db().from('products').insert({ name: 'TEST support wedge', status: 'active', url: 'https://acme.test', intake_status: 'none', night_enabled: false }).select('id').single()
  if (error) throw error
  productId = data.id as string
})

afterAll(async () => {
  setInboxTlsForTests(null)
  deleteOutsideKey(productId, 'imap')
  await server?.close()
  await db().from('products').delete().eq('id', productId)
  await clearLeftovers(mark)
})

describe('header values are made safe for the database', () => {
  it('headerKey: no control character or lone surrogate; a long value becomes a bounded, stable, distinct key', () => {
    expect(headerKey('<a\u0000b\u0001@e>')).toBe('<ab@e>')
    expect(headerKey('<\ud800x@e>')).toBe('<x@e>')
    expect(headerKey('\u0000 ')).toBeNull()
    const a = headerKey(`<${CJK}@e>`)!
    expect(Buffer.byteLength(a, 'utf8')).toBeLessThanOrEqual(MAX_KEY_BYTES)
    expect(headerKey(`<${CJK}@e>`)).toBe(a)
    expect(headerKey(`<${CJK}@f>`)).not.toBe(a)
    expect(headerKey('<short@e>')).toBe('<short@e>')
  })

  it('threadKeyOf and addressOf drop control characters; plainText drops a lone surrogate', () => {
    expect(threadKeyOf({ references: '<r\u0000@e>' })).toBe('<r@e>')
    expect(threadKeyOf({ subject: 'Re: hi\u0000 there' })).toBe('hi there')
    expect(Buffer.byteLength(threadKeyOf({ messageId: `<${CJK}>` }), 'utf8')).toBeLessThanOrEqual(MAX_KEY_BYTES)
    expect(addressOf('a\u0000b@evil.test')).toBe('ab@evil.test')
    expect(plainText('a\ud800b')).toBe('ab')
  })

  it('a NUL in Message-ID, References or From, a 998-character CJK Message-ID and an entity that makes a lone surrogate are all kept', async () => {
    const base = { productId, source: 'imap' as const, subject: 'hi', receivedAt: new Date().toISOString(), text: 'hello there friend' }
    expect((await receiveMessage({ ...base, from: 'a@example.test', messageId: '<\u0000@e>' })).state).toBe('new')
    expect((await receiveMessage({ ...base, from: 'b@example.test', messageId: `<ok-${Date.now()}@e>`, references: '<r\u0000@e>' })).state).toBe('new')
    expect((await receiveMessage({ ...base, from: 'c@example.test', messageId: CJK })).state).toBe('new')
    // The same long Message-ID again is the same message.
    expect((await receiveMessage({ ...base, from: 'c2@example.test', messageId: CJK })).state).toBe('duplicate')
    expect((await receiveMessage({ ...base, from: 'd\u0000@example.test', messageId: '<d@e>', subject: 'x\ud800', html: '<p>a &#xD800; b</p>' })).state).toBe('new')
    const { data } = await db().from('support_messages').select('from_address').eq('product_id', productId).order('from_address')
    expect(data!.map(r => r.from_address)).toEqual(['a@example.test', 'b@example.test', 'c@example.test', 'd@example.test'])
  })

  it('through the inbox: a MIME-encoded NUL Message-ID and a CJK one never stop the read', async () => {
    await db().from('support_messages').delete().eq('product_id', productId)
    const raw = (uid: number, mid: string) => `From: w${uid}@customer.test\nTo: ${USER}\nSubject: Hello ${uid}\nDate: ${new Date(Date.now() - 3600_000).toUTCString()}\nMessage-ID: ${mid}\nMIME-Version: 1.0\nContent-Type: text/plain; charset=utf-8\n\nMessage ${uid} about my account.\n`
    server = await startImapServer({ user: USER, pass: PASS, messages: [
      { uid: 1, raw: raw(1, '<=?utf-8?B?AA==?=@e>') },
      { uid: 2, raw: raw(2, `<${CJK}@e>`) },
      { uid: 3, raw: raw(3, '<plain3@customer.test>') },
    ] })
    setInboxTlsForTests({ ca: server.ca, port: server.port })
    writeOutsideKey(productId, 'imap', { secret: PASS, config: { provider: 'other', address: USER, host: '127.0.0.1' } }, new Date().toISOString())
    const r = await readInbox(productId)
    expect(r).toMatchObject({ read: 3, kept: 3, lastUid: 3 })
    const { data } = await db().from('support_messages').select('from_address, state').eq('product_id', productId).order('from_address')
    expect(data).toEqual([1, 2, 3].map(n => ({ from_address: `w${n}@customer.test`, state: 'new' })))
  })
})
