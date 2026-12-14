import { join, resolve } from 'node:path'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '@/lib/db'
import { pause, setAway } from '@/lib/company/controls'
import {
  AWAY_LINE, buildConfirmEmail, buildMorningEmail, checkAddress, confirmVerification, HIDDEN_LINE,
  LINK_REMOVED, sendMorningEmail, startVerification, WAITING_TITLE, withoutLinks,
} from '@/lib/company/brief-email'
import { recordBriefDecisions } from '@/lib/company/decisions'
import { startNight } from '@/lib/engine/execs/night'
import type { MorningBrief } from '@/lib/engine/schemas'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import { isJobRunning } from '@/lib/utils/jobs'
import { nowMs, setClockForTests } from '@/lib/utils/clock'
import { NONCE_COOKIE, NONCE_HEADER } from '@/lib/utils/local-guard'
import { proxy } from '@/proxy'
import { problems, textOf } from '../ui/plain-words'
import { sourceFiles, rel } from '../ui/source'
import { resetControls } from './controls-helpers'
import { readSource } from '../source'

// The morning brief emailed to yourself (Slice 2 step 5). The AI is fake, and fetch is stubbed
// on api.resend.com only: every other request (the test database) passes through. No real email
// can leave: the Resend key here is a made-up one and every address is @example.test.

const repo = resolve(__dirname, '../..')
const SECRET = 'plain-secret-value-for-tests-7731'
const ME = 'founder@example.test'
const saved = {
  key: process.env.RESEND_API_KEY, from: process.env.RESEND_FROM_EMAIL,
  port: process.env.MARKOS_PORT, local: process.env.MARKOS_KEEP_LOCAL,
}
const realFetch = globalThis.fetch

interface Sent { to: unknown; cc?: unknown; bcc?: unknown; reply_to?: unknown; subject: string; html: string; text: string }
const sent: Sent[] = []
let resendStatus = 200
/** Runs once, just before the next database request whose URL contains `match` goes out. */
let onDbRequest: { match: string; run: () => Promise<unknown> } | null = null

let productId = ''
const nights: string[] = []

async function resetEmail() {
  await db().from('brief_email').delete().eq('id', 1)
  await db().from('brief_email_tokens').delete().not('id', 'is', null)
}

beforeAll(async () => {
  process.env.RESEND_API_KEY = SECRET
  process.env.RESEND_FROM_EMAIL = 'markos@example.test'
  process.env.MARKOS_PORT = '3999'
  delete process.env.MARKOS_KEEP_LOCAL
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input)
    if (new URL(url).host !== 'api.resend.com') {
      if (onDbRequest && url.includes(onDbRequest.match)) { const hook = onDbRequest; onDbRequest = null; await hook.run() }
      return realFetch(input, init)
    }
    sent.push(JSON.parse(String(init?.body)))
    return resendStatus === 200
      ? new Response(JSON.stringify({ id: `email-${sent.length}` }), { status: 200 })
      : new Response('Resend is down', { status: resendStatus })
  })
  const { data, error } = await db().from('products').insert({ name: 'TEST: brief email', night_enabled: true, intake_status: 'none', url: '' }).select('id').single()
  if (error) throw error
  productId = data.id
})

beforeEach(async () => {
  await resetControls()
  await resetEmail()
  // A recent visit: otherwise three days without one would make every night an Away night.
  await db().from('founder_events').insert({ kind: 'visit', at: new Date(Date.now() - 60_000).toISOString() })
  sent.length = 0
  resendStatus = 200
  delete process.env.MARKOS_KEEP_LOCAL
  setFakeHandler(req => ({ text: req.jsonSchema ? '{}' : 'ok' }))
})

afterEach(() => setClockForTests(null))

afterAll(async () => {
  vi.unstubAllGlobals()
  for (const [k, v] of [['RESEND_API_KEY', saved.key], ['RESEND_FROM_EMAIL', saved.from], ['MARKOS_PORT', saved.port], ['MARKOS_KEEP_LOCAL', saved.local]] as const) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  await resetControls()
  await resetEmail()
  if (nights.length) await db().from('nights').delete().in('id', nights)
  await db().from('decisions').delete().like('key', 'TEST-waiting:%')
  await db().from('issues').delete().eq('product_id', productId)
  await db().from('tasks').delete().eq('product_id', productId)
  await db().from('products').delete().eq('id', productId)
})

