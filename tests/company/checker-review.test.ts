import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import type { ProviderRequest } from '@/lib/llm/types'
import {
  CHECKER_OFF, FROM_OFF_SEAT, LIMIT_REACHED, MAYBE_SAME, MAX_TRIES, PAUSED_DUE, REVISED_BY_CHECKER, SAME_AI, SAME_MAKER, TRIED_OUT,
  CHANGED_WHILE_READ, aiPair, batchWhy, batchable, blockingIssues, byLabel, checkAgain, checkGroup, checkRunDrafts, checkView, codeFailedText, draftSeat, draftVersion, fenceRunDrafts, loadGroup,
  notCheckedState, queueUnchecked, readAgain, readChecked, requeueChecks, resetUncheckedForTests, runCheck, sameWords, secondAiLabel,
  uncheckedSpentForTests, type CheckView,
} from '@/lib/company/checker'
import { createHash } from 'node:crypto'
import { forgetSeatStates } from '@/lib/company/seat-of'
import { approveContent, editContent } from '@/lib/engine/items'
import { bulkResultLine, offSeatLine } from '@/lib/ui/review-keys'
import { newProduct, taskIn } from './work-helpers'

// Review of Slice 5a, items 3-7: Approve all skips an off team member's drafts and snoozed ones and
// re-runs code's blocking checks; "a second AI" only on proof; the X limit counts hashtags; drafts
// not checked yet go back to the Checker, three tries at most; a Checker revision keeps History.

const TAGS = ['launch', 'buildinpublic']
const long = (n: number) => 'x'.repeat(n)

describe('who checked it (pure)', () => {
  const ref = (provider: string, model: string) => ({ provider, model }) as Parameters<typeof aiPair>[0]
  it('a second AI only when both makers are known and differ', () => {
    expect(aiPair(ref('gemini', 'gemini-2.5-pro'), ref('claude-code', 'sonnet'))).toBe('second_ai')
    expect(aiPair(ref('anthropic', 'claude-opus'), ref('gemini', 'gemini-2.5-flash'))).toBe('second_ai')
  })
  it('Claude Code and an Anthropic key are one maker: the same model is the same AI, another model says so', () => {
    expect(aiPair(ref('claude-code', 'sonnet'), ref('anthropic', 'sonnet'))).toBe('same_ai')
    expect(aiPair(ref('anthropic', 'claude-opus'), ref('claude-code', 'sonnet'))).toBe('same_maker')
    expect(aiPair(ref('gemini', 'a'), ref('gemini', 'a'))).toBe('same_ai')
  })
  it('an OpenAI-compatible address or Ollama: the same address and model is the same AI; anything else may be the same', () => {
    const bases = { compat: 'https://router.example.test/v1', ollama: 'http://127.0.0.1:11434' }
    expect(aiPair(ref('openai-compat', 'm1'), ref('openai-compat', 'm1'), bases)).toBe('same_ai')
    expect(aiPair(ref('openai-compat', 'm1'), ref('openai-compat', 'm2'), bases)).toBe('maybe_same')
    expect(aiPair(ref('ollama', 'llama3'), ref('ollama', 'llama3'), bases)).toBe('same_ai')
    expect(aiPair(ref('ollama', 'gemma3'), ref('gemini', 'gemini-2.5-pro'), bases)).toBe('maybe_same')
    expect(aiPair(ref('openai-compat', 'claude'), ref('claude-code', 'sonnet'), bases)).toBe('maybe_same')
    expect(aiPair(ref('openai-compat', 'llama3'), ref('ollama', 'llama3'), bases)).toBe('maybe_same')
  })
  it('each answer has its own plain words', () => {
    expect(byLabel('same_ai', 'x')).toBe(SAME_AI)
    expect(byLabel('second_ai', 'gemini:pro')).toBe(secondAiLabel('gemini:pro'))
    expect(byLabel('same_maker', 'x')).toBe(SAME_MAKER)
    expect(byLabel('maybe_same', 'x')).toBe(MAYBE_SAME)
    expect(byLabel(null, null)).toBeNull()
    expect(readChecked({ version: 'v', state: 'passed', code: [], checker: [], by: 'maybe_same', model: 'm', at: 'x' })?.by).toBe('maybe_same')
  })
})

