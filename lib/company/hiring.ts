// Hire proposals and trial cards (Slice 6a-3, D62–D67). Code makes every card, from code text:
// no model call makes, words or answers a proposal. A proposal is a `hire` decision; it adds no
// seat. A seat joins only when you click Approve on it (lib/company/seats.ts hireFromDecision,
// through markos_hire_seat).
//
// When a proposal is made (D63):
//   (a) 3 gaps with the same role tag in 14 days (the tag from the gap's capability, or from the
//       words you typed in its ask; marked text never sets a tag);
//   (b) at once, when an ask you typed names a role with "hire", "we need" or "who handles";
//   (c) when you open a role on "+ Add a role".
// Never for a role already on the team, while a card for it waits, within 14 days of Not now, or
// within 3 months of No ((c) is your own click, so only a waiting card or the role being on the
// team stops it).
import { db } from '@/lib/db'
import { isHireKey, takesTasks, type HireKey } from '@/lib/engine/schemas'
import { nowIso, nowMs } from '@/lib/utils/clock'
import { TEMPLATES, templateFor } from './templates'
import { seatRuns } from '@/lib/engine/runs'

export type RoleTag = HireKey | 'ai_engineer'

const DAY = 86400_000
/** Gaps with one tag in this many days make a proposal. */
export const GAP_WINDOW_DAYS = 14
export const GAPS_FOR_PROPOSAL = 3
/** Not now hides a proposal this long; No, this long (D62). */
export const HIRE_NOT_NOW_DAYS = 14
export const HIRE_NO_DAYS = 90

/** A capability that names a role by itself (D63). */
const CAPABILITY_TAG: Record<string, RoleTag> = { legal_filing: 'legal', write_code: 'ai_engineer' }

/** The fixed keyword table over your typed words only (D63). */
const ROLE_WORDS: ReadonlyArray<[RegExp, RoleTag]> = [
  [/\bdesigners?\b/i, 'designer'],
  [/\bcommunity managers?\b/i, 'community'],
  [/\brecruiters?\b/i, 'recruiter'],
  [/\b(legal|lawyers?|compliance)\b/i, 'legal'],
  [/\bsecurity\b/i, 'security'],
  [/\bai engineers?\b/i, 'ai_engineer'],
]
const HIRE_PHRASE = /\b(hire|we need|who handles)\b/i

/** What the evidence line says each tag's gaps needed. */
const NEEDED: Record<RoleTag, string> = {
  designer: 'design work', community: 'community work', recruiter: 'recruiting', legal: 'legal papers',
  security: 'security work', ai_engineer: 'code written and run',
}

/**
 * The role a gap points at: its capability first, else the words you typed in its ask. Marked
 * text (a customer's words, text you pasted) never sets a tag, and neither does a marked gap.
 */
export function roleTag(gap: { capability: string; tainted?: boolean | null } | null, typed: { text: string; tainted: boolean } | null): RoleTag | null {
  // A marked gap tags nothing, not even by its capability (6a review): checked first.
  if (gap?.tainted) return null
  const byCapability = gap ? CAPABILITY_TAG[gap.capability] : undefined
  if (byCapability) return byCapability
  if (!typed || typed.tainted) return null
  for (const [re, tag] of ROLE_WORDS) if (re.test(typed.text)) return tag
  return null
}

/** (b): an ask you typed that names a role with "hire", "we need" or "who handles". */
export function askNamesRole(text: string, tainted: boolean): RoleTag | null {
  if (tainted || !HIRE_PHRASE.test(text)) return null
  return roleTag(null, { text, tainted })
}

/**
 * Why no new proposal can be made for this role now, or null. A card already waiting (open, or
 * Not now: hidden for 14 days, then back) is enough; `explicit` (your own click on "+ Add a
 * role") brings a hidden one back now instead (`reopen`), and isn't stopped by an earlier No.
 */
async function blocked(tag: RoleTag, explicit: boolean): Promise<{ why: string; reopen?: string } | null> {
  const { data: seat } = await db().from('seats').select('status').eq('key', tag).maybeSingle()
  if (seat && seat.status !== 'retired') return { why: 'on the team' }
  const { data: cards, error } = await db().from('decisions').select('id, key, state, answered_at').eq('kind', 'hire').like('key', `hire:${tag}:%`)
  if (error) throw new Error(`Could not read the proposals: ${error.message}`)
  const now = nowMs()
  for (const c of cards ?? []) {
    if (c.state === 'open') return { why: 'waiting' }
    if (c.state === 'not_now') return explicit ? { why: 'waiting', reopen: c.id as string } : { why: 'not now' }
    if (!explicit && c.state === 'declined' && c.answered_at && Date.parse(c.answered_at as string) > now - HIRE_NO_DAYS * DAY) return { why: 'no' }
  }
  return null
}

