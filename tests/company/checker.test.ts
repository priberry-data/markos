import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import type { ProviderRequest } from '@/lib/llm/types'
import {
  EDITED_AFTER, NOT_CHECKED, SAME_AI, UNCHECKED_PER_DAY, afterFounderEdit, batchWhy, batchable, blockingIssues,
  checkGroup, checkRunDrafts, checkView, codeFailedText, draftVersion, loadGroup, numbersNotInFacts, queueUnchecked,
  readChecked, resetUncheckedForTests, runCheck, secondAiLabel, setPageCheckForTests, whyNotChecked, type CheckView,
} from '@/lib/company/checker'
import { CodeFailed, approveContent, editContent } from '@/lib/engine/items'
import { newProduct, taskIn } from './work-helpers'
import fs from 'node:fs'
import type { NextRequest } from 'next/server'
import { requestCheck } from '@/lib/company/checker'
import { spendScope, withNight, withSpend } from '@/lib/company/call'
import { isWaking } from '@/lib/company/wakes'
import { isJobRunning } from '@/lib/utils/jobs'
import { setSeatModelsForTests } from '@/lib/company/llm'
import { aiPolicyFile } from '@/lib/company/privacy'

// Slice 5a-2 (D37-D41): every draft reaches the founder with a check, or "Not checked yet".

describe('code checks (pure)', () => {
  it('blocks a placeholder, a key shape, a live secret and an X post over 280 that is not a thread', () => {
    expect(blockingIssues({ body: 'Hi [Name], a note.' }, [])[0].what).toMatch(/\[Name\]/)
    expect(blockingIssues({ body: `Try ghp_${'a'.repeat(36)}` }, [])[0].what).toMatch(/key or password/)
    expect(blockingIssues({ body: 'our token is hunter2-very-long' }, ['hunter2-very-long'])[0].what).toMatch(/key or password/)
    expect(blockingIssues({ body: 'x'.repeat(281), platform: 'twitter' }, [])[0].what).toMatch(/281 characters/)
    expect(blockingIssues({ body: `1/ ${'x'.repeat(200)}\n2/ ${'y'.repeat(200)}`, platform: 'twitter' }, [])).toEqual([])
    expect(blockingIssues({ body: 'x'.repeat(400), platform: 'linkedin' }, [])).toEqual([])
    expect(blockingIssues({ title: 'Fine', body: 'A plain post.' }, [])).toEqual([])
  })

  it('flags numbers found nowhere in the facts; years, small counts and list markers are ignored', () => {
    expect(numbersNotInFacts('We grew 37% to 1,200 users in 2026.\n1. first\n2. second', 'We have 1200 users')).toEqual(['37%'])
    expect(numbersNotInFacts('3 reasons', '')).toEqual([])
    expect(numbersNotInFacts('Saves 4x the time', 'it saves 4x')).toEqual([])
  })
})

