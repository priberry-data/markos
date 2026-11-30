import fs from 'node:fs'
import path from 'node:path'
import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { EXEC_KEYS } from '@/lib/engine/schemas'
import { SEATS } from '@/lib/engine/execs/team-status'
import { SEAT_NAMES } from '@/lib/ui/seats'
import { AGENT_KEYS, DEFAULT_KEY, modelFor, setModelOverrides } from '@/lib/llm/models'
import { applyModelSettings } from '@/lib/engine/execs/context'
import { loadSettings } from '@/lib/engine/orchestrator'
import { settingsView } from '@/lib/ui/settings-view'
import { ensureSeats, listSeats, mergeModels, setSeatModel, setSeatStatus, splitModelChoices, taskSeats } from '@/lib/company/seats'
import { overlaps, ownerOf, toRegistry, whoCan } from '@/lib/company/registry'
import { sourceFiles, rel, read } from '../ui/source'

// The seats table (Slice 3a-1): the seed, the registry rules (R1), the level and capability
// limits, and seat models that survive every place that loads the founder's model choices.

const SEED = ['chief_of_staff', 'ea', 'cmo', 'sales', 'cfo', 'data', 'cpo', 'cto', 'qa', 'platform', 'cx', 'coo']
const repo = path.resolve(__dirname, '../..')
let sql: ReturnType<typeof postgres>

beforeAll(() => { sql = postgres(process.env.MARKOS_TEST_DB_URL!, { max: 1, onnotice: () => {} }) })
afterAll(async () => { await sql.end() })

describe('the seed', () => {
  it('holds exactly today\'s 12 seats, and every seat key the code uses is one of them (R1)', async () => {
    const keys = (await listSeats()).map(s => s.key).sort()
    expect(keys).toEqual([...SEED].sort())
    for (const k of [...EXEC_KEYS, ...SEATS, ...Object.keys(SEAT_NAMES)]) expect(keys, k).toContain(k)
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
    expect(keys.sort()).toEqual([...EXEC_KEYS].sort())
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
      expect(seats).toHaveLength(12)
      expect(seats.find(s => s.key === 'cx')!.owns).toEqual(cx.owns)
    } finally {
      await sql`insert into seats ${sql(cx)} on conflict (key) do nothing`
    }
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
    const [qa] = await sql`select owns, status from seats where key = 'qa'`
    await sql`update seats set status = 'off', owns = array_append(owns, 'bugs') where key = 'qa'`
    try {
      await expect(setSeatStatus('qa', 'active')).rejects.toThrow(/already owns: bugs/)
      expect((await listSeats()).find(s => s.key === 'qa')!.status).toBe('off')
    } finally {
      await sql`update seats set owns = ${qa.owns}, status = ${qa.status} where key = 'qa'`
    }
    await setSeatStatus('qa', 'active')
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
    const m = fs.readFileSync(path.join(repo, 'supabase/migrations/20261214100000_seats.sql'), 'utf8')
    expect(m).not.toMatch(/(update|insert into|delete from)\s+(public\.)?profiles/i)
  })
})
