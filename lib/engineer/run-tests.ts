import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { liveSecrets } from '@/lib/company/secret-scan'
import { restoreAgentTree, showAt, snapshotAgentTree, treeFiles, type Copy } from './copy'
import { hideKeys, scanChange } from './checks'
import { runPlace, runSandboxed } from './sandbox'
import { parseCounts, type Counts, type Runner } from './test-counts'
import { toLinux, wslRoute, wslToolchain, wslTools } from './wsl'

// Slice 7a-4 (D94, D96): the tests, run by code. The command is the BASE's `scripts.test` (the
// agent can't change what runs), inside the sandbox with no network, with the runner's JSON
// reporter when code knows the runner. Before every run the agent's tree is snapshotted into the
// git directory, and the work tree is put back to exactly that snapshot both before the run and
// after it: whatever the tests wrote (files, ignored folders, edits) is gone and every file the
// agent made survives. If putting it back fails, the run fails: nothing is counted or diffed.
// Round 1 of the 7a review (test counts can't be faked): a run is refused when the agent wrote
// anything its tree doesn't hold (an ignored path), and node_modules counts only when it is
// exactly what code's own install left (recordInstall); inside, node_modules is read-only and
// PATH puts the real node ahead of node_modules/.bin, so a planted `.bin/node` can't answer.
// What goes back to the agent is at most 60 failure lines, key-scanned.

export const TEST_MS = 10 * 60_000
export const MAX_FEEDBACK_LINES = 60
export const NO_TEST_SCRIPT = 'no tests, can’t check'
export const RESTORE_FAILED = 'The copy couldn’t be put back to the Engineer’s own files after the tests, so this run doesn’t count.'
export const IGNORED_WRITES = 'The Engineer wrote files its change doesn’t hold (ignored paths, or node_modules that isn’t the install’s), so the tests didn’t run:'
const REPORT = 'markos-test-report.json'
const INSTALL_RECORD = 'markos-install.json'

export interface TestRun {
  /** null: no test script in the base's package.json. */
  ran: boolean
  runner: Runner | null
  counts: Counts | null
  code: number | null
  timedOut: boolean
  /** At most 60 lines, keys hidden; empty when withheld. */
  feedback: string[]
  /** The output held something key-shaped or a live secret, so none of it is kept. */
  withheld: boolean
  /** Why the tests didn't run at all (the agent wrote outside its tree), in plain words. */
  refused?: string
  /**
   * Review 7b-3, B1: the agent's tree these tests ran on, and that the folder was put back to after
   * them. Code's checks and the local commit use this id, so nothing a test process writes later
   * reaches either.
   */
  tree?: string
}

/** Which runner a test script uses, when code can tell; null otherwise. */
export function runnerOf(script: string): Runner | null {
  if (/(^|\s|\/)vitest(\s|$)/.test(script)) return 'vitest'
  if (/(^|\s|\/)jest(\s|$)/.test(script)) return 'jest'
  if (/(^|\s)node\s+(--[\w-]+(=\S+)?\s+)*--test(\s|$)/.test(script)) return 'node'
  return null
}

/** A single plain command: no chaining, pipes, redirects or substitutions (only then are flags added). */
const SIMPLE = /^[^&|;<>`$()\n]+$/

/** The shell command that runs the base's script, with the JSON or TAP reporter when that's safe. */
export function testCommand(script: string, reportFile: string): { command: string; runner: Runner | null; report: 'file' | 'stdout' | null } {
  const runner = runnerOf(script)
  if (!runner || !SIMPLE.test(script)) return { command: script, runner: null, report: null }
  const q = `'${reportFile.replace(/'/g, `'\\''`)}'`
  if (runner === 'vitest') return { command: `${script} --reporter=default --reporter=json --outputFile.json=${q}`, runner, report: 'file' }
  if (runner === 'jest') return { command: `${script} --json --outputFile=${q}`, runner, report: 'file' }
  return { command: script.replace(/(^|\s)node(\s+(?:--[\w-]+(?:=\S+)?\s+)*)--test(\s|$)/, '$1node$2--test --test-reporter=tap$3'), runner, report: 'stdout' }
}

/** The lines worth sending back: the failing ones first, at most 60. */
export function failureLines(output: string, max = MAX_FEEDBACK_LINES): string[] {
  const lines = output.split(/\r?\n/).filter(l => l.trim())
  const failing = lines.filter(l => /\b(fail(ed|ing)?|error|not ok|expected|assert(ion)?|received)\b|✗|×/i.test(l))
  return (failing.length ? failing : lines.slice(-max)).slice(0, max)
}

/**
 * A fingerprint of the copy's node_modules (null when there is none): every entry's path, type,
 * mode, size, modified time and link target. No file contents, so it stays quick.
 */
export function nodeModulesPrint(work: string): string | null {
  const top = path.join(/*turbopackIgnore: true*/ work, 'node_modules')
  let st: fs.Stats
  try { st = fs.lstatSync(top) } catch { return null }
  const h = crypto.createHash('sha256')
  if (!st.isDirectory()) return h.update(`not a folder ${st.mode}`).digest('hex')
  const walk = (d: string) => {
    for (const n of fs.readdirSync(d).sort()) {
      const p = path.join(/*turbopackIgnore: true*/ d, n)
      const s = fs.lstatSync(p)
      h.update(`${path.relative(top, p)}\0${s.mode}\0${s.size}\0${s.mtimeMs}\0${s.isSymbolicLink() ? fs.readlinkSync(p) : ''}\n`)
      if (s.isDirectory()) walk(p)
    }
  }
  walk(top)
  return h.digest('hex')
}

