import fs from 'node:fs'
import path from 'node:path'
import { db } from '@/lib/db'
import { isPaused } from '@/lib/company/controls'
import { currentSpendScopes, spendCapHit } from '@/lib/company/call'
import { trackSeatWork } from '@/lib/company/seat-of'
import { trackCall } from '@/lib/utils/jobs'
import { nowMs } from '@/lib/utils/clock'
import { recordEvent } from '@/lib/company/events'
import { withItem } from '@/lib/company/item-scope'
import { engineerReady, seatWorkingNow } from '@/lib/company/seats'
import { closeSeatRun, openSeatRun } from '@/lib/company/work'
import { ENGINEER_KEY } from '@/lib/engine/schemas'
import { checkChange, hideKeys, KEY_WITHHELD, packageName, scanChange } from './checks'
import {
  BUSY, claimChange, finishRun, fencedUpdate, getChange, LEASE_MS, MAX_ROUNDS, RAN_3_TODAY, renewLease, runsToday, RUNS_A_DAY,
  type ChangeRow, type ChangeTests,
} from './changes'
import { lowDisk } from './copies'
import { baseWorkflows, commitInCopy, diffTrees, makeCopy, removeCopy, showAt, snapshotAgentTree, type Copy } from './copy'
import { assertCopyFolder, copyPaths, engineerRoot } from './paths'
import { engineerModel } from './preflight'
import { engineerPrompt, engineerSystem } from './prompt'
import { reviewChange } from './review'
import { installRecorded, recordInstall, runTests, TEST_MS, type TestRun } from './run-tests'
import { ROUND_MS, runRound, type RoundResult } from './runner'
import { ensureProbe, runSandboxed, SandboxUnavailable } from './sandbox'
import { compareCounts } from './test-counts'
import { INSTALL_COMMANDS, LOCKFILES, which, type Manager } from './toolchain'
import { wslRoute, wslTools } from './wsl'

// Slice 7b-2 (D93, D94, D96, D99, D102, D103): one change, end to end. runChange is the only
// caller of runRound for real work. In order, each stage a run_events line and the change's
// `flags.stage` (the seat room shows it):
//   1. claim (WIP 1, at most 3 runs a day, and 2 GB free where the copies live: D116), then the probe;
//   2. the copy (kept from an earlier run when it is still there), then the install from your
//      committed lockfile (phase A: scripts off, network on);
//   3. the baseline tests on the untouched copy (phase B, no network);
//   4. up to 3 rounds (phase C), with the tests after each (phase D, no network); it stops early
//      when every test passes;
//   5. code's checks and the key scan;
//   6. Engineering's review (D103), in the CTO's own seat run, outside the Engineer's item scope;
//   7. the local commit in the copy, then ready.
// Any refusal ends `refused` with code's reason, any failure `failed`. Pause and Turn off put the
// change back in the queue with its copy kept, so the next Run now picks it up where it stopped.
// Every write carries the run's token: a run that lost its lease changes nothing.

export const STAGES = {
  install: 'installing from your lockfile',
  baseline: 'running your tests before changes',
  round: (n: number) => `round ${n} of ${MAX_ROUNDS}`,
  tests: 'running your tests',
  review: 'Engineering is reviewing',
} as const

export const NOT_READY = 'The AI Engineer isn’t ready to take a change (it is off, or its practice run hasn’t passed on this computer).'
export const NOTHING_QUEUED = 'Nothing is waiting for the AI Engineer.'
export const PAUSED = 'MarkOS is paused, so the AI Engineer didn’t start.'
export const STOPPED_BY_YOU = 'Stopped by you.'
export const PLAN_RESET = 'Waiting for your plan to reset.'
export const NO_LANGUAGE = 'This repo’s language isn’t supported by the Engineer yet.'
export const LOST_CLAIM = 'This run lost its claim on the change, so nothing it did was kept.'
/** D99: a run is at most 30 minutes, install, tests and rounds together (review 7b-2, S3). */
export const RUN_MS = 30 * 60_000
export const RUN_TOO_LONG = 'The run reached its 30 minutes, so it was stopped.'
export const NIGHT_OVER = 'The night’s time ran out: it carries on from here at the next run.'
export const NIGHT_CAP = 'The night’s limits were reached: it carries on from here at the next run.'

