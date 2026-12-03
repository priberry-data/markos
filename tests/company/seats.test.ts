import path from 'node:path'
import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { EXEC_KEYS, RETIRED_SEAT_KEYS, HIRE_KEYS, isHireKey } from '@/lib/engine/schemas'
import { SEATS } from '@/lib/engine/execs/team-status'
import { RETIRED_SEATS, SEAT_NAMES } from '@/lib/ui/seats'
import { PEOPLE } from '@/lib/engine/execs/people'
import { decide } from '@/lib/company/router'
import { AGENT_KEYS, DEFAULT_KEY, modelFor, setModelOverrides } from '@/lib/llm/models'
import { applyModelSettings } from '@/lib/engine/execs/context'
import { loadSettings } from '@/lib/engine/orchestrator'
import { settingsView } from '@/lib/ui/settings-view'
import { ensureSeats, listSeats, mergeModels, setSeatModel, setSeatStatus, splitModelChoices, taskSeats } from '@/lib/company/seats'
import { overlaps, ownerOf, toRegistry, whoCan } from '@/lib/company/registry'
import { sourceFiles, rel, read } from '../ui/source'
import { readSource } from '../source'

// The seats table (Slice 3a-1): the seed, the registry rules (R1), the level and capability
// limits, and seat models that survive every place that loads the founder's model choices.

const SEED = ['chief_of_staff', 'ea', 'cmo', 'sales', 'cfo', 'data', 'cpo', 'cto', 'qa', 'platform', 'cx', 'coo', 'gate', 'support']
const repo = path.resolve(__dirname, '../..')
let sql: ReturnType<typeof postgres>

beforeAll(() => { sql = postgres(process.env.MARKOS_TEST_DB_URL!, { max: 1, onnotice: () => {} }) })
afterAll(async () => {
  await db().from('decisions').delete().in('kind', ['hire', 'trial']) // 6a-3: gaps and typed asks can make hire cards
  await sql.end()
})

