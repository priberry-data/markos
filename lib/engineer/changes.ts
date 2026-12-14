import crypto from 'node:crypto'
import { db } from '@/lib/db'
import { now, nowIso, nowMs } from '@/lib/utils/clock'
import { hideKeys } from './checks'

// Slice 7b-2 (D113): the only writer of `code_changes`, the AI Engineer's state. States move by
// compare-and-set, so two clicks or a click and a run never both win. A running change holds a
// lease and a fencing token, as tasks do: every write a run makes carries its token, so after a
// restart requeues an expired lease, the old run's late writes change nothing.
// What a row holds is code's: ids, states, file names, counts, flags and plain reasons. The diff
// is never a column (D102); it is read from the copy when you look. The founder's words and the
// marked evidence are stored, and no context assembler reads them (tests/engineer/importers.test.ts).
//
// States here:
//   waiting  a card waiting for your Start (an ask the router passed on, Engineering's suggestion)
//   queued   started by your click, waiting for a run (WIP 1: the oldest goes first)
//   running  a run holds it (lease + token)
//   ready | refused | failed   a run ended; the copy stays until you click No
//   declined  you clicked No; the copy is gone
//   stale     restored from a backup (rule 29)
//   opening   you clicked Open pull request (a compare-and-set from ready); MarkOS is sending it
//   opened    the pull request is open on GitHub; merge or close it there
//   merged | closed   read from GitHub (D114); the copy is gone

export type ChangeSource = 'ask' | 'gap' | 'issue' | 'suggestion'
export type ChangeState = 'waiting' | 'queued' | 'running' | 'ready' | 'refused' | 'failed' | 'opening' | 'opened' | 'merged' | 'closed' | 'declined' | 'stale'

/** At most 3 runs a day (D99). */
export const RUNS_A_DAY = 3
/** At most 3 rounds per change (D99). */
export const MAX_ROUNDS = 3
/** A running change's lease; a run renews it while it works. */
export const LEASE_MS = 5 * 60_000

export const RAN_3_TODAY = 'The AI Engineer already ran 3 times today, so this waits for tomorrow.'
export const BUSY = 'The AI Engineer is already working on a change; this one waits its turn.'

/** Evidence attached to a change: outside text, always marked, never instructions. */
export interface Evidence { kind: 'customer' | 'github' | 'live_check' | 'engineering' | 'issue' | 'team'; text: string }

export interface ChangeTests {
  baseline?: { executed: number; failed: number; skipped: number } | null
  after?: { executed: number; failed: number; skipped: number } | null
  /** COUNTS_UNKNOWN or NO_TESTS when the counts couldn't be read. */
  verdict?: string | null
}

export interface ChangeReview { verdict: 'no_concerns' | 'concerns' | 'not_reviewed'; points: string[] }

export interface ChangeRow {
  id: string
  product_id: string | null
  source: ChangeSource
  state: ChangeState
  founder_words: string
  evidence: Evidence[] | null
  source_ref: string | null
  copy_path: string | null
  base_sha: string | null
  branch: string | null
  commit_sha: string | null
  files: string[] | null
  tests: ChangeTests | null
  review: ChangeReview | null
  flags: {
    look_closely?: string[]; red_banner?: boolean; withheld?: boolean; stage?: string
    /** 7b-3: why the last Open pull request didn't finish (code's words), shown on the ready card. */
    open_error?: string
    /** 7b-3: the last Open pull request got no answer after it started sending: a retry looks for it first. */
    pr_unsure?: boolean
    /** Review 7b-3, S2 (D104): the base's workflows opening starts; `target`: on pull_request_target. */
    workflows?: Array<{ path: string; target: boolean }>
    /** Review 7b-3, S7: the proposed branch made on GitHub when no pull request came of it. */
    branch_left?: string
    /** Review 7b-4, S8: a ready change whose copy was removed after 30 days (now `stale`): Start again or No. */
    aged_out?: boolean
  } | null
  note: string | null
  refused_reason: string | null
  rounds: number
  runs: number
  run_starts: string[]
  lease_until: string | null
  lease_token: string | null
  /** 7b-3 (D97): when you clicked Open pull request. */
  open_click_at: string | null
  pr_number: number | null
  /** Built by code from the repo and the number, never GitHub's own text. */
  pr_url: string | null
  /** Review 7b-3, B1: the tree code's checks ran on; the local commit is exactly this tree. */
  checked_tree: string | null
  /** Review 7b-3, S5: the GitHub repo (owner/name) the change is for; opening and the status read refuse another. */
  repo: string | null
  created_at: string
  updated_at: string
}