/** How a run ended (null: it never started, and the line is one of code's own refusals above). */
export type RunOutcome = 'ready' | 'refused' | 'failed' | 'queued' | 'lost'

/**
 * Review 7b-2, B3: what the night's log says about the Engineer's step. Built from the outcome
 * word only, never from a reason the run wrote: those can hold file names the agent chose, the
 * names of files it wrote, or Claude Code's own words, and the night's log goes into the Chief of
 * Staff's brief. The reasons stay on the change's card (code_changes).
 */
export const NIGHT_LINES: Record<RunOutcome, string> = {
  ready: 'A proposed code change is ready. It is in Needs you.',
  refused: 'The AI Engineer couldn’t do a change. Why is on its card in Needs you.',
  failed: 'The AI Engineer couldn’t do a change. Why is on its card in Needs you.',
  queued: 'The AI Engineer stopped before the end. Its change waits for the next run.',
  lost: LOST_CLAIM,
}

export interface RunOptions {
  root?: string
  changeId?: string
  nightId?: string | null
  signal?: AbortSignal
  timeoutMs?: number
  model?: string
  /** Tests only, Windows before 7b-4 (refused by the runner elsewhere). */
  directForTests?: boolean
  /** Tests only: called before each round with its number (Pause lands there in a test). */
  beforeRound?: (round: number) => Promise<void>
  /** Tests only: called after each round, before its tests. */
  afterRound?: (round: number) => Promise<void>
  /** Tests only: sees the whole error a run ended on (the stored reason keeps 200 characters), so a CI log can show its stack. */
  onError?: (err: unknown) => void
}

/** The run this process is running, so Stop can reach it. */
const shared = globalThis as unknown as { __markosEngineerRun?: { id: string; stop: AbortController } | null }

/** Stop on the change's card: the round and tests stop now; the change ends Couldn't do it, its copy kept. */
export function stopChange(id: string): boolean {
  const live = shared.__markosEngineerRun
  if (!live || live.id !== id) return false
  live.stop.abort(new Error(STOPPED_BY_YOU))
  return true
}

/** The change this process is working on, if any. */
export function changeRunning(): string | null {
  return shared.__markosEngineerRun?.id ?? null
}

/**
 * Takes the oldest queued change (or `changeId`) and runs it. Returns a plain line for the night's
 * log or Run now. Refuses, with the line, while paused, while the Engineer isn't ready, after 3
 * runs today, or while another change runs.
 */
export async function runNext(o: RunOptions = {}): Promise<string> {
  return (await runNextOutcome(o)).line
}

/** The night's step (lib/engine/execs/night.ts): runNext, with a line built from code's words only (B3). */
export async function runNextForNight(o: RunOptions = {}): Promise<string> {
  const r = await runNextOutcome(o)
  return r.outcome ? NIGHT_LINES[r.outcome] : r.line
}

async function runNextOutcome(o: RunOptions): Promise<{ line: string; outcome: RunOutcome | null }> {
  if (await isPaused()) return { line: PAUSED, outcome: null }
  if (!(await engineerReady())) return { line: NOT_READY, outcome: null }
  if ((await runsToday()) >= RUNS_A_DAY) return { line: RAN_3_TODAY, outcome: null }
  // CI's windows-latest, 13 Dec 2026: with nothing a claim could take, nothing else matters yet (the
  // WSL2 distro, the disk), so that is said first. The claim still checks again under its lock.
  if (!(await claimable(o.changeId))) return { line: await busyOrNothing(), outcome: null }
  // D116 (7b-4): under 2 GB free where the copies live, no run, before the claim, so the change
  // keeps its place in the queue and no run of today's 3 is used.
  const low = await lowDisk(o.root ?? engineerRoot())
  if (low) return { line: low, outcome: null }
  const claim = await claimChange(o.changeId)
  // The claim counts today's runs again, under its lock (S4): a race past the check above lands here.
  if (!claim && (await runsToday()) >= RUNS_A_DAY) return { line: RAN_3_TODAY, outcome: null }
  if (!claim) return { line: await busyOrNothing(), outcome: null }
  return runChangeOutcome(claim.change, claim.token, o)
}

