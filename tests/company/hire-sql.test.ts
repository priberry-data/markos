import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { HIREABLE, TEMPLATES } from '@/lib/company/templates'
import { HIRE_KEYS } from '@/lib/engine/schemas'

// markos_hire_seat, called straight in SQL (Slice 6a-3, D64): the one seat insert re-checks the
// decision itself, so nothing but an approved, unused `hire` decision the founder clicked, naming
// one of the six roles (the AI Engineer since 7b-1), ever adds a seat, however the function is reached.

let sql: ReturnType<typeof postgres>
let pool: ReturnType<typeof postgres>
let seedOwns: Array<{ key: string; owns: string[]; status: string }> = []
const made: string[] = []

beforeAll(async () => {
  sql = postgres(process.env.MARKOS_TEST_DB_URL!, { max: 1, onnotice: () => {} })
  pool = postgres(process.env.MARKOS_TEST_DB_URL!, { max: 4, onnotice: () => {} })
  seedOwns = (await sql`select key, owns, status from seats where origin = 'seed'`).map(r => ({ key: r.key, owns: r.owns, status: r.status }))
})

afterEach(async () => {
  // Every row this file makes goes: the hired seats (and fillers), the decisions, the seed words.
  await sql`delete from seats where origin = 'founder'`
  if (made.length) await sql`delete from decisions where id = any(${made}::uuid[])`
  made.length = 0
  for (const s of seedOwns) await sql`update seats set owns = ${s.owns}, status = ${s.status} where key = ${s.key}`
})

afterAll(async () => {
  await pool.end()
  await sql.end()
})

let n = 0
async function decision(key: string, over: { kind?: string; state?: string; by?: string | null } = {}): Promise<string> {
  const kind = over.kind ?? 'hire'
  const [d] = await sql`insert into decisions (key, kind, seat, question, options, created_at, state, answered_by, answered_at)
    values (${`${kind === 'hire' ? 'hire' : kind}:${key}:TEST-${Date.now()}-${n++}`}, ${kind}, 'chief_of_staff', 'TEST: hire sql', '[]', now(),
            ${over.state ?? 'approved'}, ${over.by === undefined ? 'founder' : over.by}, now())
    returning id`
  made.push(d.id)
  return d.id
}
const hire = (id: string, conn = sql) => conn`select markos_hire_seat(${id}::uuid, now()) as k`.then(r => r[0].k as string)
const founderSeats = async () => (await sql`select key, status from seats where origin = 'founder' and key = any(${[...HIRE_KEYS]}) order by key`).map(r => `${r.key}:${r.status}`)