describe('the text that will be posted (pure)', () => {
  it('an X post of 270 characters with its hashtags is over the limit', () => {
    expect(blockingIssues({ body: long(270), platform: 'twitter' }, [])).toEqual([])
    const out = blockingIssues({ body: long(270), hashtags: TAGS, platform: 'twitter' }, [])
    expect(out[0].what).toMatch(/294 characters with its hashtags, over X’s 280/)
    // Hashtags already in the body aren't added twice (lib/social/post-text.ts).
    expect(blockingIssues({ body: `${long(250)} #launch`, hashtags: ['launch'], platform: 'twitter' }, [])).toEqual([])
  })
  it('a placeholder or a key in a hashtag blocks too', () => {
    expect(blockingIssues({ body: 'Fine.', hashtags: ['[Name]'] }, [])[0].what).toMatch(/\[Name\]/)
  })
  it('the version covers the hashtags; a draft with none hashes as before', () => {
    const w = { title: 'T', body: 'B' }
    expect(draftVersion({ ...w, hashtags: [] })).toBe(draftVersion(w))
    expect(draftVersion({ ...w, hashtags: ['a'] })).not.toBe(draftVersion(w))
    expect(draftVersion({ ...w, hashtags: ['a'] })).not.toBe(draftVersion({ ...w, hashtags: ['b'] }))
  })
})

describe('checks stored before hashtags counted (round 2)', () => {
  const words = { title: 'T', body: 'B', hashtags: ['launch'] }
  const before = createHash('sha256').update('T\u0000B').digest('hex').slice(0, 16)
  const old = { version: before, state: 'passed', code: [], checker: [], by: 'same_ai', model: 'm', at: '2026-11-30T00:00:00Z' }
  it('a post that already had hashtags keeps its stored check, not "Edited by you after the check"', () => {
    expect(sameWords(old, words)).toBe(true)
    expect(checkView(old, words)).toMatchObject({ state: 'passed', stale: false })
  })
  it('a check stored since covers the hashtags: the same hash on a v2 check is stale, and an edit to the words is stale either way', () => {
    expect(checkView({ ...old, v: 2 }, words).stale).toBe(true)
    expect(checkView({ ...old, version: draftVersion(words), v: 2 }, words).stale).toBe(false)
    expect(checkView(old, { ...words, body: 'Other' }).stale).toBe(true)
  })
})

describe('Approve all\'s rules (pure)', () => {
  const pass: CheckView = { state: 'passed', code: [], checker: [], label: SAME_AI, why: null, stale: false }
  it('a draft from a team member that is off, or snoozed, stays out like a flagged one', () => {
    expect(batchable(pass, { seatOff: true })).toBe(false)
    expect(batchWhy(pass, { seatOff: true })).toBe(FROM_OFF_SEAT)
    expect(batchable(pass, { snoozed: true })).toBe(false)
    expect(batchWhy(pass, { snoozed: true })).toMatch(/Snoozed/)
  })
  it('the seat that wrote a post: its task\'s seat, else Marketing', () => {
    expect(draftSeat('task:11111111-2222-3333-4444-555555555555:cpo:draft:0')).toBe('cpo')
    expect(draftSeat(null)).toBe('cmo')
  })
  it('the screen says how many, in one line', () => {
    expect(offSeatLine(0)).toBeNull()
    expect(offSeatLine(2)).toBe('2 from a team member that’s off: approve them one by one')
    expect(offSeatLine(1)).toBe('1 from a team member that’s off: approve it one by one')
    expect(bulkResultLine({ approved: 1, skipped: 3, off: 2, changed: 0 })).toBe('Approved 1, skipped 1 that need a look first, 2 from a team member that’s off: approve them one by one')
  })
})