describe('the seed', () => {
  it('holds exactly today\'s 14 seats (5a-2: the Checker; 6b-1: Support), and every seat key the code uses is one of them (R1)', async () => {
    const keys = (await listSeats()).map(s => s.key).sort()
    expect(keys).toEqual([...SEED].sort())
    // A hired seat's key (6a-2) has a name but no seed row: it joins only by a founder's click.
    for (const k of [...EXEC_KEYS, ...SEATS, ...Object.keys(SEAT_NAMES).filter(k => !isHireKey(k))]) expect(keys, k).toContain(k)
    for (const k of HIRE_KEYS) expect(Object.keys(SEAT_NAMES), k).toContain(k)
  })

  it('has no overlapping words, on the whole-phrase rule', async () => {
    expect(overlaps(await listSeats())).toEqual([])
  })

  it('runs every seat as a known agent, on the team\'s AI unless set apart', async () => {
    for (const s of await listSeats()) expect(AGENT_KEYS, s.key).toContain(s.runs_as)
  })

  it('gives no seat write_code, send, post or pay', async () => {
    for (const s of await listSeats()) {
      for (const c of s.capabilities) expect(['web', 'files', 'sql', 'records', 'calendar'], `${s.key}: ${c}`).toContain(c)
    }
  })

  it('task seats are the active execs: never the Chief of Staff', async () => {
    const keys = (await taskSeats()).map(s => s.key)
    expect(keys).not.toContain('chief_of_staff')
    // Never a retired seat either (3b-4: Myra's calendar seat).
    expect(keys.sort()).toEqual(EXEC_KEYS.filter(k => !RETIRED_SEAT_KEYS.includes(k)).sort())
    expect(keys).not.toContain('ea')
  })

  it('no active coo or ea, and the router never sends work to them: a part naming either asks who should take it (3b-5)', async () => {
    const seats = await listSeats()
    for (const k of ['coo', 'ea']) expect(seats.find(s => s.key === k)!.status, k).toBe('retired')
    const taskSeatKeys = (await taskSeats()).map(s => s.key)
    for (const k of ['coo', 'ea']) {
      expect(taskSeatKeys).not.toContain(k)
      const out = {
        kind: 'route' as const, understanding: 'TEST', record_question: false, clarify: null, unowned: null,
        parts: [{ seat: k, product: null, task: `TEST: seats work for ${k}`, why: 'x', priority: 'normal' as const, due: null, tier: 'standard' as const, checks: ['It is done'], needs: [] }],
      }
      const r = decide(out, { tainted: false, reg: toRegistry(seats), taskSeatKeys })
      expect(r.kind, k).toBe('clarify')
      expect(r.parts.map(p => p.seat), k).not.toContain(k)
    }
  })

  it('the COO\'s record questions are the Chief of Staff\'s; its other phrases stay with the retired seat (3b-5)', async () => {
    const seats = await listSeats()
    const cos = seats.find(s => s.key === 'chief_of_staff')!
    const coo = seats.find(s => s.key === 'coo')!
    for (const p of ['what is stuck or overdue', 'what is waiting on the founder', 'deadlines']) {
      expect(cos.owns.filter(o => o === p), p).toHaveLength(1)
      expect(coo.owns, p).not.toContain(p)
    }
    expect(seats.find(s => s.key === 'cx')!.reports_to).toBe('chief_of_staff')
    expect(ownerOf(toRegistry(seats), 'deadlines')).toBe('chief_of_staff')
  })

  it('the three lists of retired seats agree: the code\'s keys, the seat pages, and the table (names too)', async () => {
    const rows = (await listSeats()).filter(s => s.status === 'retired')
    const keys = [...RETIRED_SEAT_KEYS].sort()
    expect(rows.map(s => s.key).sort()).toEqual(keys)
    expect(Object.keys(RETIRED_SEATS).sort()).toEqual(keys)
    for (const r of rows) {
      expect(RETIRED_SEATS[r.key].name, r.key).toBe(r.name)
      expect(PEOPLE[r.key as keyof typeof PEOPLE]?.name, r.key).toBe(r.name)
      // 7a-1 (D86): Quality checks and Platform stay in EXEC_KEYS, the stored-row type, so old rows read.
      if (!['qa', 'platform'].includes(r.key)) expect(EXEC_KEYS as readonly string[], r.key).not.toContain(r.key)
      expect(SEATS as readonly string[], r.key).not.toContain(r.key)
    }
  })

  it('the retirement closes open work for the seats MarkOS retired only, with a status event; moves their goals to the Chief of Staff; cancels scheduled AI meetings (3b review)', async () => {
    const [coo] = await sql`insert into tasks (exec, task, origin, status) values ('coo', 'TEST: seats retire coo', 'night', 'queued') returning id`
    const [plat] = await sql`insert into tasks (exec, task, origin, status) values ('cpo', 'TEST: seats retire cpo', 'night', 'waiting') returning id`
    const [goal] = await sql`insert into goals (title, owner) values ('TEST: seats goal', 'coo') returning id`
    const [meeting] = await sql`insert into meetings (title, scheduled_at, status) values ('TEST: seats meeting', now() + interval '1 day', 'scheduled') returning id`
    // A seat someone sets to retired later is not one of the seats this step retired.
    await sql`update seats set status = 'retired' where key = 'cpo'`
    try {
      await ensureSeats()
      const [a] = await sql`select status, error_message from tasks where id = ${coo.id}`
      expect(a).toEqual({ status: 'cannot_do', error_message: 'This seat was retired' })
      const [b] = await sql`select status from tasks where id = ${plat.id}`
      expect(b.status).toBe('waiting')
      const ev = await sql`select seat, data from run_events where kind = 'status' and task_id = ${coo.id}`
      expect(ev.map(e => [e.seat, e.data.to, e.data.from])).toEqual([['coo', 'cannot_do', 'queued']])
      expect((await sql`select owner from goals where id = ${goal.id}`)[0].owner).toBe('chief_of_staff')
      expect((await sql`select status from meetings where id = ${meeting.id}`)[0].status).toBe('cancelled')
    } finally {
      await sql`update seats set status = 'active' where key = 'cpo'`
      await sql`delete from run_events where task_id in ${sql([coo.id, plat.id])}`
      await sql`delete from tasks where id in ${sql([coo.id, plat.id])}`
      await sql`delete from goals where id = ${goal.id}`
      await sql`delete from meetings where id = ${meeting.id}`
    }
  })

  it('every function the 3b steps added is granted to service_role, and none to the browser roles', async () => {
    const fns = ['markos_retire_seats', 'markos_gap_question', 'markos_gap_card', 'markos_ensure_gap_cards', 'markos_waiting_decisions', 'markos_calls_by_seat', 'markos_ensure_seats', 'markos_restore_backfills']
    for (const f of fns) {
      const rows = await sql`select has_function_privilege('service_role', p.oid, 'execute') as svc, has_function_privilege('anon', p.oid, 'execute') as anon
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = ${f}`
      expect(rows.length, f).toBeGreaterThan(0)
      for (const r of rows) { expect(r.svc, f).toBe(true); expect(r.anon, f).toBe(false) }
    }
  })

  it('markos_ensure_seats twice leaves 12 rows and changes nothing', async () => {
    const before = JSON.stringify(await listSeats())
    expect(await ensureSeats()).toBe(0)
    expect(await ensureSeats()).toBe(0)
    expect(JSON.stringify(await listSeats())).toBe(before)
  })

  it('puts back a missing seed seat, and only that one', async () => {
    const [cx] = await sql`select * from seats where key = 'cx'`
    // Seat runs other test files left behind once their tasks were deleted point at the seat.
    await sql`delete from agent_runs where seat = 'cx' and task_id is null and directive_id is null`
    await sql`delete from seats where key = 'cx'`
    try {
      expect(await ensureSeats()).toBe(1)
      const seats = await listSeats()
      expect(seats).toHaveLength(14)
      expect(seats.find(s => s.key === 'cx')!.owns).toEqual(cx.owns)
    } finally {
      await sql`insert into seats ${sql(cx)} on conflict (key) do nothing`
    }
  })
})