/**
 * One proposal, as code text: the card's question, and in `source` the role, the evidence, the
 * words that move and the price (lib/company/price.ts priceForTemplate). Returns its id, or null
 * when one can't be made now (see the header).
 */
export async function propose(tag: RoleTag, evidence: string, opts: { explicit?: boolean; after?: string | null } = {}): Promise<string | null> {
  const t = templateFor(tag)
  if (!t) return null
  if (!opts.after) {
    const stop = await blocked(tag, !!opts.explicit)
    if (stop?.reopen) {
      await db().from('decisions').update({ state: 'open', until: null }).eq('id', stop.reopen).eq('state', 'not_now')
      return stop.reopen
    }
    if (stop) return null
  }
  const { priceForTemplate } = await import('./price')
  const price = await priceForTemplate(tag)
  const { data: owners } = await db().from('seats').select('key, name, owns, status').neq('status', 'retired')
  const moves = t.words.map(w => {
    const from = (owners ?? []).find(o => ((o.owns ?? []) as string[]).some(x => x.trim().toLowerCase() === w.toLowerCase()))
    return from ? `“${w}” moves from ${from.name}` : `“${w}” is new`
  })
  const question = opts.after ? `Start ${t.name}’s trial now?` : t.planned ? `${t.name}: planned in a later release` : `Add ${t.name} to the team?`
  const { data, error } = await db().from('decisions').insert({
    key: `hire:${tag}:${opts.after ? `start:${opts.after}` : nowMs()}`,
    kind: 'hire', seat: 'chief_of_staff', question, options: [], created_at: nowIso(),
    // A Start card stores no date: when a trial place frees is worked out each time it is shown.
    source: { template: tag, evidence, moves, price, ...(opts.after ? { after: opts.after } : {}) },
  }).select('id')
  if (error) {
    // The Start card for one approval exists already (its key is unique): nothing new.
    if (error.code === '23505') return null
    throw new Error(`Could not save the proposal: ${error.message}`)
  }
  return (data?.[0]?.id as string | undefined) ?? null
}

/** Where each role on "+ Add a role" stands: on the team, a card waits in Needs you, or open to add. */
export type AddRoleState = 'on_team' | 'waiting' | 'open'

export async function addRoleStates(): Promise<Record<RoleTag, AddRoleState>> {
  const [{ data: seats, error: e1 }, { data: cards, error: e2 }] = await Promise.all([
    db().from('seats').select('key, status').eq('origin', 'founder'),
    db().from('decisions').select('key').eq('kind', 'hire').eq('state', 'open'),
  ])
  if (e1 || e2) throw new Error(`Could not read the roles: ${(e1 ?? e2)!.message}`)
  const out = {} as Record<RoleTag, AddRoleState>
  for (const t of TEMPLATES) {
    out[t.key] = (seats ?? []).some(s => s.key === t.key && s.status !== 'retired') ? 'on_team'
      : (cards ?? []).some(c => String(c.key).startsWith(`hire:${t.key}:`)) ? 'waiting'
      : 'open'
  }
  return out
}

/** (c): you opened a role on "+ Add a role". */
export async function proposeTemplate(key: string): Promise<string | null> {
  const t = templateFor(key)
  if (!t) throw new Error('That isn’t a role you can add.')
  return propose(t.key, 'You opened it on “+ Add a role”.', { explicit: true })
}

/** (b): an ask you typed. Never throws into the ask. */
export async function proposeFromAsk(text: string, tainted: boolean): Promise<string | null> {
  const tag = askNamesRole(text, tainted)
  if (!tag) return null
  return propose(tag, 'You asked for this role in an ask you typed.').catch(() => null)
}

/**
 * (a): after a gap is recorded. Gaps of the last 14 days are tagged (their capability, or the
 * words of the ask they came from when you typed it unmarked); 3 with one tag make a proposal.
 */
