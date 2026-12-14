import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { db } from '@/lib/db'
import { answer, DecisionError, USE_THE_BUTTONS } from '@/lib/company/decisions'
import { recordGap } from '@/lib/company/gaps'
import { addRoleStates, askNamesRole, localDate, maybePropose, proposeFromAsk, proposeTemplate, roleTag, trialCounts, trialDueCards, trialLine, trialPlaceFreesOn } from '@/lib/company/hiring'
import { answerAsk } from '@/lib/engine/execs/chief-of-staff'
import { SEAT_RETIRED_TEXT, SeatRetired, countTrialNights, listSeatsNow, retireSeat, setSeatLimit, turnSeatOff, turnSeatOn } from '@/lib/company/seats'
import { POST as seatRoute } from '@/app/api/team/[seat]/route'
import { createTasks } from '@/lib/engine/execs/tasks'
import { nightKey, trialNight } from '@/lib/company/breaker'
import { startNight } from '@/lib/engine/execs/night'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import { inboxItems } from '@/lib/engine/execs/inbox'
import { rosterFrom } from '@/lib/ui/team'
import { readSource } from '../source'
import { clearLeftovers, markLeftovers, type Mark } from '../leftovers'
import { resetControls } from './controls-helpers'
import { newProduct } from './work-helpers'
import fs from 'node:fs'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { NeedsYou } from '@/components/today/needs-you'

// Add a role (Slice 6a-3, D61–D68): proposals made by code from code text, the founder's Approve
// as the only way a seat joins, the trial's full nights, and the day-14 card with no default.

// The price step of a proposal can be made to fail (the queued hire's rollback); off, it is the real one.
const price = vi.hoisted(() => ({ fail: false }))
vi.mock('@/lib/company/price', async importOriginal => {
  const real = await importOriginal<typeof import('@/lib/company/price')>()
  return { ...real, priceForTemplate: async (key: string) => { if (price.fail) throw new Error('TEST: the price could not be read'); return real.priceForTemplate(key) } }
})

// The AI Engineer's runtime check (7b-1, D89) and its preflight: the card and the Approve click
// read the check, set here line by line; Approve starts the preflight, recorded here and never run
// (tests/engineer/preflight.test.ts runs the real one with the stand-in).
const engineer = vi.hoisted(() => ({ failing: [] as string[], calls: [] as Array<{ productId?: string | null; fresh?: boolean }>, started: [] as string[] }))
vi.mock('@/lib/engineer/runtime-check', async importOriginal => {
  const real = await importOriginal<typeof import('@/lib/engineer/runtime-check')>()
  const check = () => {
    const lines = (Object.keys(real.CHECK_LABELS) as Array<keyof typeof real.CHECK_LABELS>).map(key => ({
      key, label: real.CHECK_LABELS[key], ok: !engineer.failing.includes(key), reason: engineer.failing.includes(key) ? `TEST: ${key} is missing.` : null,
    }))
    return { ok: lines.every(l => l.ok), lines }
  }
  return { ...real, runtimeCheck: async (productId?: string | null, o: { fresh?: boolean } = {}) => { engineer.calls.push({ productId, fresh: o.fresh }); return check() } }
})
vi.mock('@/lib/engineer/preflight', async importOriginal => {
  const real = await importOriginal<typeof import('@/lib/engineer/preflight')>()
  const { markPreflightRunning } = await import('@/lib/company/seats')
  // As the real one orders it (the check, then the database), without running the round.
  return {
    ...real,
    startPreflight: async (how: 'first' | 'retry') => {
      engineer.started.push(how)
      const rc = await import('@/lib/engineer/runtime-check')
      const c = await rc.runtimeCheck(null, { fresh: true })
      if (!c.ok) return { ok: false, reason: `The AI Engineer can’t run its practice repo yet. ${rc.failingText(c)}` }
      return (await markPreflightRunning(how, { stuckOk: false })) ? { ok: true } : { ok: false, reason: real.PREFLIGHT_NOT_WAITING }
    },
  }
})

// The card renders on the server in the test; its buttons' router is a stand-in (as gap-cards does).
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {}, back: () => {}, prefetch: () => {} }),
  usePathname: () => '/today',
  useSearchParams: () => new URLSearchParams(),
}))

const repo = path.resolve(__dirname, '../..')
const DAY = 86400_000
let sql: ReturnType<typeof postgres>
let seed: Array<{ key: string; owns: string[]; status: string; tripped_at: Date | null; night_calls: number | null }> = []
let productId = ''
const gapIds: string[] = []
const nightIds: string[] = []
let leftovers: Mark

beforeAll(async () => {
  leftovers = await markLeftovers()
  sql = postgres(process.env.MARKOS_TEST_DB_URL!, { max: 1, onnotice: () => {} })
  seed = (await sql`select key, owns, status, tripped_at, night_calls from seats where origin = 'seed'`).map(r => ({ key: r.key, owns: r.owns, status: r.status, tripped_at: r.tripped_at, night_calls: r.night_calls }))
  productId = await newProduct('TEST: hiring')
  // Nothing hiring-shaped left by another file: these counts start from zero.
  expect((await sql`select count(*)::int as n from seats where origin = 'founder'`)[0].n).toBe(0)
  expect((await sql`select count(*)::int as n from decisions where kind in ('hire', 'trial')`)[0].n).toBe(0)
})

afterEach(async () => {
  setFakeHandler(() => ({ text: '{}' }))
  engineer.failing = []
  engineer.calls.length = 0
  engineer.started.length = 0
  if (nightIds.length) {
    const [{ at }] = await sql`select min(started_at) as at from nights where id = any(${nightIds}::uuid[])`
    await db().from('nights').delete().in('id', nightIds)
    if (at) {
      await sql`delete from notifications where type = 'brief' and created_at >= ${at}`
      await sql`delete from exec_reports where created_at >= ${at} and (product_id = ${productId} or product_id is null)`
    }
    await db().from('agent_runs').delete().eq('product_id', productId)
    nightIds.length = 0
  }
  await resetControls()
  await db().from('tasks').delete().eq('product_id', productId)
  await sql`delete from seats where origin = 'founder'`
  await sql`delete from decisions where kind in ('hire', 'trial')`
  if (gapIds.length) {
    await sql`delete from decisions where key = any(${gapIds.map(id => `gap:${id}`)})`
    await sql`delete from gaps where id = any(${gapIds}::uuid[])`
  }
  gapIds.length = 0
  for (const s of seed) await sql`update seats set owns = ${s.owns}, status = ${s.status}, tripped_at = ${s.tripped_at}, night_calls = ${s.night_calls} where key = ${s.key}`
})

afterAll(async () => {
  await db().from('products').delete().eq('id', productId)
  await clearLeftovers(leftovers)
  await sql.end()
})

async function finishedNight(id: string) {
  for (let i = 0; i < 400; i++) {
    const { data } = await db().from('nights').select('*').eq('id', id).single()
    if (data && data.status !== 'running') return data
    await new Promise(r => setTimeout(r, 250))
  }
  throw new Error('the night never finished')
}
const gap = async (capability: string, tainted = false) => { gapIds.push(await recordGap({ directiveId: null, capability, why: 'TEST: hiring gap', tainted })) }
const hireCards = async () => (await sql`select id, key, state, question, source, withdraw_at from decisions where kind = 'hire' order by created_at`)
const seatRow = async (key: string) => (await sql`select * from seats where key = ${key}`)[0]
const ownsOf = async (key: string) => (await seatRow(key)).owns as string[]
/** Approve a role from "+ Add a role" through Needs you, as the founder's two clicks do. */
async function approveRole(key: string) {
  const id = await proposeTemplate(key)
  expect(id, key).toBeTruthy()
  return answer(id!, 'approve')
}

