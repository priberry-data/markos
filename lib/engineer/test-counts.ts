// Slice 7a-4 (D96, A59): test counts, read by code from the runner's own report. vitest and jest
// write the same JSON shape (--reporter=json / --json); `node --test` prints a TAP summary.
// Counts that can't be read are unknown, and unknown is never a pass.

export interface Counts { executed: number; failed: number; skipped: number }
export type Runner = 'vitest' | 'jest' | 'node'

export type CountsVerdict =
  | { verdict: 'ok'; line: string }
  | { verdict: 'refused'; line: string }
  | { verdict: 'unknown'; line: string }
  | { verdict: 'no_tests'; line: string }

export const COUNTS_UNKNOWN = 'tests ran: counts unknown'
export const NO_TESTS = 'no tests, can’t check'

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)

/** vitest's and jest's JSON report (numPassedTests, numFailedTests, numPendingTests, numTodoTests). */
export function parseJestJson(text: string): Counts | null {
  let j: Record<string, unknown>
  try { j = JSON.parse(text) as Record<string, unknown> } catch { return null }
  const passed = num(j.numPassedTests), failed = num(j.numFailedTests), pending = num(j.numPendingTests), todo = num(j.numTodoTests) ?? 0
  if (passed === null || failed === null || pending === null) return null
  // A file that failed to load runs no tests but is a failure all the same.
  const broken = Array.isArray(j.testResults) ? (j.testResults as Array<Record<string, unknown>>).filter(r => r.status === 'failed' && !(Array.isArray(r.assertionResults) && r.assertionResults.length)).length : 0
  return { executed: passed + failed, failed: failed + broken, skipped: pending + todo }
}
export const parseVitestJson = parseJestJson

/** `node --test`'s TAP summary: "# tests N", "# pass N", "# fail N", "# cancelled N", "# skipped N", "# todo N". */
export function parseTap(text: string): Counts | null {
  const get = (k: string) => { const m = [...text.matchAll(new RegExp(`^# ${k} (\\d+)\\s*$`, 'gm'))].at(-1); return m ? Number(m[1]) : null }
  const pass = get('pass'), fail = get('fail')
  if (pass === null || fail === null || get('tests') === null) return null
  const cancelled = get('cancelled') ?? 0
  return { executed: pass + fail + cancelled, failed: fail + cancelled, skipped: (get('skipped') ?? 0) + (get('todo') ?? 0) }
}

export function parseCounts(runner: Runner | null, report: string | null): Counts | null {
  if (!runner || report === null) return null
  return runner === 'node' ? parseTap(report) : parseJestJson(report)
}

/** Executed may not fall; failed and skipped may not rise. Unknown is never a pass. */
export function compareCounts(baseline: Counts | null, after: Counts | null): CountsVerdict {
  if (!baseline || !after) return { verdict: 'unknown', line: COUNTS_UNKNOWN }
  if (baseline.executed === 0 && after.executed === 0) return { verdict: 'no_tests', line: NO_TESTS }
  if (after.executed < baseline.executed) return { verdict: 'refused', line: `Fewer tests ran: ${after.executed}, down from ${baseline.executed}.` }
  if (after.failed > baseline.failed) return { verdict: 'refused', line: `More tests failed: ${after.failed}, up from ${baseline.failed}.` }
  if (after.skipped > baseline.skipped) return { verdict: 'refused', line: `More tests were skipped: ${after.skipped}, up from ${baseline.skipped}.` }
  return { verdict: 'ok', line: `tests ran: ${after.executed}, ${after.failed} failing (${baseline.failed} before)` }
}
