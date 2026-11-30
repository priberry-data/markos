import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { POST as taskAction } from '@/app/api/tasks/[id]/route'
import { cancelJob } from '@/lib/utils/jobs'
import { resetControls } from './controls-helpers'

// What a restore leaves behind (review fixes). A backup loads with triggers paused, so rows
// arrive exactly as they were, even from before Phase 0: room tasks stamped 'founder', customer
// text with no tainted mark, approved sends with no hold. markos_after_restore runs inside the
// restore's own transaction and puts each rule back before anyone can see the rows.

const repo = path.resolve(__dirname, '../..')
let sql: ReturnType<typeof postgres>
let productId = ''

beforeAll(async () => {
  sql = postgres(process.env.MARKOS_TEST_DB_URL!, { max: 1, onnotice: () => {} })
  const { data, error } = await db().from('products').insert({ name: 'TEST: restore fixes', url: 'https://restore.example.test', night_enabled: false }).select('id').single()
  if (error) throw error
  productId = data.id
})

afterEach(async () => {
  await resetControls()
  await db().from('team_messages').delete().eq('product_id', productId)
  await db().from('tasks').delete().eq('product_id', productId)
  await db().from('issues').delete().eq('product_id', productId)
  await db().from('content_items').delete().eq('product_id', productId)
})

afterAll(async () => {
  await db().from('products').delete().eq('id', productId)
  await sql.end()
})

/** Rows as a restore loads them: COPY-like inserts with triggers paused, in one transaction. */
async function loadLikeARestore(fn: (tx: postgres.TransactionSql) => Promise<unknown>) {
  await sql.begin(async tx => {
    await tx.unsafe('set local session_replication_role = replica')
    await fn(tx)
  })
}

describe('a task from before Phase 0 (a room task stamped founder, no directive)', () => {
  it('loads from a backup: the founder rule does not block a restore', async () => {
    await loadLikeARestore(tx => tx`insert into tasks (exec, product_id, task, origin, status) values ('cto', ${productId}, 'Old room task', 'founder', 'done')`)
    const { data } = await db().from('tasks').select('origin').eq('product_id', productId)
    expect(data).toHaveLength(1)
  })

  it('can be retried after it failed (no raw constraint error)', async () => {
    let id = ''
    await loadLikeARestore(async tx => {
      const [r] = await tx`insert into tasks (exec, product_id, task, origin, status) values ('founder', ${productId}, 'Old failed task', 'founder', 'failed') returning id`
      id = r.id
    })
    const res = await taskAction(new Request('http://localhost/x', { method: 'POST', body: JSON.stringify({ action: 'retry' }) }) as never, { params: Promise.resolve({ id }) })
    cancelJob(`task:${id}`)   // the retry started it; nothing of it should outlive the test
    expect(res.status).toBe(200)
  })

  it('a new founder task without a directive is still refused', async () => {
    const { error } = await db().from('tasks').insert({ exec: 'cto', product_id: productId, task: 'x', origin: 'founder' })
    expect(error?.message).toMatch(/tasks_founder_needs_directive/)
  })
})

