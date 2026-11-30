import fs from 'node:fs'
import path from 'node:path'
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