const COLS = 'id, product_id, source, state, founder_words, evidence, source_ref, copy_path, base_sha, branch, commit_sha, files, tests, review, flags, note, refused_reason, rounds, runs, run_starts, lease_until, lease_token, open_click_at, pr_number, pr_url, checked_tree, repo, created_at, updated_at'

const leaseUntil = (at = nowMs()) => new Date(at + LEASE_MS).toISOString()

export const ALREADY_STARTED = 'The AI Engineer already has a change for this. Say No on that one first to ask again.'
/** A second live change for the same gap, issue, ask or hand-off. */
export class ChangeExists extends Error { constructor() { super(ALREADY_STARTED) } }

/** Whether a live change (anything but declined, merged or closed) already exists for this source. */
export async function liveChangeFor(source: ChangeSource, sourceRef: string): Promise<boolean> {
  const { data } = await db().from('code_changes').select('id').eq('source', source).eq('source_ref', sourceRef).not('state', 'in', '(declined,merged,closed)').limit(1)
  return !!data?.length
}

/** A new change: a card waiting for Start, or (from a founder click) queued. Returns its id. */
export async function createChange(c: {
  source: ChangeSource; state: 'waiting' | 'queued'; productId: string | null; founderWords: string
  evidence?: Evidence[]; sourceRef?: string | null
}): Promise<string> {
  // Review 7b-2, S10: stored (and so shown and sent) key-hidden, your words and the evidence alike.
  const evidence = (c.evidence ?? []).map(e => ({ kind: e.kind, text: hideKeys(e.text) }))
  const { data, error } = await db().from('code_changes').insert({
    source: c.source, state: c.state, product_id: c.productId, founder_words: hideKeys(c.founderWords.trim()),
    evidence: evidence.length ? evidence : null, source_ref: c.sourceRef ?? null, created_at: nowIso(), updated_at: nowIso(),
  }).select('id').single()
  // Review 7b-2, S13: one live change per source (a unique index); a second Start is refused.
  if (error?.code === '23505') throw new ChangeExists()
  if (error) throw new Error(`Could not save the change: ${error.message}`)
  return data.id as string
}

/** One change, or null. */
export async function getChange(id: string): Promise<ChangeRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null
  const { data } = await db().from('code_changes').select(COLS).eq('id', id).maybeSingle()
  return (data as ChangeRow | null) ?? null
}

/** Changes in these states, oldest first. */
export async function changesIn(states: ChangeState[], limit = 50): Promise<ChangeRow[]> {
  const { data } = await db().from('code_changes').select(COLS).in('state', states).order('created_at').limit(limit)
  return (data ?? []) as ChangeRow[]
}

/** Review 7b-3, N3: one product's opened changes, oldest first (the status read, D114). */
export async function openedFor(productId: string, limit = 50): Promise<ChangeRow[]> {
  const { data } = await db().from('code_changes').select(COLS).eq('state', 'opened').eq('product_id', productId).order('created_at').order('pr_number').limit(limit)
  return (data ?? []) as ChangeRow[]
}

const PAGE = 500

/**
 * 7b-3 (D116): every change that names a copy on this computer, for Settings' list and the 30-day
 * pass. Review 7b-4, S1: read page by page (by id) until a short page, never cut off at 500; a page
 * that can't be read throws, so nothing is removed on a partial list.
 */
export async function changesWithCopies(): Promise<Array<Pick<ChangeRow, 'id' | 'state' | 'copy_path' | 'founder_words' | 'updated_at'>>> {
  const out: Array<Pick<ChangeRow, 'id' | 'state' | 'copy_path' | 'founder_words' | 'updated_at'>> = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db().from('code_changes').select('id, state, copy_path, founder_words, updated_at').not('copy_path', 'is', null).order('id').range(from, from + PAGE - 1)
    if (error || !data) throw new Error(`Could not read the AI Engineer’s changes: ${error?.message ?? 'no answer'}`)
    out.push(...(data as typeof out))
    if (data.length < PAGE) return out
  }
}