/** Code calls this right after its own install (7b): the node_modules a test run may use. */
export function recordInstall(c: Pick<Copy, 'work' | 'gitDir'>): void {
  fs.writeFileSync(path.join(/*turbopackIgnore: true*/ c.gitDir, INSTALL_RECORD), JSON.stringify({ print: nodeModulesPrint(c.work) }))
}

/** Whether code's own install finished in this copy and node_modules is still exactly what it left (review 7b-2, B2). */
export function installRecorded(c: Pick<Copy, 'work' | 'gitDir'>): boolean {
  try {
    const recorded = JSON.parse(fs.readFileSync(path.join(/*turbopackIgnore: true*/ c.gitDir, INSTALL_RECORD), 'utf8')) as { print?: string | null }
    return 'print' in recorded && (recorded.print ?? null) === nodeModulesPrint(c.work)
  } catch { return false }
}

/**
 * What sits in the work tree but not in the agent's tree: files at ignored paths (links too), and
 * a node_modules that isn't exactly code's recorded install. Empty means the tree is all there is.
 */
export async function ignoredWrites(c: Copy, tree: string): Promise<string[]> {
  const tracked = new Set(await treeFiles(c, tree))
  const out: string[] = []
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(/*turbopackIgnore: true*/ d, e.name)
      const rel = path.relative(c.work, p).split(path.sep).join('/')
      if (rel === '.git' || rel === 'node_modules') continue
      if (e.isDirectory()) walk(p)
      else if (!tracked.has(rel)) out.push(rel)
    }
  }
  walk(c.work)
  const print = nodeModulesPrint(c.work)
  if (print !== null) {
    let recorded: string | null = null
    try { recorded = (JSON.parse(fs.readFileSync(path.join(/*turbopackIgnore: true*/ c.gitDir, INSTALL_RECORD), 'utf8')) as { print?: string }).print ?? null } catch { recorded = null }
    if (recorded !== print) out.push('node_modules/')
  }
  return out.sort()
}

async function putBack(c: Copy, tree: string): Promise<void> {
  try { await restoreAgentTree(c, tree) } catch (err) { throw new Error(`${RESTORE_FAILED} (${(err as Error).message})`) }
}

export async function runTests(c: Copy, o: { timeoutMs?: number; root?: string; signal?: AbortSignal } = {}): Promise<TestRun> {
  const pkg = await showAt(c, c.base, 'package.json')
  let script = ''
  try { script = String((JSON.parse(pkg ?? '{}') as { scripts?: Record<string, unknown> }).scripts?.test ?? '').trim() } catch { script = '' }
  if (!script || /no test specified/.test(script)) return { ran: false, runner: null, counts: null, code: null, timedOut: false, feedback: [], withheld: false }

  const place = runPlace(c, o.root ?? c.root, 'test')
  const reportFile = path.join(/*turbopackIgnore: true*/ place.tmp, REPORT)
  fs.rmSync(reportFile, { force: true })
  // 7b-4: inside WSL2 the command names the report file, node's folder and node_modules/.bin by
  // their Linux paths; MarkOS reads the report on this side.
  const route = wslRoute()
  const inside = (p: string) => (route ? toLinux(route.distro, p) : p)
  const cmd = testCommand(script, inside(reportFile))
  const tree = await snapshotAgentTree(c)
  const extra = await ignoredWrites(c, tree)
  if (extra.length) {
    const shown = extra.slice(0, 5).join(', ') + (extra.length > 5 ? ` and ${extra.length - 5} more` : '')
    return { ran: false, runner: cmd.runner, counts: null, code: null, timedOut: false, feedback: [], withheld: false, refused: `${IGNORED_WRITES} ${shown}.` }
  }
  // Before the run too: the tests start from exactly the agent's tree.
  await putBack(c, tree)
  let run
  try {
    // The real node first, then the script's own tools (node_modules/.bin), then the rest: a
    // `.bin/node` never stands in for node.
    const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
    const nodeDir = route ? path.posix.dirname(wslToolchain(await wslTools(route.distro), []).node) : path.dirname(fs.realpathSync(process.execPath))
    const bin = inside(path.join(/*turbopackIgnore: true*/ c.work, 'node_modules', '.bin'))
    run = await runSandboxed(['/bin/sh', '-c', `PATH=${q(nodeDir)}:${q(bin)}:"$PATH"; ${cmd.command}`], { copy: c, phase: 'test', timeoutMs: o.timeoutMs ?? TEST_MS, root: o.root ?? c.root, signal: o.signal })
  } finally {
    await putBack(c, tree)
  }
  const report = cmd.report === 'file' ? (fs.existsSync(reportFile) ? fs.readFileSync(reportFile, 'utf8') : null) : cmd.report === 'stdout' ? run.stdout : null
  fs.rmSync(reportFile, { force: true })
  const output = `${run.stdout}\n${run.stderr}`
  const secrets = liveSecrets()
  const withheld = !scanChange([output], secrets).ok
  return {
    ran: true, runner: cmd.runner, counts: parseCounts(cmd.runner, report), code: run.code, timedOut: run.timedOut,
    feedback: withheld ? [] : failureLines(output).map(l => hideKeys(l, secrets)), withheld, tree,
  }
}