describe('the Checker (Slice 5a-2, D37)', () => {
  it('is seeded as gate, runs as the director, owns no words, takes no tasks, and keeps overlaps empty', async () => {
    const gate = (await listSeats()).find(s => s.key === 'gate')!
    expect(gate).toMatchObject({ name: 'Checker', runs_as: 'director', owns: [], capabilities: [], level: 'L1', reports_to: 'founder' })
    expect(EXEC_KEYS as readonly string[]).not.toContain('gate')
    expect((await taskSeats()).map(s => s.key)).not.toContain('gate')
    expect(overlaps(await listSeats())).toEqual([])
    expect(SEAT_NAMES.gate.name).toBe('Checker')
  })

  it('an existing director pick is copied to it when it is seeded', async () => {
    const [gate] = await sql`select * from seats where key = 'gate'`
    const [p] = await sql`select agent_models from profiles where id = 1`
    const models = (p?.agent_models ?? null) as Record<string, string> | null
    await sql`delete from agent_runs where seat = 'gate' and task_id is null and directive_id is null`
    await sql`delete from seats where key = 'gate'`
    await sql`update profiles set agent_models = ${sql.json({ ...(models ?? {}), director: 'ollama:qwen3:8b' })} where id = 1`
    try {
      expect(await ensureSeats()).toBe(1)
      expect((await listSeats()).find(s => s.key === 'gate')!.model).toBe('ollama:qwen3:8b')
    } finally {
      await sql`update profiles set agent_models = ${models === null ? null : sql.json(models)} where id = 1`
      await sql`delete from seats where key = 'gate'`
      await sql`insert into seats ${sql(gate)}`
    }
  })

  it('a Settings save keeps its model: the director pick lands on the Checker\'s seat, not in profiles', () => {
    const agents = [{ key: 'director', defaultRef: 'claude-code:sonnet' }, { key: 'cmo', defaultRef: 'claude-code:sonnet' }]
    const out = splitModelChoices({ director: 'ollama:qwen3:8b', cmo: 'claude-code:sonnet' }, { director: 'claude-code:opus' }, ['gate', 'cmo'], agents, { gate: 'director', cmo: 'cmo' })
    expect(out).toEqual({ profile: {}, seats: { gate: 'ollama:qwen3:8b', cmo: null } })
    // And the seat's pick is what the director's calls use.
    expect(mergeModels({}, [{ runs_as: 'director', model: 'ollama:qwen3:8b' }])).toEqual({ director: 'ollama:qwen3:8b' })
  })

  it('/team/gate answers: the page knows the seat', () => {
    const page = read(path.join(repo, 'app/(dashboard)/team/[seat]/page.tsx'))
    expect(page).toMatch(/if \(!isSeat\(seat\)\) notFound\(\)/)
    expect(Object.keys(SEAT_NAMES)).toContain('gate')
    expect(SEATS as readonly string[]).toContain('gate')
  })
})