describe('the stored check (pure)', () => {
  const words = { title: 'T', body: 'A plain post.' }
  const stored = (over: Record<string, unknown> = {}) => ({
    version: draftVersion(words), state: 'passed', code: [], checker: [], by: 'same_ai', model: 'fake:fake', at: '2026-12-29T00:00:00Z', ...over,
  })

  it('no check reads "Not checked yet"; a check for other words reads "Edited by you after the check"', () => {
    expect(checkView(null, words)).toMatchObject({ state: 'not_checked', why: NOT_CHECKED, stale: false })
    expect(checkView({ nonsense: true }, words).why).toBe(NOT_CHECKED)
    const v = checkView(stored(), { ...words, body: 'Changed.' })
    expect(v).toMatchObject({ state: 'not_checked', why: EDITED_AFTER, stale: true, label: null })
    // A stale check never hides a blocking code result.
    expect(checkView(stored(), { ...words, body: 'Hi [Name]' }).state).toBe('code_failed')
  })

  it('the version is the words, so approving or undoing (updated_at) never makes a check stale', () => {
    expect(draftVersion({ title: 'T', body: 'A plain post.', platform: 'x' })).toBe(draftVersion(words))
    expect(draftVersion({ title: 'T2', body: 'A plain post.' })).not.toBe(draftVersion(words))
  })

  it('labels the AI that read it: the same one that wrote it, or a second one', () => {
    expect(checkView(stored(), words).label).toBe(SAME_AI)
    expect(checkView(stored({ by: 'second_ai', model: 'openai:gpt' }), words).label).toBe(secondAiLabel('openai:gpt'))
    expect(checkView(stored({ state: 'not_checked', by: null, model: null, why_not: 'The Checker is off' }), words)).toMatchObject({ label: null, why: 'The Checker is off' })
    expect(readChecked(stored({ state: 'maybe' }))).toBeNull()
  })

  it('only a current pass goes into Approve all; a pass never lifts a mark', () => {
    const pass: CheckView = { state: 'passed', code: [], checker: [], label: SAME_AI, why: null, stale: false }
    expect(batchable(pass)).toBe(true)
    expect(batchable(pass, { tainted: true })).toBe(false)
    expect(batchWhy(pass, { tainted: true })).toMatch(/customer/)
    expect(batchable(pass, { mayHaveGoneOut: true })).toBe(false)
    for (const state of ['flagged', 'code_failed', 'not_checked'] as const) {
      const v = { ...pass, state, code: state === 'code_failed' ? [{ what: 'It still contains [Name]', severity: 'block' as const }] : [], why: state === 'not_checked' ? NOT_CHECKED : null }
      expect(batchable(v)).toBe(false)
      expect(batchWhy(v)).toBeTruthy()
    }
  })

  it('says in one plain line why the Checker could not run', () => {
    expect(whyNotChecked({ name: 'SeatOff' })).toBe('The Checker is off')
    expect(whyNotChecked({ name: 'LocalOnlyRefused' })).toMatch(/Keep everything on this computer/)
    expect(whyNotChecked({ name: 'CapReached', cap: 'paused' })).toBe('Paused when it was due')
    expect(whyNotChecked({ name: 'CapReached', cap: 'dollars' })).toMatch(/limit/)
    expect(whyNotChecked({ name: 'CapReached', cap: 'attempts' })).toMatch(/didn’t answer/)
    expect(whyNotChecked(new Error('boom'))).toMatch(/didn’t answer/)
  })
})