const tokenIn = (m: Sent) => m.text.match(/#t=([A-Za-z0-9_-]{43})/)?.[1] ?? null

/** Confirms `address` the way the founder does: Send a confirm email, then Confirm. */
async function turnOn(address = ME) {
  await startVerification(address)
  const token = tokenIn(sent[sent.length - 1])!
  await confirmVerification(token)
  sent.length = 0
}

function brief(headline: string, decisions: Array<[string, string]> = []): MorningBrief {
  return {
    headline,
    the_one_thing: { product: null, focus: 'Ship', why: 'Because' },
    moves: [],
    top_decisions: decisions.map(([question, recommendation]) => ({ question, recommendation, exec: 'cmo', product: null, source: null })),
    overnight: [], per_product: [], risks: [], today_focus: [],
  }
}

async function seedNight(over: Record<string, unknown> = {}): Promise<string> {
  const { data, error } = await db().from('nights')
    .insert({ trigger: 'schedule', status: 'completed', brief: brief('A quiet night'), finished_at: new Date().toISOString(), ...over })
    .select('id').single()
  if (error) throw error
  nights.push(data.id)
  return data.id
}

/** Runs a real night on the test product and waits for all of it, the email step included. */
async function runNight(trigger: 'schedule' | 'manual') {
  const id = await startNight(trigger, { onlyProducts: [productId] })
  nights.push(id)
  for (let i = 0; i < 480 && isJobRunning(`night:${id}`); i++) await new Promise(r => setTimeout(r, 250))
  if (isJobRunning(`night:${id}`)) throw new Error('the night never finished')
  const { data } = await db().from('nights').select('*').eq('id', id).single()
  return data!
}

async function sendRow(nightId: string) {
  const { data } = await db().from('brief_email_sends').select('*').eq('night_id', nightId).maybeSingle()
  return data
}

describe('the morning brief by email', () => {
  it('1. is off by default: a scheduled night sends nothing to Resend', async () => {
    const night = await runNight('schedule')
    expect(night.status).not.toBe('running')
    expect(sent).toHaveLength(0)
    expect(await sendRow(night.id)).toBeNull()
  })

  it('2. refuses bad addresses; a good one gets exactly one confirm email with no brief, and only a hash is stored', async () => {
    for (const bad of ['', 'no-at-sign', 'a@@example.test', 'a@b@example.test', 'a,b@example.test', 'a;b@example.test',
      'a b@example.test', '<a@example.test>', 'a@example.test\r\nbcc: x@example.test', 'a@example.test\n', `${'a'.repeat(250)}@example.test`, 'a@nodot']) {
      expect(() => checkAddress(bad), JSON.stringify(bad)).toThrow()
      await expect(startVerification(bad)).rejects.toThrow()
    }
    // Paused: refused with 423, nothing sent.
    await pause()
    await expect(startVerification(ME)).rejects.toMatchObject({ status: 423 })
    await resetControls()
    expect(sent).toHaveLength(0)

    await db().from('nights').update({ brief: brief('SECRET-HEADLINE-should-not-be-in-a-confirm-email') }).eq('id', await seedNight())
    await startVerification(ME)
    expect(sent).toHaveLength(1)
    const m = sent[0]
    expect(m.to).toBe(ME)
    expect(m.cc ?? null).toBeNull()
    expect(m.bcc ?? null).toBeNull()
    expect(m.reply_to ?? null).toBeNull()
    expect(m.text).not.toContain('SECRET-HEADLINE')
    expect(m.html).not.toContain('SECRET-HEADLINE')
    // Fixed text and the link, nothing else.
    const token = tokenIn(m)!
    expect(token).toBeTruthy()
    expect(m.text).toBe(buildConfirmEmail(`http://localhost:3999/brief-email/confirm#t=${token}`).text)

    const { data: rows } = await db().from('brief_email_tokens').select('*')
    expect(rows).toHaveLength(1)
    expect(JSON.stringify(rows)).not.toContain(token)
    expect(rows![0].token_hash).toMatch(/^[0-9a-f]{64}$/)
    const { data: row } = await db().from('brief_email').select('*').eq('id', 1).single()
    expect(row).toMatchObject({ address: ME, verified_at: null, enabled: false })
  })

  it('3. refuses the 4th start in 24 hours (clock pinned)', async () => {
    const t0 = Date.parse('2027-03-01T09:00:00Z')
    setClockForTests(t0)
    for (let i = 0; i < 3; i++) await startVerification(ME)
    await expect(startVerification(ME)).rejects.toMatchObject({ status: 429 })
    expect(sent).toHaveLength(3)
    setClockForTests(t0 + 23 * 3600_000)
    await expect(startVerification('other@example.test')).rejects.toMatchObject({ status: 429 })
    setClockForTests(t0 + 24 * 3600_000 + 60_000)
    await startVerification(ME)
    expect(sent).toHaveLength(4)
  })

  it('4. confirm refuses a wrong, expired, reused or old-address token; the right one turns it on', async () => {
    const row = async () => (await db().from('brief_email').select('*').eq('id', 1).single()).data!

    // Wrong token: refused, and counted on the live link.
    await startVerification(ME)
    const right = tokenIn(sent[0])!
    const wrong = right.slice(0, -2) + (right.endsWith('AA') ? 'BB' : 'AA')
    await expect(confirmVerification(wrong)).rejects.toThrow(/isn’t for this MarkOS/)
    await expect(confirmVerification('not-a-token')).rejects.toThrow()
    const { data: live } = await db().from('brief_email_tokens').select('failed_attempts').is('used_at', null).single()
    expect(live!.failed_attempts).toBe(1)
    expect((await row()).enabled).toBe(false)

    // Expired: 25 hours later.
    setClockForTests(nowMs() + 25 * 3600_000)
    await expect(confirmVerification(right)).rejects.toThrow(/expired/)
    setClockForTests(null)
    expect((await row()).enabled).toBe(false)

    // The right token verifies; using it again is refused.
    await resetEmail()
    sent.length = 0
    await startVerification(ME)
    const good = tokenIn(sent[0])!
    await expect(confirmVerification(good)).resolves.toMatchObject({ ok: true, address: ME })
    const on = await row()
    expect(on.enabled).toBe(true)
    expect(on.verified_at).toBeTruthy()
    await expect(confirmVerification(good)).rejects.toThrow(/already used/)

    // A changed address: the old link stops working, and the change resets the verification.
    await resetEmail()
    sent.length = 0
    await startVerification(ME)
    const first = tokenIn(sent[0])!
    await startVerification('second@example.test')
    expect((await row())).toMatchObject({ address: 'second@example.test', enabled: false, verified_at: null })
    await expect(confirmVerification(first)).rejects.toThrow(/address changed/)
    expect((await row()).enabled).toBe(false)

    // Ten wrong tries lock the link, even for the right token.
    const second = tokenIn(sent[1])!
    const { data: t } = await db().from('brief_email_tokens').select('id').is('used_at', null).single()
    await db().from('brief_email_tokens').update({ failed_attempts: 10 }).eq('id', t!.id)
    await expect(confirmVerification(second)).rejects.toMatchObject({ status: 429 })
  })

  it('5. a GET of the confirm page writes nothing (its code has no database call)', () => {
    const files = [join(repo, 'app/brief-email/confirm/page.tsx'), join(repo, 'components/settings/confirm-brief-email.tsx')]
    for (const f of files) {
      const src = readSource(f)
      expect(src, rel(f)).not.toMatch(/@\/lib\/db|\bdb\(\)|supabase|['"]use server['"]|@\/lib\/company\/brief-email/)
    }
    const client = readSource(files[1])
    // The only POST is inside the Confirm click's handler.
    expect(client.match(/send\(/g)).toHaveLength(1)
    expect(client).toMatch(/async function confirm\(\)[\s\S]*send\('\/api\/brief-email', 'POST', \{ action: 'confirm', token \}\)/)
    expect(client).toMatch(/onClick=\{confirm\}/)
  })

  it('6. a POST without the nonce is refused by the local guard', () => {
    const req = (method: string, headers: Record<string, string> = {}) =>
      new NextRequest('http://localhost:3001/api/brief-email', { method, headers: { host: 'localhost:3001', ...headers } })
    const nonce = proxy(new NextRequest('http://localhost:3001/settings', { headers: { host: 'localhost:3001' } })).cookies.get(NONCE_COOKIE)?.value
    expect(nonce).toBeTruthy()
    expect(proxy(req('POST', { origin: 'http://localhost:3001' })).status).toBe(403)
    expect(proxy(req('POST', { origin: 'http://evil.example', [NONCE_HEADER]: nonce! })).status).toBe(403)
    expect(proxy(req('POST', { origin: 'http://localhost:3001', 'x-markos-token': 'anything' })).status).toBe(403)
    expect(proxy(req('POST', { origin: 'http://localhost:3001', [NONCE_HEADER]: nonce! })).status).toBe(200)
    // The confirm page itself sends no referrer.
    const page = proxy(new NextRequest('http://localhost:3001/brief-email/confirm', { headers: { host: 'localhost:3001' } }))
    expect(page.headers.get('referrer-policy')).toBe('no-referrer')
  })

  it('7. an enabled scheduled night sends exactly one email to the confirmed address', async () => {
    await turnOn()
    const id = await seedNight({
      brief: brief('Signups up <script>alert(1)</script> overnight', [['Q1?', 'R1'], ['Q2?', 'R2'], ['Q3?', 'R3'], ['Q4 should not show?', 'R4']]),
    })
    await expect(sendMorningEmail(id)).resolves.toMatchObject({ status: 'sent' })
    expect(sent).toHaveLength(1)
    const m = sent[0]
    expect(m.to).toBe(ME)
    expect(Array.isArray(m.to)).toBe(false)
    expect(m.cc ?? null).toBeNull()
    expect(m.bcc ?? null).toBeNull()
    expect(m.reply_to ?? null).toBeNull()
    expect(m.text).toContain('Signups up <script>alert(1)</script> overnight')
    expect(m.html).toContain('Signups up &lt;script&gt;alert(1)&lt;/script&gt; overnight')
    expect(m.html).not.toContain('<script>')
    for (const q of ['Q1?', 'Q2?', 'Q3?']) expect(m.text).toContain(q)
    expect(m.text).not.toContain('Q4 should not show')
    expect(m.text).toContain('Recommended: R1')
    expect(m.text).not.toContain(AWAY_LINE)
    // Links only to fixed pages, on this install's port.
    const links = [...m.html.matchAll(/href="([^"]+)"/g)].map(x => x[1])
    expect(links.sort()).toEqual(['http://localhost:3999/', 'http://localhost:3999/review', 'http://localhost:3999/what-happened'])
    expect(m.text).not.toMatch(/https?:\/\/(?!localhost:3999)/)
    expect(await sendRow(id)).toMatchObject({ status: 'sent', resend_id: 'email-1' })
  })

  it('7c. a decision with nothing recommended shows its question alone, never “Recommended: ”', () => {
    const built = buildMorningEmail({
      brief: brief('Headline'), nightStatus: 'completed', stoppedBecause: null, failedSteps: [],
      draftsWaiting: 0, away: false, base: 'http://localhost:3001', marked: [], secrets: [],
      decisions: [{ question: 'TEST question only?', recommendation: '', tainted: false }],
    })
    expect(built.text).toContain('- TEST question only?')
    expect(built.text).not.toMatch(/Recommended:\s*$/m)
    expect(built.html).not.toContain('Recommended:')
  })

  it('7d. web addresses in model-written text (headline, decisions, waiting questions) become “(link removed)”; only the fixed links stay', () => {
    const built = buildMorningEmail({
      brief: brief('See https://evil.example/a for more'), nightStatus: 'completed', stoppedBecause: null, failedSteps: [],
      draftsWaiting: 0, away: false, base: 'http://localhost:3001', marked: [], secrets: [],
      decisions: [{ question: 'Open http://phish.example/login?', recommendation: 'Go to www.phish.example now', tainted: false }],
      waiting: [{ question: 'Read HTTPS://Evil.example/x and www.evil.example', seat: 'cmo', tainted: false }],
    })
    for (const body of [built.text, built.html]) {
      expect(body).not.toMatch(/evil\.example|phish\.example/i)
      expect(body).toContain(LINK_REMOVED)
    }
    expect(built.text).toContain(`- Open ${LINK_REMOVED}`)
    expect(built.text).toContain(`Recommended: Go to ${LINK_REMOVED} now`)
    expect(built.text).toContain(`- Read ${LINK_REMOVED} and ${LINK_REMOVED} (Marketing)`)
    const links = [...built.html.matchAll(/href="([^"]+)"/g)].map(x => x[1]).sort()
    expect(links).toEqual(['http://localhost:3001/', 'http://localhost:3001/asks', 'http://localhost:3001/review', 'http://localhost:3001/what-happened'])
  })

  it.each([
    ['evil.com/login', LINK_REMOVED],
    ['bit.ly/abc', LINK_REMOVED],
    ['t.co/abc and x.com', `${LINK_REMOVED} and ${LINK_REMOVED}`],
    ['a.m. and U.S. and p.s.', 'a.m. and U.S. and p.s.'],
    ['(https://x.com)', `(${LINK_REMOVED})`],
    ['foohttps://evil.com', LINK_REMOVED],
    ['Go to evil.com.', `Go to ${LINK_REMOVED}.`],
    ['See www.x.org/a?b=1, then', `See ${LINK_REMOVED}, then`],
    ['javascript://alert', LINK_REMOVED],
    ['Use the www. prefix', 'Use the www. prefix'],
    ['e.g. the pricing page', 'e.g. the pricing page'],
    ['i.e. this one', 'i.e. this one'],
    ['Ship v1.2 and 10.5 today', 'Ship v1.2 and 10.5 today'],
    ['It costs $3.50 a month', 'It costs $3.50 a month'],
  ])('7e. withoutLinks(%j) is %j', (input, want) => {
    expect(withoutLinks(input)).toBe(want)
  })

  it('7f. the failure line\'s reason loses its links too', () => {
    const built = buildMorningEmail({
      brief: brief('Headline'), nightStatus: 'partial', stoppedBecause: 'Stopped: see evil.com/why', failedSteps: [],
      draftsWaiting: 0, away: false, base: 'http://localhost:3001', marked: [], secrets: [],
    })
    expect(built.text).toContain(`The night shift didn’t finish: Stopped: see ${LINK_REMOVED}`)
    expect(built.text).not.toContain('evil.com')
  })

  it('7b. the decisions come from the decisions table: answered and marked ones stay out', async () => {
    await turnOn()
    const id = await seedNight({ brief: brief('Three decisions', [['QA open?', 'RA'], ['QB answered?', 'RB'], ['QC marked?', 'RC']]) })
    const at = new Date(nowMs()).toISOString()
    const { error } = await db().from('decisions').insert([
      { key: `brief:${id}:0`, kind: 'brief', night_id: id, question: 'QA open?', options: ['RA'], recommendation: 0, state: 'open', tainted: false, created_at: at },
      { key: `brief:${id}:1`, kind: 'brief', night_id: id, question: 'QB answered?', options: ['RB'], recommendation: 0, state: 'declined', tainted: false, created_at: at },
      { key: `brief:${id}:2`, kind: 'brief', night_id: id, question: 'QC marked?', options: ['RC'], recommendation: 0, state: 'open', tainted: true, created_at: at },
    ])
    if (error) throw error
    await expect(sendMorningEmail(id)).resolves.toMatchObject({ status: 'sent' })
    expect(sent[0].text).toContain('QA open?')
    expect(sent[0].text).toContain('Recommended: RA')
    expect(sent[0].text).not.toContain('QB answered?')
    expect(sent[0].text).not.toContain('QC marked?')
    expect(sent[0].text).not.toContain('RC')
  })

  it('8. a second call for the same night sends nothing', async () => {
    await turnOn()
    const id = await seedNight()
    await sendMorningEmail(id)
    await expect(sendMorningEmail(id)).resolves.toMatchObject({ status: 'already' })
    await Promise.all([sendMorningEmail(id), sendMorningEmail(id)])
    expect(sent).toHaveLength(1)
  })

  it('9. a failed night’s email carries the failure text', async () => {
    await turnOn()
    const id = await seedNight({
      status: 'partial', paused_reason: 'Your Claude plan’s usage limit was reached at 03:10',
      brief: brief('The night shift was cut short'),
    })
    await sendMorningEmail(id)
    expect(sent).toHaveLength(1)
    expect(sent[0].text).toContain('The night shift didn’t finish: Your Claude plan’s usage limit was reached at 03:10')
  })

  it('10. a Paused night sends nothing; an Away night sends, with the away line', async () => {
    await turnOn()
    await pause()
    const paused = await runNight('schedule')
    expect(sent).toHaveLength(0)
    expect(await sendRow(paused.id)).toMatchObject({ status: 'skipped' })

    await resetControls()
    await setAway(new Date(Date.now() + 7 * 86400_000))
    const away = await runNight('schedule')
    expect(sent).toHaveLength(1)
    expect(sent[0].text).toContain(AWAY_LINE)
    expect(sent[0].to).toBe(ME)
    expect(await sendRow(away.id)).toMatchObject({ status: 'sent' })
  })

  it('11. with MARKOS_KEEP_LOCAL=1 nothing is sent and start is refused', async () => {
    await turnOn()
    process.env.MARKOS_KEEP_LOCAL = '1'
    await expect(startVerification(ME)).rejects.toMatchObject({ status: 409 })
    const id = await seedNight()
    await expect(sendMorningEmail(id)).resolves.toMatchObject({ status: 'skipped' })
    expect(sent).toHaveLength(0)
  })

  it('12. text from a customer’s issue and the Resend key are kept out of the email', async () => {
    const CANARY = 'Customer wrote: my order #4471 never arrived, refund me at once or else CUSTCANARY'
    await db().from('issues').insert({ product_id: productId, title: CANARY, origin: 'customer', tainted: true, severity: 'high' })
    await turnOn()
    const id = await seedNight({
      brief: brief(`Overnight: ${CANARY.toUpperCase()} (the brief echoed it)`, [[`Reply to "${CANARY}"?`, 'Yes'], ['Rotate the key?', `Use ${SECRET} again`]]),
    })
    await sendMorningEmail(id)
    expect(sent).toHaveLength(1)
    const body = JSON.stringify(sent[0])
    expect(body).not.toContain('CUSTCANARY')
    expect(body.toLowerCase()).not.toContain('custcanary')
    expect(body).not.toContain(SECRET)
    expect(sent[0].text).toContain(HIDDEN_LINE)
    expect(sent[0].text).toContain('Rotate the key?')
  })

  it('12b. the Customer team\'s words (its notes and report) and a pasted ask\'s text are kept out too, with no team room', async () => {
    // Slice 3b-4: the team room is gone, so the filter reads the rows that hold the words.
    const QUOTE = 'the export button ate my whole spreadsheet QUOTECANARY'
    const REPORTED = 'customers keep saying invoices arrive twice REPORTCANARY'
    const PASTED_TEXT = 'forwarded thread: please wire the deposit today PASTECANARY'
    await db().from('customer_notes').insert({ product_id: productId, content: `Call notes: ${QUOTE}`, synthesis: { summary: 'A call', quotes: [QUOTE] } })
    await db().from('exec_reports').insert({ exec: 'cx', product_id: productId, report: { headline: REPORTED, findings: [] } })
    const { data: ask } = await db().from('directives').insert({ text: PASTED_TEXT, tainted: true, origin: 'founder', status: 'routed' }).select('id').single()
    try {
      await turnOn()
      const id = await seedNight({
        brief: brief(`Overnight: ${QUOTE}`, [[`About "${REPORTED}"?`, 'Yes'], [`Act on "${PASTED_TEXT}"?`, 'Yes'], ['Ship the fix?', 'Yes']]),
      })
      await sendMorningEmail(id)
      expect(sent).toHaveLength(1)
      const body = JSON.stringify(sent[0]).toLowerCase()
      for (const c of ['quotecanary', 'reportcanary', 'pastecanary']) expect(body).not.toContain(c)
      expect(sent[0].text).toContain(HIDDEN_LINE)
      expect(sent[0].text).toContain('Ship the fix?')
    } finally {
      await db().from('directives').delete().eq('id', ask!.id)
    }
  })

  it('13. a Resend 500 leaves the night as it was and records the error', async () => {
    await turnOn()
    const id = await seedNight()
    resendStatus = 500
    await expect(sendMorningEmail(id)).resolves.toMatchObject({ status: 'failed' })
    const { data: night } = await db().from('nights').select('status, brief').eq('id', id).single()
    expect(night!.status).toBe('completed')
    expect(night!.brief.headline).toBe('A quiet night')
    const row = await sendRow(id)
    expect(row).toMatchObject({ status: 'failed' })
    expect(row!.error).toContain('Resend is down')
    // Not retried.
    resendStatus = 200
    await sendMorningEmail(id)
    expect(sent).toHaveLength(1)
  })

  it('14. a manual night (Run now) sends nothing', async () => {
    await turnOn()
    const night = await runNight('manual')
    expect(night.brief).toBeTruthy()
    expect(sent).toHaveLength(0)
    expect(await sendRow(night.id)).toBeNull()
  })

  it('14b. a night picked up after MarkOS closed (trigger resume) sends, like the scheduled night it carries on', async () => {
    await turnOn()
    const id = await seedNight({ trigger: 'resume' })
    await expect(sendMorningEmail(id)).resolves.toMatchObject({ status: 'sent' })
    expect(sent).toHaveLength(1)
  })

  it('15. sendEmail( is called only from the three send routes and the morning email, which takes only a night id', () => {
    const callers = sourceFiles('app', 'lib', 'components', 'scripts')
      .filter(f => /(^|[^\w.])sendEmail\(/.test(readSource(f).replace(/export async function sendEmail\(/, '')))
      .map(rel).sort()
    expect(callers).toEqual([
      'app/api/customers/[id]/send/route.ts', 'app/api/outreach/[id]/send/route.ts', 'app/api/pipeline/[id]/send/route.ts', 'lib/company/brief-email.ts',
    ])
    expect(sendMorningEmail.length).toBe(1)
    const src = readSource(join(repo, 'lib/company/brief-email.ts'))
    expect(src).toMatch(/export async function sendMorningEmail\(nightId: string\): Promise<SendOutcome>/)
    // The night passes only its id.
    expect(readSource(join(repo, 'lib/engine/execs/night.ts'))).toMatch(/sendMorningEmail\(nightId\)/)
  })

  it('17. Pause pressed while the email is being put together still holds it', async () => {
    await turnOn()
    const id = await seedNight()
    // The marked-text read happens after the first hold check and before the send.
    onDbRequest = { match: '/customer_notes', run: () => pause() }
    await expect(sendMorningEmail(id)).resolves.toMatchObject({ status: 'skipped', reason: 'Paused: nothing is sent.' })
    expect(onDbRequest).toBeNull()
    expect(sent).toHaveLength(0)
    expect(await sendRow(id)).toMatchObject({ status: 'skipped', error: 'Paused: nothing is sent.' })
  })

  it('18. five Send clicks at once make at most 3 links and 3 emails a day; wrong tries at once all count', async () => {
    setClockForTests(Date.parse('2027-04-01T09:00:00Z'))
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => startVerification(ME)))
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(3)
    expect(results.filter(r => r.status === 'rejected').every(r => (r as PromiseRejectedResult).reason.status === 429)).toBe(true)
    expect(sent).toHaveLength(3)
    const { data: rows } = await db().from('brief_email_tokens').select('id, used_at')
    expect(rows).toHaveLength(3)
    expect(rows!.filter(r => r.used_at === null)).toHaveLength(1)

    // Wrong tries one character off a real link. A link is 32 random bytes in base64url, so its
    // last character is one of 16 (A E I M Q U Y c g k o s w 0 4 8): one ending in B, C, D, F or G
    // can never be a real link. (The old "last two letters AA..EE" was the real link itself about
    // 1 run in 512, and that try used the link: the flake in departures item 116.)
    const right = tokenIn(sent[sent.length - 1])!
    const wrong = (n: number) => right.slice(0, -1) + 'BCDFG'[n]
    expect(new Set([0, 1, 2, 3, 4].map(wrong)).size).toBe(5)
    const tries = await Promise.allSettled([0, 1, 2, 3, 4].map(n => confirmVerification(wrong(n))))
    expect(tries.every(t => t.status === 'rejected')).toBe(true)
    const { data: live } = await db().from('brief_email_tokens').select('failed_attempts').is('used_at', null).single()
    expect(live!.failed_attempts).toBe(5)
  })

  it('19. an address with control characters, quotes or backslashes is refused', () => {
    for (const bad of ['me\u0000@example.test', 'me\u0007@example.test', 'me\u007f@example.test', '"me"@example.test', 'me\\x@example.test', 'me(x)@example.test', 'me@exa_mple.test', 'me@-example.test']) {
      expect(() => checkAddress(bad), JSON.stringify(bad)).toThrow(/look like an email/)
    }
    for (const good of ['me@example.test', 'first.last+tag@sub.example.test', "o'brien@example.test"]) expect(checkAddress(good)).toBe(good)
  })

  it('16. the email template and the confirm email use plain words (and the glossary covers the template)', () => {
    const built = buildMorningEmail({
      brief: brief('Headline', [['Q?', 'R']]), nightStatus: 'partial', stoppedBecause: 'Stopped', failedSteps: [],
      draftsWaiting: 2, away: true, base: 'http://localhost:3001', marked: [], secrets: [],
      waiting: [{ question: 'Which launch date should Marketing plan for?', seat: 'cmo', tainted: false }, { question: 'x', seat: null, tainted: true }],
    })
    expect(built.text).toContain(WAITING_TITLE)
    const confirm = buildConfirmEmail('http://localhost:3001/brief-email/confirm#t=x')
    const words = [...textOf(built.html), ...built.text.split('\n'), built.subject, ...textOf(confirm.html), confirm.subject]
    expect(words.flatMap(problems)).toEqual([])
    const glossary = readSource(join(repo, 'tests/ui/glossary.test.ts'))
    expect(glossary).toContain("'lib/company/brief-email.ts'")
    // The confirm page is under app/, all of which the glossary reads (3b-7).
    expect(glossary).toMatch(/const SCOPE_DIRS = \[[^\]]*'app'[,\]]/)
  })
})

// Slice 3b-6 (D10): questions and gap cards open a day or more go in the next morning email, in a
// "Waiting over a day" section, once each. Never a second email.
describe('Waiting over a day', () => {
  const HOUR = 3600_000
  let n = 0
  /** An open decision made `hours` ago by the app clock. */
  async function waitingDecision(question: string, hours: number, over: Record<string, unknown> = {}): Promise<string> {
    const { data, error } = await db().from('decisions').insert({
      key: `TEST-waiting:${Date.now()}:${n++}`, kind: 'clarify', seat: 'cmo', question, options: ['Yes', 'No'],
      tainted: false, state: 'open', created_at: new Date(nowMs() - hours * HOUR).toISOString(), ...over,
    }).select('id').single()
    if (error) throw error
    return data.id
  }
  beforeEach(async () => { await db().from('decisions').delete().like('key', 'TEST-waiting:%') })
  const listedRows = async (id: string) => (await db().from('brief_email_waiting').select('decision_id, night_id').eq('decision_id', id)).data ?? []

  it('20. a question open 23 hours isn\'t listed; one open 25 hours is listed once, with its seat and a link to your asks, and not again the next night', async () => {
    await turnOn()
    await waitingDecision('TEST-W Which launch date, 23h?', 23)
    const old = await waitingDecision('TEST-W Which launch date, 25h?', 25)
    const first = await seedNight()
    await expect(sendMorningEmail(first)).resolves.toMatchObject({ status: 'sent' })
    expect(sent).toHaveLength(1)
    expect(sent[0].text).toContain(`${WAITING_TITLE}:`)
    expect(sent[0].text).toContain('- TEST-W Which launch date, 25h? (Marketing)')
    expect(sent[0].text).not.toContain('23h?')
    expect(sent[0].text.split('TEST-W Which launch date, 25h?')).toHaveLength(2)
    const links = [...sent[0].html.matchAll(/href="([^"]+)"/g)].map(x => x[1]).sort()
    expect(links).toEqual(['http://localhost:3999/', 'http://localhost:3999/asks', 'http://localhost:3999/review', 'http://localhost:3999/what-happened'])
    expect(await listedRows(old)).toEqual([{ decision_id: old, night_id: first }])

    const next = await seedNight()
    await expect(sendMorningEmail(next)).resolves.toMatchObject({ status: 'sent' })
    expect(sent).toHaveLength(2)
    expect(sent[1].text).not.toContain('25h?')
  })

  it('21. a brief decision from the night before is withdrawn and never listed', async () => {
    await turnOn()
    // A day of its own, 40 days on, so no other test's brief decisions fill today's.
    setClockForTests(Date.now() + 40 * 86400_000)
    const before = await seedNight()
    const { error } = await db().from('decisions').insert({
      key: `brief:${before}:0`, kind: 'brief', night_id: before, seat: 'cfo', question: 'TEST-W Raise prices last night?', options: ['Yes'],
      recommendation: 0, tainted: false, state: 'open', created_at: new Date(nowMs() - 30 * HOUR).toISOString(),
    })
    if (error) throw error
    const night = await seedNight({ brief: brief('Tonight', [['TEST-W Tonight\'s question?', 'Go']]) })
    await recordBriefDecisions(night, brief('Tonight', [['TEST-W Tonight\'s question?', 'Go']]), { tainted: false })
    const { data: old } = await db().from('decisions').select('state').eq('key', `brief:${before}:0`).single()
    expect(old!.state).toBe('withdrawn')
    await expect(sendMorningEmail(night)).resolves.toMatchObject({ status: 'sent' })
    expect(sent[0].text).toContain('TEST-W Tonight\'s question?')
    expect(sent[0].text).not.toContain('Raise prices last night?')
    expect(sent[0].text).not.toContain(WAITING_TITLE)
  })

  it('22. Paused sends nothing and lists nothing; Away sends one email with the away line and the section; MARKOS_KEEP_LOCAL=1 sends nothing', async () => {
    await turnOn()
    const id = await waitingDecision('TEST-W Who signs the lease?', 26, { seat: 'cfo' })
    await pause()
    const paused = await seedNight()
    await expect(sendMorningEmail(paused)).resolves.toMatchObject({ status: 'skipped' })
    expect(sent).toHaveLength(0)
    expect(await listedRows(id)).toEqual([])

    await resetControls()
    await setAway(new Date(Date.now() + 7 * 86400_000))
    const away = await seedNight()
    await expect(sendMorningEmail(away)).resolves.toMatchObject({ status: 'sent' })
    expect(sent).toHaveLength(1)
    expect(sent[0].text).toContain(AWAY_LINE)
    expect(sent[0].text).toContain('- TEST-W Who signs the lease? (Money)')

    await resetControls()
    await waitingDecision('TEST-W Kept local?', 26)
    process.env.MARKOS_KEEP_LOCAL = '1'
    const local = await seedNight()
    await expect(sendMorningEmail(local)).resolves.toMatchObject({ status: 'skipped' })
    expect(sent).toHaveLength(1)
  })

  it('23. a marked question shows as “Open MarkOS to read this”', async () => {
    await turnOn()
    await waitingDecision('TEST-W MARKEDCANARY-6610 what the customer pasted', 30, { kind: 'gap', seat: null, tainted: true, options: [] })
    const id = await seedNight()
    await expect(sendMorningEmail(id)).resolves.toMatchObject({ status: 'sent' })
    expect(sent[0].text).not.toContain('MARKEDCANARY-6610')
    expect(sent[0].html).not.toContain('MARKEDCANARY-6610')
    expect(sent[0].text).toContain(`- ${HIDDEN_LINE} (Chief of Staff)`)
  })

  it('24. a failed send (Resend 500) lists nothing as sent, so the next night lists it', async () => {
    await turnOn()
    const id = await waitingDecision('TEST-W Which plan name?', 27)
    resendStatus = 500
    const failed = await seedNight()
    await expect(sendMorningEmail(failed)).resolves.toMatchObject({ status: 'failed' })
    expect(await listedRows(id)).toEqual([])
    resendStatus = 200
    const next = await seedNight()
    await expect(sendMorningEmail(next)).resolves.toMatchObject({ status: 'sent' })
    expect(sent[sent.length - 1].text).toContain('TEST-W Which plan name?')
    expect(await listedRows(id)).toEqual([{ decision_id: id, night_id: next }])
  })

  it('26. 60 old items already listed never crowd out a new one (left out in the query itself)', async () => {
    await turnOn()
    const listedNight = await seedNight()
    const at = new Date(nowMs() - 100 * HOUR).toISOString()
    const { data: olds, error } = await db().from('decisions').insert(Array.from({ length: 60 }, (_, i) => ({
      key: `TEST-waiting:old:${i}`, kind: 'clarify', seat: 'cmo', question: `TEST-W old ${i}?`, options: ['Yes', 'No'],
      tainted: false, state: 'open', created_at: at,
    }))).select('id')
    if (error) throw error
    // That night's email went out, so its rows stay however old they are.
    await db().from('brief_email_sends').insert({ night_id: listedNight, at, status: 'sent' })
    await db().from('brief_email_waiting').insert(olds!.map(o => ({ decision_id: o.id, night_id: listedNight, at })))
    await waitingDecision('TEST-W The new one?', 30)
    const id = await seedNight()
    await expect(sendMorningEmail(id)).resolves.toMatchObject({ status: 'sent' })
    expect(sent[sent.length - 1].text).toContain('- TEST-W The new one? (Marketing)')
    expect(sent[sent.length - 1].text).not.toMatch(/TEST-W old \d+\?/)
  })

  it('27. a send that fails after the items were recorded takes them back, so the next email lists them', async () => {
    await turnOn()
    const id = await waitingDecision('TEST-W Taken back?', 30)
    resendStatus = 500
    const failed = await seedNight()
    await expect(sendMorningEmail(failed)).resolves.toMatchObject({ status: 'failed' })
    expect(sent[sent.length - 1].text).toContain('TEST-W Taken back?')
    expect(await listedRows(id)).toEqual([])
    resendStatus = 200
  })

  it('28. MarkOS stopped between recording and sending: after an hour those items are listed again; rows of a sent night or with no night stay', async () => {
    await turnOn()
    const crashed = await waitingDecision('TEST-W Crashed before the send?', 30)
    const fresh = await waitingDecision('TEST-W Recorded a minute ago?', 30)
    const emailed = await waitingDecision('TEST-W Already emailed?', 30)
    const backfilled = await waitingDecision('TEST-W Made by the backfill?', 30)
    const crashNight = await seedNight()
    const sentNight = await seedNight()
    // The database's own clock, since the hour is measured there.
    const twoHoursAgo = new Date(Date.now() - 2 * HOUR).toISOString()
    await db().from('brief_email_sends').insert([
      { night_id: crashNight, at: twoHoursAgo, status: 'sending' },
      { night_id: sentNight, at: twoHoursAgo, status: 'sent' },
    ])
    const { error } = await db().from('brief_email_waiting').insert([
      { decision_id: crashed, night_id: crashNight, at: twoHoursAgo },
      { decision_id: fresh, night_id: crashNight, at: new Date(Date.now() - 60_000).toISOString() },
      { decision_id: emailed, night_id: sentNight, at: twoHoursAgo },
      { decision_id: backfilled, night_id: null, at: twoHoursAgo },
    ])
    if (error) throw error
    const id = await seedNight()
    await expect(sendMorningEmail(id)).resolves.toMatchObject({ status: 'sent' })
    const text = sent[sent.length - 1].text
    expect(text).toContain('- TEST-W Crashed before the send? (Marketing)')
    for (const q of ['Recorded a minute ago?', 'Already emailed?', 'Made by the backfill?']) expect(text).not.toContain(q)
    expect(await listedRows(crashed)).toEqual([{ decision_id: crashed, night_id: id }])
    expect(await listedRows(fresh)).toEqual([{ decision_id: fresh, night_id: crashNight }])
    expect(await listedRows(emailed)).toEqual([{ decision_id: emailed, night_id: sentNight }])
    expect(await listedRows(backfilled)).toEqual([{ decision_id: backfilled, night_id: null }])
  })

  it('25. at most 3 are listed, oldest first; the rest wait for the next email', async () => {
    await turnOn()
    for (let i = 0; i < 4; i++) await waitingDecision(`TEST-W Q${i}?`, 40 - i)
    const a = await seedNight()
    await sendMorningEmail(a)
    const first = sent[sent.length - 1].text
    for (const q of ['Q0?', 'Q1?', 'Q2?']) expect(first).toContain(`TEST-W ${q}`)
    expect(first).not.toContain('TEST-W Q3?')
    const b = await seedNight()
    await sendMorningEmail(b)
    expect(sent[sent.length - 1].text).toContain('TEST-W Q3?')
  })

  it('29. a question withdrawn after its countdown (Slice 4b-5) is never listed as waiting', async () => {
    await turnOn()
    await waitingDecision('TEST-W Withdrawn after 7 days?', 30, { state: 'withdrawn' })
    await waitingDecision('TEST-W Still open after 30h?', 30)
    const night = await seedNight()
    await sendMorningEmail(night)
    const text = sent[sent.length - 1].text
    expect(text).not.toContain('Withdrawn after 7 days?')
    expect(text).toContain('TEST-W Still open after 30h?')
  })
})