export async function maybePropose(): Promise<string[]> {
  const since = new Date(nowMs() - GAP_WINDOW_DAYS * DAY).toISOString()
  const { data: gaps, error } = await db().from('gaps').select('capability, tainted, directive_id, task_id').gte('created_at', since).lte('created_at', nowIso())
  if (error) throw new Error(`Could not read the gaps: ${error.message}`)
  // A gap from a run that read your notes counts as marked here (review 6b round 3): the task
  // stays unmarked with the light label, but notes inform and never steer, and a hire is steering.
  const taskIds = [...new Set((gaps ?? []).map(g => g.task_id as string | null).filter((x): x is string => !!x))]
  const { data: informed, error: taskErr } = taskIds.length ? await db().from('tasks').select('id').in('id', taskIds).eq('used_notes', true) : { data: [], error: null }
  if (taskErr) throw new Error(`Could not read the gaps' tasks: ${taskErr.message}`)
  const fromNotes = new Set((informed ?? []).map(t => t.id as string))
  const askIds = [...new Set((gaps ?? []).map(g => g.directive_id as string | null).filter((x): x is string => !!x))]
  const { data: asks } = askIds.length ? await db().from('directives').select('id, text, tainted, origin').in('id', askIds) : { data: [] }
  const typed = new Map((asks ?? []).map(a => [a.id as string, { text: String(a.text ?? ''), tainted: a.tainted === true || a.origin !== 'founder' }]))
  const counts = new Map<RoleTag, number>()
  for (const g of gaps ?? []) {
    const tag = roleTag({ capability: String(g.capability), tainted: g.tainted === true || fromNotes.has(g.task_id as string) }, g.directive_id ? typed.get(g.directive_id as string) ?? null : null)
    if (tag) counts.set(tag, (counts.get(tag) ?? 0) + 1)
  }
  const made: string[] = []
  for (const [tag, n] of counts) {
    if (n < GAPS_FOR_PROPOSAL) continue
    const id = await propose(tag, `${n} asks this fortnight needed ${NEEDED[tag]}.`)
    if (id) made.push(id)
  }
  return made
}

// ---- trials ------------------------------------------------------------------------------------

/**
 * The trial line on a tile and in the seat room: "Trial · 3 of 14 full nights", the full nights
 * counted so far (6a review): 0 before the first one, never "night 1" twice.
 */
export function trialLine(s: { trial_started_at?: string | null; trial_kept_at?: string | null; trial_nights?: string[] | null; trial_extended?: boolean | null; origin?: string; status?: string; preflight_state?: string | null; preflight_reason?: string | null }): string | null {
  if (s.origin !== 'founder' || s.status === 'retired') return null
  // The AI Engineer's preflight (7b-1, D90), whether or not its trial is still running.
  if (s.preflight_state === 'running') return 'Trial · preflight running'
  if (s.preflight_state === 'failed') return `Off · preflight failed: ${s.preflight_reason ?? 'no reason was saved'}`
  if (!s.trial_started_at || s.trial_kept_at) return null
  const of = 14 + (s.trial_extended ? 7 : 0)
  const n = Math.min((s.trial_nights ?? []).length, of)
  return `${s.trial_extended ? 'Trial, extended' : 'Trial'} · ${n} of ${of} full nights`
}

/** What the day-14 card shows, counted by code since the trial started. */
export async function trialCounts(key: string, since: string): Promise<{ done: number; couldnt: number; approved: number; rejected: number; calls: number; usd: number }> {
  const supabase = db()
  const [{ data: tasks }, { data: runs }] = await Promise.all([
    supabase.from('tasks').select('id, status').eq('exec', key).gte('created_at', since),
    seatRuns(supabase.from('agent_runs').select('id').eq('seat', key)).gte('started_at', since),
  ])
  const taskIds = (tasks ?? []).map(t => t.id as string)
  const runIds = (runs ?? []).map(r => r.id as string)
  const [{ data: drafts }, { data: calls }] = await Promise.all([
    taskIds.length ? supabase.from('content_items').select('status, approved_at').or(taskIds.slice(0, 200).map(id => `source_key.like.task:${id}:%`).join(',')) : Promise.resolve({ data: [] as Array<{ status: string; approved_at: string | null }> }),
    runIds.length ? supabase.from('llm_calls').select('cost_usd').in('run_id', runIds.slice(0, 500)) : Promise.resolve({ data: [] as Array<{ cost_usd: number }> }),
  ])
  return {
    done: (tasks ?? []).filter(t => t.status === 'done').length,
    couldnt: (tasks ?? []).filter(t => t.status === 'cannot_do').length,
    approved: (drafts ?? []).filter(d => d.approved_at || d.status === 'approved' || d.status === 'posted').length,
    rejected: (drafts ?? []).filter(d => d.status === 'rejected').length,
    calls: (calls ?? []).length,
    usd: Number((calls ?? []).reduce((n, c) => n + Number(c.cost_usd ?? 0), 0).toFixed(2)),
  }
}

/**
 * At night: a day-14 card (`trial`) for each hired seat whose full nights reached its trial's
 * length (21 once extended). One per trial and per extension (its key). No default answers it
 * (F4): the seat keeps working on trial until you click Keep, Extend or Retire.
 */