describe('markos_after_restore', () => {
  it('holds approved sends, keeps Pause, re-stamps old founder tasks and marks customer text', async () => {
    let cx = ''
    let doneMsg = ''
    let reportMsg = ''
    let moveMsg = ''
    let room = ''
    let item = ''
    await loadLikeARestore(async tx => {
      const [t1] = await tx`insert into tasks (exec, product_id, task, origin, status) values ('cto', ${productId}, 'Agreed in the room', 'founder', 'done') returning id`
      room = t1.id
      const [t2] = await tx`insert into tasks (exec, product_id, task, origin, status) values ('cto', ${productId}, 'Fix the OTP the customer saw', 'cx', 'done') returning id`
      cx = t2.id
      await tx`insert into issues (product_id, title, origin) values (${productId}, 'OTP never arrives', 'customer')`
      // The Customer team's own report files issues and moves from the same words.
      await tx`insert into issues (product_id, title, origin) values (${productId}, 'Signup button dead', 'cx')`
      const [m0] = await tx`insert into team_messages (speaker, kind, content, product_id) values ('cx', 'move', 'I am taking this on: reply to them', ${productId}) returning id`
      moveMsg = m0.id
      const [m1] = await tx`insert into team_messages (speaker, kind, content, product_id) values ('cx', 'report', 'New customer conversation: quote', ${productId}) returning id`
      reportMsg = m1.id
      const [m2] = await tx`insert into team_messages (speaker, kind, content, product_id, task_id) values ('cto', 'done', 'Done — Fix the OTP the customer saw', ${productId}, ${cx}) returning id`
      doneMsg = m2.id
      const [c] = await tx`insert into content_items (product_id, platform, title, body, status, approved_at, scheduled_at)
        values (${productId}, 'twitter', 't', 'Hello', 'approved', now(), now() + interval '1 hour') returning id`
      item = c.id
      await tx`delete from company_controls`
    })
    const pausedAt = new Date(Date.now() - 3600_000).toISOString()
    const { data, error } = await db().rpc('markos_after_restore', { p_paused_at: pausedAt })
    expect(error).toBeNull()
    expect(data).toMatchObject({ paused: true })

    expect((await db().from('content_items').select('held_reason').eq('id', item).single()).data!.held_reason).toBe('restored')
    expect((await db().from('company_controls').select('paused_at').eq('id', 1).single()).data!.paused_at).not.toBeNull()
    expect((await db().from('tasks').select('origin').eq('id', room).single()).data!.origin).toBe('room')
    expect((await db().from('tasks').select('tainted').eq('id', cx).single()).data!.tainted).toBe(true)
    const issues = (await db().from('issues').select('tainted').eq('product_id', productId)).data!
    expect(issues).toHaveLength(2)
    expect(issues.every(i => i.tainted)).toBe(true)
    const msgs = (await db().from('team_messages').select('id, tainted').in('id', [reportMsg, doneMsg, moveMsg])).data!
    expect(msgs).toHaveLength(3)
    expect(msgs.every(m => m.tainted)).toBe(true)
  })

  it('leaves Pause off when it was off before the restore', async () => {
    const { data } = await db().rpc('markos_after_restore', { p_paused_at: null })
    expect(data).toMatchObject({ paused: false })
  })
})

