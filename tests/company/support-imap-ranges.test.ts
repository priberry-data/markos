import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { writeOutsideKey, deleteOutsideKey } from '@/lib/company/outside-keys'
import { MAX_SET_CHARS, readInbox, setInboxTlsForTests, uidSets } from '@/lib/company/support/imap'
import { startImapServer, type ImapServer, type ScriptedMessage } from '../helpers/imap-server'
import { clearLeftovers, markLeftovers, type Mark } from '../leftovers'

// Review 6b round 3: a first read with thousands of UIDs fetches their INTERNALDATEs in packed
// sets of bounded length, so no command line passes what a server accepts.

const USER = 'ranges@acme.test'
const PASS = ['fake', 'Ranges', 'Pass', '3'].join('')
const COUNT = 2000
const HOUR = 3600_000
let productId = ''
let server: ImapServer
let mark: Mark
let connectedAt = 0

// Six-digit UIDs, every other one (no run packs them), the first half from before Connect.
const msg = (i: number): ScriptedMessage => {
  const uid = 100_000 + 2 * i
  return {
    uid,
    internalDate: new Date(connectedAt + (i < COUNT / 2 ? -HOUR : HOUR)),
    raw: `From: c${uid}@customer.test\nTo: ${USER}\nSubject: Ranges ${uid}\nDate: ${new Date(connectedAt).toUTCString()}\nMessage-ID: <ranges${uid}@customer.test>\nContent-Type: text/plain; charset=utf-8\n\nMessage ${uid} about my account.\n`,
  }
}

beforeAll(async () => {
  mark = await markLeftovers()
  connectedAt = Date.now() - 2 * 86_400_000
  const { data, error } = await db().from('products').insert({ name: 'TEST support imap ranges', status: 'active', url: 'https://acme.test', intake_status: 'none', night_enabled: false }).select('id').single()
  if (error) throw error
  productId = data.id as string
  server = await startImapServer({ user: USER, pass: PASS, messages: Array.from({ length: COUNT }, (_, i) => msg(i)) })
  setInboxTlsForTests({ ca: server.ca, port: server.port })
  writeOutsideKey(productId, 'imap', { secret: PASS, config: { provider: 'other', address: USER, host: '127.0.0.1' } }, new Date().toISOString())
  const { error: stateError } = await db().from('support_inbox_state').upsert({ product_id: productId, connected_at: new Date(connectedAt).toISOString() })
  if (stateError) throw stateError
})

afterAll(async () => {
  setInboxTlsForTests(null)
  deleteOutsideKey(productId, 'imap')
  await server?.close()
  await db().from('products').delete().eq('id', productId)
  await clearLeftovers(mark)
})

describe('UID sets', () => {
  it('packs runs, keeps every UID, and never passes the set limit', () => {
    expect(uidSets([5, 1, 2, 3, 9, 10, 3])).toEqual(['1:3,5,9:10'])
    expect(uidSets([])).toEqual([])
    const sparse = Array.from({ length: COUNT }, (_, i) => 100_000 + 2 * i)
    const sets = uidSets(sparse)
    expect(sets.length).toBeGreaterThan(1)
    expect(sets.every(s => s.length <= MAX_SET_CHARS)).toBe(true)
    expect(sets.join(',').split(',').map(Number)).toEqual(sparse)
    expect(uidSets(Array.from({ length: COUNT }, (_, i) => 100_000 + i))).toEqual(['100000:101999'])
  })

  it('a first read of 2,000 six-digit UIDs sends no command line longer than a server accepts', async () => {
    const r = await readInbox(productId)
    const longest = Math.max(...server.commands.map(c => c.length))
    expect(longest).toBeLessThan(MAX_SET_CHARS + 200)
    // Every UID's INTERNALDATE was asked for: the 50 oldest new ones are read, and the 50 newest
    // from before Connect are kept set aside.
    const asked = server.commands.filter(c => /UID FETCH/i.test(c) && /INTERNALDATE/i.test(c) && !/BODY/i.test(c))
    expect(asked.length).toBeGreaterThan(1)
    expect(r.read).toBe(100)
    const { data: rows } = await db().from('support_messages').select('subject, state').eq('product_id', productId)
    expect(rows).toHaveLength(100)
  }, 120_000)
})