/** BUSY while a change runs (here or by its row), else NOTHING_QUEUED. */
async function busyOrNothing(): Promise<string> {
  return shared.__markosEngineerRun || (await db().from('code_changes').select('id').eq('state', 'running').limit(1)).data?.length ? BUSY : NOTHING_QUEUED
}

/**
 * Whether markos_claim_change could take something now, read without claiming: a queued change
 * (that one, when named), or a running one whose lease ran out (the claim puts it back in the queue).
 */
async function claimable(id?: string): Promise<boolean> {
  let q = db().from('code_changes').select('id').eq('state', 'queued')
  if (id) q = q.eq('id', id)
  const queued = await q.limit(1)
  if (queued.error) return true
  if (queued.data?.length) return true
  const stale = await db().from('code_changes').select('id').eq('state', 'running').or(`lease_until.is.null,lease_until.lt.${new Date(nowMs()).toISOString()}`).limit(1)
  return !!stale.error || !!stale.data?.length
}

/** Whether a probe or setup failure is the sandbox's. */
const reasonOf = (err: unknown) => err instanceof SandboxUnavailable ? `The walls MarkOS puts around its tests aren’t working on this computer: ${err.message}` : `MarkOS couldn’t run it: ${String((err as Error)?.message ?? err).slice(0, 200)}`

/**
 * The copy a change already has on disk, rebuilt from its row, or null when it is gone (a fresh
 * copy is made). One that is there but isn't a plain folder in its own place (a test removed it
 * and left a link) throws: nothing is read, emptied or sandboxed through it (review 7b-2, B1).
 */
async function keptCopy(c: ChangeRow, root: string): Promise<Copy | null> {
  if (!c.copy_path || !c.base_sha || !c.branch) return null
  const id = path.basename(c.copy_path)
  // The copy's id is this change's id and a suffix (makeCopy): never another change's copy.
  if (!id.startsWith(`${c.id}-`)) return null
  const { work, gitDir } = copyPaths(id, root)
  if (work !== c.copy_path) return null
  try { fs.lstatSync(work) } catch { return null }
  assertCopyFolder(work, id, root)
  try { if (!fs.lstatSync(gitDir).isDirectory()) return null } catch { return null }
  const { data } = await db().from('products').select('repo_paths').eq('id', c.product_id ?? '').maybeSingle()
  return { id, work, gitDir, repo: ((data?.repo_paths ?? []) as string[])[0] ?? '', root, base: c.base_sha, branch: c.branch }
}

/** Review 7b-2, B2: the package manager your committed lockfile names, read from the base (never the copy). */
async function baseManager(c: Copy): Promise<Manager | null> {
  for (const [file, m] of LOCKFILES) if ((await showAt(c, c.base, file)) !== null) return m
  return null
}

const INSTALL_MS = 10 * 60_000

/**
 * Review 7b-3, S5: the GitHub repo (owner/name) a change is for, kept when its copy is made: your
 * folder's origin on GitHub, else the repo write access was connected for then, else null (Open pull
 * request then refuses: MarkOS can't tell which repo the change belongs to).
 */
async function repoFor(productId: string | null, folder: string): Promise<string | null> {
  const { repoFromFolder } = await import('@/lib/company/connectors/repo-origin')
  const { writeRepo } = await import('./github-write')
  return (await repoFromFolder(folder)).repo ?? (productId ? writeRepo(productId) : null)
}

/** One claimed change, start to finish; never throws. */
export async function runChange(change: ChangeRow, token: string, o: RunOptions = {}): Promise<string> {
  return (await runChangeOutcome(change, token, o)).line
}

async function runChangeOutcome(change: ChangeRow, token: string, o: RunOptions = {}): Promise<{ line: string; outcome: RunOutcome }> {
  let outcome: RunOutcome = 'failed'
  const line = await runChangeLine(change, token, o, to => { outcome = to })
  return { line, outcome }
}

