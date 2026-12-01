import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import { ProviderError, type ProviderRequest } from '@/lib/llm/types'
import { approveStrategy, otherSeatOffText, reviseStrategy, startAgentRun, startLaunch, startWeeklyReview } from '@/lib/engine/orchestrator'
import { CHECKER_OFF, readChecked } from '@/lib/company/checker'
import { forgetSeatStates } from '@/lib/company/seat-of'
import { turnSeatOff } from '@/lib/company/seats'
import { CREATIVE, DISTRIBUTION, RESEARCH, SEARCH, SOURCES, STRATEGY, contentFor } from '../fixtures'

// Review of Slice 5a, round 2 (blockers 1 and 2): a marketing run belongs to Marketing, so only
// Marketing's own switch cancels it. Money off ends just the investor notes; the Checker off ends
// just the review it was reading (its drafts read "Not checked yet"); either way the run finishes.
// Marketing off cancels each of its run kinds, and the line names the kind.

vi.mock('@/lib/api/firecrawl', () => ({
  scrapeUrl: async () => ({ title: 'T', description: 'D', content: 'Turns real work into verified proof of skill. '.repeat(10), url: 'https://example.test' }),
}))

let productId = ''
const hold = new Set<string>()
const entered = new Set<string>()

const hangUntilAborted = (req: ProviderRequest) => new Promise<never>((_, reject) => {
  // As a real provider does: a cut-off request ends as a cancel.
  const stop = () => reject(new ProviderError('Cancelled.', 'aborted'))
  if (req.signal?.aborted) stop()
  else req.signal?.addEventListener('abort', stop, { once: true })
})

/** The agent a request is for, by the persona in its system prompt. */
function who(req: ProviderRequest): string {
  if (req.system.includes('ARIA, your director')) return 'revision'
  if (req.system.includes('You are ARIA')) return 'review'
  for (const n of ['REX', 'SAGE', 'NOVA', 'QUINN', 'REACH', 'PIXEL', 'PULSE', 'IVY']) if (req.system.includes(n)) return n
  return 'other'
}

function agents(req: ProviderRequest) {
  const w = who(req)
  if (hold.has(w)) { entered.add(w); return hangUntilAborted(req) }
  if (w === 'revision') return { text: '{}' }
  if (w === 'review') return { text: JSON.stringify({ verdict: 'pass', issues: [] }) }
  if (req.grounded) return { text: 'r/jobs is active [2]. Rival pricing [1].', sources: SOURCES }
  if (w === 'REX') return { text: JSON.stringify(RESEARCH) }
  if (w === 'SAGE') return { text: JSON.stringify(STRATEGY) }
  if (w === 'NOVA') {
    const platform = (req.prompt.match(/Set "platform" to "(\w+)"/)?.[1] ?? 'linkedin') as 'linkedin'
    return { text: JSON.stringify(contentFor(platform)) }
  }
  if (w === 'QUINN') return { text: JSON.stringify(SEARCH) }
  if (w === 'REACH') return { text: JSON.stringify(DISTRIBUTION) }
  if (w === 'PIXEL') return { text: JSON.stringify(CREATIVE) }
  if (w === 'PULSE') return { text: JSON.stringify({ summary: 'Quiet week', what_worked: [], what_didnt: [], recommendations: [], strategy_changes: [] }) }
  return { text: '{}' }
}

async function waitForRun(runId: string, statuses: string[], ms = 60_000) {
  const end = Date.now() + ms
  for (;;) {
    const { data } = await db().from('agent_runs').select('*').eq('id', runId).single()
    if (data && statuses.includes(data.status)) return data
    if (Date.now() > end) throw new Error(`run stayed ${data?.status}: ${data?.error_message}`)
    await new Promise(r => setTimeout(r, 100))
  }
}
const until = async (fn: () => boolean, ms = 30_000) => {
  const end = Date.now() + ms
  while (!fn()) { if (Date.now() > end) throw new Error('timed out'); await new Promise(r => setTimeout(r, 50)) }
}
const steps = async (runId: string) => Object.fromEntries(((await db().from('run_steps').select('agent, status, detail').eq('run_id', runId)).data ?? []).map(s => [s.agent, s]))
const allOn = async () => { await db().from('seats').update({ status: 'active', tripped_at: null, tripped_reason: null }).in('key', ['cmo', 'cfo', 'gate']); forgetSeatStates() }
const ENDED = ['completed', 'completed_with_warnings', 'failed', 'cancelled']

