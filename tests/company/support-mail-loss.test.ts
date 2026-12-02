import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { writeOutsideKey, deleteOutsideKey } from '@/lib/company/outside-keys'
import { readInbox, setInboxTlsForTests } from '@/lib/company/support/imap'
import { receiveMessage } from '@/lib/company/support/messages'
import { SET_ASIDE_BULK, SET_ASIDE_FOLLOW_UP, SET_ASIDE_NO_SENDER, SET_ASIDE_NO_TEXT, SET_ASIDE_UNKEPT, SET_ASIDE_UNPARSED, SET_ASIDE_UNREADABLE, addressOf } from '@/lib/company/support/clean-in'
import { noTextWords, sortByHand } from '@/lib/company/support/actions'
import { startImapServer, type ImapServer, type ScriptedMessage } from '../helpers/imap-server'
import { clearLeftovers, markLeftovers, type Mark } from '../leftovers'

// Review 6b round 5: no mail is dropped silently. A message with no sender address MarkOS can
// read, one the mail parser can't read, and one the server sends no text for are each kept set
// aside with why; a follow-up in the same thread within a day is kept set aside with its text;
// a set-aside first message never swallows the next; Unicode and punycode addresses are read whole.

const USER = 'loss@acme.test'
const PASS = ['fake', 'Loss', 'Pass', '9'].join('')
let productId = ''
let server: ImapServer
let mark: Mark

const day = () => new Date(Date.now() - 3600_000).toUTCString()
const mail = (uid: number, headers: string[], body = 'My order failed, please help me with it.', type = 'text/plain'): ScriptedMessage => ({
  uid,
  raw: [...headers, `To: ${USER}`, `Date: ${day()}`, `Message-ID: <loss${uid}@customer.test>`, 'MIME-Version: 1.0', `Content-Type: ${type}; charset=utf-8`, '', body, ''].join('\n'),
})
let deep = ''
for (let i = 0; i < 30; i++) deep += `Content-Type: multipart/mixed; boundary="b${i}"\n\n--b${i}\n`