describe('markos_hire_seat refuses anything but your approved hire', () => {
  it('an open, a declined, a not-founder and a non-hire decision, and a forged key, insert nothing', async () => {
    const cases: Array<[string, Promise<string>]> = [
      ['open', decision('legal', { state: 'open', by: null })],
      ['declined', decision('legal', { state: 'declined' })],
      ['not by the founder', decision('legal', { by: null })],
      ['a gap card', decision('legal', { kind: 'gap' })],
      ['a forged key', decision('cto_plus')],
      ['a seed key', decision('cmo')],
      ['an unknown key', decision('ceo')],
    ]
    for (const [why, id] of cases) {
      await expect(hire(await id), why).rejects.toThrow(/HIRE_REFUSED/)
    }
    expect(await founderSeats()).toEqual([])
    expect((await sql`select count(*)::int as n from seats where origin = 'founder'`)[0].n).toBe(0)
    // And no decision was marked used.
    expect((await sql`select count(*)::int as n from decisions where id = any(${made}::uuid[]) and used_at is not null`)[0].n).toBe(0)
  })

  it('the same approved decision twice hires once', async () => {
    const id = await decision('legal')
    expect(await hire(id)).toBe('legal')
    await expect(hire(id)).rejects.toThrow(/HIRE_USED/)
    expect(await founderSeats()).toEqual(['legal:active'])
    const [row] = await sql`select origin, night_calls, trial_started_at, trial_nights, owns, words_from, capabilities from seats where key = 'legal'`
    expect(row.origin).toBe('founder')
    expect(row.night_calls).toBe(6)
    expect(row.trial_started_at).not.toBeNull()
    expect(row.trial_nights).toEqual([])
    // Legal's words were nobody's: none moved.
    expect(row.words_from).toEqual({})
    expect(row.capabilities).toEqual([])
  })

  it('two Approve clicks in parallel give one seat; two different hires racing for the last trial place give one', async () => {
    const id = await decision('designer')
    const both = await Promise.allSettled([hire(id, pool), hire(id, pool)])
    expect(both.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(String((both.find(r => r.status === 'rejected') as PromiseRejectedResult).reason)).toMatch(/HIRE_USED/)
    expect(await founderSeats()).toEqual(['designer:active'])
    // One trial place left: two different roles at once, one wins, one waits (TRIAL_FULL).
    const [a, b] = [await decision('legal'), await decision('recruiter')]
    const race = await Promise.allSettled([hire(a, pool), hire(b, pool)])
    expect(race.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(String((race.find(r => r.status === 'rejected') as PromiseRejectedResult).reason)).toMatch(/TRIAL_FULL/)
    expect((await founderSeats()).length).toBe(2)
  })

  it('a role on the team is refused, and 20 seats on the team refuse a hire', async () => {
    await hire(await decision('legal'))
    await expect(hire(await decision('legal'))).rejects.toThrow(/HIRE_ON_TEAM/)
    // Fillers to 20 seats that aren't retired (kept, so not on trial).
    const active = (await sql`select count(*)::int as n from seats where status <> 'retired'`)[0].n as number
    for (let i = active; i < 20; i++) {
      await sql`insert into seats (key, name, title, runs_as, reports_to, owns, capabilities, level, status, origin, created_at, trial_started_at, trial_kept_at)
        values (${`test_filler_${i}`}, 'TEST filler', 'TEST', 'cmo', 'founder', '{}', '{}', 'L2', 'active', 'founder', now(), now(), now())`
    }
    await expect(hire(await decision('security'))).rejects.toThrow(/TEAM_FULL/)
    expect(await founderSeats()).toEqual(['legal:active'])
  })

  it('Designer takes "brand" from Marketing; retiring it gives the word back; hiring it again reactivates the same row', async () => {
    const cmoOwns = async () => (await sql`select owns from seats where key = 'cmo'`)[0].owns as string[]
    expect(await cmoOwns()).toContain('brand')
    await hire(await decision('designer'))
    expect(await cmoOwns()).not.toContain('brand')
    const [d] = await sql`select owns, words_from, created_at from seats where key = 'designer'`
    // Image cards were cut (6a-6): neither the template, its first week, nor the SQL names them.
    expect(d.owns).toEqual(['brand', 'visual design'])
    expect(JSON.stringify(TEMPLATES.find(t => t.key === 'designer'))).not.toMatch(/image card/i)
    expect(d.words_from).toEqual({ brand: 'cmo' })
    expect((await sql`select markos_retire_hired_seat('designer', now()) as ok`)[0].ok).toBe(true)
    expect(await cmoOwns()).toContain('brand')
    expect(await founderSeats()).toEqual(['designer:retired'])
    // A retired seat frees its trial place and its words.
    await hire(await decision('designer'))
    const [again] = await sql`select status, created_at, owns, trial_extended, trial_kept_at from seats where key = 'designer'`
    expect(again.status).toBe('active')
    expect(again.created_at.toISOString()).toBe(d.created_at.toISOString())
    expect(again.owns).toContain('brand')
    expect(await cmoOwns()).not.toContain('brand')
    // Retire refuses a seed seat.
    await expect(sql`select markos_retire_hired_seat('cmo', now())`).rejects.toThrow(/RETIRE_REFUSED/)
  })
})

describe('the AI Engineer in SQL (7b-1, D88–D90, rule 33)', () => {
  it('is hired with code, reports to Engineering, starts with no preflight; a re-hire clears a preflight', async () => {
    expect(await hire(await decision('ai_engineer'))).toBe('ai_engineer')
    const [row] = await sql`select reports_to, runs_as, capabilities, owns, preflight_ok_at, preflight_state, preflight_reason from seats where key = 'ai_engineer'`
    expect(row).toMatchObject({ reports_to: 'cto', runs_as: 'cto', capabilities: ['code'], owns: ['code changes', 'pull requests', 'make the code change'], preflight_ok_at: null, preflight_state: null, preflight_reason: null })
    // Every other hired role still reports to you.
    await hire(await decision('legal'))
    expect((await sql`select reports_to from seats where key = 'legal'`)[0].reports_to).toBe('founder')
    await sql`update seats set preflight_ok_at = now(), preflight_state = 'failed', preflight_reason = 'TEST' where key = 'ai_engineer'`
    expect((await sql`select markos_retire_hired_seat('ai_engineer', now()) as ok`)[0].ok).toBe(true)
    await hire(await decision('ai_engineer'))
    const [again] = await sql`select status, reports_to, preflight_ok_at, preflight_state, preflight_reason from seats where key = 'ai_engineer'`
    expect(again).toMatchObject({ status: 'active', reports_to: 'cto', preflight_ok_at: null, preflight_state: null, preflight_reason: null })
  })

  it('only the ai_engineer row may hold code: giving Security code is refused by the CHECK, and so is an Engineer without it', async () => {
    await hire(await decision('security'))
    await expect(sql`update seats set capabilities = array['files', 'code'] where key = 'security'`).rejects.toThrow(/seats_code_is_the_engineers/)
    await expect(sql`update seats set capabilities = array['files', 'code'] where key = 'cto'`).rejects.toThrow(/seats_code_is_the_engineers/)
    await hire(await decision('ai_engineer'))
    await expect(sql`update seats set capabilities = '{}' where key = 'ai_engineer'`).rejects.toThrow(/seats_code_is_the_engineers/)
    expect((await sql`select capabilities from seats where key = 'security'`)[0].capabilities).toEqual(['files'])
  })

  it('what fails without the CHECK: with it dropped (in a transaction rolled back), Security takes code', async () => {
    await hire(await decision('security'))
    // Inside a transaction that is then rolled back, the same update succeeds once the CHECK is gone.
    const inside = await sql.begin(async tx => {
      await tx`alter table seats drop constraint seats_code_is_the_engineers`
      await tx`update seats set capabilities = array['files', 'code'] where key = 'security'`
      const [r] = await tx`select capabilities from seats where key = 'security'`
      throw Object.assign(new Error('ROLLBACK'), { caps: r.capabilities })
    }).catch(err => (err as { caps?: string[] }).caps)
    expect(inside).toEqual(['files', 'code'])
    // And after the rollback the CHECK is back.
    expect((await sql`select count(*)::int as n from pg_constraint where conname = 'seats_code_is_the_engineers'`)[0].n).toBe(1)
    expect((await sql`select capabilities from seats where key = 'security'`)[0].capabilities).toEqual(['files'])
  })
})

describe('the templates and the SQL allowlist agree', () => {
  it('each of the six has the same name, role line, AI key, tools and words in both; the AI Engineer is one of them (7b-1)', async () => {
    for (const t of HIREABLE) {
      const [row] = await sql`select * from markos_hire_template(${t.key})`
      expect(row, t.key).toBeTruthy()
      expect({ name: row.name, title: row.title, runs_as: row.runs_as, capabilities: row.capabilities, words: row.words }, t.key)
        .toEqual({ name: t.name, title: t.role, runs_as: t.runsAs, capabilities: t.capabilities, words: t.words })
    }
    expect(HIREABLE.map(t => t.key).sort()).toEqual([...HIRE_KEYS].sort())
    expect(HIREABLE).toHaveLength(6)
    expect(await sql`select * from markos_hire_template('ai_engineer')`).toHaveLength(1)
    expect(TEMPLATES.find(t => t.key === 'ai_engineer')?.planned).toBeFalsy()
    expect(await sql`select * from markos_hire_template('cto_plus')`).toHaveLength(0)
  })

  it('each template\'s wordsFrom names the seed seat that owns that word today, and every other word is nobody\'s', async () => {
    const seats = await sql`select key, owns from seats where status <> 'retired'`
    const ownerOf = (w: string) => seats.find(s => (s.owns as string[]).some(x => x.trim().toLowerCase() === w.toLowerCase()))?.key ?? null
    for (const t of HIREABLE) for (const w of t.words) expect(ownerOf(w), `${t.key}: ${w}`).toBe(t.wordsFrom[w] ?? null)
  })
})
