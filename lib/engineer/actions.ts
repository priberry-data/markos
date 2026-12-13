import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { isPaused } from '@/lib/company/controls'
import { engineerReady } from '@/lib/company/seats'
import { startJob } from '@/lib/utils/jobs'
import { hideKeys, KEY_WITHHELD, scanChange } from './checks'
import { AGED_OUT_NOT_STALE, getChange, moveChange, runsToday, RAN_3_TODAY, RUNS_A_DAY, startAgain, type ChangeRow, type ChangeState } from './changes'
import { diffOf, diffTrees, removeCopy, type Copy } from './copy'
import { copyPaths, COPY_NOT_TRUSTED, engineerRoot } from './paths'
import { changeRunning, NOT_READY, PAUSED, runNow, stopChange } from './run'

// Slice 7b-2 (D99, D104): the change card's buttons, as founder clicks (app/api/engineer/[id]).
// Run now starts the run in the background and answers at once; a refusal says why first.

export type Click = { ok: true } | { ok: false; reason: string }

/** States No may end: anything but a run in progress (Stop it first), a pull request being opened, or one already ended. No on an opened change (7b-3) removes the copy here; the pull request stays on GitHub for you to close. */
const DECLINABLE: ChangeState[] = ['waiting', 'queued', 'ready', 'refused', 'failed', 'stale', 'opened']

/** Run now on a queued change. */
export async function runNowClick(id: string, o: { root?: string } = {}): Promise<Click> {
  const c = await getChange(id)
  if (!c || c.state !== 'queued') return { ok: false, reason: 'Only a started change waiting for a run can run now.' }
  if (await isPaused()) return { ok: false, reason: PAUSED }
  if (!(await engineerReady())) return { ok: false, reason: NOT_READY }
  if ((await runsToday()) >= RUNS_A_DAY) return { ok: false, reason: RAN_3_TODAY }
  if (changeRunning()) return { ok: false, reason: 'The AI Engineer is already working on a change.' }
  void startJob(`engineer:${id}`, signal => runNow(id, { signal, root: o.root })).catch(() => {})
  return { ok: true }
}

/** Review 7b-4, S8: Start again on a change whose copy was removed after 30 days (back to the queue; the run makes a fresh copy). */
export async function startAgainClick(id: string): Promise<Click> {
  if (await isPaused()) return { ok: false, reason: PAUSED }
  return (await startAgain(id)) ? { ok: true } : { ok: false, reason: AGED_OUT_NOT_STALE }
}

/** Stop on a running change. */
export async function stopClick(id: string): Promise<boolean> {
  return stopChange(id)
}

/** The copy a row points at, when it is there (its id is this change's id and a suffix: never another change's copy). */
function copyOf(c: ChangeRow, root: string): Pick<Copy, 'work' | 'gitDir'> | null {
  if (!c.copy_path) return null
  const id = path.basename(c.copy_path)
  if (!id.startsWith(`${c.id}-`)) return null
  const { work, gitDir } = copyPaths(id, root)
  return work === c.copy_path ? { work, gitDir } : null
}

/** Said by "See the change" while a run works on the copy (review 7b-2, S5). */
export const SEE_WHILE_RUNNING = 'The AI Engineer is working on it now. Look again when the run ends.'

/** No: the copy is removed and the change ends Declined. */
export async function declineClick(id: string, o: { root?: string } = {}): Promise<Click> {
  const root = o.root ?? engineerRoot()
  const c = await getChange(id)
  if (!c) return { ok: false, reason: 'That change isn’t here.' }
  if (c.state === 'running') return { ok: false, reason: 'It is running: Stop it first.' }
  if (!DECLINABLE.includes(c.state)) return { ok: false, reason: 'This change has already ended.' }
  if (!(await moveChange(id, DECLINABLE, 'declined', { copy_path: null }))) return { ok: false, reason: 'This change has already moved on.' }
  const copy = copyOf(c, root)
  if (copy) { try { await removeCopy(copy, root) } catch { /* a copy that can't be removed now is listed in Settings (7b-3) */ } }
  return { ok: true }
}

export interface SeenChange {
  change: ChangeRow
  /** The unified diff as text (shown escaped, by React), or null when the copy is gone or it was withheld. */
  patch: string | null
  why: string | null
}

/** "See the change": read from the copy when you look, so the database and backups hold no code (D102). */
export async function seeChange(id: string, o: { root?: string } = {}): Promise<SeenChange | null> {
  const root = o.root ?? engineerRoot()
  const change = await getChange(id)
  if (!change) return null
  if (change.flags?.withheld) return { change, patch: null, why: KEY_WITHHELD }
  // Never while a run works on the copy: it snapshots and puts back the same work tree (S5).
  if (change.state === 'running') return { change, patch: null, why: SEE_WHILE_RUNNING }
  const copy = copyOf(change, root)
  if (!copy || !change.base_sha || !change.branch || !fs.existsSync(copy.work)) return { change, patch: null, why: 'Its copy isn’t on this computer any more.' }
  // Its own index, removed after: the run's index (markos-agent-index) is never touched from here.
  const indexFile = path.join(/*turbopackIgnore: true*/ copy.gitDir, `markos-view-index-${crypto.randomBytes(4).toString('hex')}`)
  const full: Copy = { id: path.basename(copy.work), ...copy, repo: '', root, base: change.base_sha, branch: change.branch }
  let diff
  try {
    // Review 7b-3, B1: a change with a commit shows that commit (what Open pull request sends), never
    // the folder, which a process left from a test run could still be writing to.
    diff = change.commit_sha ? await diffTrees(full, change.base_sha, change.commit_sha) : await diffOf(full, { indexFile })
  } catch (err) {
    return { change, patch: null, why: (err as Error).message === COPY_NOT_TRUSTED ? COPY_NOT_TRUSTED : 'Its copy couldn’t be read.' }
  } finally { fs.rmSync(indexFile, { force: true }) }
  if (!scanChange([diff.patch]).ok) return { change, patch: null, why: KEY_WITHHELD }
  return { change, patch: hideKeys(diff.patch), why: null }
}