describe.skipIf(!process.env.MARKOS_TEST_DB_URL)('the Checker (test database)', () => {
  let productId = ''
  const calls = { check: 0, revise: 0 }
  const isCheck = (r: ProviderRequest) => r.system.startsWith('You are the Checker')
  const isRevise = (r: ProviderRequest) => r.system.startsWith('The Checker read your drafts')
  /** The Checker answers `first`, then `second` on its next read; the writer revises with `revised`. */
  function checker(first: object[], second: object[] = [], revised?: (prompt: string) => Array<{ title: string; body: string }>) {
    let reads = 0
    setFakeHandler(req => {
      if (isCheck(req)) {
        calls.check++
        const issues = reads++ === 0 ? first : second
        return { text: JSON.stringify({ verdict: issues.some(i => (i as { severity: string }).severity === 'must_fix') ? 'revise' : 'pass', issues }) }
      }
      if (isRevise(req)) {
        calls.revise++
        return { text: JSON.stringify({ drafts: revised ? revised(req.prompt) : [] }) }
      }
      return { text: req.jsonSchema ? '{}' : 'notes' }
    })
  }
  async function post(fields: Record<string, unknown> = {}) {
    const { data, error } = await db().from('content_items').insert({
      product_id: productId, platform: 'linkedin', title: 'TEST checker post', body: 'A plain post about the product.', status: 'draft', ...fields,
    }).select('id, updated_at').single()
    if (error) throw error
    return data as { id: string; updated_at: string }
  }
  const checked = async (id: string) => readChecked((await db().from('content_items').select('checked').eq('id', id).single()).data!.checked)
  const group = async (id: string) => (await loadGroup(`post:${id}`))!

  beforeAll(async () => {
    productId = await newProduct('TEST checker', { url: 'https://checker.example.test', description: 'A tool with 1200 users.' })
    process.env.MARKOS_NO_WAKE = '1'
  })
  afterEach(() => {
    calls.check = 0; calls.revise = 0
    setPageCheckForTests(null)
    setFakeHandler(req => ({ text: req.jsonSchema ? '{}' : 'notes' }))
  })
  afterAll(async () => {
    delete process.env.MARKOS_NO_WAKE
    await db().from('seats').update({ tripped_at: null, status: 'active' }).eq('key', 'gate')
    const tasks = (await db().from('tasks').select('id').eq('product_id', productId)).data!.map(t => t.id)
    if (tasks.length) await db().from('run_events').delete().in('task_id', tasks)
    await db().from('run_events').delete().eq('seat', 'gate')
    await db().from('content_items').delete().eq('product_id', productId)
    await db().from('outreach_targets').delete().eq('product_id', productId)
    await db().from('pipeline').delete().eq('product_id', productId)
    await db().from('tasks').delete().eq('product_id', productId)
    await db().from('agent_outputs').delete().eq('product_id', productId)
    await db().from('products').delete().eq('id', productId)
  })

  it('the Checker is a seat of its own that runs as the director', async () => {
    const { data } = await db().from('seats').select('key, name, runs_as, owns, capabilities, level').eq('key', 'gate').single()
    expect(data).toMatchObject({ name: 'Checker', runs_as: 'director', owns: [], capabilities: [], level: 'L1' })
  })

  it('a placeholder is code_failed with no Checker call; Approve refuses with 409; Approve all skips it with why', async () => {
    checker([])
    const d = await post({ body: `Ping me: ghp_${'b'.repeat(36)}` })
    expect(await checkGroup(await group(d.id))).toEqual(['code_failed'])
    expect(calls.check).toBe(0)
    const c = await checked(d.id)
    expect(c).toMatchObject({ state: 'code_failed', by: null })
    await expect(approveContent(d.id, d.updated_at)).rejects.toBeInstanceOf(CodeFailed)
    const { POST: itemAction } = await import('@/app/api/items/[kind]/[id]/route')
    const res = await itemAction(new Request(`http://localhost/api/items/content/${d.id}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'approve', version: d.updated_at }),
    }), { params: Promise.resolve({ kind: 'content', id: d.id }) })
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe(codeFailedText(c!.code[0]))

    const plain = await post({ title: 'TEST checker unchecked' })
    const { POST: bulk } = await import('@/app/api/items/content/bulk/route')
    const out = await (await bulk(new Request('http://localhost/api/items/content/bulk', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ productId, items: [{ id: d.id, version: d.updated_at }, { id: plain.id, version: plain.updated_at }] }),
    }))).json()
    expect(out).toMatchObject({ approved: 0, skipped: 2 })
    expect(out.reasons.find((r: { id: string }) => r.id === plain.id).why).toBe(NOT_CHECKED)
    expect(out.reasons.find((r: { id: string }) => r.id === d.id).why).toMatch(/automatic checks/)
  })

  it('a pass goes into Approve all; a number with no source flags it even when the Checker passes', async () => {
    checker([])
    const ok = await post({ body: 'Our 1200 users said it helps.' })
    const odd = await post({ body: 'We grew 37% last week.' })
    expect(await checkGroup(await group(ok.id))).toEqual(['passed'])
    expect(await checkGroup(await group(odd.id))).toEqual(['flagged'])
    expect((await checked(odd.id))!.code[0].what).toMatch(/37%/)
    const fresh = (await db().from('content_items').select('id, updated_at').in('id', [ok.id, odd.id])).data!
    const { POST: bulk } = await import('@/app/api/items/content/bulk/route')
    const out = await (await bulk(new Request('http://localhost/api/items/content/bulk', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ productId, items: fresh.map(r => ({ id: r.id, version: r.updated_at })) }),
    }))).json()
    expect(out).toMatchObject({ approved: 1, skipped: 1 })
    expect((await db().from('content_items').select('status').eq('id', ok.id).single()).data!.status).toBe('approved')
  })

  it('an own-site link behind bot protection is never "broken"; one that fails is a flag', async () => {
    checker([])
    setPageCheckForTests(async url => url.includes('/guarded') ? { state: 'unknown' } : { state: 'broken', why: '404' })
    const guarded = await post({ body: 'See https://checker.example.test/guarded today.' })
    const broken = await post({ body: 'See https://checker.example.test/gone today. And https://elsewhere.example.test/x.' })
    expect(await checkGroup(await group(guarded.id))).toEqual(['passed'])
    expect(await checkGroup(await group(broken.id))).toEqual(['flagged'])
    const issues = (await checked(broken.id))!.code
    expect(issues).toHaveLength(1)
    expect(issues[0].what).toMatch(/checker\.example\.test\/gone/)
  })

  it('a must-fix gets ONE revision; the second read decides, and the check is bound to the revised words', async () => {
    checker([{ severity: 'must_fix', problem: '[1] Too vague', fix: 'Say what it does' }], [],
      () => [{ title: 'TEST checker post', body: 'It checks your drafts before you see them.' }])
    const d = await post({ body: 'Something about things.' })
    expect(await checkGroup(await group(d.id))).toEqual(['passed'])
    expect(calls).toEqual({ check: 2, revise: 1 })
    const row = (await db().from('content_items').select('body, checked').eq('id', d.id).single()).data!
    expect(row.body).toBe('It checks your drafts before you see them.')
    expect(checkView(row.checked, { title: 'TEST checker post', body: row.body })).toMatchObject({ state: 'passed', label: SAME_AI, stale: false })

    // A must-fix left after the revision flags it; there is never a third read.
    calls.check = 0; calls.revise = 0
    checker([{ severity: 'must_fix', problem: '[1] Wrong claim', fix: 'x' }], [{ severity: 'must_fix', problem: '[1] Still wrong', fix: 'x' }],
      () => [{ title: 'TEST checker post', body: 'Still a claim.' }])
    const e = await post({ body: 'A claim.' })
    expect(await checkGroup(await group(e.id))).toEqual(['flagged'])
    expect(calls).toEqual({ check: 2, revise: 1 })
    expect((await checked(e.id))!.checker[0].what).toBe('Still wrong')
  })

  it('should_fix notes alone pass; one verdict event per draft', async () => {
    checker([{ severity: 'should_fix', problem: '[1] Could be shorter', fix: 'x' }])
    const d = await post({ body: 'A fine post.' })
    expect(await checkGroup(await group(d.id))).toEqual(['passed'])
    expect((await checked(d.id))!.checker).toEqual([{ what: 'Could be shorter', severity: 'flag' }])
    const events = (await db().from('run_events').select('data').eq('kind', 'verdict').eq('seat', 'gate')).data!
    expect(events.length).toBeGreaterThan(0)
    expect(events.every(e => (e.data as { action: string }).action === 'verdict')).toBe(true)
  })

  it('a Checker that is off, or whose AI fails, writes not checked with why, and no Approve-all', async () => {
    checker([])
    await db().from('seats').update({ tripped_at: new Date().toISOString() }).eq('key', 'gate')
    try {
      const d = await post()
      expect(await checkGroup(await group(d.id))).toEqual(['not_checked'])
      expect(calls.check).toBe(0)
      expect(checkView((await db().from('content_items').select('checked').eq('id', d.id).single()).data!.checked, { title: 'TEST checker post', body: 'A plain post about the product.' }).why).toBe('The Checker is off')
    } finally {
      await db().from('seats').update({ tripped_at: null }).eq('key', 'gate')
    }
    setFakeHandler(req => { if (isCheck(req)) throw new Error('provider down'); return { text: '{}' } })
    const e = await post()
    expect(await checkGroup(await group(e.id))).toEqual(['not_checked'])
    expect((await checked(e.id))!.why_not).toMatch(/didn’t answer/)
  })

  it('your own edit re-runs code checks only, and reads "Edited by you after the check"', async () => {
    checker([])
    const d = await post()
    await checkGroup(await group(d.id))
    expect((await checked(d.id))!.state).toBe('passed')
    await editContent(d.id, { body: 'Rewritten by the founder.' })
    const c = await checked(d.id)
    expect(c).toMatchObject({ state: 'not_checked', edited: true, why_not: EDITED_AFTER })
    expect(calls.check).toBe(1)
    await editContent(d.id, { body: 'Hi [Name], rewritten.' })
    expect((await checked(d.id))!.state).toBe('code_failed')
    // afterFounderEdit on a row that no longer exists does nothing.
    await afterFounderEdit('post', '00000000-0000-0000-0000-000000000000')
  })

  it('a task\'s drafts and pitches are one group, checked in one read; a marked task\'s drafts stay marked', async () => {
    checker([])
    const id = await taskIn('done', { exec: 'cmo', product_id: productId, task: 'TEST checker task', tainted: true })
    const key = `task:${id}:cmo`
    await db().from('content_items').insert({ product_id: productId, platform: 'linkedin', title: 'TEST checker task draft', body: 'A post.', status: 'draft', source_key: `${key}:draft:0` })
    await db().from('pipeline').insert({ product_id: productId, kind: 'partner', name: 'TEST checker org', pitch_subject: 'Hello', pitch_body: 'A pitch.', stage: 'identified', source_key: `${key}:pipeline:0` })
    const g = (await loadGroup(`task:${id}`))!
    expect(g.drafts.map(d => d.kind).sort()).toEqual(['pitch', 'post'])
    expect(g.tainted).toBe(true)
    expect(await runCheck(`task:${id}`)).toEqual(['passed', 'passed'])
    expect(calls.check).toBe(1)
    const pitch = (await db().from('pipeline').select('checked').eq('source_key', `${key}:pipeline:0`).single()).data!
    expect(readChecked(pitch.checked)!.state).toBe('passed')
    const ev = (await db().from('run_events').select('tainted').eq('task_id', id).eq('kind', 'verdict')).data!
    expect(ev.length).toBe(2)
    expect(ev.every(e => e.tainted)).toBe(true)
  })

  it('a marketing run\'s drafts take the review of the version they came from; no second read', async () => {
    checker([])
    const { data: out, error } = await db().from('agent_outputs').insert({ product_id: productId, agent_name: 'content', output_type: 'content_calendar', content_json: {} }).select('id').single()
    if (error) throw error
    const d = await post({ output_id: out!.id })
    expect(await checkRunDrafts('post', out!.id, 'content', { issues: [] })).toEqual(['passed'])
    expect(await checkRunDrafts('post', out!.id, 'content', { issues: [{ severity: 'must_fix', problem: 'Wrong price' }] })).toEqual(['flagged'])
    expect(await checkRunDrafts('post', out!.id, 'content', null, 'The Checker is off')).toEqual(['not_checked'])
    expect((await checked(d.id))!.why_not).toBe('The Checker is off')
    expect(calls.check).toBe(0)
  })

  it('drafts from before the upgrade are checked at most 10 a day, the oldest first', async () => {
    checker([])
    resetUncheckedForTests()
    // Any unchecked draft already in the test database counts toward the 10 as well.
    for (let i = 0; i < 3; i++) await post({ title: `TEST checker old ${i}`, created_at: `2020-01-0${i + 1}T00:00:00Z` })
    const first = await queueUnchecked({ night: true })
    expect(first.length).toBeLessThanOrEqual(UNCHECKED_PER_DAY)
    expect(first.length).toBeGreaterThan(0)
    const olds = (await db().from('content_items').select('id, checked').like('title', 'TEST checker old%').order('created_at')).data!
    expect(first.slice(0, 3)).toEqual(olds.map(o => `post:${o.id}`))
    expect(olds.every(o => readChecked(o.checked)?.state === 'passed')).toBe(true)
    if (first.length === UNCHECKED_PER_DAY) expect(await queueUnchecked({ night: true })).toEqual([])
    resetUncheckedForTests()
  })

  it('a draft you approve or edit while the Checker reads it keeps your words: the revision is dropped', async () => {
    const approved = await post({ body: 'A vague post.' })
    const edited = await post({ body: 'Another vague post.' })
    let target = approved.id
    setFakeHandler(async req => {
      if (isCheck(req)) {
        calls.check++
        // The founder acts while the Checker reads.
        if (target === approved.id) await db().from('content_items').update({ status: 'approved', approved_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('id', approved.id)
        else await editContent(edited.id, { body: 'The founder rewrote this.' })
        return { text: JSON.stringify({ verdict: 'revise', issues: [{ severity: 'must_fix', problem: '[1] Too vague', fix: 'x' }] }) }
      }
      if (isRevise(req)) { calls.revise++; return { text: JSON.stringify({ drafts: [{ title: 'TEST checker post', body: 'The Checker rewrote this.' }] }) } }
      return { text: '{}' }
    })
    await checkGroup(await group(approved.id))
    const a = (await db().from('content_items').select('status, body').eq('id', approved.id).single()).data!
    expect(a).toEqual({ status: 'approved', body: 'A vague post.' })
    target = edited.id
    await checkGroup(await group(edited.id))
    const e = (await db().from('content_items').select('body, checked').eq('id', edited.id).single()).data!
    expect(e.body).toBe('The founder rewrote this.')
    expect(checkView(e.checked, { title: 'TEST checker post', body: e.body }).why).toBe(EDITED_AFTER)
  })

  it('by day a check is a wake, and the wake writes the check', async () => {
    checker([])
    const d = await post({ body: 'A daytime post.' })
    delete process.env.MARKOS_NO_WAKE
    try {
      await requestCheck(`post:${d.id}`)
      const end = Date.now() + 30_000
      while (!(await checked(d.id)) || isWaking(`check:post:${d.id}`) || isJobRunning(`check:post:${d.id}`)) {
        if (Date.now() > end) throw new Error('the check wake never wrote a check')
        await new Promise(r => setTimeout(r, 100))
      }
    } finally {
      process.env.MARKOS_NO_WAKE = '1'
    }
    expect((await checked(d.id))!.state).toBe('passed')
    expect(calls.check).toBe(1)
  })

  it('at night a check runs inline, and its call counts in the night\'s own limits', async () => {
    checker([])
    const d = await post({ body: 'A night post.' })
    const night = spendScope({ scope: 'night', maxAttempts: 40 })
    await withNight('00000000-0000-0000-0000-00000000a0a0', () => withSpend(night, () => requestCheck(`post:${d.id}`)))
    expect((await checked(d.id))!.state).toBe('passed')
    expect(night.attempts).toBe(1)
  })

  it('a send route refuses what code\'s blocking checks find (409), before anything is sent', async () => {
    const { data: t, error } = await db().from('outreach_targets').insert({
      product_id: productId, type: 'community', name: 'TEST checker target', handle_or_email: 'someone@example.test', contact_confirmed: true,
      draft_subject: 'Hello', outreach_draft: `Use this: ghp_${'c'.repeat(36)}`, status: 'identified',
    }).select('id, updated_at').single()
    if (error) throw error
    const { POST: send } = await import('@/app/api/outreach/[id]/send/route')
    const res = await send(new Request(`http://localhost/api/outreach/${t!.id}/send`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ version: t!.updated_at }),
    }) as unknown as NextRequest, { params: Promise.resolve({ id: t!.id }) })
    expect(res.status).toBe(409)
    expect((await res.json()).error).toMatch(/automatic checks/)
    expect((await db().from('outreach_targets').select('sent_at').eq('id', t!.id).single()).data!.sent_at).toBeNull()
  })

  it('Keep everything on this computer with a cloud model for the Checker: refused before any call, not checked', async () => {
    const saved = process.env.MARKOS_KEEP_LOCAL
    const seen: ProviderRequest[] = []
    setFakeHandler(req => { seen.push(req); return { text: '{}' } })
    process.env.MARKOS_KEEP_LOCAL = '1'
    setSeatModelsForTests({ director: { provider: 'anthropic', model: 'claude-sonnet-5' } })
    try {
      const d = await post({ body: 'A local-only post.' })
      expect(await checkGroup(await group(d.id))).toEqual(['not_checked'])
      expect((await checked(d.id))!.why_not).toMatch(/Keep everything on this computer/)
      expect(seen).toEqual([])
    } finally {
      setSeatModelsForTests(null)
      if (saved === undefined) delete process.env.MARKOS_KEEP_LOCAL
      else process.env.MARKOS_KEEP_LOCAL = saved
      fs.rmSync(aiPolicyFile(), { force: true })
    }
  })
})