describe('proposals: made by code, from your words only', () => {
  it('3 legal_filing gaps in 14 days make one proposal; 2 make none', async () => {
    await gap('legal_filing')
    await gap('legal_filing')
    expect(await hireCards()).toHaveLength(0)
    await gap('legal_filing')
    const cards = await hireCards()
    expect(cards).toHaveLength(1)
    expect(cards[0].key).toMatch(/^hire:legal:\d+$/)
    expect(cards[0].question).toBe('Add Legal & Compliance to the team?')
    expect(cards[0].source.evidence).toBe('3 asks this fortnight needed legal papers.')
    // No default answers it: no countdown, ever.
    expect(cards[0].withdraw_at).toBeNull()
    // A fourth gap doesn't make a second card while one waits.
    await gap('legal_filing')
    expect(await maybePropose()).toEqual([])
    expect(await hireCards()).toHaveLength(1)
  })

  it('marked words never set a tag: a marked ask naming "a designer" gives none, a typed one does', async () => {
    expect(roleTag(null, { text: 'we need a designer for the launch', tainted: true })).toBeNull()
    expect(roleTag({ capability: 'other_access', tainted: true }, { text: 'we need a designer', tainted: false })).toBeNull()
    // A marked gap tags nothing, even by a capability that names a role (6a review).
    expect(roleTag({ capability: 'legal_filing', tainted: true }, null)).toBeNull()
    expect(roleTag({ capability: 'legal_filing', tainted: false }, null)).toBe('legal')
    expect(askNamesRole('we need a designer for the launch', true)).toBeNull()
    expect(await proposeFromAsk('we need a designer for the launch', true)).toBeNull()
    expect(await hireCards()).toHaveLength(0)
    expect(askNamesRole('we need a designer for the launch', false)).toBe('designer')
    expect(askNamesRole('make the designer page nicer', false)).toBeNull() // no "hire", "we need" or "who handles"
    expect(await proposeFromAsk('Who handles security for us?', false)).toBeTruthy()
    expect((await hireCards()).map(c => c.source.template)).toEqual(['security'])
  })

  it('3 marked legal_filing gaps make no proposal (the taint is read before the capability)', async () => {
    for (let i = 0; i < 3; i++) await gap('legal_filing', true)
    expect(await maybePropose()).toEqual([])
    expect(await hireCards()).toHaveLength(0)
  })

  it('review 6b round 3: 3 legal_filing gaps from runs that read your notes make no proposal', async () => {
    const ids = await createTasks([0, 1, 2].map(i => ({ exec: 'cpo' as const, productId, task: `TEST hiring: notes-informed ${i}`, origin: 'cpo' })))
    const { error } = await db().from('tasks').update({ used_notes: true }).in('id', ids)
    expect(error).toBeNull()
    for (const taskId of ids) gapIds.push(await recordGap({ directiveId: null, taskId, capability: 'legal_filing', why: 'TEST: hiring gap', tainted: false }))
    expect(await maybePropose()).toEqual([])
    expect(await hireCards()).toHaveLength(0)
  })

  it('your answer to Myra’s question: only your words can name a role, never her question', async () => {
    const { data: parent, error } = await db().from('directives').insert({
      text: 'TEST: tidy up the launch page', status: 'needs_clarity', origin: 'founder', clarify: 'Do we need a designer for this, or should Marketing handle it?',
    }).select('id').single()
    if (error) throw error
    setFakeHandler(() => ({ text: '{}' }))
    try {
      const id = await answerAsk(parent.id as string, 'Marketing can handle it')
      expect(await hireCards()).toHaveLength(0)
      // Your own words still count: "we need a recruiter" in your answer makes the card.
      await db().from('directives').update({ status: 'needs_clarity' }).eq('id', parent.id)
      const id2 = await answerAsk(parent.id as string, 'Also, we need a recruiter')
      expect((await hireCards()).map(c => c.source.template)).toEqual(['recruiter'])
      // Routing runs on its own: wait for both answers to leave "routing" before cleaning up.
      for (let i = 0; i < 200; i++) {
        const { data } = await db().from('directives').select('status').in('id', [id, id2])
        if ((data ?? []).every(d => d.status !== 'routing')) break
        await new Promise(r => setTimeout(r, 100))
      }
    } finally {
      await db().from('decisions').delete().like('key', 'clarify:%').eq('directive_id', parent.id)
      await db().from('tasks').delete().in('directive_id', (await db().from('directives').select('id').eq('thread_id', parent.id)).data?.map(d => d.id as string) ?? [])
      await db().from('directives').delete().eq('thread_id', parent.id)
      await db().from('directives').delete().eq('id', parent.id)
    }
  })

  it('Not now hides a card for 14 days; No stops new proposals for 3 months; your own click reopens Not now', async () => {
    const id = await proposeTemplate('recruiter')
    const r = await answer(id!, 'not_now')
    expect(Date.parse(r.until!) - Date.now()).toBeGreaterThan(13.9 * DAY)
    expect(Date.parse(r.until!) - Date.now()).toBeLessThan(14.1 * DAY)
    // The toast says how long from the server's answer, never the browser's clock.
    expect(r.days).toBe(14)
    expect(readSource('components/today/actions.tsx')).toMatch(/Hidden for \$\{json\.days\} days/)
    expect((await inboxItems()).some(i => i.decisionId === id)).toBe(false)
    // A typed ask for the role doesn't make a second card while one is hidden.
    expect(await proposeFromAsk('we need a recruiter', false)).toBeNull()
    // "+ Add a role" is your own click: it brings the hidden card back.
    expect(await proposeTemplate('recruiter')).toBe(id)
    expect((await inboxItems()).some(i => i.decisionId === id)).toBe(true)

    await answer(id!, 'no')
    expect(await proposeFromAsk('we need a recruiter', false)).toBeNull()
    await sql`update decisions set answered_at = now() - interval '89 days' where id = ${id}`
    expect(await proposeFromAsk('we need a recruiter', false)).toBeNull()
    await sql`update decisions set answered_at = now() - interval '91 days' where id = ${id}`
    expect(await proposeFromAsk('we need a recruiter', false)).toBeTruthy()
  })

  it('Edit, and any free text, are refused: use the buttons', async () => {
    const id = await proposeTemplate('legal')
    await expect(answer(id!, 'edit')).rejects.toThrow(USE_THE_BUTTONS)
    expect((await hireCards())[0].state).toBe('open')
  })

  it('7b-1: the AI Engineer\'s card lists the five checks and shows Approve only when every one passes; the click checks again on the server', async () => {
    const id = await proposeFromAsk('we need an AI engineer to write code', false)
    expect(id).toBeTruthy()
    engineer.failing = ['walls', 'repo']
    const item = (await inboxItems()).find(i => i.decisionId === id)!
    expect(item.kind).toBe('hire')
    expect(item.planned).toBe(false)
    expect(item.checks).toHaveLength(5)
    expect(item.checks!.filter(c => !c.ok).map(c => c.reason)).toEqual(['TEST: walls is missing.', 'TEST: repo is missing.'])
    // The click: checked fresh, refused with the failing lines, and nothing joins.
    engineer.calls.length = 0
    const refused = await answer(id!, 'approve').then(() => null, (err: unknown) => err)
    expect(refused).toBeInstanceOf(DecisionError)
    expect(String((refused as Error).message)).toMatch(/TEST: walls is missing\. TEST: repo is missing\./)
    expect(engineer.calls).toEqual([{ productId: null, fresh: true }])
    expect((await sql`select count(*)::int as n from seats where origin = 'founder'`)[0].n).toBe(0)
    expect((await hireCards())[0].state).toBe('open')
    expect(engineer.started).toEqual([])
    // Every check passes: the card has nothing failing, Approve adds it under Engineering, and its preflight starts.
    engineer.failing = []
    expect((await inboxItems()).find(i => i.decisionId === id)!.checks!.every(c => c.ok)).toBe(true)
    expect((await answer(id!, 'approve')).seat).toBe('ai_engineer')
    const row = await seatRow('ai_engineer')
    expect(row).toMatchObject({ origin: 'founder', reports_to: 'cto', capabilities: ['code'], preflight_state: 'running', preflight_ok_at: null })
    expect(engineer.started).toEqual(['first'])
    expect(trialLine(row)).toBe('Trial · preflight running')
  })

  it('7b-1: the rendered card shows Approve only when every check passes, and a stale card can\'t hire: the check fails at click time', async () => {
    const id = await proposeFromAsk('we need an AI engineer to write code', false)
    const card = async () => renderToStaticMarkup(createElement(NeedsYou, { items: [(await inboxItems()).find(i => i.decisionId === id)!], count: 1 }))
    // Rendered: a failing line shows its reason and no Approve button; all passing shows Approve.
    engineer.failing = ['repo']
    let html = await card()
    expect(html).toContain('data-checks')
    expect(html).toContain('TEST: repo is missing.')
    expect(html).toContain('Approve appears when every check above passes')
    expect(html).not.toMatch(/>Approve<\/button>/)
    engineer.failing = []
    html = await card()
    expect(html).toMatch(/>Approve<\/button>/)
    // A trial card renders as a card with its buttons too (the same fix).
    expect(readSource(path.join(repo, 'components/today/needs-you.tsx'))).toMatch(/'health', 'hire', 'trial'[,\]]/)
    expect(html).not.toContain('Approve appears when every check above passes')
    // The card was read with every check passing; the computer changed before the click.
    engineer.failing = ['claude']
    await expect(answer(id!, 'approve')).rejects.toThrow(/can’t join yet.*TEST: claude is missing/)
    expect((await sql`select count(*)::int as n from seats where key = 'ai_engineer'`)[0].n).toBe(0)
  })

  it('7b-1: a trial AI Engineer with no preflight pass takes no item: not a task seat, createTasks refuses it, and a failure turns it off until Try again', async () => {
    const { engineerMayTakeItem, engineerReady, finishPreflight, isTaskSeat, PREFLIGHT_NEEDS_TRY_AGAIN } = await import('@/lib/company/seats')
    const id = await proposeFromAsk('we need an AI engineer to write code', false)
    await answer(id!, 'approve')
    expect(await engineerReady()).toBe(false)
    expect(engineerMayTakeItem((await seatRow('ai_engineer')) as never)).toBe(false)
    expect(isTaskSeat(await listSeatsNow(), 'ai_engineer')).toBe(false)
    await expect(createTasks([{ exec: 'ai_engineer', task: 'TEST: write code', product_id: productId }] as never)).rejects.toThrow(/AI Engineer/)
    // A failure: off, with the reason; Turn on is refused; Try again (the room's button) starts it again.
    await finishPreflight({ ok: false, reason: 'TEST: it didn’t fix the practice test' }, (await seatRow('ai_engineer')).preflight_run)
    let row = await seatRow('ai_engineer')
    expect(row).toMatchObject({ status: 'off', preflight_state: 'failed', preflight_reason: 'TEST: it didn’t fix the practice test', preflight_ok_at: null })
    expect(trialLine(row)).toBe('Off · preflight failed: TEST: it didn’t fix the practice test')
    await expect(turnSeatOn('ai_engineer')).rejects.toThrow(PREFLIGHT_NEEDS_TRY_AGAIN)
    const req = (body: unknown) => new Request('http://localhost/api/team/ai_engineer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const params = { params: Promise.resolve({ seat: 'ai_engineer' }) }
    expect((await seatRoute(req({ action: 'try_again' }) as never, params as never)).status).toBe(200)
    expect(engineer.started.slice(0, 2)).toEqual(['first', 'retry'])
    row = await seatRow('ai_engineer')
    expect(row).toMatchObject({ status: 'active', preflight_state: 'running' })
    // A second Try again while it runs starts nothing.
    expect((await seatRoute(req({ action: 'try_again' }) as never, params as never)).status).toBe(409)
    // B1 (fix round 1): a failing check refuses Try again with its words, and nothing changes.
    await finishPreflight({ ok: false, reason: 'TEST: again' }, (await seatRow('ai_engineer')).preflight_run)
    engineer.failing = ['claude']
    const refused = await seatRoute(req({ action: 'try_again' }) as never, params as never)
    expect(refused.status).toBe(409)
    expect((await refused.json()).error).toMatch(/can’t run its practice repo yet\. TEST: claude is missing\./)
    expect(await seatRow('ai_engineer')).toMatchObject({ status: 'off', preflight_state: 'failed' })
    engineer.failing = []
    expect((await seatRoute(req({ action: 'try_again' }) as never, params as never)).status).toBe(200)
    // Try again is only the AI Engineer's.
    await approveRole('legal')
    expect((await seatRoute(new Request('http://localhost/api/team/legal', { method: 'POST', body: JSON.stringify({ action: 'try_again' }) }) as never, { params: Promise.resolve({ seat: 'legal' }) } as never)).status).toBe(400)
    // A pass: ready, and still not a task seat (its items are code changes, from 7b-2).
    await finishPreflight({ ok: true }, (await seatRow('ai_engineer')).preflight_run)
    expect(await engineerReady()).toBe(true)
    expect(isTaskSeat(await listSeatsNow(), 'ai_engineer')).toBe(false)
    expect(trialLine(await seatRow('ai_engineer'))).toBe('Trial · 0 of 14 full nights')
  })

  it('the card shows the evidence, what it looks at, the words that move and the price, all code text', async () => {
    const id = await proposeTemplate('designer')
    const item = (await inboxItems()).find(i => i.decisionId === id)!
    expect(item.title).toBe('Add Designer to the team?')
    expect(item.lines).toEqual(expect.arrayContaining([
      'You opened it on “+ Add a role”.',
      '“brand” moves from Marketing',
      '“visual design” is new',
      'Every new role starts with a trial of 14 full nights. Custom roles are planned.',
    ]))
    expect(item.lines!.some(l => /capped at 6 AI calls a night/.test(l))).toBe(true)
    expect(item.planned).toBe(false)
  })
})