describe('the limits the table itself keeps', () => {
  const row = (over: Record<string, unknown>) => ({
    key: 'test_seat', name: 'Test', title: 'Test', runs_as: 'cmo', reports_to: 'founder', origin: 'founder',
    created_at: '2026-12-14T00:00:00Z', ...over,
  })
  afterEach(async () => { await sql`delete from seats where key = 'test_seat'` })

  it('refuses level L4', async () => {
    const { error } = await db().from('seats').insert(row({ level: 'L4' }))
    expect(error?.message).toMatch(/check constraint/)
  })

  it('refuses a capability no seat may hold', async () => {
    for (const cap of ['write_code', 'send', 'post', 'pay']) {
      const { error } = await db().from('seats').insert(row({ capabilities: [cap] }))
      expect(error?.message, cap).toMatch(/check constraint/)
    }
  })

  it('has row security on and no grants to the browser roles', async () => {
    const [t] = await sql`select rowsecurity from pg_tables where schemaname = 'public' and tablename = 'seats'`
    expect(t.rowsecurity).toBe(true)
    const grants = await sql`select grantee from information_schema.role_table_grants where table_name = 'seats' and grantee in ('anon', 'authenticated')`
    expect(grants).toEqual([])
  })
})

describe('the registry', () => {
  it('compares whole phrases: "revenue" and "revenue figures from the database" don\'t clash', () => {
    expect(overlaps([
      { key: 'cfo', owns: ['revenue'] },
      { key: 'data', owns: ['revenue figures from the database'] },
    ])).toEqual([])
  })

  it('"bugs" owned by two seats is an overlap, whatever the case or spacing', () => {
    expect(overlaps([{ key: 'cto', owns: ['bugs'] }, { key: 'qa', owns: [' Bugs '] }])).toEqual(['bugs'])
  })

  it('ownerOf and whoCan read the active seats only', async () => {
    const reg = toRegistry(await listSeats())
    expect(ownerOf(reg, 'Bugs')).toBe('cto')
    expect(ownerOf(reg, 'customers')).toBe('cx')
    expect(ownerOf(reg, 'users')).toBe('data')
    expect(whoCan(reg, 'sql')).toEqual(['data'])
    expect(whoCan(reg, 'write_code')).toEqual([])
    expect(toRegistry([{ key: 'x', owns: ['a'], capabilities: ['web'], status: 'retired' }])).toEqual([])
  })

  it('turning a seat on refuses words another active seat owns', async () => {
    const [cpo] = await sql`select owns, status from seats where key = 'cpo'`
    await sql`update seats set status = 'off', owns = array_append(owns, 'bugs') where key = 'cpo'`
    try {
      await expect(setSeatStatus('cpo', 'active')).rejects.toThrow(/already owns: bugs/)
      expect((await listSeats()).find(s => s.key === 'cpo')!.status).toBe('off')
    } finally {
      await sql`update seats set owns = ${cpo.owns}, status = ${cpo.status} where key = 'cpo'`
    }
    await setSeatStatus('cpo', 'active')
  })
})