describe('not checked yet, read again (pure)', () => {
  const w = { title: 'T', body: 'B' }
  const nc = (over: Record<string, unknown> = {}) => ({ version: draftVersion(w), state: 'not_checked', code: [], checker: [], by: null, model: null, at: '2026-12-01T10:00:00Z', why_not: 'The Checker’s AI didn’t answer', ...over })
  it('a read that ends not checked counts a try; the Checker off and Paused don\'t; the third asks for a click', () => {
    expect(notCheckedState(null, w, 'The Checker’s AI didn’t answer')).toEqual({ why_not: 'The Checker’s AI didn’t answer', tries: 1 })
    expect(notCheckedState(nc({ tries: 1 }), w, 'The Checker’s AI didn’t answer')).toEqual({ why_not: 'The Checker’s AI didn’t answer', tries: 2 })
    expect(notCheckedState(nc({ tries: 2 }), w, LIMIT_REACHED)).toEqual({ why_not: TRIED_OUT, tries: MAX_TRIES })
    expect(notCheckedState(nc({ tries: 2 }), w, CHECKER_OFF)).toEqual({ why_not: CHECKER_OFF, tries: 2 })
    expect(notCheckedState(nc({ tries: 2 }), w, PAUSED_DUE)).toEqual({ why_not: PAUSED_DUE, tries: 2 })
    // Tries from other words never count.
    expect(notCheckedState(nc({ tries: 2 }), { ...w, body: 'Other' }, 'The Checker’s AI didn’t answer').tries).toBe(1)
  })
  it('which may go back to the Checker now', () => {
    const today = '2026-12-02'
    expect(readAgain(nc(), today, false)).toBe(true)
    expect(readAgain(nc({ why_not: CHECKER_OFF }), today, false)).toBe(true)
    expect(readAgain(nc({ tries: MAX_TRIES, why_not: TRIED_OUT }), today, false)).toBe(false)
    expect(readAgain(nc({ edited: true, why_not: 'Edited by you after the check' }), today, false)).toBe(false)
    expect(readAgain(nc({ why_not: LIMIT_REACHED, at: '2026-12-02T01:00:00Z' }), today, false)).toBe(false)
    expect(readAgain(nc({ why_not: LIMIT_REACHED }), today, false)).toBe(true)
    expect(readAgain(nc({ why_not: 'Keep everything on this computer is on, and the Checker’s AI isn’t on this computer' }), today, true)).toBe(false)
    expect(readAgain(nc({ state: 'passed' }), today, false)).toBe(false)
    expect(readAgain(null, today, false)).toBe(false)
  })
})

