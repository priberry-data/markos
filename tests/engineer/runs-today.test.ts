import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'
import { setClockForTests } from '@/lib/utils/clock'
import { claimChange, createChange, localMidnight, runsToday } from '@/lib/engineer/changes'

// The 3-a-day cap counts from your local midnight (D99), in JS (runsToday) and inside the claim's
// SQL (p_since). Pinned clocks either side of midnight, so ci-local's clock run (a zone behind UTC
// and one far ahead: setHours below puts this file in it) checks the edge in both. A small file of
// its own, so the clock run doesn't repeat the sandboxed runs in run.test.ts (review 7b-2 nit).

let sql: ReturnType<typeof postgres>
beforeAll(() => { sql = postgres(process.env.MARKOS_TEST_DB_URL!, { max: 1, onnotice: () => {} }) })
afterEach(async () => { setClockForTests(null); await sql`delete from code_changes where founder_words like 'TEST: runs today%'` })
afterAll(async () => { await sql.end() })

it('runs started before local midnight don’t count today; three since then refuse a fourth claim', async () => {
  const noon = new Date(2026, 11, 13, 12, 0, 0, 0)
  const justBefore = new Date(noon); justBefore.setHours(0, 0, 0, 0); justBefore.setTime(justBefore.getTime() - 60_000)
  const justAfter = new Date(noon); justAfter.setHours(0, 1, 0, 0)
  expect(localMidnight(noon.getTime()).getTime()).toBe(new Date(2026, 11, 13).getTime())
  setClockForTests(noon)
  const old = await createChange({ source: 'ask', state: 'queued', productId: null, founderWords: 'TEST: runs today old' })
  await sql`update code_changes set state = 'ready', run_starts = ${sql.json([justBefore.toISOString(), justBefore.toISOString(), justBefore.toISOString()])} where id = ${old}`
  expect(await runsToday(noon.getTime())).toBe(0)
  const next = await createChange({ source: 'ask', state: 'queued', productId: null, founderWords: 'TEST: runs today next' })
  const claim = await claimChange(next)
  expect(claim?.change.id).toBe(next)
  await sql`update code_changes set state = 'ready', lease_token = null, lease_until = null, run_starts = ${sql.json([justAfter.toISOString(), justAfter.toISOString(), justAfter.toISOString()])} where id = ${next}`
  expect(await runsToday(noon.getTime())).toBe(3)
  const fourth = await createChange({ source: 'ask', state: 'queued', productId: null, founderWords: 'TEST: runs today fourth' })
  expect(await claimChange(fourth)).toBeNull()
})