describe.skipIf(!process.env.MARKOS_TEST_DB_URL)('Turn off and a marketing run', () => {
  beforeAll(async () => {
    const { data } = await db().from('products').insert({ name: 'TEST turn off runs', url: 'https://example.test', target_geography: 'India', raising: true }).select('id').single()
    productId = data!.id
    await allOn()
    setFakeHandler(agents)
    const launch = await startLaunch(productId)
    await waitForRun(launch, ['awaiting_approval'])
  }, 90_000)
  afterEach(async () => { hold.clear(); entered.clear(); setFakeHandler(agents); await allOn() })
  afterAll(async () => {
    await allOn()
    setFakeHandler(() => ({ text: '{}' }))
    await db().from('products').delete().eq('id', productId)
  })

  it('Money off: the investor notes are skipped with a line naming Money, and the rest of the launch, the review too, still runs', async () => {
    await turnSeatOff('cfo')
    const runId = (await approveStrategy(productId))!
    const run = await waitForRun(runId, ENDED)
    expect(run.status).toBe('completed_with_warnings')
    const by = await steps(runId)
    const line = otherSeatOffText('cfo', 'investor')
    expect(line).toBe('Money is off, so the investor notes were skipped')
    expect(by.investor).toMatchObject({ status: 'skipped', detail: line })
    for (const a of ['content', 'search', 'distribution', 'director']) expect(by[a]?.status, a).toBe('done')
    expect(run.warnings).toContain(line)
  }, 120_000)

  it('the Checker off in the middle of the review: that read stops, the drafts read Not checked yet, and the run finishes', async () => {
    hold.add('review')
    const runId = await startAgentRun(productId, 'content')
    await until(() => entered.has('review'), 60_000)
    await turnSeatOff('gate')
    const run = await waitForRun(runId, ENDED)
    expect(['completed', 'completed_with_warnings']).toContain(run.status)
    const by = await steps(runId)
    expect(by.content.status).toBe('done')
    expect(by.director.status).toBe('done')
    expect(by.director.detail).toContain(otherSeatOffText('gate', 'director'))
    const { data: output } = await db().from('agent_outputs').select('id').eq('run_id', runId).eq('agent_name', 'content').order('version', { ascending: false }).limit(1).single()
    const { data: drafts } = await db().from('content_items').select('checked').eq('output_id', output!.id)
    expect(drafts!.length).toBeGreaterThan(0)
    for (const d of drafts!) expect(readChecked(d.checked)).toMatchObject({ state: 'not_checked', why_not: CHECKER_OFF })
  }, 120_000)

  const kinds: Array<[string, string, () => Promise<string>, string]> = [
    ['a launch', 'REX', () => startLaunch(productId), 'You turned Marketing off, so the launch stopped.'],
    ['a strategy revision', 'SAGE', () => reviseStrategy(productId, 'Shorter.'), 'You turned Marketing off, so the strategy revision stopped.'],
    ['a weekly review', 'PULSE', () => startWeeklyReview(productId), 'You turned Marketing off, so the weekly review stopped.'],
    ['one agent\'s run', 'QUINN', () => startAgentRun(productId, 'search'), 'You turned Marketing off, so QUINN’s run stopped.'],
  ]
  for (const [name, agent, start, text] of kinds) {
    it(`Marketing off cancels ${name} in flight, with a line for that kind`, async () => {
      // The strategy is approved again for the runs that need it (a launch before resets it).
      await db().from('product_brains').update({ strategy: STRATEGY, strategy_status: 'approved' }).eq('product_id', productId)
      hold.add(agent)
      const runId = await start()
      await until(() => entered.has(agent), 60_000)
      await turnSeatOff('cmo')
      const run = await waitForRun(runId, ENDED)
      expect(run).toMatchObject({ status: 'cancelled', error_message: text })
    }, 90_000)
  }
})
