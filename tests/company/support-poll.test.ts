import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import { SUPPORT_KEY } from '@/lib/engine/schemas'
import { forgetSeatStates } from '@/lib/company/seat-of'
import { writeOutsideKey, deleteOutsideKey } from '@/lib/company/outside-keys'
import { setInboxTlsForTests } from '@/lib/company/support/imap'
import { POLL_MS, inboxTick, pollInboxes, resetInboxTickForTests, startInboxPoll } from '@/lib/company/support/poll'
import { supportView } from '@/lib/ui/support-view'
import { alarmLines, customerWaiting, inboxTrouble, supportAlarms, TROUBLE_FAILS } from '@/lib/company/support/alarms'
import { buildMorningEmail } from '@/lib/company/brief-email'
import { pause } from '@/lib/company/controls'
import { setClockForTests } from '@/lib/utils/clock'
import { startImapServer, type ImapServer } from '../helpers/imap-server'
import { resetControls } from './controls-helpers'
import { readSource } from '../source'
import { clearLeftovers, markLeftovers, type Mark } from '../leftovers'

// When the inbox is read (Slice 6b-2, D77) and the two alarms (D78). Pause and Support off make no
// connection; a wake after sleep reads once; alarms never carry a customer's words.

const NAME = 'TEST support poll'
const USER = 'help@poll.test'
const PASS = ['fake', 'Poll', 'Pass', '7'].join('')
const MARKER = 'PLANTEDMARKER'
let productId = ''
let server: ImapServer
let mark: Mark

const setSupport = async (status: 'active' | 'off', waiting: string | null = null) => {
  await db().from('seats').update({ status, waiting_for: waiting }).eq('key', SUPPORT_KEY)
  forgetSeatStates()
}

beforeAll(async () => {
  mark = await markLeftovers()
  setFakeHandler(() => ({ text: JSON.stringify({ category: 'question', urgency: 'low', suspected_injection: false, privacy_request: false, language: 'en', reply: { subject: 's', body: 'Thanks, a person will look.' } }) }))
  await resetControls()
  const { data, error } = await db().from('products').insert({ name: NAME, status: 'active', url: '', intake_status: 'none', night_enabled: false }).select('id').single()
  if (error) throw error
  productId = data.id as string
  server = await startImapServer({ user: USER, pass: PASS, messages: [{ uid: 1, raw: `From: ${MARKER} <${MARKER.toLowerCase()}@customer.test>\nSubject: ${MARKER} subject\nDate: ${new Date(Date.now() - 3600_000).toUTCString()}\nMessage-ID: <poll1@customer.test>\n\n${MARKER} body text here.\n` }] })
  setInboxTlsForTests({ ca: server.ca, port: server.port })
  writeOutsideKey(productId, 'imap', { secret: PASS, config: { provider: 'other', address: USER, host: '127.0.0.1' } }, new Date().toISOString())
  resetInboxTickForTests()
})

afterAll(async () => {
  setClockForTests(null)
  await resetControls()
  setInboxTlsForTests(null)
  deleteOutsideKey(productId, 'imap')
  await server?.close()
  await setSupport('off', 'connection')
  await db().from('agent_runs').delete().eq('seat', SUPPORT_KEY).eq('product_id', productId)
  await db().from('products').delete().eq('id', productId)
  await clearLeftovers(mark)
})

describe('when the inbox is read', () => {
  it('Support waiting or off: no connection', async () => {
    await setSupport('off', 'connection')
    expect(await pollInboxes()).toEqual([])
    await setSupport('off')
    expect(await pollInboxes()).toEqual([])
    expect(server.connections).toBe(0)
  })

  it('Paused: no connection', async () => {
    await setSupport('active')
    await pause()
    try {
      expect(await pollInboxes()).toEqual([])
      expect(server.connections).toBe(0)
    } finally { await resetControls() }
  })

  it('on: a tick reads the inbox and triages what came in; the next tick within 15 minutes does nothing', async () => {
    await setSupport('active')
    expect(await inboxTick()).toBe('ran')
    expect(server.connections).toBe(1)
    const { data: m } = await db().from('support_messages').select('state').eq('product_id', productId).single()
    expect(m!.state).toBe('triaged')
    expect(await inboxTick()).toBe('early')
    expect(server.connections).toBe(1)
  })

  it('a wake after sleep reads once, never a burst (pinned clock ahead of the real one)', async () => {
    // Three hours "asleep": twelve ticks were missed; the first tick after reads once.
    setClockForTests(Date.now() + 3 * 3600_000)
    expect(await inboxTick()).toBe('ran')
    expect(await inboxTick()).toBe('early')
    expect(await inboxTick()).toBe('early')
    expect(server.connections).toBe(2)
    setClockForTests(Date.now() + 3 * 3600_000 + POLL_MS)
    expect(await inboxTick()).toBe('ran')
    setClockForTests(null)
  })

  it('the night reads the inbox before it triages (source pin)', () => {
    const night = readSource('lib/engine/execs/night.ts')
    expect(night.indexOf("step('Support inbox'")).toBeGreaterThan(0)
    expect(night.indexOf("step('Support inbox'")).toBeLessThan(night.indexOf('`Support triage · ${p.name}`'))
    const boot = readSource('instrumentation.ts')
    expect(boot).toContain('startInboxPoll({ restored })')
    // Erased senders are erased again before the first read can bring anything of theirs back.
    expect(boot.indexOf('await eraseAgain()')).toBeGreaterThan(0)
    expect(boot.indexOf('await eraseAgain()')).toBeLessThan(boot.indexOf('startInboxPoll({ restored })'))
  })

  it('right after a restore, the first read waits a full 15 minutes (review 6b)', async () => {
    resetInboxTickForTests()
    try {
      startInboxPoll({ restored: true })
      expect(await inboxTick()).toBe('early')
    } finally {
      resetInboxTickForTests()
    }
  })
})