/** Review 7b-4, S1: the ids of every change in these states, paged; throws when a page can't be read. */
export async function changeIdsIn(states: ChangeState[]): Promise<Set<string>> {
  const out = new Set<string>()
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db().from('code_changes').select('id').in('state', states).order('id').range(from, from + PAGE - 1)
    if (error || !data) throw new Error(`Could not read the AI Engineer’s changes: ${error?.message ?? 'no answer'}`)
    for (const r of data) out.add(String(r.id))
    if (data.length < PAGE) return out
  }
}

/** A waiting card for this source already exists (the router or a hand-off making the same card twice). */
export async function waitingFor(source: ChangeSource, sourceRef: string): Promise<boolean> {
  const { data } = await db().from('code_changes').select('id').eq('source', source).eq('source_ref', sourceRef).limit(1)
  return !!data?.length
}

/**
 * Compare-and-set: moves a change from one of `from` to `to`; false when another writer got there
 * first. `fence` (review 7b-3, N1) adds columns that must still hold these values, such as the
 * open click's time.
 */
export async function moveChange(id: string, from: ChangeState | ChangeState[], to: ChangeState, patch: Record<string, unknown> = {}, fence: Record<string, string> = {}): Promise<boolean> {
  const list = Array.isArray(from) ? from : [from]
  let q = db().from('code_changes').update({ ...patch, state: to, updated_at: nowIso() }).eq('id', id).in('state', list)
  for (const [k, v] of Object.entries(fence)) q = q.eq(k, v)
  const { data, error } = await q.select('id')
  if (error) throw new Error(`Could not update the change: ${error.message}`)
  return !!data?.length
}

/** Local midnight before `at`, by this computer's clock and time zone (the 3-a-day cap counts from it). */
export function localMidnight(at = nowMs()): Date {
  const midnight = now(); midnight.setTime(at); midnight.setHours(0, 0, 0, 0)
  return midnight
}

/** Runs started since local midnight, across every change (No never removes them). */
export async function runsToday(at = nowMs()): Promise<number> {
  const midnight = localMidnight(at)
  const since = new Date(midnight.getTime() - 36 * 3_600_000).toISOString()
  const { data } = await db().from('code_changes').select('run_starts').gte('updated_at', since)
  let n = 0
  for (const r of data ?? []) for (const s of ((r as { run_starts: string[] | null }).run_starts ?? [])) if (Date.parse(s) >= midnight.getTime()) n++
  return n
}

/** A running change whose lease is still live: WIP 1 means nothing else starts. */
export async function runningNow(at = nowMs()): Promise<ChangeRow | null> {
  const { data } = await db().from('code_changes').select(COLS).eq('state', 'running').gt('lease_until', new Date(at).toISOString()).limit(1)
  return ((data ?? [])[0] as ChangeRow | undefined) ?? null
}

/**
 * Claims the oldest queued change (or `id`, when it is queued): running, with a fresh lease and a
 * token, one more run counted. Null when nothing is queued, one is already running (WIP 1), 3 runs
 * already started today, or another worker won the claim. Review 7b-2, S4: one SQL statement
 * under a lock (markos_claim_change), so two clicks, or a click and the night, can never both win.
 */
export async function claimChange(id?: string): Promise<{ change: ChangeRow; token: string } | null> {
  if (id && !/^[0-9a-f-]{36}$/i.test(id)) return null
  const token = crypto.randomUUID()
  const at = nowMs()
  const { data, error } = await db().rpc('markos_claim_change', {
    p_id: id ?? null, p_token: token, p_now: new Date(at).toISOString(), p_since: localMidnight(at).toISOString(),
    p_lease_until: leaseUntil(at), p_max: RUNS_A_DAY,
  })
  if (error) throw new Error(`Could not claim the change: ${error.message}`)
  const change = ((data ?? []) as ChangeRow[])[0]
  return change ? { change, token } : null
}

/** A write by the run holding `token`; false (and nothing written) once it lost the lease. */
export async function fencedUpdate(id: string, token: string, patch: Record<string, unknown>): Promise<boolean> {
  const { data, error } = await db().from('code_changes').update({ ...patch, updated_at: nowIso() })
    .eq('id', id).eq('state', 'running').eq('lease_token', token).select('id')
  if (error) throw new Error(`Could not update the change: ${error.message}`)
  return !!data?.length
}

