import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { startWithRetry } from '../../scripts/pg-start.mjs'
import { readSource } from '../source'

// V9 (Slice 6a-0): the test database's pg_ctl start is retried once when it fails, after the port
// is free; the installed app's own start never retries.

const repo = path.resolve(__dirname, '../..')

/** A fake pg_ctl: answers from `results` in order, counting its calls. */
function fakePgCtl(results: boolean[]) {
  let calls = 0
  return {
    attempt: () => ({ ok: results[calls++] ?? false, message: `exit ${results[calls - 1] ? 0 : 1}` }),
    get calls() { return calls },
  }
}

const quick = { running: () => false, isFree: async () => true, pause: async () => {}, waitMs: 50 }

describe('pg_ctl start with --retry-once', () => {
  it('a pg_ctl that fails once and then succeeds is retried once, and the log says so', async () => {
    const ctl = fakePgCtl([false, true])
    const lines: string[] = []
    const r = await startWithRetry({ ...quick, attempt: ctl.attempt, log: (l: string) => lines.push(l), retryOnce: true })
    expect(r.ok).toBe(true)
    expect(ctl.calls).toBe(2)
    expect(lines[0]).toMatch(/pg_ctl start failed \(exit 1\)\. Waiting up to \d+ seconds for the port to be free, then trying once more\./)
    expect(lines[1]).toBe('pg_ctl start worked on the retry.')
  })

  it('one that keeps failing fails after one retry, and the log says so', async () => {
    const ctl = fakePgCtl([false, false, false])
    const lines: string[] = []
    const r = await startWithRetry({ ...quick, attempt: ctl.attempt, log: (l: string) => lines.push(l), retryOnce: true })
    expect(r.ok).toBe(false)
    expect(ctl.calls).toBe(2)
    expect(lines.at(-1)).toBe('pg_ctl start failed again after one retry.')
  })

  it('waits for the port to be free before the retry (up to its limit)', async () => {
    const ctl = fakePgCtl([false, true])
    let checks = 0
    const r = await startWithRetry({ ...quick, waitMs: 10_000, isFree: async () => ++checks >= 3, attempt: ctl.attempt, log: () => {}, retryOnce: true })
    expect(r.ok).toBe(true)
    expect(checks).toBe(3)
  })

  it('a server that came up anyway is not started twice', async () => {
    const ctl = fakePgCtl([false, true])
    const r = await startWithRetry({ ...quick, running: () => true, attempt: ctl.attempt, log: () => {}, retryOnce: true })
    expect(r.ok).toBe(true)
    expect(ctl.calls).toBe(1)
  })

  it('without --retry-once a failure is final (the installed app never retries)', async () => {
    const ctl = fakePgCtl([false, true])
    const r = await startWithRetry({ ...quick, attempt: ctl.attempt, log: () => {}, retryOnce: false })
    expect(r.ok).toBe(false)
    expect(ctl.calls).toBe(1)
  })

  it('only the test database scripts pass --retry-once', () => {
    expect(readSource(path.join(repo, 'scripts/test-db.mjs'))).toContain("db('start', 2, ['--retry-once'])")
    expect(readSource(path.join(repo, 'scripts/test-db.sh'))).toContain('native-db.mjs" start --retry-once')
    for (const f of ['scripts/markos.mjs', 'scripts/lib-start.sh', 'scripts/setup-db.sh', 'scripts/restore-data.sh', 'install.sh', 'install.ps1']) {
      expect(readSource(path.join(repo, f)), f).not.toContain('--retry-once')
    }
    const native = readSource(path.join(repo, 'scripts/native-db.mjs'))
    expect(native).toContain("start: () => start(arg === '--retry-once')")
    // No retry loop: the helper makes at most two attempts.
    const helper = readSource(path.join(repo, 'scripts/pg-start.mjs'))
    expect(helper.match(/= attempt\(\)/g)).toHaveLength(2)
  })
})