describe('the alarms: code\'s words only', () => {
  it('three failed reads give the trouble alarm; neither alarm nor email holds the sender, subject or body', async () => {
    expect(await inboxTrouble()).toBeNull()
    const since = new Date(Date.now() - 2 * 3600_000).toISOString()
    await db().from('support_inbox_state').update({ failures: TROUBLE_FAILS - 1, failing_since: since, last_error: 'MarkOS couldn’t reach the mail server.' }).eq('product_id', productId)
    expect(await inboxTrouble()).toBeNull()
    await db().from('support_inbox_state').update({ failures: TROUBLE_FAILS }).eq('product_id', productId)
    const trouble = await inboxTrouble()
    expect(trouble!.text).toMatch(/^Support inbox: MarkOS couldn’t read it since \d{2}:\d{2}$|^Support inbox: MarkOS couldn’t read it since \d{1,2} \w{3} \d{2}:\d{2}$/)
    expect(trouble).toMatchObject({ link: 'Open Settings', href: '/settings#connections' })
    // A message more than a day old, not handled.
    await db().from('support_messages').update({ state: 'triaged', received_at: new Date(Date.now() - 25 * 3600_000).toISOString() }).eq('product_id', productId)
    const waiting = await customerWaiting()
    expect(waiting).toMatchObject({ text: 'A customer has waited more than a day', link: 'Open Support', href: '/team/support' })
    const alarms = await supportAlarms()
    expect(alarms).toHaveLength(2)
    const mail = buildMorningEmail({ brief: null, nightStatus: 'completed', stoppedBecause: null, failedSteps: [], draftsWaiting: 0, away: false, base: 'http://localhost:3000', marked: [], secrets: [], supportAlarms: alarmLines(alarms) })
    expect(mail.text).toContain('A customer has waited more than a day · Open Support in MarkOS')
    expect(mail.text).toContain('Support inbox: MarkOS couldn’t read it since')
    for (const s of [JSON.stringify(alarms), mail.text, mail.html]) expect(s.toLowerCase()).not.toContain(MARKER.toLowerCase())
    // Handled: the waiting alarm goes.
    await db().from('support_messages').update({ state: 'handled' }).eq('product_id', productId)
    expect(await customerWaiting()).toBeNull()
  })
})

describe('the waiting alarm points at a message the room shows (review 6b)', () => {
  it('the oldest open message stays on the page under 100 newer ones and many set-aside newsletters', async () => {
    const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
    const row = (i: number, state: string, minutes: number) => ({ product_id: productId, source: 'imap', from_address: `view-${state}-${i}@customer.test`, subject: `view ${i}`, thread_key: `view-${state}-${i}`, received_at: at(minutes), state, state_reason: state === 'set_aside' ? 'newsletter or automatic' : null, tainted: true, created_at: at(0), updated_at: at(0) })
    const { data: old, error } = await db().from('support_messages').insert(row(0, 'triaged', 30 * 60)).select('id').single()
    if (error) throw error
    try {
      const rows = [
        ...Array.from({ length: 100 }, (_, i) => row(i + 1, 'new', 60 + i)),
        ...Array.from({ length: 220 }, (_, i) => row(i + 1, 'set_aside', 1 + i)),
      ]
      const { error: bulkError } = await db().from('support_messages').insert(rows)
      if (bulkError) throw bulkError
      expect(await customerWaiting()).not.toBeNull()
      const view = await supportView()
      expect(view.cards.map(c => c.id)).toContain(old.id)
      // Newsletters have their own short list and push no customer out.
      expect(view.cards.filter(c => c.state === 'set_aside').length).toBeLessThanOrEqual(200)
      expect(view.cards.filter(c => c.state === 'new' && c.productId === productId)).toHaveLength(100)
    } finally {
      await db().from('support_messages').delete().eq('product_id', productId).like('from_address', 'view-%')
    }
  })
})
