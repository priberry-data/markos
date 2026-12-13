import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createChange, getChange } from '@/lib/engineer/changes'
import { fromAsk, fromSuggestion, PICK_PRODUCT } from '@/lib/engineer/sources'

// Slice 7b-3 (closes 7b-2 departure 75's skipped nit): a waiting card picks which product's code
// it works on at Start. The pick must be a product with a code folder; no pick keeps the card's
// own. Database only, no git: every OS.

let sql: ReturnType<typeof postgres>
const ids: string[] = []

beforeAll(async () => {
  sql = postgres(process.env.MARKOS_TEST_DB_URL!, { max: 1, onnotice: () => {} })
  for (const [name, paths] of [['TEST: pick one', ['/tmp/pick-one']], ['TEST: pick two', ['/tmp/pick-two']], ['TEST: pick no code', []], ['TEST: pick archived', ['/tmp/pick-archived']]] as const) {
    const [p] = await sql`insert into products (name, url, repo_paths) values (${name}, 'https://pick.example.test', ${[...paths]}) returning id`
    ids.push(p.id as string)
  }
  await sql`update products set status = 'archived' where id = ${ids[3]}`
})

afterAll(async () => {
  await sql`delete from code_changes where product_id = any(${ids}) or founder_words like 'TEST: pick %'`
  await sql`delete from directives where text like 'TEST: pick %'`
  await sql`delete from products where id = any(${ids})`
  await sql.end()
})

async function waitingAsk(text: string): Promise<string> {
  const [d] = await sql`insert into directives (text, status, origin, tainted) values (${text}, 'unowned', 'founder', false) returning id`
  return createChange({ source: 'ask', state: 'waiting', productId: ids[0], founderWords: text, sourceRef: d.id as string })
}

describe('which product a waiting card works on (7b-3)', () => {
  it('Start with a pick moves the card to that product; a product with no code folder, or no product, is refused and the card keeps waiting', async () => {
    const [one, two, noCode] = ids
    const a = await waitingAsk('TEST: pick fix the total')
    expect(await fromAsk(a, noCode)).toEqual({ ok: false, reason: PICK_PRODUCT })
    expect(await fromAsk(a, '00000000-0000-4000-8000-000000000000')).toEqual({ ok: false, reason: PICK_PRODUCT })
    expect(await fromAsk(a, 'not-an-id')).toEqual({ ok: false, reason: PICK_PRODUCT })
    expect(await getChange(a)).toMatchObject({ state: 'waiting', product_id: one })
    expect(await fromAsk(a, two)).toEqual({ ok: true, changeId: a })
    expect(await getChange(a)).toMatchObject({ state: 'queued', product_id: two })
  })

  it('review 7b-3, N5: a product that isn’t active can’t be picked, even with a code folder', async () => {
    const a = await waitingAsk('TEST: pick an archived one')
    expect(await fromAsk(a, ids[3])).toEqual({ ok: false, reason: PICK_PRODUCT })
    expect(await getChange(a)).toMatchObject({ state: 'waiting', product_id: ids[0] })
  })

  it('Start with no pick keeps the card’s own product; a suggestion takes a pick the same way', async () => {
    const [one, two] = ids
    const a = await waitingAsk('TEST: pick keep mine')
    expect(await fromAsk(a)).toEqual({ ok: true, changeId: a })
    expect((await getChange(a))!.product_id).toBe(one)
    const s = await createChange({ source: 'suggestion', state: 'waiting', productId: one, founderWords: 'TEST: pick suggestion' })
    expect(await fromSuggestion(s, two)).toEqual({ ok: true, changeId: s })
    expect((await getChange(s))!.product_id).toBe(two)
  })
})