/** Renews the lease; false once the run lost it. */
export function renewLease(id: string, token: string): Promise<boolean> {
  return fencedUpdate(id, token, { lease_until: leaseUntil() })
}

/** Ends a run: the change leaves `running` for `to`, with the lease cleared. False when the run had lost it. */
export function finishRun(id: string, token: string, to: 'ready' | 'refused' | 'failed' | 'queued', patch: Record<string, unknown> = {}): Promise<boolean> {
  return fencedUpdate(id, token, { ...patch, state: to, lease_token: null, lease_until: null })
}

/** 7b-3: an Open pull request click longer ago than this, still `opening`, was cut off (MarkOS stopped). */
export const OPEN_STUCK_MS = 10 * 60_000
/** Said on a ready card whose last Open pull request was cut off or got no answer. */
export const OPEN_UNSURE = 'GitHub didn’t answer the last Open pull request. Open it again: MarkOS looks for it on GitHub first, so it never opens two.'

/**
 * At boot and in the lease sweep: a running change whose lease expired goes back to the queue, its
 * copy kept; and (7b-3) one stuck `opening` for over 10 minutes goes back to ready, marked so the
 * next Open pull request looks on GitHub first.
 */
export async function requeueExpiredChanges(at = nowMs()): Promise<number> {
  const iso = new Date(at).toISOString()
  const { data } = await db().from('code_changes').update({ state: 'queued', lease_token: null, lease_until: null, updated_at: iso })
    .eq('state', 'running').or(`lease_until.is.null,lease_until.lt.${iso}`).select('id')
  const cutoff = new Date(at - OPEN_STUCK_MS).toISOString()
  const { data: stuck } = await db().from('code_changes').select('id, flags').eq('state', 'opening').or(`open_click_at.is.null,open_click_at.lt.${cutoff}`)
  for (const r of stuck ?? []) {
    const flags = { ...((r.flags as ChangeRow['flags']) ?? {}), pr_unsure: true, open_error: OPEN_UNSURE }
    await moveChange(r.id as string, 'opening', 'ready', { flags })
  }
  return (data?.length ?? 0) + (stuck?.length ?? 0)
}

/**
 * D116 (7b-4): the change lets go of its copy (copy_path cleared) only while it still names that
 * copy, is in none of `keep` and hasn't moved since `cutoff`, in one conditional update, so a run
 * or a pull request that starts meanwhile keeps it. True when it let go.
 * Review 7b-4, S8: a ready change leaves Ready in that same update: it becomes `stale`, marked
 * aged_out, so its card says the copy was removed after 30 days and offers Start again or No
 * (never an Open pull request that can't work). Fenced on the row as read, so a click that moved it
 * meanwhile wins.
 */
export async function releaseOldCopy(id: string, copyPath: string, cutoff: string, keep: readonly string[]): Promise<boolean> {
  const row = await getChange(id)
  if (!row || row.copy_path !== copyPath || keep.includes(row.state) || !(Date.parse(row.updated_at) < Date.parse(cutoff))) return false
  if (row.state === 'ready') {
    const flags = { ...(row.flags ?? {}), aged_out: true }
    delete flags.open_error
    delete flags.pr_unsure
    return moveChange(id, 'ready', 'stale', { copy_path: null, flags }, { copy_path: copyPath, updated_at: row.updated_at })
  }
  const { data, error } = await db().from('code_changes').update({ copy_path: null })
    .eq('id', id).eq('copy_path', copyPath).not('state', 'in', `(${[...keep, 'ready'].join(',')})`).lt('updated_at', cutoff).select('id')
  return !error && !!data?.length
}

export const AGED_OUT_NOT_STALE = 'Only a change whose copy was removed after 30 days can start again.'

/**
 * Review 7b-4, S8: Start again on a change whose copy was removed after 30 days: back to the queue
 * with no copy (the run makes a fresh one), by your click only.
 */
export async function startAgain(id: string): Promise<boolean> {
  const row = await getChange(id)
  if (!row || row.state !== 'stale' || !row.flags?.aged_out) return false
  const flags = { ...(row.flags ?? {}) }
  delete flags.aged_out
  return moveChange(id, 'stale', 'queued', { copy_path: null, flags, rounds: 0 }, { updated_at: row.updated_at })
}
