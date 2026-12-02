// Starting Postgres with one retry, for the TEST database only (V9, Slice 6a-0).
// A slow CI runner can still hold the port for a few seconds after the workflow's "stop" step
// stopped the installed MarkOS, so the test database's first `pg_ctl start` fails and 20 test
// files fail with it. `node scripts/native-db.mjs start --retry-once` (passed only by
// scripts/test-db.mjs and test-db.sh) waits up to 20 seconds for the port to be free, then tries
// `pg_ctl start` once more, and logs that it did. The installed app's own start never retries.
// One retry inside a script is not a CI retry loop.
import net from 'node:net'

/** True when nothing listens on 127.0.0.1:port (a refused connection). */
export const portFree = (port, host = '127.0.0.1') => new Promise((resolve) => {
  const s = net.connect({ port, host })
  const done = (free) => { s.destroy(); resolve(free) }
  s.once('connect', () => done(false))
  s.once('error', () => done(true))
  s.setTimeout(1000, () => done(false))
})

/**
 * attempt(): runs `pg_ctl start` once and returns { ok, message }.
 * running(): true when a server is up anyway (a start that reported failure but came up).
 * isFree(): true when the port is free. log(line): where the retry is said.
 * Returns the last attempt's result; never more than two attempts.
 */
export async function startWithRetry({ attempt, running, isFree, log, retryOnce, waitMs = 20_000, pause = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const first = attempt()
  if (first.ok || !retryOnce) return first
  if (running()) return { ok: true, message: '' }
  log(`pg_ctl start failed (${first.message}). Waiting up to ${Math.round(waitMs / 1000)} seconds for the port to be free, then trying once more.`)
  const until = Date.now() + waitMs
  while (Date.now() < until && !(await isFree())) await pause(500)
  const second = attempt()
  log(second.ok ? 'pg_ctl start worked on the retry.' : 'pg_ctl start failed again after one retry.')
  return second
}