export async function trialDueCards(): Promise<string[]> {
  const { data: seats, error } = await db().from('seats').select('key, name, trial_started_at, trial_nights, trial_extended, trial_kept_at, status, origin')
    .eq('origin', 'founder').neq('status', 'retired').not('trial_started_at', 'is', null).is('trial_kept_at', null)
  if (error) throw new Error(`Could not read the trials: ${error.message}`)
  const made: string[] = []
  for (const s of seats ?? []) {
    const of = 14 + (s.trial_extended ? 7 : 0)
    if (((s.trial_nights ?? []) as string[]).length < of) continue
    const counts = await trialCounts(s.key as string, s.trial_started_at as string)
    const { data, error: e } = await db().from('decisions').upsert({
      key: `trial:${s.key}:${s.trial_started_at}:${s.trial_extended ? 'extended' : 'first'}`, kind: 'trial', seat: s.key,
      question: `${s.name}’s trial is up. Keep it?`, options: [], created_at: nowIso(),
      source: { counts, extended: s.trial_extended === true, nights: of },
    }, { onConflict: 'key', ignoreDuplicates: true }).select('id')
    if (e) throw new Error(`Could not save the trial card: ${e.message}`)
    if (data?.[0]?.id) made.push(data[0].id as string)
  }
  return made
}

/**
 * About when a trial place frees: the soonest trial's remaining full nights from today, as a local
 * date (YYYY-MM-DD, this computer's calendar, not UTC). Worked out each time the Start card is shown,
 * never stored on it (6a review); the card says "about", since Away and Pause nights don't count.
 */
export async function trialPlaceFreesOn(now: number = nowMs()): Promise<string | null> {
  const { data } = await db().from('seats').select('trial_nights, trial_extended').eq('origin', 'founder').neq('status', 'retired')
    .not('trial_started_at', 'is', null).is('trial_kept_at', null)
  const left = (data ?? []).map(s => Math.max(0, 14 + (s.trial_extended ? 7 : 0) - ((s.trial_nights ?? []) as string[]).length))
  if (!left.length) return null
  return localDate(new Date(now + Math.min(...left) * DAY))
}

/** A date on this computer's calendar, YYYY-MM-DD. */
export const localDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

// ---- the Test before a hired seat's first task (Slice 7c-2, D107) ---------------------------------

/** A hired seat's first task stopped because its Test didn't pass: the message names the Test. */
export class FirstTestFailed extends Error {
  override name = 'FirstTestFailed'
}

/** The roles that take the Test before their first task: ones you added that take tasks (the AI Engineer has its practice run instead). */
export function takesFirstTest(seat: string | null | undefined): boolean {
  return isHireKey(seat) && takesTasks(seat)
}

/** What a failed Test says, on the task and in its note. */
export function firstTestFailedText(name: string, model: string, reason?: string | null): string {
  return `The Test on ${model} didn’t pass, so ${name} didn’t start its first task${reason ? ` (${reason})` : ''}. Pick another AI for it in Settings → Advanced, or give ${name} an ask of your own to run the Test again.`
}

/** When ai-policy.json can't be read: no Test is sent, and the task says why (fix round 1, review data N4). */
export function testPolicyUnreadableText(name: string): string {
  return `MarkOS can’t read ai-policy.json in its folder on this computer, so ${name} didn’t take its Test or start its first task. Fix or delete that file, then try again.`
}

/** What the first task's card says while the Test runs, with its price said first (D65). */
export function testingLine(name: string, price: string): string {
  return `Testing ${name} on its AI before its first task · ${price}`
}

// One Test per seat at a time in this process: two first tasks starting together share it.
const testsLive: Map<string, Promise<unknown>> = ((globalThis as { __markosFirstTests?: Map<string, Promise<unknown>> }).__markosFirstTests ??= new Map())

/**
 * Before a hired seat's first real task (D65, D107): the full-size Test runs on the model this task
 * would use, with a seat-sized job (its own instructions and its own first week, about a made-up
 * product, so none of your data goes in). Called by executeTask inside the task's own item scope,
 * so the model is the seat's own pick and every call counts as the seat's (its night limit and the
 * night's caps included). Its price is said in the task's note before it runs.
 *
 * - No Test: a seat that isn't a role you added, or one that already finished a task since it
 *   joined (a role hired before 7c), or whose Test passed for this trial on this model.
 * - A Test that failed for this trial on this model isn't sent again by night work or a hand-off:
 *   the task stops at once with the same words. An ask you give it yourself sends it again, and so
 *   does another model picked in Settings → Advanced.
 * - Pause, a cap, a usage limit, a passing provider or network error, a stop or Turn off are not a
 *   failed Test: they reach the task as they would from any call (it waits, fails or is cancelled as
 *   usual), and nothing is remembered, so the next task tries the Test again.
 * The result is kept in ai-policy.json (firstTests), never the database. Throws FirstTestFailed.
 */