describe('the restore scripts', () => {
  it('native: one transaction, the after-restore step inside it, Pause read first', () => {
    const src = fs.readFileSync(path.join(repo, 'scripts/native-db.mjs'), 'utf8')
    const body = src.slice(src.indexOf('async function restore(file)'))
    const at = (s: string) => { const i = body.indexOf(s); expect(i, s).toBeGreaterThan(-1); return i }
    expect(at('paused_at')).toBeLessThan(at("'begin'"))
    expect(at("'begin'")).toBeLessThan(at('truncate'))
    expect(at('truncate')).toBeLessThan(at('markos_after_restore'))
    expect(at('markos_after_restore')).toBeLessThan(at("'commit'"))
  })

  it('Docker: Pause read before the reset; one transaction that clears the seeded rows and ends with the after-restore step', () => {
    const src = fs.readFileSync(path.join(repo, 'scripts/restore-data.sh'), 'utf8')
    const docker = src.slice(src.indexOf('supabase db reset') - 400)
    expect(docker.indexOf('paused_at')).toBeLessThan(docker.indexOf('supabase db reset'))
    expect(src).toMatch(/delete from (public\.)?company_controls/)
    expect(src).toMatch(/--single-transaction/)
    expect(src).toMatch(/public\.markos_after_restore\(/)
  })

  it("if Pause can't be read, neither restore changes anything (it never guesses \"not paused\")", () => {
    const native = fs.readFileSync(path.join(repo, 'scripts/native-db.mjs'), 'utf8')
    const body = native.slice(native.indexOf('async function restore(file)'))
    const read = body.slice(body.indexOf('paused_at'), body.indexOf("'begin'"))
    expect(read).not.toMatch(/\.catch\(/)
    expect(read).toMatch(/catch \(err\) \{\s*die\(/)
    const docker = fs.readFileSync(path.join(repo, 'scripts/restore-data.sh'), 'utf8')
    const line = docker.slice(docker.indexOf('PAUSED="$('), docker.indexOf('load() {'))
    expect(line).not.toMatch(/\|\| true/)
    // One -c query: psql exits non-zero on its error, and the read is all-or-nothing.
    expect(line).toMatch(/\|\| \{ rm -f "\$SAFE"; echo "Couldn't read whether MarkOS is Paused, so nothing was changed."; exit 1; \}/)
  })
})

// ── Slice 3: every migration that seeds or backfills survives both restore paths ──────────────

const native = path.join(repo, 'test-db', '.native')
const pgPort = new URL(process.env.MARKOS_TEST_DB_URL ?? 'postgres://x@127.0.0.1:1/x').port
const restPort = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:1').port
const usable = process.env.MARKOS_DB === 'native' && /^563\d\d$/.test(pgPort) && /^563\d\d$/.test(restPort)
  && fs.existsSync(path.join(native, 'superuser-password'))

/** The real native-db.mjs dump or restore, against the TEST database only. */
function nativeDb(cmd: 'dump' | 'restore', file: string) {
  if (!/^563\d\d$/.test(pgPort)) throw new Error(`Refusing: ${pgPort} is not a test database port`)
  return spawnSync(process.execPath, [path.join(repo, 'scripts', 'native-db.mjs'), cmd, file], {
    encoding: 'utf8', timeout: 120_000,
    env: { ...process.env, MARKOS_NATIVE_DIR: native, MARKOS_PG_PORT: pgPort, MARKOS_REST_PORT: restPort, MARKOS_SECRET_FILE: path.join(native, 'jwt-secret') },
  })
}

/** A backup as an older MarkOS would have written it: without these tables' COPY blocks. */
function without(text: string, tables: string[]): string {
  let out = text
  for (const t of tables) {
    const start = out.indexOf(`COPY public."${t}" (`)
    if (start < 0) continue
    const end = out.indexOf('\n\\.\n', start)
    out = out.slice(0, start) + out.slice(end + 4)
  }
  return out
}

describe.skipIf(!usable)('Slice 3a-1 and 3a-4: the seats and decisions tables and restores (native)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'markos-seats-restore-'))
  const full = path.join(tmp, 'full.sql.gz')
  // An older install's Needs you: the latest night's brief, an Approve mark on its first decision
  // and an ask still waiting for one answer (dated 2100 so this night is the latest).
  let night = ''
  let waiting = ''
  let approvedAsk = ''
  beforeAll(async () => {
    const [n] = await sql`insert into nights (status, trigger, started_at, finished_at, brief) values ('completed', 'schedule', '2100-07-01T02:00:00Z', '2100-07-01T03:00:00Z',
      ${sql.json({ headline: 'TEST', top_decisions: [{ question: 'TEST: restore one?', recommendation: 'R1', exec: 'cfo', product: null }, { question: 'TEST: restore two?', recommendation: 'R2', exec: 'cmo', product: null }] })}) returning id`
    night = n.id
    const [w] = await sql`insert into directives (text, status, clarify, origin) values ('TEST: restore grow it', 'needs_clarity', 'TEST: Which one?', 'founder') returning id`
    waiting = w.id
    const [a] = await sql`insert into directives (text, status, origin) values ('TEST: restore Go ahead: R1', 'routed', 'decision') returning id`
    approvedAsk = a.id
    await sql`insert into needs_you_marks (key, state, directive_id, at) values (${`decision:${night}:0`}, 'approved', ${approvedAsk}, now())`
    // The rows as 3a-4 keeps them, with the two-way link between a decision and the ask its
    // Approve made; then an old Not now mark on the second, which the founder already declined.
    const [d0] = await sql`insert into decisions (key, kind, night_id, seat, question, options, recommendation, state, answered_by, answered_at, answer_directive_id, created_at)
      values (${`brief:${night}:0`}, 'brief', ${night}, 'cfo', 'TEST: restore one?', '["R1"]', 0, 'approved', 'founder', now(), ${approvedAsk}, '2100-07-01T02:00:00Z') returning id`
    await sql`insert into decisions (key, kind, night_id, seat, question, options, recommendation, state, answered_by, answered_at, created_at)
      values (${`brief:${night}:1`}, 'brief', ${night}, 'cmo', 'TEST: restore two?', '["R2"]', 0, 'declined', 'founder', now(), '2100-07-01T02:00:00Z')`
    await sql`update directives set decision_id = ${d0.id} where id = ${approvedAsk}`
    await sql`insert into needs_you_marks (key, state, until, at) values (${`decision:${night}:1`}, 'not_now', '2100-07-02T06:00:00Z', now())`
    const r = nativeDb('dump', full)
    if (r.status !== 0) throw new Error(`dump failed: ${r.stderr}`)
  })
  afterAll(async () => {
    // Whatever happened, the test database goes back to the dump, then loses this test's rows.
    nativeDb('restore', full)
    fs.rmSync(tmp, { recursive: true, force: true })
    await sql`delete from needs_you_marks where key in (${`decision:${night}:0`}, ${`decision:${night}:1`})`
    await sql`delete from nights where id = ${night}`
    await sql`delete from directives where id in (${waiting}, ${approvedAsk})`
  })

  it('a backup from after 3a brings its own seats rows back (real COPY seats)', async () => {
    const text = zlib.gunzipSync(fs.readFileSync(full)).toString('utf8')
    expect(text).toContain('COPY public."seats" (')
    await sql`update seats set model = 'ollama:qwen3:8b' where key = 'cmo'`
    const r = nativeDb('restore', full)
    expect(r.status, r.stderr).toBe(0)
    const seats = await sql`select key, model from seats order by key`
    expect(seats).toHaveLength(12)
    expect(seats.find(s => s.key === 'cmo')!.model).toBeNull()
    // Decisions come back as they were, linked both ways, and nothing reopens.
    const decisions = await sql`select key, state, answer_directive_id from decisions where night_id = ${night} order by key`
    expect(decisions.map(d => [d.key, d.state, d.answer_directive_id])).toEqual([
      [`brief:${night}:0`, 'approved', approvedAsk],
      [`brief:${night}:1`, 'declined', null],
    ])
    const [link] = await sql`select d.key from directives a join decisions d on d.id = a.decision_id where a.id = ${approvedAsk}`
    expect(link.key).toBe(`brief:${night}:0`)
  })

  it('a backup from before 3a (no seats or decisions in it, with marks and an ask waiting) restores to the 12 seeded seats and the matching decisions', async () => {
    const old = path.join(tmp, 'before-3a.sql.gz')
    fs.writeFileSync(old, zlib.gzipSync(without(zlib.gunzipSync(fs.readFileSync(full)).toString('utf8'), ['seats', 'decisions'])))
    const r = nativeDb('restore', old)
    expect(r.status, r.stderr).toBe(0)
    const seats = await sql`select key, status, origin from seats order by key`
    expect(seats.map(s => s.key)).toEqual(['cfo', 'chief_of_staff', 'cmo', 'coo', 'cpo', 'cto', 'cx', 'data', 'ea', 'platform', 'qa', 'sales'])
    expect(seats.every(s => s.status === 'active' && s.origin === 'seed')).toBe(true)
    const decisions = await sql`select key, kind, state, answer_directive_id from decisions where night_id = ${night} or directive_id = ${waiting} order by key`
    expect(decisions.map(d => [d.key, d.kind, d.state, d.answer_directive_id])).toEqual([
      [`brief:${night}:0`, 'brief', 'approved', approvedAsk],
      // The old Not now mark lands on the row this restore's backfill made.
      [`brief:${night}:1`, 'brief', 'not_now', null],
      [`clarify:${waiting}`, 'clarify', 'open', null],
    ])
  })
})

describe('Slice 3a-1: the Docker restore clears the seeded seats inside its transaction', () => {
  it('deletes public.seats before the backup loads', () => {
    const src = fs.readFileSync(path.join(repo, 'scripts/restore-data.sh'), 'utf8')
    const block = src.slice(src.indexOf('load() {'), src.indexOf('--single-transaction'))
    expect(block).toMatch(/delete from public\.seats;/)
    expect(block.indexOf('delete from public.seats')).toBeLessThan(block.indexOf('gunzip -c'))
  })

  it('markos_after_restore puts the seats back (markos_ensure_seats through the backfills)', async () => {
    const [f] = await sql`select pg_get_functiondef('public.markos_restore_backfills'::regproc) as def`
    expect(f.def).toMatch(/markos_ensure_seats\(\)/)
    const [a] = await sql`select pg_get_functiondef('public.markos_after_restore(timestamptz)'::regprocedure) as def`
    expect(a.def).toMatch(/markos_restore_backfills\(\)/)
  })
})

describe('Slice 3a-2: an older backup\'s marked tasks', () => {
  it('a marked task from before taint_kind reads as a customer\'s words after a restore', async () => {
    let old = ''
    let clean = ''
    await loadLikeARestore(async tx => {
      const [a] = await tx`insert into tasks (exec, product_id, task, origin, status, tainted) values ('cmo', ${productId}, 'Reply to them', 'night', 'done', true) returning id`
      old = a.id
      const [b] = await tx`insert into tasks (exec, product_id, task, origin, status) values ('cmo', ${productId}, 'Plain work', 'night', 'done') returning id`
      clean = b.id
      await tx`update tasks set taint_kind = null where id = ${old}`
    })
    const { error } = await db().rpc('markos_after_restore', { p_paused_at: null })
    expect(error).toBeNull()
    expect((await db().from('tasks').select('taint_kind').eq('id', old).single()).data!.taint_kind).toBe('customer')
    expect((await db().from('tasks').select('taint_kind').eq('id', clean).single()).data!.taint_kind).toBeNull()
  })

  it('a seat run and a task with the new statuses load from a backup (the CHECKs allow them)', async () => {
    await loadLikeARestore(async tx => {
      for (const s of ['in_review', 'cannot_do', 'waiting']) {
        await tx`insert into tasks (exec, product_id, task, origin, status) values ('cmo', ${productId}, ${`TEST ${s}`}, 'night', ${s})`
      }
    })
    const { data } = await db().from('tasks').select('status').eq('product_id', productId)
    expect(data!.map(t => t.status).sort()).toEqual(['cannot_do', 'in_review', 'waiting'])
  })
})

describe('Slice 3a-3: an older backup\'s asks', () => {
  it('an ask from before origin loads (the trigger is paused) and is stamped the founder\'s after a restore', async () => {
    let id = ''
    await loadLikeARestore(async tx => {
      const [d] = await tx`insert into directives (text, status, origin) values ('TEST: an old ask', 'answered', null) returning id`
      id = d.id
    })
    try {
      expect((await db().from('directives').select('origin').eq('id', id).single()).data!.origin).toBeNull()
      const { error } = await db().rpc('markos_after_restore', { p_paused_at: null })
      expect(error).toBeNull()
      expect((await db().from('directives').select('origin, pasted, tainted').eq('id', id).single()).data).toEqual({ origin: 'founder', pasted: [], tainted: false })
    } finally {
      await db().from('directives').delete().eq('id', id)
    }
  })

  it('every older status still loads', async () => {
    const ids: string[] = []
    await loadLikeARestore(async tx => {
      for (const s of ['routing', 'routed', 'needs_clarity', 'failed', 'answered']) {
        const [d] = await tx`insert into directives (text, status, origin) values (${`TEST: old ${s}`}, ${s}, 'founder') returning id`
        ids.push(d.id)
      }
    })
    expect((await db().from('directives').select('id').in('id', ids)).data).toHaveLength(5)
    await db().from('directives').delete().in('id', ids)
  })
})

describe('Slice 3a-4: an older backup\'s Needs you', () => {
  it('its marks and waiting asks become decisions after a restore; a second restore never reopens an answered one', async () => {
    let night = ''
    let waiting = ''
    await loadLikeARestore(async tx => {
      const [n] = await tx`insert into nights (status, trigger, started_at, finished_at, brief) values ('completed', 'schedule', '2100-08-01T02:00:00Z', '2100-08-01T03:00:00Z',
        ${tx.json({ headline: 'TEST', top_decisions: [{ question: 'TEST: old one?', recommendation: 'R1', exec: 'cfo', product: null }, { question: 'TEST: old two?', recommendation: 'R2', exec: 'cmo', product: null }] })}) returning id`
      night = n.id
      const [w] = await tx`insert into directives (text, status, clarify, origin) values ('TEST: an old waiting ask', 'needs_clarity', 'TEST: Which?', null) returning id`
      waiting = w.id
      await tx`insert into needs_you_marks (key, state, until, at) values (${`decision:${night}:0`}, 'not_now', '2100-08-02T06:00:00Z', now())`
    })
    try {
      // As restored from that backup: no decision rows yet (test database only).
      await sql`delete from decisions where kind = 'brief'`
      expect((await db().rpc('markos_after_restore', { p_paused_at: null })).error).toBeNull()
      const rows = async () => (await db().from('decisions').select('key, state').or(`night_id.eq.${night},directive_id.eq.${waiting}`).order('key')).data
      expect(await rows()).toEqual([
        { key: `brief:${night}:0`, state: 'not_now' },
        { key: `brief:${night}:1`, state: 'open' },
        { key: `clarify:${waiting}`, state: 'open' },
      ])
      // Answered after the restore; the next restore's backfill leaves the answer alone.
      await db().from('decisions').update({ state: 'declined', answered_by: 'founder' }).eq('key', `brief:${night}:0`)
      expect((await db().rpc('markos_after_restore', { p_paused_at: null })).error).toBeNull()
      expect((await rows())![0]).toEqual({ key: `brief:${night}:0`, state: 'declined' })
    } finally {
      await db().from('needs_you_marks').delete().eq('key', `decision:${night}:0`)
      await db().from('nights').delete().eq('id', night)
      await db().from('directives').delete().eq('id', waiting)
    }
  })
})
