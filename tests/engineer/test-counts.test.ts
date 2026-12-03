import { describe, expect, it } from 'vitest'
import { compareCounts, COUNTS_UNKNOWN, NO_TESTS, parseCounts, parseJestJson, parseTap, parseVitestJson } from '@/lib/engineer/test-counts'
import { failureLines, runnerOf, testCommand } from '@/lib/engineer/run-tests'

// Slice 7a-4 (D96, A59): test counts from each runner's own report. Pure, so every OS runs them.

const VITEST = JSON.stringify({ numTotalTestSuites: 3, numPassedTests: 7, numFailedTests: 1, numPendingTests: 2, numTodoTests: 1, numTotalTests: 11, success: false,
  testResults: [{ name: '/x/a.test.ts', status: 'failed', assertionResults: [{ status: 'failed' }] }] })
const JEST = JSON.stringify({ numPassedTests: 4, numFailedTests: 0, numPendingTests: 1, numTodoTests: 0, numTotalTests: 5, testResults: [{ status: 'passed', assertionResults: [{}] }] })
const JEST_BROKEN_FILE = JSON.stringify({ numPassedTests: 4, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0, testResults: [{ status: 'failed', assertionResults: [], message: 'Cannot find module' }] })
const TAP = ['TAP version 13', '# Subtest: adds', 'ok 1 - adds', '# Subtest: breaks', 'not ok 2 - breaks', '1..3', '# tests 3', '# suites 0', '# pass 1', '# fail 1', '# cancelled 0', '# skipped 1', '# todo 0', '# duration_ms 12.3'].join('\r\n')

describe('reading the counts', () => {
  it('vitest JSON', () => expect(parseVitestJson(VITEST)).toEqual({ executed: 8, failed: 1, skipped: 3 }))
  it('jest JSON', () => expect(parseJestJson(JEST)).toEqual({ executed: 4, failed: 0, skipped: 1 }))
  it('a jest file that failed to load counts as a failure', () => expect(parseJestJson(JEST_BROKEN_FILE)).toEqual({ executed: 4, failed: 1, skipped: 0 }))
  it('node --test TAP, with CRLF line endings', () => expect(parseTap(TAP)).toEqual({ executed: 2, failed: 1, skipped: 1 }))
  it('anything else is unknown', () => {
    expect(parseJestJson('not json')).toBeNull()
    expect(parseJestJson('{"numPassedTests":"7"}')).toBeNull()
    expect(parseTap('# pass 3')).toBeNull()
    expect(parseCounts(null, VITEST)).toBeNull()
    expect(parseCounts('vitest', null)).toBeNull()
  })
})

describe('comparing with the baseline: executed may not fall, failed and skipped may not rise', () => {
  const base = { executed: 10, failed: 1, skipped: 2 }
  it('the same or better passes', () => {
    expect(compareCounts(base, base).verdict).toBe('ok')
    expect(compareCounts(base, { executed: 12, failed: 0, skipped: 1 }).verdict).toBe('ok')
  })
  it('executed falls: refused', () => expect(compareCounts(base, { executed: 9, failed: 1, skipped: 2 })).toMatchObject({ verdict: 'refused', line: expect.stringMatching(/Fewer tests ran/) }))
  it('failed rises: refused', () => expect(compareCounts(base, { executed: 10, failed: 2, skipped: 2 }).verdict).toBe('refused'))
  it('skipped rises: refused', () => expect(compareCounts(base, { executed: 10, failed: 1, skipped: 3 })).toMatchObject({ verdict: 'refused', line: expect.stringMatching(/skipped/) }))
  it('unknown is “counts unknown”, never a pass', () => {
    expect(compareCounts(null, base)).toEqual({ verdict: 'unknown', line: COUNTS_UNKNOWN })
    expect(compareCounts(base, null)).toEqual({ verdict: 'unknown', line: COUNTS_UNKNOWN })
  })
  it('no tests on either side: “no tests, can’t check”', () => expect(compareCounts({ executed: 0, failed: 0, skipped: 0 }, { executed: 0, failed: 0, skipped: 0 })).toEqual({ verdict: 'no_tests', line: NO_TESTS }))
})

describe('the command code runs', () => {
  it('knows vitest, jest and node --test; nothing else', () => {
    expect(runnerOf('vitest run')).toBe('vitest')
    expect(runnerOf('jest --ci')).toBe('jest')
    expect(runnerOf('node --test')).toBe('node')
    expect(runnerOf('node --experimental-strip-types --test tests/')).toBe('node')
    expect(runnerOf('mocha')).toBeNull()
  })
  it('adds the JSON or TAP reporter to a single plain command only', () => {
    expect(testCommand('vitest run', '/t/r.json')).toEqual({ command: "vitest run --reporter=default --reporter=json --outputFile.json='/t/r.json'", runner: 'vitest', report: 'file' })
    expect(testCommand('jest', '/t/r.json').command).toBe("jest --json --outputFile='/t/r.json'")
    expect(testCommand('node --test tests/', '/t/r.json')).toEqual({ command: 'node --test --test-reporter=tap tests/', runner: 'node', report: 'stdout' })
    expect(testCommand('vitest run && eslint .', '/t/r.json')).toEqual({ command: 'vitest run && eslint .', runner: null, report: null })
    expect(testCommand('vitest run; curl x', '/t/r.json').runner).toBeNull()
  })
  it('sends back at most 60 lines, the failing ones first', () => {
    const out = [...Array.from({ length: 500 }, (_, i) => `line ${i}`), ...Array.from({ length: 80 }, (_, i) => `not ok ${i} - broke`)].join('\n')
    const lines = failureLines(out)
    expect(lines).toHaveLength(60)
    expect(lines.every(l => l.startsWith('not ok'))).toBe(true)
    expect(failureLines(Array.from({ length: 500 }, (_, i) => `line ${i}`).join('\n'))).toHaveLength(60)
  })
})