export async function testBeforeFirstTask(seat: string, o: { taskId: string; runId: string; origin?: string | null; signal?: AbortSignal }): Promise<'not_needed' | 'passed_before' | 'passed'> {
  if (!takesFirstTest(seat)) return 'not_needed'
  const { data: row, error } = await db().from('seats').select('key, name, origin, trial_started_at, created_at').eq('key', seat).maybeSingle()
  if (error) throw new Error(`Could not read the role: ${error.message}`)
  if (!row || row.origin !== 'founder') return 'not_needed'
  const trial = String(row.trial_started_at ?? row.created_at)
  const { count, error: doneError } = await db().from('tasks').select('id', { count: 'exact', head: true }).eq('exec', seat).eq('status', 'done').gte('created_at', trial)
  if (doneError) throw new Error(`Could not read the role’s work: ${doneError.message}`)
  if (count) return 'not_needed'
  const [{ profileFor, systemFor }, { effectiveModel }, { refToString }, { modelLabel }, { aiPolicy, updateAiPolicy }, { sameInstant }] = await Promise.all([
    import('@/lib/engine/execs/roster'), import('./llm'), import('@/lib/llm/models'), import('@/lib/llm/ai-status'), import('./privacy'), import('./seats'),
  ])
  const profile = profileFor(seat)
  const t = templateFor(seat)
  if (!profile || !t) return 'not_needed'
  const name = String(row.name ?? t.name)
  const ref = effectiveModel(profile.agent, {})
  const model = refToString(ref)
  const label = modelLabel(ref)
  // The Test's result is kept in ai-policy.json: unreadable, it could never be kept, so no Test is sent.
  if (aiPolicy().unreadable) throw new FirstTestFailed(testPolicyUnreadableText(name))
  const saved = aiPolicy().firstTests?.[seat]
  const same = !!saved && sameInstant(saved.trial, trial) && saved.model === model
  if (same && saved.ok) return 'passed_before'
  if (same && !saved.ok && o.origin !== 'founder') throw new FirstTestFailed(firstTestFailedText(name, label, saved.error))
  const live = testsLive.get(seat)
  if (live) {
    await live.catch(() => undefined)
    return testBeforeFirstTask(seat, o)
  }
  const run = (async () => {
    // Turn off still stops it: the Test's own calls pass the gateway's off switch (Turn it back on needs that).
    const { refuseIfSeatOff, isSeatOff } = await import('./seat-of')
    await refuseIfSeatOff(profile.agent)
    const [{ testPriceWords }, { recordNote }, { fullSizeTest }, { CapReached }, { ProviderError }] = await Promise.all([
      import('./price'), import('./events'), import('./ai-test'), import('./call'), import('@/lib/llm/types'),
    ])
    await recordNote({ seat, about: 'test', taskId: o.taskId, runId: o.runId, text: testingLine(name, await testPriceWords(ref)) })
    // A cap, a usage limit, a passing network or provider hiccup, a stop or Turn off is not the model's answer:
    // thrown as it is, so the task waits, fails or is cancelled as it would on any call, and nothing is remembered.
    const waits = (err: unknown) => err instanceof CapReached || isSeatOff(err) || (err instanceof ProviderError && (err.kind === 'usage_limit' || err.transient)) || o.signal?.aborted === true
    const result = await fullSizeTest(ref, o.signal, { job: { agent: profile.agent, system: systemFor(seat as HireKey), task: `Your first week: ${t.firstWeek}` }, save: false, rethrow: waits })
    const reason = result.error ? result.error.replace(/\s+/g, ' ').trim().slice(0, 200) : null
    updateAiPolicy({ firstTests: { ...(aiPolicy().firstTests ?? {}), [seat]: { trial, model, at: result.at, ok: result.ok, seconds: result.seconds, ...(reason ? { error: reason } : {}) } } })
    if (!result.ok) throw new FirstTestFailed(firstTestFailedText(name, label, reason))
    await recordNote({ seat, about: 'test', taskId: o.taskId, runId: o.runId, text: `The Test on ${label} passed in ${Math.max(1, Math.round(result.seconds))} s` })
  })()
  testsLive.set(seat, run)
  try {
    await run
    return 'passed'
  } finally {
    testsLive.delete(seat)
  }
}