describe('Approve: the only way a seat joins', () => {
  it('the hire card on Today is drawn as a card with its Approve button, not a link to Team (6a-3 left hire and trial out of the decision kinds)', async () => {
    const id = await proposeTemplate('designer')
    expect(id).toBeTruthy()
    const item = (await inboxItems()).find(i => i.decisionId === id)!
    expect(item.kind).toBe('hire')
    const html = renderToStaticMarkup(createElement(NeedsYou, { items: [item], count: 1 }))
    expect(html).toMatch(/>Approve<\/button>/)
    expect(readSource(path.join(repo, 'components/today/needs-you.tsx'))).toMatch(/'health', 'hire', 'trial'[,\]]/)
  })

  it('Approve adds Legal with origin founder, moves no seed word, and starts its trial; Turn off and the limit work on it', async () => {
    const before = await sql`select key, owns from seats where origin = 'seed' order by key`
    const r = await approveRole('legal')
    expect(r.seat).toBe('legal')
    const row = await seatRow('legal')
    expect(row.origin).toBe('founder')
    expect(row.status).toBe('active')
    expect(row.night_calls).toBe(6)
    expect(await sql`select key, owns from seats where origin = 'seed' order by key`).toEqual(before)
    // Before its first full night: 0 of 14, never "night 1" (6a review); after one, 1 of 14.
    expect(trialLine(row)).toBe('Trial · 0 of 14 full nights')
    expect(trialLine({ ...row, trial_nights: ['TEST-n0'] })).toBe('Trial · 1 of 14 full nights')
    // On the team: "+ Add a role" says so, and the roster has it, with its trial line, as a tile.
    expect((await addRoleStates()).legal).toBe('on_team')
    const view = rosterFrom({ paused: false, status: {}, failed: {}, callsToday: {}, activeThisWeek: [], needs: {}, seats: await listSeatsNow() })
    expect(view.tiles.find(t => t.seat === 'legal')?.trial).toBe('Trial · 0 of 14 full nights')
    expect(view.addable).toBe(5)
    // Turn off and the limit apply to a hired seat.
    await setSeatLimit('legal', 3)
    expect((await seatRow('legal')).night_calls).toBe(3)
    await turnSeatOff('legal')
    expect((await seatRow('legal')).status).toBe('off')
  })

  it('Designer takes "brand" from Marketing', async () => {
    expect(await ownsOf('cmo')).toContain('brand')
    await approveRole('designer')
    expect(await ownsOf('cmo')).not.toContain('brand')
    expect(await ownsOf('designer')).toContain('brand')
  })

  it('a third approval waits for a trial place: a Start card, then Start adds it once a place is free', async () => {
    await approveRole('legal')
    await approveRole('designer')
    const id = await proposeTemplate('recruiter')
    const r = await answer(id!, 'approve')
    expect(r.queued).toBe(true)
    expect((await seatRow('recruiter'))).toBeUndefined()
    const start = (await hireCards()).find(c => String(c.key).startsWith(`hire:recruiter:start:${id}`))!
    expect(start.state).toBe('open')
    expect(start.question).toBe('Start Recruiter’s trial now?')
    const item = (await inboxItems()).find(i => i.decisionId === start.id)!
    expect(item.start).toBe(true)
    // No date is stored on the card: it is worked out when shown, from the trials as they stand.
    expect(start.source.frees_on).toBeUndefined()
    expect(item.lines).toContain(`Two roles are on trial; a place frees about ${await trialPlaceFreesOn()}.`)
    // Start while both places are taken: refused, and the card stays open.
    await expect(answer(start.id, 'approve')).rejects.toThrow(/No trial place is free yet/)
    expect((await hireCards()).find(c => c.id === start.id)!.state).toBe('open')
    // Keep one trial: a place frees, and Start adds it.
    await sql`update seats set trial_kept_at = now() where key = 'legal'`
    expect((await answer(start.id, 'approve')).seat).toBe('recruiter')
    expect((await seatRow('recruiter')).origin).toBe('founder')
  })

  it('a queued approval whose Start card can’t be saved is taken back: the card is open again, never approved with no Start card', async () => {
    await approveRole('legal')
    await approveRole('designer')
    const id = await proposeTemplate('recruiter')
    price.fail = true
    try {
      await expect(answer(id!, 'approve')).rejects.toThrow(/price could not be read/)
    } finally { price.fail = false }
    const cards = await hireCards()
    expect(cards.find(c => c.id === id)!.state).toBe('open')
    expect(cards.filter(c => String(c.key).includes(':start:'))).toHaveLength(0)
    // Approve again, and it queues as usual.
    expect((await answer(id!, 'approve')).queued).toBe(true)
    expect((await hireCards()).filter(c => String(c.key).startsWith(`hire:recruiter:start:${id}`))).toHaveLength(1)
  })

  it('when a trial place frees is a local date, not a UTC one', async () => {
    await approveRole('legal')
    await sql`update seats set trial_nights = ${Array.from({ length: 4 }, (_, i) => `TEST-n${i}`)} where key = 'legal'`
    // 02:00 local: in a zone ahead of UTC, the UTC date is still the day before.
    const now = new Date(2099, 0, 31, 2, 0).getTime()
    expect(await trialPlaceFreesOn(now)).toBe(localDate(new Date(2099, 0, 31 + 10, 2, 0)))
    expect(await trialPlaceFreesOn(now)).toBe('2099-02-10')
  })

  it('20 seats on the team refuse Approve, and the card stays open', async () => {
    const active = (await sql`select count(*)::int as n from seats where status <> 'retired'`)[0].n as number
    for (let i = active; i < 20; i++) {
      await sql`insert into seats (key, name, title, runs_as, reports_to, owns, capabilities, level, status, origin, created_at, trial_started_at, trial_kept_at)
        values (${`test_filler_${i}`}, 'TEST filler', 'TEST', 'cmo', 'founder', '{}', '{}', 'L2', 'active', 'founder', now(), now(), now())`
    }
    const id = await proposeTemplate('security')
    await expect(answer(id!, 'approve')).rejects.toThrow(/20/)
    expect((await hireCards())[0].state).toBe('open')
    expect(await seatRow('security')).toBeUndefined()
  })

  it('Pause holds Approve', async () => {
    const id = await proposeTemplate('legal')
    await db().from('company_controls').upsert({ id: 1, paused_at: new Date().toISOString() })
    await expect(answer(id!, 'approve')).rejects.toThrow()
    expect(await seatRow('legal')).toBeUndefined()
  })
})