async function runChangeLine(change: ChangeRow, token: string, o: RunOptions, ended: (to: RunOutcome) => void): Promise<string> {
  const test = !!process.env.VITEST
  const root = o.root ?? engineerRoot()
  const id = change.id
  const stop = new AbortController()
  const follow = () => stop.abort(o.signal?.reason)
  o.signal?.addEventListener('abort', follow, { once: true })
  shared.__markosEngineerRun = { id, stop }
  let runId: string | null = null
  let lost = false
  const flags: NonNullable<ChangeRow['flags']> = { ...(change.flags ?? {}) }
  const tests: ChangeTests = { ...(change.tests ?? {}) }
  // Review 7b-2, S2: Pause (stopAllCalls) and Turn off reach every stage, the install and the tests
  // included: the stop signal kills whatever runs now.
  const untrackCall = trackCall(() => stop.abort(new Error(PAUSED)))
  const untrackSeat = trackSeatWork(ENGINEER_KEY, reason => stop.abort(reason))
  // Review 7b-2, S3: D99's 30 minutes for the whole run (a monotonic timer), and the night's own
  // deadline and caps when the run is the night's step (read live from the night's scopes).
  const t0 = performance.now()
  const scopes = currentSpendScopes()
  const runLeft = () => RUN_MS - (performance.now() - t0)
  const nightLeft = () => Math.min(...scopes.map(sc => sc.deadlineAt ?? Infinity)) - nowMs()
  /** A phase's time limit: its own, cut to what is left of the run and the night. */
  const capped = (ms: number) => Math.max(1000, Math.min(ms, runLeft(), nightLeft()))
  const beat = setInterval(() => { void renewLease(id, token).then(ok => { if (!ok) { lost = true; stop.abort(new Error('lost its lease')) } }, () => {}) }, Math.max(1000, LEASE_MS / 3))
  beat.unref?.()

  const write = async (patch: Record<string, unknown>) => { if (!(await fencedUpdate(id, token, patch))) { lost = true; stop.abort(new Error('lost its lease')) } }
  const stage = async (s: string) => {
    flags.stage = s
    await write({ flags })
    await recordEvent({ kind: 'status', seat: ENGINEER_KEY, runId, data: { engineer: 'stage', stage: s, change: id } })
  }
  const end = async (to: 'ready' | 'refused' | 'failed' | 'queued', raw: string, patch: Record<string, unknown> = {}) => {
    // Review 7b-2, S10: the reason is stored, logged and shown key-hidden, whatever wrote it.
    const line = hideKeys(raw)
    delete flags.stage
    const done = await finishRun(id, token, to, { flags, tests, ...patch, ...(to === 'refused' || to === 'failed' ? { refused_reason: line } : {}) })
    await recordEvent({ kind: 'status', seat: ENGINEER_KEY, runId, data: { engineer: 'end', outcome: to, change: id, reason: line } })
    if (runId) await closeSeatRun(runId, to === 'ready' ? 'completed' : to === 'queued' ? 'cancelled' : 'failed', to === 'ready' ? null : line)
    ended(done ? to : 'lost')
    return done ? line : LOST_CLAIM
  }
  /** Pause, Turn off, Stop, or the night ending: where the run stops between stages. */
  const interrupted = async (): Promise<string | null> => {
    if (lost) return 'lost'
    if (stop.signal.aborted && (stop.signal.reason as Error)?.message === STOPPED_BY_YOU) return STOPPED_BY_YOU
    if (await isPaused()) return PAUSED
    if (!(await seatWorkingNow(ENGINEER_KEY))) return 'off'
    if (nightLeft() <= 0) return 'night'
    if (scopes.some(sc => spendCapHit(sc))) return 'cap'
    if (runLeft() <= 0) return 'run_time'
    if (stop.signal.aborted) return 'stopped'
    return null
  }
  const requeueFor = async (why: string): Promise<string> => {
    if (why === 'lost') { if (runId) await closeSeatRun(runId, 'cancelled', 'lost its lease'); ended('lost'); return LOST_CLAIM }
    if (why === STOPPED_BY_YOU) return end('failed', STOPPED_BY_YOU)
    if (why === 'run_time') return end('failed', RUN_TOO_LONG)
    if (why === 'night') return end('queued', NIGHT_OVER)
    if (why === 'cap') return end('queued', NIGHT_CAP)
    return end('queued', why === PAUSED ? 'Paused: it carries on from here at the next Run now.' : why === 'off' ? 'The AI Engineer was turned off: it carries on from here when it is back on.' : 'Stopped: it carries on from here at the next run.')
  }

  try {
    runId = await openSeatRun({ seat: ENGINEER_KEY, productId: change.product_id, nightId: o.nightId ?? null })
    await ensureProbe(root)

    // 2. The copy, kept from an earlier run when it is still there; else a fresh one.
    let copy = await keptCopy(change, root)
    // Review 7b-2, B2: a kept copy is never installed into (the agent has written in it). One whose
    // base has a lockfile but no finished install of code's own goes, and a fresh copy starts over.
    if (copy && (await baseManager(copy)) && !installRecorded(copy)) {
      await removeCopy(copy, root)
      copy = null
    }
    let fresh = false
    if (!copy) {
      copy = await makeCopy(change.product_id ?? '', id, { root })
      fresh = true
      await write({ copy_path: copy.work, base_sha: copy.base, branch: copy.branch, rounds: 0, repo: await repoFor(change.product_id, copy.repo) })
      change = { ...change, rounds: 0 }
      delete tests.baseline
      delete tests.after
    }
    const c = copy
    const pkg = await showAt(c, c.base, 'package.json')
    if (pkg === null) return await end('refused', NO_LANGUAGE)
    const productPackageName = packageName(pkg)

    // Phase A: your committed lockfile only, from the base, before the agent touches anything, and
    // only into a fresh copy (B2). No lockfile, no install.
    const manager = await baseManager(c)
    if (manager && fresh) {
      let why = await interrupted(); if (why) return await requeueFor(why)
      await stage(STAGES.install)
      // 7b-4: through WSL2, the package manager inside the distro.
      const route = wslRoute()
      const exe = route ? (await wslTools(route.distro)).paths[manager] ?? manager : which(manager) ?? manager
      const run = await runSandboxed([exe, ...INSTALL_COMMANDS[manager]], { copy: c, phase: 'install', timeoutMs: capped(INSTALL_MS), root, signal: stop.signal })
      // Stopped, paused or out of time while it ran: that first, before its exit code means anything (S2).
      why = await interrupted(); if (why) return await requeueFor(why)
      if (run.timedOut || run.code !== 0) return await end('failed', `The install from your lockfile didn’t finish (${run.timedOut ? 'it took over 10 minutes' : `exit ${run.code}`}).`)
      recordInstall(c)
    }

    // Phase B: the baseline, once per copy.
    if (!tests.baseline && tests.baseline !== null) {
      const why = await interrupted(); if (why) return await requeueFor(why)
      await stage(STAGES.baseline)
      const base = await runTests(c, { root, timeoutMs: capped(TEST_MS), signal: stop.signal })
      const w = await interrupted(); if (w) return await requeueFor(w)
      if (base.refused) return await end('failed', base.refused)
      tests.baseline = base.ran ? base.counts : null
      await write({ tests })
    }

    // Phase C and D: up to 3 rounds, the tests after each.
    let after: TestRun | null = null
    let feedback: string[] = []
    let round: RoundResult | null = null
    for (let n = change.rounds + 1; n <= MAX_ROUNDS; n++) {
      if (o.beforeRound && test) await o.beforeRound(n)
      const why = await interrupted(); if (why) return await requeueFor(why)
      await stage(STAGES.round(n))
      const prompt = engineerPrompt(change, feedback)
      round = await withItem({ taskId: null, seat: ENGINEER_KEY, runId }, () => runRound({
        copy: { id: c.id, work: c.work }, prompt, model: o.model ?? engineerModel(), system: engineerSystem(),
        runId, productId: change.product_id, signal: stop.signal, timeoutMs: capped(o.timeoutMs ?? ROUND_MS), root, directForTests: o.directForTests,
      }))
      // Each round counts as one call on the night's and the seat's limits (D99).
      for (const sc of scopes) sc.attempts++
      // Review 7b-2, S1: `rounds` is written only once this round's tests ran and passed code's
      // checks, so a round cut short is done again, and the counts are always this change's.
      if (round.end === 'paused') return await requeueFor(PAUSED)
      if (round.end === 'turned_off') return await requeueFor('off')
      if (round.end === 'stopped') return await requeueFor((await interrupted()) ?? 'stopped')
      if (round.end === 'plan_limit') return await end('queued', PLAN_RESET, { note: PLAN_RESET })
      if (round.end === 'timeout') {
        const late = await interrupted(); if (late) return await requeueFor(late)
        return await end('failed', 'A round ran past 30 minutes, so it was stopped.')
      }
      if (round.end !== 'done') return await end('failed', `Claude Code stopped: ${(round.error ?? 'no reason given').slice(0, 200)}`)
      if (o.afterRound && test) await o.afterRound(n)

      const why2 = await interrupted(); if (why2) return await requeueFor(why2)
      await stage(STAGES.tests)
      after = await runTests(c, { root, timeoutMs: capped(TEST_MS), signal: stop.signal })
      const why3 = await interrupted(); if (why3) return await requeueFor(why3)
      if (after.refused) return await end('refused', after.refused)
      if (after.withheld) return await end('refused', KEY_WITHHELD, { flags: { ...flags, withheld: true } })
      tests.after = after.ran ? after.counts : null
      await write({ tests, rounds: n })
      const passing = !after.ran || (!!after.counts && after.counts.failed === 0 && compareCounts(tests.baseline ?? null, after.counts).verdict === 'ok')
      if (passing) break
      feedback = after.feedback
    }

    // 5. Code's checks and the key scan, over the diff and every output. Review 7b-3, B1: the tree
    // checked is the one the last tests ran on (or the agent's tree now, when no tests ran), its id
    // is stored, and step 7 commits exactly that id: nothing written in the folder later is in it.
    const diff = await diffTrees(c, c.base, after?.tree ?? await snapshotAgentTree(c))
    const checked = checkChange(diff, { productPackageName })
    const scan = scanChange([diff.patch, round?.text ?? '', ...(after?.feedback ?? [])])
    if (!scan.ok) return await end('refused', KEY_WITHHELD, { flags: { ...flags, withheld: true } })
    const files = checked.files.map(f => hideKeys(f))
    if (!checked.ok) return await end('refused', checked.refused ?? 'Code refused the change.', { files })
    const counts = compareCounts(tests.baseline ?? null, tests.after ?? null)
    tests.verdict = counts.verdict === 'ok' ? null : counts.line
    if (counts.verdict === 'refused') return await end('refused', counts.line, { files })
    flags.look_closely = checked.flags.map(f => hideKeys(f))
    flags.red_banner = checked.redBanner
    // Review 7b-3, S2 (D104): the base's workflows opening would start, named on the card.
    flags.workflows = await baseWorkflows(c)
    const note = round?.text ? hideKeys(round.text).slice(0, 2000) : null
    await write({ files, tests, flags, note, checked_tree: diff.tree })

    // 6. Engineering's review: outside the Engineer's item scope (this code isn't inside withItem).
    const why = await interrupted(); if (why) return await requeueFor(why)
    await stage(STAGES.review)
    const review = await reviewChange({ founderWords: change.founder_words, files, tests, flags: flags.look_closely ?? [], patch: diff.patch, productId: change.product_id, signal: stop.signal })
    // Review 7b-2, S6: Stop or Pause during the review ends there, never in a commit and ready.
    const why4 = await interrupted(); if (why4) return await requeueFor(why4)

    // 7. The local commit, then ready.
    const commit = await commitInCopy(c, `MarkOS AI Engineer: ${change.founder_words.replace(/\s+/g, ' ').slice(0, 60)}`, diff.tree)
    return await end('ready', 'A proposed code change is ready.', { review, commit_sha: commit, files })
  } catch (err) {
    if (o.onError && test) o.onError(err)
    const why = await interrupted().catch(() => null)
    if (why && why !== 'stopped') return requeueFor(why)
    return end('failed', reasonOf(err)).catch(() => reasonOf(err))
  } finally {
    clearInterval(beat)
    untrackCall()
    untrackSeat()
    o.signal?.removeEventListener('abort', follow)
    if (shared.__markosEngineerRun?.id === id) shared.__markosEngineerRun = null
  }
}

/** Run now on a card (a founder click): this change, if it is queued; otherwise the oldest queued. */
export async function runNow(changeId?: string, o: Omit<RunOptions, 'changeId'> = {}): Promise<string> {
  const c = changeId ? await getChange(changeId) : null
  return runNext({ ...o, changeId: c?.state === 'queued' ? c.id : undefined })
}
