import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import { writeOutsideKey, deleteOutsideKey } from '@/lib/company/outside-keys'
import { forgetSeatStates } from '@/lib/company/seat-of'
import { SUPPORT_KEY } from '@/lib/engine/schemas'
import { isJobRunning } from '@/lib/utils/jobs'
import { startNight } from '@/lib/engine/execs/night'
import { resetControls } from './controls-helpers'
import { newProduct } from './work-helpers'
import { clearLeftovers, markLeftovers, type Mark } from '../leftovers'

// Slice 7a-0 (D117, departures-6b item 29): 6b's two night steps run in their place, checked by
// running whole nights on the test database with the fake AI, by the order of the night log's
// entries (never the source text). Support's inbox read comes before Support's triage, and Read
// connections before the reports. A picked-up night (the second start of a night begun before a
// stop) keeps the same order and doesn't read the inbox twice. The inbox read and the GitHub read
// are replaced by code that records each call: no test makes a network call.

const calls: string[] = []
vi.mock('@/lib/company/support/poll', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/company/support/poll')>()),
  pollInboxes: async () => { calls.push('poll'); return [] },
}))
vi.mock('@/lib/company/connectors/snapshots', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/company/connectors/snapshots')>()),
  readConnections: async (productId: string) => { calls.push(`read:${productId}`); return [{ source: 'github', error: null }] },
}))

const NAME = 'TEST night 6b order'
let productId = ''
let mark: Mark
const nights: string[] = []
type Line = { step: string; status: string; detail?: string }
const until = async (fn: () => boolean, ms = 120_000) => {
  const end = Date.now() + ms
  while (!fn()) { if (Date.now() > end) throw new Error('timed out'); await new Promise(r => setTimeout(r, 100)) }
}
const logOf = async (id: string) => (await db().from('nights').select('log').eq('id', id).single()).data!.log as Line[]
const indexOf = (log: Line[], test: (l: Line) => boolean) => log.findIndex(test)
const isReport = (l: Line) => / report · /.test(l.step) && l.step.endsWith(`· ${NAME}`)

beforeAll(async () => {
  mark = await markLeftovers()
  await resetControls()
  productId = await newProduct(NAME)
  // A connected inbox and a GitHub read key make both steps run (hasOutsideKey); the reads themselves are the stand-ins above.
  writeOutsideKey(productId, 'imap', { secret: ['fake', 'Night', 'Pass'].join(''), config: { provider: 'other', address: 'help@night6b.test', host: '127.0.0.1' } }, new Date().toISOString())
  writeOutsideKey(productId, 'github', { secret: `github_pat_${'A'.repeat(30)}`, config: { repo: 'example/night6b' } }, new Date().toISOString())
  // One customer message waiting, so the triage step is on tonight's list.
  const at = new Date().toISOString()
  const { error } = await db().from('support_messages').insert({
    product_id: productId, source: 'paste', from_address: 'someone@customer.test', subject: 'TEST night 6b', received_at: at, state: 'new', created_at: at, updated_at: at,
  })
  if (error) throw error
  // Support on, as Connect inbox leaves it, so its steps run rather than being skipped as off.
  await db().from('seats').update({ status: 'active', waiting_for: null }).eq('key', SUPPORT_KEY)
  forgetSeatStates()
  setFakeHandler(req => ({ text: req.jsonSchema ? '{}' : 'notes' }))
})

afterEach(() => { calls.length = 0 })

afterAll(async () => {
  await db().from('seats').update({ status: 'off', waiting_for: 'connection' }).eq('key', SUPPORT_KEY)
  forgetSeatStates()
  deleteOutsideKey(productId, 'imap')
  deleteOutsideKey(productId, 'github')
  if (nights.length) {
    await db().from('decisions').delete().in('night_id', nights)
    await db().from('agent_runs').delete().in('night_id', nights)
    await db().from('nights').update({ resumed_from: null }).in('id', nights)
    await db().from('nights').delete().in('id', nights)
  }
  await db().from('support_messages').delete().eq('product_id', productId)
  await db().from('tasks').delete().eq('product_id', productId)
  await db().from('agent_runs').delete().eq('product_id', productId)
  await db().from('exec_reports').delete().eq('product_id', productId)
  await db().from('products').delete().eq('id', productId)
  await resetControls()
  await clearLeftovers(mark)
})

describe('6b’s night steps, in a whole night (7a-0)', () => {
  it('Support’s inbox is read before its triage, and connections are read before the first report', async () => {
    const id = await startNight('manual', { onlyProducts: [productId] })
    nights.push(id)
    await until(() => !isJobRunning(`night:${id}`))
    const log = await logOf(id)
    const inbox = indexOf(log, l => l.step === 'Support inbox')
    const triage = indexOf(log, l => l.step === `Support triage · ${NAME}`)
    const read = indexOf(log, l => l.step === `Read connections · ${NAME}`)
    const report = indexOf(log, isReport)
    expect(inbox).toBeGreaterThanOrEqual(0)
    expect(triage).toBeGreaterThan(inbox)
    expect(read).toBeGreaterThanOrEqual(0)
    expect(report).toBeGreaterThan(read)
    // Each read ran once, the inbox before this product's connections.
    expect(calls).toEqual(['poll', `read:${productId}`])
  })

  it('a picked-up night carries the inbox read over, still triages after it, and reads connections before the reports', async () => {
    // A night begun before a stop: the inbox was read, then MarkOS closed.
    const startedAt = new Date(Date.now() - 3600_000)
    const { data, error } = await db().from('nights').insert({
      trigger: 'manual', status: 'failed', started_at: startedAt.toISOString(), lease_token: null, lease_until: null,
      log: [{ at: new Date(startedAt.getTime() + 60_000).toISOString(), step: 'Support inbox', status: 'done', detail: '0 new messages' }],
    }).select('id').single()
    if (error) throw error
    nights.push(data.id as string)
    // A visit an hour ago, so the picked-up night isn't an Away night (resetControls clears it after).
    await db().from('founder_events').insert({ at: new Date(Date.now() - 3600_000).toISOString(), kind: 'visit', path: '/' })
    const id = await startNight('resume', { resumedFrom: data.id as string, onlyProducts: [productId] })
    nights.push(id)
    expect(id).not.toBe(data.id)
    await until(() => !isJobRunning(`night:${id}`))
    const log = await logOf(id)
    expect(log.some(l => l.step === 'Picked up')).toBe(true)
    const inbox = log.filter(l => l.step === 'Support inbox')
    expect(inbox).toHaveLength(1)
    expect(inbox[0].detail).toMatch(/before MarkOS closed/)
    const triage = indexOf(log, l => l.step === `Support triage · ${NAME}`)
    expect(triage).toBeGreaterThan(indexOf(log, l => l.step === 'Support inbox'))
    const read = indexOf(log, l => l.step === `Read connections · ${NAME}`)
    expect(read).toBeGreaterThanOrEqual(0)
    expect(indexOf(log, isReport)).toBeGreaterThan(read)
    // The inbox isn't read a second time; the connections are read in the night that picked up.
    expect(calls).toEqual([`read:${productId}`])
  })
})