describe('the trial: full nights, and the day-14 card', () => {
  it('counts each calendar night once, and only for a seat that was on when the night started', async () => {
    await approveRole('legal')
    await approveRole('designer')
    // Two nights' keys, built in local time well away from 07:00 (nightKey reads local hours).
    const night1 = nightKey(new Date(2099, 2, 10, 1, 0).toISOString())
    const night2 = nightKey(new Date(2099, 2, 11, 1, 0).toISOString())
    // Run now three times in one night (01:00, 03:00, 05:30) is one calendar night.
    expect(nightKey(new Date(2099, 2, 10, 3, 0).toISOString())).toBe(night1)
    expect(nightKey(new Date(2099, 2, 10, 5, 30).toISOString())).toBe(night1)
    expect(await countTrialNights(night1, ['legal', 'designer'])).toBe(2)
    expect(await countTrialNights(night1, ['legal', 'designer'])).toBe(0) // the same night again adds nothing
    await turnSeatOff('designer')
    expect(await countTrialNights(night2, ['legal', 'designer'])).toBe(1)
    expect((await seatRow('legal')).trial_nights).toEqual([night1, night2])
    expect((await seatRow('designer')).trial_nights).toEqual([night1])
    // A seat that wasn't on when the night started isn't counted, even if it is on at its end.
    const night3 = nightKey(new Date(2099, 2, 12, 1, 0).toISOString())
    await sql`update seats set status = 'active' where key = 'designer'`
    expect(await countTrialNights(night3, ['legal'])).toBe(1)
    expect((await seatRow('designer')).trial_nights).toEqual([night1])
    // Away, Pause, a late start and a night stopped because the AI provider failed don't count.
    const step = (s: string, extra: Record<string, unknown> = {}) => ({ at: '2099-03-10T01:00:00Z', step: s, status: 'done', ...extra }) as never
    expect(trialNight([step('Marketing · TEST')])).toBe(true)
    for (const s of ['Away', 'Paused', 'Late start']) expect(trialNight([step(s)])).toBe(false)
    expect(trialNight([step('Night shift', { status: 'failed', fault: 'provider' })])).toBe(false)
    expect(trialNight([step('Night shift', { status: 'failed', fault: 'cap' })])).toBe(true)
    const night = readSource(path.join(repo, 'lib/engine/execs/night.ts'))
    expect(night).toMatch(/if \(trialNight\(log\)\) \{ const \{ countTrialNights \} = await import\('@\/lib\/company\/seats'\); await countTrialNights\(nightKey\(firstStartedAt\), trialSeatsAtStart\) \}/)
  })

  it('Run now twice in one night counts one trial night (a real night, twice)', async () => {
    await approveRole('legal')
    await db().from('founder_events').insert({ kind: 'visit', at: new Date(Date.now() - 60_000).toISOString() })
    setFakeHandler(() => ({ text: '{}' }))
    const started: string[] = []
    for (let i = 0; i < 2; i++) {
      const id = await startNight('manual', { onlyProducts: [productId], trials: true })
      nightIds.push(id)
      const done = await finishedNight(id)
      started.push(done.started_at as string)
    }
    const keys = [...new Set(started.map(at => nightKey(at)))]
    // Both runs belong to one calendar night (unless the two straddled 07:00, then two).
    expect((await seatRow('legal')).trial_nights).toEqual(keys)
    expect(keys.length).toBeLessThanOrEqual(2)
  }, 120_000)

  it('7b-1: a night with the AI Engineer on the team (preflight passed) gives it no task and no call, finishes, and counts its trial night like any role', async () => {
    const { finishPreflight } = await import('@/lib/company/seats')
    const id0 = await proposeFromAsk('we need an AI engineer to write code', false)
    await answer(id0!, 'approve')
    await finishPreflight({ ok: true }, (await seatRow('ai_engineer')).preflight_run)
    await db().from('founder_events').insert({ kind: 'visit', at: new Date(Date.now() - 60_000).toISOString() })
    setFakeHandler(() => ({ text: '{}' }))
    const id = await startNight('manual', { onlyProducts: [productId], trials: true })
    nightIds.push(id)
    const done = await finishedNight(id)
    expect(['completed', 'partial']).toContain(done.status)
    // Other seats' steps may fail on the fake '{}' answer; none of the night's steps is the Engineer's.
    expect(((done.log ?? []) as Array<{ seat?: string }>).filter(l => l.seat === 'ai_engineer')).toEqual([])
    expect((await sql`select count(*)::int as n from tasks where exec = 'ai_engineer'`)[0].n).toBe(0)
    expect((await sql`select count(*)::int as n from agent_runs where seat = 'ai_engineer' and night_id = ${id}`)[0].n).toBe(0)
    const row = await seatRow('ai_engineer')
    expect(row.status).toBe('active')
    expect(row.tripped_at).toBeNull()
    expect(row.trial_nights).toEqual([nightKey(done.started_at as string)])
  }, 120_000)

  it('night 14 makes one trial card; Extend adds 7 nights once; Keep ends the trial', async () => {
    await approveRole('legal')
    const fill = (n: number) => sql`update seats set trial_nights = ${Array.from({ length: n }, (_, i) => `TEST-n${i}`)} where key = 'legal'`
    await fill(13)
    expect(await trialDueCards()).toEqual([])
    await fill(14)
    const [card] = await trialDueCards()
    expect(card).toBeTruthy()
    expect(await trialDueCards()).toEqual([]) // one per trial
    const item = (await inboxItems()).find(i => i.decisionId === card)!
    expect(item.kind).toBe('trial')
    expect(item.lines).toContain('Extend adds 7 more full nights, once.')
    // No default: Not now and No are refused, and nothing changes by itself.
    await expect(answer(card, 'not_now')).rejects.toThrow(USE_THE_BUTTONS)
    await expect(answer(card, 'approve')).rejects.toThrow(USE_THE_BUTTONS)
    expect((await sql`select withdraw_at from decisions where id = ${card}`)[0].withdraw_at).toBeNull()

    expect((await answer(card, 'approve', { option: 'extend' })).seat).toBe('legal')
    expect(trialLine(await seatRow('legal'))).toBe('Trial, extended · 14 of 21 full nights')
    expect(await trialDueCards()).toEqual([])
    await fill(21)
    const [second] = await trialDueCards()
    expect(second).toBeTruthy()
    expect((await inboxItems()).find(i => i.decisionId === second)!.lines).toContain('It was extended once already.')
    await expect(answer(second, 'approve', { option: 'extend' })).rejects.toThrow(/once/)
    expect((await sql`select state from decisions where id = ${second}`)[0].state).toBe('open')
    await answer(second, 'approve', { option: 'keep' })
    const kept = await seatRow('legal')
    expect(kept.trial_kept_at).not.toBeNull()
    expect(kept.status).toBe('active')
    expect(trialLine(kept)).toBeNull()
  })

  it('a day-14 card answers only the trial in its key: after the role is added again, or retired, Keep, Extend and Retire clear it and change nothing', async () => {
    await approveRole('legal')
    await sql`update seats set trial_nights = ${Array.from({ length: 14 }, (_, i) => `TEST-n${i}`)} where key = 'legal'`
    const [card] = await trialDueCards()
    expect(card).toBeTruthy()
    // As a role retired and added again: a new trial, started later.
    await sql`update seats set trial_started_at = trial_started_at + interval '20 days', trial_nights = '{}' where key = 'legal'`
    for (const option of ['retire', 'extend', 'keep']) {
      await sql`update decisions set state = 'open' where id = ${card}`
      expect(await answer(card, 'approve', { option }), option).toMatchObject({ ok: true, already: true, gone: true })
      expect((await sql`select state from decisions where id = ${card}`)[0].state).toBe('withdrawn')
    }
    const row = await seatRow('legal')
    expect(row.status).toBe('active')
    expect(row.trial_kept_at).toBeNull()
    expect(row.trial_extended).toBe(false)
    // A card that outlived its seat (as after a restore with the role retired): Keep clears it.
    await sql`update seats set trial_started_at = trial_started_at - interval '20 days' where key = 'legal'`
    await sql`update seats set status = 'retired' where key = 'legal'`
    await sql`update decisions set state = 'open' where id = ${card}`
    expect(await answer(card, 'approve', { option: 'keep' })).toMatchObject({ already: true, gone: true })
    expect((await seatRow('legal')).trial_kept_at).toBeNull()
    // The founder is told the card was cleared, not that it was kept.
    const actions = readSource('components/today/actions.tsx')
    expect(actions).toMatch(/if \(json\.gone\) \{\s*toast\.success\('That trial had already ended, so the card was cleared\. Nothing changed\.'\)/)
    expect(actions.indexOf('json.gone')).toBeLessThan(actions.indexOf("'Kept. The trial is over.'"))
  })

  it('the day-14 card counts only that seat\'s own runs\' calls, not another run that names the seat', async () => {
    const since = '2099-07-01T00:00:00Z'
    const { data: runs, error: re } = await db().from('agent_runs').insert([
      { run_type: 'seat:cto', seat: 'cto', status: 'completed', started_at: '2099-07-02T12:00:00Z' },
      { run_type: 'launch', seat: 'cto', status: 'completed', started_at: '2099-07-02T12:00:00Z' },
    ]).select('id, run_type')
    if (re) throw re
    const runIds = runs!.map(r => r.id as string)
    const seatRun = runs!.find(r => r.run_type === 'seat:cto')!.id as string
    const other = runs!.find(r => r.run_type === 'launch')!.id as string
    try {
      const row = (runId: string, usd: number) => ({ agent: 'cto', run_id: runId, purpose: 'test', provider: 'claude-code', model: 'sonnet', status: 'ok', cost_usd: usd, created_at: '2099-07-02T12:30:00Z' })
      const { error } = await db().from('llm_calls').insert([row(seatRun, 0.25), row(seatRun, 0.5), row(other, 9)])
      if (error) throw error
      const c = await trialCounts('cto', since)
      expect(c.calls).toBe(2)
      expect(c.usd).toBe(0.75)
    } finally {
      await db().from('llm_calls').delete().in('run_id', runIds)
      await db().from('agent_runs').delete().in('id', runIds)
    }
  })

  it('a retired hired seat stays retired: on, off and a limit are refused (409, nothing changes); Approve on a new card brings it back', async () => {
    await approveRole('designer')
    await setSeatLimit('designer', 4)
    await retireSeat('designer')
    const post = (body: unknown) => seatRoute(new Request('http://localhost/api/team/designer', { method: 'POST', body: JSON.stringify(body) }), { params: Promise.resolve({ seat: 'designer' }) })
    for (const body of [{ action: 'on' }, { action: 'off' }, { action: 'limit', calls: 7 }, { action: 'limit', calls: null }]) {
      const res = await post(body)
      expect(res.status, JSON.stringify(body)).toBe(409)
      expect((await res.json()).error).toBe(SEAT_RETIRED_TEXT)
    }
    await expect(turnSeatOn('designer')).rejects.toBeInstanceOf(SeatRetired)
    await expect(turnSeatOff('designer')).rejects.toBeInstanceOf(SeatRetired)
    await expect(setSeatLimit('designer', 2)).rejects.toBeInstanceOf(SeatRetired)
    const row = await seatRow('designer')
    expect(row.status).toBe('retired')
    expect(row.night_calls).toBe(4)
    expect(await ownsOf('cmo')).toContain('brand')
    // The only way back: Approve on a new hire card (markos_hire_seat).
    await approveRole('designer')
    expect((await seatRow('designer')).status).toBe('active')
    expect((await post({ action: 'limit', calls: 3 })).status).toBe(200)
  })

  it('Retire gives "brand" back to Marketing and cancels its open work', async () => {
    await approveRole('designer')
    const [task] = await createTasks([{ exec: 'designer', productId, task: 'TEST: a brand sheet', origin: 'night' }])
    await sql`update seats set trial_nights = ${Array.from({ length: 14 }, (_, i) => `TEST-n${i}`)} where key = 'designer'`
    const [card] = await trialDueCards()
    await answer(card, 'approve', { option: 'retire' })
    const row = await seatRow('designer')
    expect(row.status).toBe('retired')
    expect(row.owns).toEqual([])
    expect(await ownsOf('cmo')).toContain('brand')
    const [t] = await sql`select status, error_message from tasks where id = ${task}`
    expect(t.status).toBe('cancelled')
    expect(t.error_message).toBe('You retired Designer')
    // Retired: off the roster and back on "+ Add a role".
    expect((await addRoleStates()).designer).toBe('open')
    const view = rosterFrom({ paused: false, status: {}, failed: {}, callsToday: {}, activeThisWeek: [], needs: {}, seats: await listSeatsNow() })
    expect(view.bySeat.designer).toBeUndefined()
    expect(view.addable).toBe(6)
  })
})

// Slice 7c-2 (D107): a role you added proves itself on its own model before its first task (the
// full-size Test with a seat-sized job, priced first), and Advanced has a model row per role.
describe('the Test before a hired seat’s first task, and its model row (7c-2)', () => {
  const RESULT = JSON.stringify({ summary: 'Done.', deliverable: 'Done.', findings: [], content_drafts: [], pipeline_adds: [], numbers_needed: [], handoffs: [], open_questions: [] })
  const isTest = (prompt: string) => prompt.includes('Lumen Notes')
  const deliverable = (schema?: Record<string, unknown>) => Object.keys((schema?.properties ?? {}) as object).includes('deliverable')
  const taskRow = async (id: string) => (await sql`select status, error_message from tasks where id = ${id}`)[0]
  const notes = async (id: string) => (await sql`select run_id, data from run_events where task_id = ${id} and kind = 'note' order by at`).map(r => ({ run: r.run_id as string | null, text: String((r.data as { text?: string }).text ?? ''), about: (r.data as { about?: string }).about }))
  const asks: string[] = []

  // The seat runs these tasks made go before the roles do (agent_runs.seat references seats).
  afterEach(async () => {
    const runs = (await sql`select id from agent_runs where seat in ('designer', 'legal', 'ai_engineer')`).map(r => r.id as string)
    if (runs.length) {
      await sql`delete from run_events where run_id = any(${runs}::uuid[])`
      await sql`delete from llm_calls where run_id = any(${runs}::uuid[])`
      await sql`update tasks set run_id = null where run_id = any(${runs}::uuid[])`.catch(() => undefined)
      await sql`delete from agent_runs where id = any(${runs}::uuid[])`
    }
    await sql`delete from run_events where task_id in (select id from tasks where product_id = ${productId})`
    await db().from('tasks').delete().eq('product_id', productId)
    if (asks.length) await sql`delete from directives where id = any(${asks}::uuid[])`
    asks.length = 0
  })

  it('a hired seat’s first task waits for the Test, priced first; the next task doesn’t take it again', async () => {
    await approveRole('designer')
    const seen: Array<'test' | 'task'> = []
    setFakeHandler(req => {
      seen.push(isTest(req.prompt) ? 'test' : 'task')
      if (isTest(req.prompt)) expect(req.system).toContain('You are the Designer')
      return { text: deliverable(req.jsonSchema) ? RESULT : req.jsonSchema ? '{}' : 'Working notes.' }
    })
    const [first] = await createTasks([{ exec: 'designer', productId, task: 'TEST: a brand sheet', origin: 'night' }])
    const { executeTask } = await import('@/lib/engine/execs/tasks')
    await executeTask(first)
    expect((await taskRow(first)).status).toBe('done')
    // The Test came first, then the task's own calls.
    expect(seen[0]).toBe('test')
    expect(seen.lastIndexOf('test')).toBeLessThan(seen.indexOf('task'))
    // The card's line, written before the Test ran, in the task's own seat run.
    const lines = await notes(first)
    // Fix round 1 (review F8): a Test that needs a second try makes two.
    expect(lines[0].text).toMatch(/^Testing Designer on its AI before its first task · one or two AI calls/)
    expect(lines[0].run).toBeTruthy()
    expect(lines.some(l => /^The Test on .+ passed in \d+ s$/.test(l.text))).toBe(true)
    const [{ n }] = await sql`select count(*)::int as n from llm_calls where run_id = ${lines[0].run} and purpose = 'full-size test'`
    expect(n).toBeGreaterThan(0)
    // The next task: no Test.
    seen.length = 0
    const [second] = await createTasks([{ exec: 'designer', productId, task: 'TEST: a second sheet', origin: 'night' }])
    await executeTask(second)
    expect((await taskRow(second)).status).toBe('done')
    expect(seen).not.toContain('test')
  })

  it('a failed Test names itself; night work doesn’t send it again, an ask of yours does', async () => {
    await approveRole('legal')
    let tests = 0
    let tasks = 0
    setFakeHandler(req => {
      if (isTest(req.prompt)) { tests++; return { text: '{}' } }
      tasks++
      return { text: deliverable(req.jsonSchema) ? RESULT : req.jsonSchema ? '{}' : 'notes' }
    })
    const { executeTask } = await import('@/lib/engine/execs/tasks')
    const [first] = await createTasks([{ exec: 'legal', productId, task: 'TEST: a terms checklist', origin: 'night' }])
    await executeTask(first).catch(() => null)
    const t = await taskRow(first)
    expect(t.status).toBe('failed')
    expect(t.error_message).toMatch(/^The Test on .+ didn’t pass, so Legal & Compliance didn’t start its first task/)
    expect(tests).toBeGreaterThan(0)
    expect(tasks).toBe(0)
    // Night work again: the same words at once, and no AI call.
    const before = tests
    const [night] = await createTasks([{ exec: 'legal', productId, task: 'TEST: night again', origin: 'night' }])
    await executeTask(night).catch(() => null)
    expect((await taskRow(night)).error_message).toMatch(/^The Test on .+ didn’t pass, so Legal & Compliance didn’t start its first task/)
    expect(tests).toBe(before)
    // Your own ask sends the Test again.
    const { data: ask, error: askError } = await db().from('directives').insert({ text: 'TEST: your ask', status: 'routed', origin: 'founder' }).select('id').single()
    if (askError) throw askError
    asks.push(ask.id as string)
    const [mine] = await createTasks([{ exec: 'legal', productId, task: 'TEST: your ask', origin: 'founder', directiveId: ask.id as string }])
    await executeTask(mine).catch(() => null)
    expect(tests).toBeGreaterThan(before)
    expect(tasks).toBe(0)
  })

  it('fix round 1 (review data N4): with ai-policy.json unreadable, no Test is sent and the task says why, in the Test’s words', async () => {
    await approveRole('designer')
    let tests = 0
    setFakeHandler(req => {
      if (isTest(req.prompt)) tests++
      return { text: deliverable(req.jsonSchema) ? RESULT : req.jsonSchema ? '{}' : 'notes' }
    })
    const { aiPolicyFile } = await import('@/lib/company/privacy')
    const file = aiPolicyFile()
    const before = fs.existsSync(file) ? fs.readFileSync(file) : null
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '{ not json')
    try {
      const { executeTask } = await import('@/lib/engine/execs/tasks')
      const [id] = await createTasks([{ exec: 'designer', productId, task: 'TEST: a brand sheet', origin: 'night' }])
      await executeTask(id).catch(() => null)
      const t = await taskRow(id)
      expect(t.status).toBe('failed')
      expect(t.error_message).toBe('MarkOS can’t read ai-policy.json in its folder on this computer, so Designer didn’t take its Test or start its first task. Fix or delete that file, then try again.')
      expect(tests).toBe(0)
    } finally {
      if (before) fs.writeFileSync(file, before)
      else fs.rmSync(file, { force: true })
    }
  })

  it('a usage limit during the Test isn’t a failed Test: the task waits, and nothing is remembered', async () => {
    await approveRole('designer')
    const { ProviderError } = await import('@/lib/llm/types')
    setFakeHandler(req => {
      if (isTest(req.prompt)) throw new ProviderError('Claude usage limit reached', 'usage_limit', 429, new Date(Date.now() + 3600_000))
      return { text: deliverable(req.jsonSchema) ? RESULT : '{}' }
    })
    const { executeTask } = await import('@/lib/engine/execs/tasks')
    const [id] = await createTasks([{ exec: 'designer', productId, task: 'TEST: a brand sheet', origin: 'night' }])
    await executeTask(id).catch(() => null)
    expect((await taskRow(id)).status).toBe('waiting')
    const { aiPolicy } = await import('@/lib/company/privacy')
    const kept = aiPolicy().firstTests?.designer
    const started = new Date((await seatRow('designer')).trial_started_at).getTime()
    expect(kept === undefined || Date.parse(kept.trial) !== started).toBe(true)
  })

  it('a model saved on the Designer’s row reaches its calls and not Marketing’s', async () => {
    await approveRole('designer')
    const forced = process.env.MARKOS_FORCE_MODEL
    const [{ agent_models: profileBefore }] = await sql`select agent_models from profiles where id = 1`
    const cmoBefore = (await seatRow('cmo')).model
    // hiredModelOf answers null while a test forces one model for everything.
    delete process.env.MARKOS_FORCE_MODEL
    try {
      const { POST } = await import('@/app/api/settings/models/route')
      const res = await POST(new Request('http://localhost/api/settings/models', { method: 'POST', body: JSON.stringify({ ...(profileBefore ?? {}), designer: 'ollama:designer-only-7c' }) }))
      expect(res.status).toBe(200)
      expect((await seatRow('designer')).model).toBe('ollama:designer-only-7c')
      const { loadModelOverrides } = await import('@/lib/company/seats')
      await loadModelOverrides()
      const { withItem } = await import('@/lib/company/call')
      const { effectiveModel } = await import('@/lib/company/llm')
      const inDesigner = await withItem({ taskId: null, seat: 'designer', runId: '00000000-0000-4000-8000-0000000007c2' }, async () => effectiveModel('creative', {}))
      expect(inDesigner).toEqual({ provider: 'ollama', model: 'designer-only-7c' })
      // Marketing's calls as the same AI key, and Marketing's own pick, are untouched.
      expect(effectiveModel('creative', {})).not.toEqual({ provider: 'ollama', model: 'designer-only-7c' })
      const inMarketing = await withItem({ taskId: null, seat: 'cmo', runId: '00000000-0000-4000-8000-0000000007c3' }, async () => effectiveModel('creative', {}))
      expect(inMarketing).not.toEqual({ provider: 'ollama', model: 'designer-only-7c' })
      expect((await seatRow('cmo')).model).toBe(cmoBefore)
      const [{ agent_models: profileAfter }] = await sql`select agent_models from profiles where id = 1`
      expect(profileAfter?.creative ?? null).toBe(profileBefore?.creative ?? null)
    } finally {
      process.env.MARKOS_FORCE_MODEL = forced
      await sql`update profiles set agent_models = ${sql.json(profileBefore ?? {})} where id = 1`
      const { loadModelOverrides } = await import('@/lib/company/seats')
      await loadModelOverrides()
    }
  })

  it('7c fix: Turn it back on tests a role you added on its own pick, not its AI key’s model', async () => {
    await approveRole('designer')
    const forced = process.env.MARKOS_FORCE_MODEL
    // The Designer's own pick, on the test AI (fake), so the Test it gets stays off the network.
    await sql`update seats set model = 'fake:designer-own-7c', tripped_at = now(), tripped_reason = 'TEST: tripped' where key = 'designer'`
    const sent: string[] = []
    setFakeHandler(req => {
      if (isTest(req.prompt)) sent.push(req.model)
      return { text: deliverable(req.jsonSchema) ? RESULT : '{}' }
    })
    // The team's AI is the test AI too, so the AI key's model (what the old code tested) is never a real one.
    const [{ agent_models: profileBefore }] = await sql`select agent_models from profiles where id = 1`
    await sql`update profiles set agent_models = ${sql.json({ _default: 'fake:team-7c' })} where id = 1`
    // hiredModelOf answers null while a test forces one model for everything.
    delete process.env.MARKOS_FORCE_MODEL
    try {
      const { loadModelOverrides } = await import('@/lib/company/seats')
      await loadModelOverrides()
      const { modelFor } = await import('@/lib/llm/models')
      expect(modelFor('creative')).toEqual({ provider: 'fake', model: 'team-7c' })
      const { POST } = await import('@/app/api/settings/models/route')
      const res = await POST(new Request('http://localhost/api/settings/models', { method: 'POST', body: JSON.stringify({ clearTrip: 'designer' }) }))
      expect(sent).toEqual(['designer-own-7c'])
      expect(res.status).toBe(200)
      expect((await seatRow('designer')).tripped_at).toBeNull()
    } finally {
      process.env.MARKOS_FORCE_MODEL = forced
      await sql`update profiles set agent_models = ${sql.json(profileBefore ?? {})} where id = 1`
      const { loadModelOverrides } = await import('@/lib/company/seats')
      await loadModelOverrides()
    }
  })

  it('7c fix: the AI Engineer’s default model has one source: engineerModel reads ENGINEER_DEFAULT_MODEL', async () => {
    const { ENGINEER_DEFAULT_MODEL } = await import('@/lib/company/seats')
    const { engineerModel } = await import('@/lib/engineer/preflight')
    const { parseRef } = await import('@/lib/llm/models')
    // No pick of its own (and none can be read while a test forces one model): the default.
    expect(`claude-code:${engineerModel()}`).toBe(ENGINEER_DEFAULT_MODEL)
    expect(parseRef(ENGINEER_DEFAULT_MODEL)?.provider).toBe('claude-code')
    // No second literal in lib/engineer.
    const src = readSource(path.join(__dirname, '../../lib/engineer/preflight.ts'))
    expect(src.slice(src.indexOf('export function engineerModel'), src.indexOf('export function engineerModel') + 400)).not.toMatch(/'sonnet'/)
  })

  it('7c fix: the AI Engineer runs on the Claude Code model saved on its row; Turn it back on falls back to its default, never Engineering’s model', async () => {
    await sql`insert into seats (key, name, title, runs_as, reports_to, owns, capabilities, level, status, origin, created_at, model)
      values ('ai_engineer', 'AI Engineer', 'prepares code changes in its own copy of one repo you pick', 'cto', 'cto', '{}', '{code}', 'L1', 'off', 'founder', now(), 'claude-code:opus')`
    const forced = process.env.MARKOS_FORCE_MODEL
    const { ENGINEER_DEFAULT_MODEL, loadModelOverrides } = await import('@/lib/company/seats')
    const { engineerModel } = await import('@/lib/engineer/preflight')
    const { seatOwnModel } = await import('@/lib/company/llm')
    const { parseRef } = await import('@/lib/llm/models')
    // Engineering's model is the test AI here, so "never Engineering's" can be told apart.
    const [{ agent_models: profileBefore }] = await sql`select agent_models from profiles where id = 1`
    await sql`update profiles set agent_models = ${sql.json({ _default: 'fake:team-7c' })} where id = 1`
    // hiredModelOf answers null while a test forces one model for everything.
    delete process.env.MARKOS_FORCE_MODEL
    try {
      await loadModelOverrides()
      const { modelFor } = await import('@/lib/llm/models')
      expect(modelFor('cto')).toEqual({ provider: 'fake', model: 'team-7c' })
      expect(engineerModel()).toBe('opus')
      expect(seatOwnModel('ai_engineer', 'cto', parseRef(ENGINEER_DEFAULT_MODEL))).toEqual({ provider: 'claude-code', model: 'opus' })
      // No pick of its own: the default, never Engineering's (cto) model.
      await sql`update seats set model = null where key = 'ai_engineer'`
      await loadModelOverrides()
      expect(engineerModel()).toBe(parseRef(ENGINEER_DEFAULT_MODEL)!.model)
      expect(seatOwnModel('ai_engineer', 'cto', parseRef(ENGINEER_DEFAULT_MODEL))).toEqual(parseRef(ENGINEER_DEFAULT_MODEL))
    } finally {
      process.env.MARKOS_FORCE_MODEL = forced
      await sql`update profiles set agent_models = ${sql.json(profileBefore ?? {})} where id = 1`
      await loadModelOverrides()
    }
  })

  it('the AI Engineer’s row offers Claude Code models only, and the server refuses any other', async () => {
    await sql`insert into seats (key, name, title, runs_as, reports_to, owns, capabilities, level, status, origin, created_at)
      values ('ai_engineer', 'AI Engineer', 'prepares code changes in its own copy of one repo you pick', 'cto', 'cto', '{}', '{code}', 'L1', 'off', 'founder', now())`
    const { hiredRows } = await import('@/lib/ui/settings-view')
    const rows = hiredRows(await listSeatsNow())
    const row = rows.find(r => r.key === 'ai_engineer')!
    expect(row).toMatchObject({ claudeOnly: true, current: 'claude-code:sonnet' })
    // On the screen: its list holds Claude Code models only; another role's holds them all.
    const { SeatModels } = await import('@/components/settings/seat-models')
    const models = [{ value: 'claude-code:sonnet', label: 'Sonnet (Claude Code)' }, { value: 'claude-code:opus', label: 'Opus (Claude Code)' }, { value: 'gemini:flash', label: 'Gemini Flash' }]
    const html = renderToStaticMarkup(createElement(SeatModels, { seats: [], models, hired: [row, { key: 'designer', name: 'Designer', title: 'Design', current: 'claude-code:sonnet' }] }))
    const selects = html.split('<select').slice(1)
    expect(selects).toHaveLength(2)
    expect(selects[0]).not.toContain('gemini:flash')
    expect(selects[0]).toContain('claude-code:opus')
    expect(selects[1]).toContain('gemini:flash')
    // On the server: refused before anything is saved, and by setSeatModel too.
    const { POST } = await import('@/app/api/settings/models/route')
    const refused = await POST(new Request('http://localhost/api/settings/models', { method: 'POST', body: JSON.stringify({ ai_engineer: 'gemini:gemini-3.8-flash' }) }))
    expect(refused.status).toBe(400)
    expect((await refused.json()).error).toBe('The AI Engineer works only with Claude Code, so pick a Claude Code model for it.')
    expect((await seatRow('ai_engineer')).model).toBeNull()
    const { ENGINEER_CLAUDE_ONLY, setSeatModel, splitModelChoices } = await import('@/lib/company/seats')
    await expect(setSeatModel('ai_engineer', 'gemini:gemini-3.8-flash')).rejects.toThrow(ENGINEER_CLAUDE_ONLY)
    // Its own default is Sonnet, whatever the team's AI: Opus is kept even on an Opus team.
    const agents = [{ key: 'cto', defaultRef: 'claude-code:sonnet' }]
    expect(splitModelChoices({ ai_engineer: 'claude-code:opus' }, { _default: 'claude-code:opus' }, ['ai_engineer'], agents, { ai_engineer: 'cto' }).seats.ai_engineer).toBe('claude-code:opus')
    expect(splitModelChoices({ ai_engineer: 'claude-code:sonnet' }, {}, ['ai_engineer'], agents, { ai_engineer: 'cto' }).seats.ai_engineer).toBeNull()
  })
})