describe('seat models', () => {
  const forced = process.env.MARKOS_FORCE_MODEL
  afterEach(async () => {
    process.env.MARKOS_FORCE_MODEL = forced
    await sql`update seats set model = null where key in ('cto', 'cmo')`
    setModelOverrides({})
  })

  it('a seat\'s model reaches modelFor, and is still there after Settings renders and a marketing run loads its settings', async () => {
    // Model resolution only (no AI call): the forced test model would hide what is applied.
    delete process.env.MARKOS_FORCE_MODEL
    await setSeatModel('cto', 'ollama:qwen3:8b')
    await applyModelSettings()
    expect(modelFor('cto')).toEqual({ provider: 'ollama', model: 'qwen3:8b' })
    await settingsView()
    expect(modelFor('cto')).toEqual({ provider: 'ollama', model: 'qwen3:8b' })
    await loadSettings()
    expect(modelFor('cto')).toEqual({ provider: 'ollama', model: 'qwen3:8b' })
  })

  it('refuses a model Settings couldn\'t save, and an unknown seat', async () => {
    await expect(setSeatModel('cto', 'nonsense')).rejects.toThrow()
    await expect(setSeatModel('nobody', null)).rejects.toThrow(/no such seat/)
  })

  it('the seat\'s own pick wins over profiles, and a null seat model leaves profiles alone', () => {
    expect(mergeModels({ [DEFAULT_KEY]: 'gemini:x', cto: 'claude-code:opus', content: 'claude-code:haiku' }, [
      { runs_as: 'cto', model: 'ollama:qwen3:8b' }, { runs_as: 'cmo', model: null },
    ])).toEqual({ [DEFAULT_KEY]: 'gemini:x', cto: 'ollama:qwen3:8b', content: 'claude-code:haiku' })
  })

  it('Settings saves seat picks on the seats and drops seat keys from profiles', () => {
    const agents = [{ key: 'cto', defaultRef: 'claude-code:sonnet' }, { key: 'cmo', defaultRef: 'claude-code:sonnet' }, { key: 'content', defaultRef: 'claude-code:sonnet' }]
    const out = splitModelChoices(
      { cto: 'ollama:qwen3:8b', cmo: 'claude-code:sonnet', content: 'claude-code:haiku', [DEFAULT_KEY]: 'claude-code:opus' },
      { cto: 'claude-code:opus', cmo: 'claude-code:haiku' },
      ['cto', 'cmo'],
      agents,
    )
    // The old cto and cmo picks in profiles are gone: cmo back on the default can't fall through to them.
    expect(out.profile).toEqual({ content: 'claude-code:haiku' })
    expect(out.seats).toEqual({ cto: 'ollama:qwen3:8b', cmo: null })
  })
})

describe('who may set the models (source)', () => {
  it('setModelOverrides( is called only in lib/llm and in loadModelOverrides()', () => {
    const hits = sourceFiles('lib', 'app', 'components')
      .filter(f => !rel(f).startsWith('lib/llm/'))
      .filter(f => /setModelOverrides\(/.test(read(f)))
      .map(rel)
    expect(hits).toEqual(['lib/company/seats.ts'])
    const src = read(path.join(repo, 'lib/company/seats.ts'))
    const body = src.slice(src.indexOf('export async function loadModelOverrides'))
    expect(body.slice(0, body.indexOf('\n}\n'))).toMatch(/setModelOverrides\(/)
    expect(src.split('setModelOverrides(').length - 1).toBe(1)
  })

  it('the team-wide switch also clears every seat model', () => {
    const src = read(path.join(repo, 'app/api/settings/ai/route.ts'))
    const setTeam = src.slice(src.indexOf('async function setTeam'))
    expect(setTeam).toMatch(/clearSeatModels\(\)/)
  })

  it('the migration reads profiles and never writes it', () => {
    const m = readSource(path.join(repo, 'supabase/migrations/20261214100000_seats.sql'))
    expect(m).not.toMatch(/(update|insert into|delete from)\s+(public\.)?profiles/i)
  })
})