describe.skipIf(!process.env.MARKOS_TEST_DB_URL)('the Checker after review (test database)', () => {
  let productId = ''
  const calls = { check: 0, revise: 0 }
  const prompts: string[] = []
  const isCheck = (r: ProviderRequest) => r.system.startsWith('You are the Checker')
  const isRevise = (r: ProviderRequest) => r.system.startsWith('The Checker read your drafts')
  function checker(issues: object[] = [], revised?: Array<{ title: string; body: string }>) {
    setFakeHandler(req => {
      if (isCheck(req)) {
        calls.check++
        prompts.push(req.prompt)
        const now = calls.check === 1 ? issues : []
        return { text: JSON.stringify({ verdict: now.length ? 'revise' : 'pass', issues: now }) }
      }
      if (isRevise(req)) { calls.revise++; return { text: JSON.stringify({ drafts: revised ?? [] }) } }
      return { text: req.jsonSchema ? '{}' : 'notes' }
    })
  }
  async function post(fields: Record<string, unknown> = {}) {
    const { data, error } = await db().from('content_items').insert({
      product_id: productId, platform: 'linkedin', title: 'TEST review post', body: 'A plain post about the product.', status: 'draft', ...fields,
    }).select('id, updated_at').single()
    if (error) throw error
    return data as { id: string; updated_at: string }
  }
  const checked = async (id: string) => readChecked((await db().from('content_items').select('checked').eq('id', id).single()).data!.checked)
  const group = async (id: string) => (await loadGroup(`post:${id}`))!
  const bulk = async (items: Array<{ id: string; version: string }>) => {
    const { POST } = await import('@/app/api/items/content/bulk/route')
    return (await POST(new Request('http://localhost/api/items/content/bulk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ productId, items }) }))).json()
  }
  const fresh = async (id: string) => (await db().from('content_items').select('id, updated_at').eq('id', id).single()).data as { id: string; updated_at: string }
  const seat = async (key: string, status: string) => { await db().from('seats').update({ status }).eq('key', key); forgetSeatStates() }

  beforeAll(async () => {
    productId = await newProduct('TEST checker review', { url: '', description: 'A tool with 1200 users.' })
    process.env.MARKOS_NO_WAKE = '1'
  })
  afterEach(async () => {
    calls.check = 0; calls.revise = 0; prompts.length = 0
    setFakeHandler(req => ({ text: req.jsonSchema ? '{}' : 'notes' }))
    for (const k of ['cpo', 'gate']) await seat(k, 'active')
    resetUncheckedForTests()
  })
  afterAll(async () => {
    delete process.env.MARKOS_NO_WAKE
    const items = (await db().from('content_items').select('id').eq('product_id', productId)).data!.map(r => r.id)
    if (items.length) await db().from('item_versions').delete().in('item_id', items)
    const tasks = (await db().from('tasks').select('id').eq('product_id', productId)).data!.map(t => t.id)
    if (tasks.length) await db().from('run_events').delete().in('task_id', tasks)
    await db().from('content_items').delete().eq('product_id', productId)
    await db().from('agent_outputs').delete().eq('product_id', productId)
    await db().from('agent_runs').delete().eq('product_id', productId)
    await db().from('tasks').delete().eq('product_id', productId)
    await db().from('products').delete().eq('id', productId)
  })

  it('Approve all skips a passed draft from a team member that is off, and a snoozed one, and says how many; one click still approves it', async () => {
    checker()
    const task = await taskIn('done', { exec: 'cpo', product_id: productId, task: 'TEST review task' })
    const fromCpo = await post({ title: 'TEST review from cpo', source_key: `task:${task}:cpo:draft:0` })
    const plain = await post({ title: 'TEST review plain' })
    const snoozed = await post({ title: 'TEST review snoozed', snoozed_until: new Date(Date.now() + 86400_000).toISOString() })
    for (const d of [fromCpo, plain, snoozed]) expect(await checkGroup(await group(d.id))).toEqual(['passed'])
    await seat('cpo', 'off')
    const out = await bulk(await Promise.all([fromCpo, plain, snoozed].map(d => fresh(d.id).then(r => ({ id: r.id, version: r.updated_at })))))
    expect(out).toMatchObject({ approved: 1, skipped: 2, off: 1 })
    expect(out.reasons.find((r: { id: string }) => r.id === fromCpo.id).why).toBe(FROM_OFF_SEAT)
    expect(out.reasons.find((r: { id: string }) => r.id === snoozed.id).why).toMatch(/Snoozed/)
    expect(bulkResultLine(out)).toMatch(/1 from a team member that’s off: approve it one by one/)
    // A single click still approves it.
    await approveContent(fromCpo.id, (await fresh(fromCpo.id)).updated_at)
    expect((await db().from('content_items').select('status').eq('id', fromCpo.id).single()).data!.status).toBe('approved')
  })

  it('Approve all runs code\'s blocking checks again on the server: a stored pass doesn\'t carry an X post over its limit with hashtags', async () => {
    const words = { title: 'TEST review x', body: long(270), platform: 'twitter' }
    // A pass stored by a check that didn't count the hashtags.
    const d = await post({ ...words, hashtags: TAGS, checked: { version: draftVersion({ ...words, hashtags: TAGS }), state: 'passed', code: [], checker: [], by: 'same_ai', model: 'fake:fake', at: new Date().toISOString() } })
    const out = await bulk([{ id: d.id, version: (await fresh(d.id)).updated_at }])
    expect(out).toMatchObject({ approved: 0, skipped: 1 })
    expect(out.reasons[0].why).toBe(codeFailedText(blockingIssues({ ...words, hashtags: TAGS })[0]))
  })

  it('the Checker and the X length check read the text that will be posted, hashtags included', async () => {
    checker()
    const over = await post({ platform: 'twitter', body: long(270), hashtags: TAGS })
    expect(await checkGroup(await group(over.id))).toEqual(['code_failed'])
    expect(calls.check).toBe(0)
    const short = await post({ platform: 'twitter', body: 'A short post.', hashtags: TAGS })
    expect(await checkGroup(await group(short.id))).toEqual(['passed'])
    expect(prompts[0]).toContain('#launch #buildinpublic')
    // A hashtag edit makes the check stale.
    await db().from('content_items').update({ hashtags: ['other'] }).eq('id', short.id)
    const row = (await db().from('content_items').select('title, body, hashtags, platform, checked').eq('id', short.id).single()).data!
    expect(checkView(row.checked, { title: row.title, body: row.body, hashtags: row.hashtags, platform: row.platform }).stale).toBe(true)
  })

  it('a draft not checked yet goes back to the Checker once it can read it; three tries, then it waits for Check again', async () => {
    resetUncheckedForTests()
    setFakeHandler(req => { if (isCheck(req)) { calls.check++; throw new Error('provider down') } return { text: '{}' } })
    const d = await post({ title: 'TEST review retry', created_at: '2019-01-01T00:00:00Z' })
    expect(await checkGroup(await group(d.id))).toEqual(['not_checked'])
    expect(await checked(d.id)).toMatchObject({ tries: 1 })
    // The next tick (here, the queue run by hand) reads it again, up to the third try.
    for (let n = 2; n <= MAX_TRIES; n++) {
      resetUncheckedForTests()
      expect(await queueUnchecked({ night: true })).toContain(`post:${d.id}`)
      expect(await checked(d.id)).toMatchObject({ tries: n })
    }
    expect((await checked(d.id))!.why_not).toBe(TRIED_OUT)
    resetUncheckedForTests()
    expect(await queueUnchecked({ night: true })).not.toContain(`post:${d.id}`)
    // Check again starts the count over and asks for one read: by day a wake, which the minute's
    // re-queue doesn't take a second time while it waits or reads (round 2).
    checker()
    await checkAgain('post', d.id)
    resetUncheckedForTests()
    expect(await queueUnchecked({ night: true })).not.toContain(`post:${d.id}`)
    const end = Date.now() + 30_000
    while ((await checked(d.id))?.state !== 'passed') { if (Date.now() > end) throw new Error('Check again never read it'); await new Promise(r => setTimeout(r, 100)) }
    expect((await checked(d.id))!.tries).toBeUndefined()
  })

  it('drafts written while the Checker was off go back to it when it is on again, not before', async () => {
    checker()
    await seat('gate', 'off')
    const d = await post({ title: 'TEST review off', created_at: '2019-01-02T00:00:00Z' })
    expect(await checkGroup(await group(d.id))).toEqual(['not_checked'])
    expect(await checked(d.id)).toMatchObject({ why_not: CHECKER_OFF, tries: 0 })
    resetUncheckedForTests()
    expect(await queueUnchecked({ night: true })).not.toContain(`post:${d.id}`)
    await seat('gate', 'active')
    resetUncheckedForTests()
    expect(await queueUnchecked({ night: true })).toContain(`post:${d.id}`)
    expect((await checked(d.id))!.state).toBe('passed')
    // Check again is refused while the Checker is off, with what to do.
    await seat('gate', 'off')
    const { POST } = await import('@/app/api/checks/route')
    const res = await POST(new Request('http://localhost/api/checks', { method: 'POST', body: JSON.stringify({ kind: 'post', id: d.id }) }))
    expect(res.status).toBe(409)
    expect((await res.json()).error).toMatch(/The Checker is off/)
  })

  it('the triggers: the minute tick, Resume and the Checker turned back on all queue the drafts again', async () => {
    const { read, rel, sourceFiles } = await import('../ui/source')
    const file = (p: string) => read(sourceFiles('lib').find(f => rel(f) === p)!)
    expect(file('lib/company/leases.ts')).toMatch(/requeueChecks\(\)/)
    expect(file('lib/company/controls.ts')).toMatch(/requeueChecks\(\)/)
    expect(file('lib/company/seats.ts').split("if (key === 'gate') { const { requeueChecks }").length - 1).toBe(2)
  })

  it('a Checker revision keeps the words it replaced in History; a revision that is dropped keeps nothing', async () => {
    checker([{ severity: 'must_fix', problem: '[1] Too vague', fix: 'x' }], [{ title: 'TEST review post', body: 'It checks your drafts first.' }])
    const d = await post({ body: 'Something vague.' })
    expect(await checkGroup(await group(d.id))).toEqual(['passed'])
    const versions = (await db().from('item_versions').select('item_table, content, reason').eq('item_id', d.id)).data!
    expect(versions).toHaveLength(1)
    expect(versions[0]).toMatchObject({ item_table: 'content_items', reason: REVISED_BY_CHECKER })
    expect((versions[0].content as { body: string }).body).toBe('Something vague.')
    // Approved while the Checker read it: the revision is dropped, and so is its History copy.
    calls.check = 0
    const e = await post({ body: 'Another vague one.' })
    setFakeHandler(async req => {
      if (isCheck(req)) {
        calls.check++
        if (calls.check === 1) await db().from('content_items').update({ status: 'approved', updated_at: new Date().toISOString() }).eq('id', e.id)
        return { text: JSON.stringify({ verdict: 'revise', issues: [{ severity: 'must_fix', problem: '[1] Too vague', fix: 'x' }] }) }
      }
      if (isRevise(req)) return { text: JSON.stringify({ drafts: [{ title: 'TEST review post', body: 'The Checker rewrote this.' }] }) }
      return { text: '{}' }
    })
    await checkGroup(await group(e.id))
    expect((await db().from('item_versions').select('id').eq('item_id', e.id)).data).toEqual([])
    expect((await db().from('content_items').select('body').eq('id', e.id).single()).data!.body).toBe('Another vague one.')
  })

  it('round 2: a queued draft you edit or approve before its turn is left alone: no AI call, your words untouched', async () => {
    checker([{ severity: 'must_fix', problem: '[1] Too vague', fix: 'x' }], [{ title: 'TEST review post', body: 'The Checker rewrote this.' }])
    const prior = (words: { title: string; body: string }) => ({ version: draftVersion(words), state: 'not_checked', code: [], checker: [], by: null, model: null, at: new Date().toISOString(), why_not: 'The Checker’s AI didn’t answer', tries: 1 })
    const edited = await post({ body: 'Queued words.', checked: prior({ title: 'TEST review post', body: 'Queued words.' }) })
    const approved = await post({ body: 'Queued too.', checked: prior({ title: 'TEST review post', body: 'Queued too.' }) })
    // Queued (the wake holds only the id), then you act before its turn comes.
    await editContent(edited.id, { body: 'My own words.' })
    await approveContent(approved.id, (await fresh(approved.id)).updated_at)
    expect(await runCheck(`post:${edited.id}`)).toEqual([])
    expect(await runCheck(`post:${approved.id}`)).toEqual([])
    expect(calls).toEqual({ check: 0, revise: 0 })
    expect((await db().from('content_items').select('body').eq('id', edited.id).single()).data!.body).toBe('My own words.')
    expect(await checked(edited.id)).toMatchObject({ edited: true })
    expect((await db().from('item_versions').select('id').in('item_id', [edited.id, approved.id]).eq('reason', REVISED_BY_CHECKER)).data).toEqual([])
  })

  it('round 2: a revision is written only onto the words the Checker read; an edit during the read keeps yours', async () => {
    const d = await post({ body: 'Vague words.' })
    setFakeHandler(async req => {
      if (isCheck(req)) {
        calls.check++
        // You edit while the Checker reads.
        if (calls.check === 1) await editContent(d.id, { body: 'Edited during the read.' })
        return { text: JSON.stringify({ verdict: 'revise', issues: [{ severity: 'must_fix', problem: '[1] Too vague', fix: 'x' }] }) }
      }
      if (isRevise(req)) { calls.revise++; return { text: JSON.stringify({ drafts: [{ title: 'TEST review post', body: 'The Checker rewrote this.' }] }) } }
      return { text: '{}' }
    })
    await checkGroup(await group(d.id))
    expect((await db().from('content_items').select('body').eq('id', d.id).single()).data!.body).toBe('Edited during the read.')
    expect(await checked(d.id)).toMatchObject({ edited: true })
  })

  it('round 2: across minute ticks a draft being read is not queued again, spends one slot and gets one read, however long the read takes', async () => {
    // Letters only: a number with no source would flag it, and this test waits for a pass.
    const body = `Old words ${String(Date.now()).replace(/\d/g, c => 'abcdefghij'[Number(c)])}.`
    const d = await post({ body, created_at: '2000-01-01T00:00:00Z', checked: { version: draftVersion({ title: 'TEST review post', body }), state: 'not_checked', code: [], checker: [], by: null, model: null, at: '2026-11-30T00:00:00Z', why_not: 'The Checker’s AI didn’t answer', tries: 1 } })
    let release: () => void = () => {}
    const gate = new Promise<void>(r => { release = r })
    let mine = 0
    setFakeHandler(async req => {
      if (!isCheck(req)) return { text: '{}' }
      if (req.prompt.includes(body)) { mine++; await gate }
      return { text: JSON.stringify({ verdict: 'pass', issues: [] }) }
    })
    resetUncheckedForTests()
    delete process.env.MARKOS_NO_WAKE
    try {
      expect(await requeueChecks()).toContain(`post:${d.id}`)
      const spent = uncheckedSpentForTests()
      const end = Date.now() + 30_000
      while (mine === 0) { if (Date.now() > end) throw new Error('the read never started'); await new Promise(r => setTimeout(r, 50)) }
      // Three more minutes go by while the read is still out (a read longer than 60 s).
      for (let tick = 0; tick < 3; tick++) {
        expect(await requeueChecks()).not.toContain(`post:${d.id}`)
        expect(uncheckedSpentForTests()).toBe(spent)
      }
      release()
      const done = Date.now() + 30_000
      while ((await checked(d.id))?.state !== 'passed') { if (Date.now() > done) throw new Error('the read never finished'); await new Promise(r => setTimeout(r, 100)) }
      // Passed: the next tick leaves it alone, and it was read once.
      expect(await requeueChecks()).not.toContain(`post:${d.id}`)
      await new Promise(r => setTimeout(r, 300))
      expect(mine).toBe(1)
    } finally {
      release()
      process.env.MARKOS_NO_WAKE = '1'
    }
  }, 90_000)
  // Round 3: the minute's re-queue and a run's or a task's own check.
  async function runWithOutput(status: string) {
    const { data: run } = await db().from('agent_runs').insert({ product_id: productId, run_type: 'agent:content', status }).select('id').single()
    const { data: out } = await db().from('agent_outputs').insert({ run_id: run!.id, product_id: productId, agent_name: 'content', output_type: 'content_calendar', content_json: {} }).select('id').single()
    return { run: run!.id as string, output: out!.id as string }
  }

  it('round 3: a tick leaves alone the posts of a marketing run still running; once the run has ended (failed) they are queued once', async () => {
    checker()
    const { run, output } = await runWithOutput('running')
    const d = await post({ title: 'TEST review owned', created_at: '2000-01-02T00:00:00Z', output_id: output })
    resetUncheckedForTests()
    expect(await queueUnchecked({ night: true })).not.toContain(`post:${d.id}`)
    expect(await checked(d.id)).toBeNull()
    // The run ended without its review (failed): an orphan, read once.
    await db().from('agent_runs').update({ status: 'failed' }).eq('id', run)
    resetUncheckedForTests()
    expect(await queueUnchecked({ night: true })).toContain(`post:${d.id}`)
    expect((await checked(d.id))!.state).toBe('passed')
    resetUncheckedForTests()
    expect(await queueUnchecked({ night: true })).not.toContain(`post:${d.id}`)
  })

  it('round 3: a draft with no owner link waits 30 minutes (or a restart) before a tick takes it', async () => {
    checker()
    const d = await post({ title: 'TEST review new orphan' })
    resetUncheckedForTests()
    expect(await queueUnchecked({ night: true })).not.toContain(`post:${d.id}`)
    await db().from('content_items').update({ created_at: new Date(Date.now() - 31 * 60_000).toISOString() }).eq('id', d.id)
    resetUncheckedForTests()
    expect(await queueUnchecked({ night: true })).toContain(`post:${d.id}`)
  })

  it('round 4: an empty orphan draft is never queued, so it can\'t spend the day\'s slots', async () => {
    checker()
    const old = new Date(Date.now() - 31 * 60_000).toISOString()
    const empty = await post({ title: 'TEST review empty', body: '' })
    const blank = await post({ title: 'TEST review blank', body: '   ' })
    await db().from('content_items').update({ created_at: old }).in('id', [empty.id, blank.id])
    for (let tick = 0; tick < 3; tick++) {
      const queued = await queueUnchecked({ night: true })
      expect(queued).not.toContain(`post:${empty.id}`)
      expect(queued).not.toContain(`post:${blank.id}`)
    }
  })

  it('round 3: a run\'s review that began before a check rewrote its post doesn\'t store its stale pass over it', async () => {
    const { output } = await runWithOutput('running')
    const d = await post({ title: 'TEST review raced', body: 'Something vague.', output_id: output })
    // The run's review begins: it reads the output as it is now.
    const fences = await fenceRunDrafts('post', output)
    // Meanwhile a check reads the post, rewrites it and flags the rewrite.
    setFakeHandler(req => {
      if (isCheck(req)) return { text: JSON.stringify({ verdict: 'revise', issues: [{ severity: 'must_fix', problem: '[1] Still vague', fix: 'x' }] }) }
      if (isRevise(req)) return { text: JSON.stringify({ drafts: [{ title: 'TEST review raced', body: 'Rewritten by the check.' }] }) }
      return { text: '{}' }
    })
    expect(await checkGroup(await group(d.id))).toEqual(['flagged'])
    // The review ends with a pass of the original words: not stored. The newer check is left as it
    // is (5a item 105(b), 6a-1: a fenced-out verdict never overwrites a newer check).
    expect(await checkRunDrafts('post', output, 'content', { issues: [] }, null, fences)).toEqual(['flagged'])
    const now = await checked(d.id)
    expect(now!.state).toBe('flagged')
    // Words edited during the read, no newer check: the draft reads "Not checked yet".
    const edited = await post({ title: 'TEST review edited while read', body: 'Original words.', output_id: output })
    const before = await fenceRunDrafts('post', output)
    await db().from('content_items').update({ body: 'Edited while the review read it.', updated_at: new Date(Date.now() + 1000).toISOString() }).eq('id', edited.id)
    expect(await checkRunDrafts('post', output, 'content', { issues: [] }, null, before)).toContain('not_checked')
    const read = await checked(edited.id)
    expect(read).toMatchObject({ state: 'not_checked', why_not: CHANGED_WHILE_READ })
    expect(read!.tries ?? 0).toBe(0)
    // With nothing changed in between, the review's verdict is stored as before.
    const e = await post({ title: 'TEST review calm', output_id: output })
    const calm = await fenceRunDrafts('post', output)
    await checkRunDrafts('post', output, 'content', { issues: [] }, null, calm)
    expect((await checked(e.id))!.state).toBe('passed')
  })

  it('round 3: while a task\'s own check waits or reads, a tick doesn\'t queue its posts a second time', async () => {
    const task = await taskIn('done', { exec: 'cpo', product_id: productId, task: 'TEST review task check' })
    const body = `Task words ${String(Date.now()).replace(/\d/g, c => 'abcdefghij'[Number(c)])}.`
    const d = await post({ title: 'TEST review task post', body, created_at: '2000-01-03T00:00:00Z', source_key: `task:${task}:cpo:draft:0` })
    let release: () => void = () => {}
    const gate = new Promise<void>(r => { release = r })
    let mine = 0
    setFakeHandler(async req => {
      if (!isCheck(req)) return { text: '{}' }
      if (req.prompt.includes(body)) { mine++; await gate }
      return { text: JSON.stringify({ verdict: 'pass', issues: [] }) }
    })
    delete process.env.MARKOS_NO_WAKE
    try {
      const { requestCheck } = await import('@/lib/company/checker')
      await requestCheck(`task:${task}`)
      // At once (its check is waiting for its place) and while it reads: no second read is queued.
      resetUncheckedForTests()
      expect(await queueUnchecked()).not.toContain(`post:${d.id}`)
      const end = Date.now() + 30_000
      while (mine === 0) { if (Date.now() > end) throw new Error('the task\'s check never read'); await new Promise(r => setTimeout(r, 50)) }
      resetUncheckedForTests()
      expect(await queueUnchecked()).not.toContain(`post:${d.id}`)
      release()
      const done = Date.now() + 30_000
      while ((await checked(d.id))?.state !== 'passed') { if (Date.now() > done) throw new Error('the task\'s check never finished'); await new Promise(r => setTimeout(r, 100)) }
      await new Promise(r => setTimeout(r, 300))
      expect(mine).toBe(1)
    } finally {
      release()
      process.env.MARKOS_NO_WAKE = '1'
    }
  }, 90_000)
})