beforeAll(async () => {
  mark = await markLeftovers()
  const { data, error } = await db().from('products').insert({ name: 'TEST support mail loss', status: 'active', url: 'https://acme.test', intake_status: 'none', night_enabled: false }).select('id').single()
  if (error) throw error
  productId = data.id as string
  server = await startImapServer({ user: USER, pass: PASS, messages: [
    mail(1, ['From: undisclosed-recipients:;', 'Subject: No sender']),
    mail(2, ['From: Иван <иван@пример.рф>', 'Subject: Unicode']),
    mail(3, ['From: jo@xn--e1afmkfd.xn--p1ai', 'Subject: Punycode']),
    // Nested past postal-mime's 20 levels: the parser throws.
    { uid: 4, raw: ['From: deep@customer.test', `To: ${USER}`, 'Subject: Deep', `Date: ${day()}`, 'MIME-Version: 1.0', deep + 'Content-Type: text/plain\n\nhi', ''].join('\n') },
    { ...mail(5, ['From: nobody@customer.test', 'Subject: No body']), noBody: true },
    // The same sender and thread: a newsletter first (set aside), then a real question, then a follow-up.
    mail(6, ['From: Lee <lee@customer.test>', 'Subject: Our news', 'References: <t1@customer.test>', 'List-Unsubscribe: <mailto:x@customer.test>']),
    mail(7, ['From: Lee <lee@customer.test>', 'Subject: My real question', 'References: <t1@customer.test>']),
    mail(8, ['From: Lee <lee@customer.test>', 'Subject: One more thing', 'References: <t1@customer.test>'], 'And the invoice is wrong too.'),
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

const rows = async () => (await db().from('support_messages').select('id, from_address, subject, state, state_reason, message_id, support_bodies(text)').eq('product_id', productId).order('received_at').order('subject')).data!

describe('no mail is dropped silently', () => {
  it('addresses with a Unicode or punycode top-level name are read whole', () => {
    expect(addressOf('jo@xn--e1afmkfd.xn--p1ai')).toBe('jo@xn--e1afmkfd.xn--p1ai')
    expect(addressOf('Jo <jo@xn--e1afmkfd.xn--p1ai>')).toBe('jo@xn--e1afmkfd.xn--p1ai')
    expect(addressOf('иван@пример.рф')).toBe('иван@пример.рф')
    expect(addressOf('jo@example.рф')).toBe('jo@example.рф')
    expect(addressOf('jo@例え.テスト')).toBe('jo@例え.テスト')
    expect(addressOf('write to jo@example.com.')).toBe('jo@example.com')
    expect(addressOf('jo@example.com-x')).toBeNull()
    expect(addressOf('Jo')).toBeNull()
  })

  it('every message is kept: the odd ones set aside with why, and the place moves past them all', async () => {
    const r = await readInbox(productId)
    expect(r).toMatchObject({ read: 8, lastUid: 8 })
    const all = await rows()
    expect(all).toHaveLength(8)
    const by = (subject: string) => all.find(m => m.subject === subject)!
    expect(by('No sender')).toMatchObject({ from_address: '', state: 'set_aside', state_reason: SET_ASIDE_NO_SENDER, support_bodies: null })
    expect(by('Unicode')).toMatchObject({ from_address: 'иван@пример.рф', state: 'new' })
    expect(by('Punycode')).toMatchObject({ from_address: 'jo@xn--e1afmkfd.xn--p1ai', state: 'new' })
    // Unparseable and bodiless: no subject or sender could be read, only why, and a key.
    const odd = all.filter(m => m.state_reason === SET_ASIDE_UNPARSED)
    expect(odd.map(m => m.message_id).sort()).toEqual([expect.stringMatching(/^#source-sha256:[0-9a-f]{64}$/), expect.stringMatching(/^#uid:\d+:5$/)])
    expect(odd.every(m => m.state === 'set_aside' && m.support_bodies === null)).toBe(true)
    // The newsletter is set aside; it doesn't swallow the real question; the follow-up is kept, set aside, with its text.
    expect(by('Our news')).toMatchObject({ state: 'set_aside', state_reason: SET_ASIDE_BULK })
    expect(by('My real question')).toMatchObject({ state: 'new', state_reason: null })
    expect(by('One more thing')).toMatchObject({ state: 'set_aside', state_reason: SET_ASIDE_FOLLOW_UP })
    expect((by('One more thing').support_bodies as unknown as { text: string }).text).toBe('And the invoice is wrong too.')
  })

  it('reading it all again (a new UIDVALIDITY, say) makes no second record of the odd ones', async () => {
    await db().from('support_inbox_state').update({ last_uid: null, uidvalidity: null }).eq('product_id', productId)
    await readInbox(productId)
    expect(await rows()).toHaveLength(8)
  })

  it('Sort by hand: a follow-up goes back in line; one with no text says why, in the right words', async () => {
    const all = await rows()
    const follow = all.find(m => m.subject === 'One more thing')!
    await sortByHand(follow.id as string)
    expect((await db().from('support_messages').select('state').eq('id', follow.id).single()).data).toEqual({ state: 'new' })
    await expect(sortByHand(all.find(m => m.subject === 'No sender')!.id as string)).rejects.toThrow(/no sender address.*open it in your inbox/)
    await expect(sortByHand(all.find(m => m.state_reason === SET_ASIDE_UNPARSED)!.id as string)).rejects.toThrow(/couldn’t keep its text.*open it in your inbox/)
    expect(noTextWords(SET_ASIDE_UNKEPT)).toMatch(/couldn’t keep its text/)
    expect(noTextWords(SET_ASIDE_UNREADABLE)).toMatch(/couldn’t read its text/)
    expect(noTextWords(SET_ASIDE_NO_TEXT)).toMatch(/backups/)
    expect(noTextWords(SET_ASIDE_BULK)).toMatch(/backups/)
  })

  it('a pasted follow-up is kept set aside; one after a set-aside message is not swallowed; a third still finds the first', async () => {
    const base = { productId, source: 'paste' as const, from: 'kim@customer.test', subject: 'Re: login', receivedAt: new Date().toISOString(), references: '<k1@customer.test>' }
    const first = await receiveMessage({ ...base, html: '<div hidden>x</div>', messageId: '<k-a@customer.test>' })
    expect(first).toMatchObject({ state: 'set_aside', reason: SET_ASIDE_UNREADABLE })
    const second = await receiveMessage({ ...base, text: 'I still can’t log in.', messageId: '<k-b@customer.test>' })
    expect(second).toMatchObject({ state: 'new', reason: null })
    const third = await receiveMessage({ ...base, text: 'Any news on my login?', messageId: '<k-c@customer.test>' })
    expect(third).toMatchObject({ state: 'set_aside', reason: SET_ASIDE_FOLLOW_UP })
    const fourth = await receiveMessage({ ...base, text: 'Hello? Still stuck.', messageId: '<k-d@customer.test>' })
    expect(fourth).toMatchObject({ state: 'set_aside', reason: SET_ASIDE_FOLLOW_UP })
    // The same Message-ID again is still a duplicate, never a second row.
    expect((await receiveMessage({ ...base, text: 'I still can’t log in.', messageId: '<k-b@customer.test>' })).state).toBe('duplicate')
  })
})
