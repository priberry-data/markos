import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { readSource } from '../source'

// A restore replaces every row. It runs as one transaction, so the running app never sees an empty
// or half-loaded database and a failed restore changes nothing; and it sends every approved post
// back to drafts, so a backup's old approvals never go out by themselves after it.
//
// These run the real `native-db.mjs dump` and `restore` against the TEST database only (563xx
// ports, test-db/.native), never this computer's MarkOS data.

const repo = path.resolve(__dirname, '../..')
const native = path.join(repo, 'test-db', '.native')
const pgPort = new URL(process.env.MARKOS_TEST_DB_URL ?? 'postgres://x@127.0.0.1:1/x').port
const restPort = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:1').port
const usable = process.env.MARKOS_DB === 'native' && /^563\d\d$/.test(pgPort) && /^563\d\d$/.test(restPort)
  && fs.existsSync(path.join(native, 'superuser-password'))

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'markos-restore-'))
const full = path.join(tmp, 'full.sql.gz')
let productId = ''
let approvedId = ''
let postingId = ''
let draftId = ''

function nativeDb(cmd: string, file: string) {
  if (!/^563\d\d$/.test(pgPort)) throw new Error(`Refusing: ${pgPort} is not a test database port`)
  return spawnSync(process.execPath, [path.join(repo, 'scripts', 'native-db.mjs'), cmd, file], {
    encoding: 'utf8', timeout: 120_000,
    env: {
      ...process.env, MARKOS_NATIVE_DIR: native, MARKOS_PG_PORT: pgPort, MARKOS_REST_PORT: restPort,
      MARKOS_SECRET_FILE: path.join(native, 'jwt-secret'),
    },
  })
}

async function piece(status: string, body: string) {
  const { data, error } = await db().from('content_items').insert({
    product_id: productId, platform: 'twitter', title: 't', body, status,
    scheduled_at: new Date(Date.now() - 3600_000).toISOString(),
  }).select('id').single()
  if (error) throw error
  return data.id as string
}

const rows = async () => {
  const { data } = await db().from('content_items').select('id, status, edited, rejected_reason').eq('product_id', productId)
  return Object.fromEntries((data ?? []).map(r => [r.id, r]))
}

describe.skipIf(!usable)('restoring a backup', () => {
  beforeAll(async () => {
    const { data, error } = await db().from('products').insert({ name: 'TEST: restore', url: 'https://restore.example.test', night_enabled: false }).select('id').single()
    if (error) throw error
    productId = data.id
    approvedId = await piece('approved', 'Approved long ago')
    postingId = await piece('posting', 'Was going out')
    draftId = await piece('draft', 'Still a draft')
    const r = nativeDb('dump', full)
    if (r.status !== 0) throw new Error(`dump failed: ${r.stderr}`)
  })

  afterAll(async () => {
    // Whatever happened above, put the test database back as it was.
    if (usable && !(await rows())[draftId]) nativeDb('restore', full)
    await db().from('products').delete().eq('id', productId)
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('a failed restore changes nothing (one transaction)', async () => {
    // The backup ends inside its first table: the tables are emptied, then it fails.
    const text = zlib.gunzipSync(fs.readFileSync(full)).toString('utf8')
    const cut = text.indexOf('COPY public.')
    expect(cut).toBeGreaterThan(-1)
    const broken = path.join(tmp, 'broken.sql.gz')
    fs.writeFileSync(broken, zlib.gzipSync(text.slice(0, text.indexOf('\n', cut) + 1) + 'not a row\n'))
    const r = nativeDb('restore', broken)
    expect(r.status).not.toBe(0)
    const now = await rows()
    expect(Object.keys(now).sort()).toEqual([approvedId, postingId, draftId].sort())
    expect(now[approvedId].status).toBe('approved')
    expect((await db().from('products').select('id').eq('id', productId)).data).toHaveLength(1)
  })

  it('every approved or going-out post comes back as a draft to check, and nothing else changes', async () => {
    const r = nativeDb('restore', full)
    expect(r.status, r.stderr).toBe(0)
    const now = await rows()
    for (const id of [approvedId, postingId]) {
      expect(now[id].status).toBe('draft')
      expect(now[id].edited).toBe(true)   // so a re-run never replaces it
      expect(now[id].rejected_reason).toMatch(/restored from a backup/i)
    }
    expect(now[draftId]).toMatchObject({ status: 'draft', edited: false, rejected_reason: null })
  })
})

describe('the Docker restore (restore-data.sh)', () => {
  const src = readSource(path.join(repo, 'scripts', 'restore-data.sh'))
  it('loads in one transaction that stops on the first error', () => {
    const load = src.split('\n').filter(l => /psql/.test(l) && /ON_ERROR_STOP/.test(l))
    expect(load.length).toBeGreaterThan(0)
    for (const l of load) expect(l).toMatch(/--single-transaction/)
  })
  it('clears the seeded settings row and holds approved posts inside that transaction', () => {
    expect(src).not.toMatch(/psql[^\n]*-c\s+"delete from profiles/)
    const start = src.indexOf('load() {')
    expect(start).toBeGreaterThan(-1)
    const block = src.slice(start, src.indexOf('--single-transaction', start))
    expect(block).toMatch(/delete from public\.profiles/)
    expect(block).toMatch(/restore-hold\.sql/)
  })
})
