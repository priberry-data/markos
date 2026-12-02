// Caps on every AI call, outside the frozen lib/llm (FINAL.md §5 Caps).
// The unit is a provider attempt: lib/llm retries up to 4 times and repairs
// bad JSON with more calls, and each attempt writes one llm_calls row. A guarded
// call allows at most 3 attempts, and a deadline (the provider's own timeout
// x3, plus 15 s) bounds its minutes, queue wait included. A founder's Stop
// keeps its own reason, so "stopped" and "cap reached" are told apart.
//
// Spend scopes (gap J) sit around many calls: a night, or one task or report in it.
// Each holds a dollar cap, an attempt cap and a deadline. Every enclosing scope is
// checked when a call starts and again after each attempt, so a cap reached in the
// middle of a step stops the next attempt, not the next step. A call whose price is
// unknown adds nothing to the dollars but still counts as an attempt.
import { AsyncLocalStorage } from 'node:async_hooks'
import { configureAccounting, type CallContext, type CallRecord } from '@/lib/llm'
import { aiLimiter, localLimiter } from '@/lib/llm/limiter'
import { modelFor } from '@/lib/llm/models'
import { ProviderError, type ModelRef } from '@/lib/llm/types'
import { trackCall } from '@/lib/utils/jobs'
import { nowMs } from '@/lib/utils/clock'
import { billsPerCall, priceUnknown } from './spend'
import * as pricing from '@/lib/llm/pricing'
import { whereItRuns } from './local'
import { itemScopes } from './item-scope'
import { seatOfCall } from './seat-of'

export const MAX_ATTEMPTS = 3

const PROVIDER_TIMEOUT_MS: Record<string, number> = {
  'claude-code': 10 * 60_000, gemini: 180_000, anthropic: 180_000, 'openai-compat': 600_000, ollama: 900_000, fake: 60_000,
}

export class CapReached extends Error {
  /**
   * cap: which limit. scope: whose limit — this one call, a task or report ('run'), the
   * whole night ('night'), or one seat's night limit ('seat', Slice 5b-4). A night-scope cap ends
   * the night; a seat-scope cap stops that seat's step (skipped, its task waits for the next
   * night); the others fail one step.
   */
  constructor(readonly cap: 'attempts' | 'minutes' | 'paused' | 'dollars', message: string, readonly scope: 'call' | 'run' | 'night' | 'seat' = 'call') {
    super(message)
    this.name = 'CapReached'
  }
}

// ---- spend scopes -------------------------------------------------------------------------

export interface SpendLimits {
  scope: 'run' | 'night' | 'seat'
  /**
   * Only calls made as these agents count against this scope and are stopped by it (a seat's
   * night limit, 5b-4: its own agents, so the Checker's read of its drafts is never charged to it).
   * Unset: every call inside counts.
   */
  agents?: readonly string[]
  /**
   * Only calls that belong to this seat count (Slice 6a-2, D58: lib/company/seat-of.ts seatOfCall).
   * Set, it decides instead of `agents`: two seats can run as one AI key (the Designer as
   * `creative`), and a call inside the Designer's run is the Designer's, never Marketing's.
   */
  seat?: string
  /** Dollars (API-equivalent) for everything inside. Unknown-price calls add nothing. */
  capUsd?: number
  /** Provider attempts for everything inside. */
  maxAttempts?: number
  /** Epoch ms after which no new attempt may start. */
  deadlineAt?: number
  /** Dollars billed per call (API keys only, never Claude Code's API-equivalent value; 4a-7, F3). */
  capBilledUsd?: number
  /**
   * What the founder reads when each cap is reached. `held` (V1, 6a-1): a call refused at its turn
   * because the cap's last place is held by another call still finishing, with fewer calls counted
   * than the cap, so the line never says "reached" when fewer were made.
   */
  messages?: Partial<Record<'dollars' | 'attempts' | 'minutes' | 'billed' | 'held', string>>
}

export interface SpendScope extends SpendLimits {
  spentUsd: number
  attempts: number
  /** Calls that answered with no price MarkOS can compute. */
  unknownCalls: number
  /** Billed dollars recorded so far, and estimates held by billed calls still running (FINAL §5). */
  billedUsd: number
  reservedUsd: number
  /**
   * Attempts started and not yet counted (5b review): held when a call gets its turn in the
   * limiter, released once lib/llm records the attempt (or it ends unrecorded). Calls in parallel
   * (three at once) see each other's, so a limit of 1 lets exactly one attempt start.
   */
  heldAttempts?: number
}

/** A new scope. `start` carries what was already spent before it opened (a night re-syncs it). */
export function spendScope(limits: SpendLimits, start: Partial<Pick<SpendScope, 'spentUsd' | 'attempts' | 'unknownCalls'>> = {}): SpendScope {
  return { ...limits, spentUsd: start.spentUsd ?? 0, attempts: start.attempts ?? 0, unknownCalls: start.unknownCalls ?? 0, billedUsd: 0, reservedUsd: 0 }
}

// On globalThis, for the same reason as the Pause check below: the night (which opens a
// scope) and the AI functions (which check it) must see one store even across module copies.
const spendShared = globalThis as { __markosSpendScopes?: AsyncLocalStorage<readonly SpendScope[]> }
const spendScopes = (spendShared.__markosSpendScopes ??= new AsyncLocalStorage<readonly SpendScope[]>())

/** Runs fn inside the scope; it also stays inside every scope already around it. */
export function withSpend<T>(scope: SpendScope, fn: () => Promise<T>): Promise<T> {
  return spendScopes.run([...(spendScopes.getStore() ?? []), scope], fn)
}

/** The scopes around the current code, outermost first. */
export function currentSpendScopes(): readonly SpendScope[] {
  return spendScopes.getStore() ?? []
}

const money = (n: number) => `$${Number(n.toFixed(2))}`

/**
 * Whether a call made as `agent` counts against this scope (an unknown agent counts everywhere).
 * A seat's scope asks whose call it is (seatOfCall, read where the call runs, or the seat the call
 * captured when it started: its limiter turn can be granted from another call's context).
 */
function countsFor(s: SpendScope, agent?: string | null, seat?: string | null): boolean {
  if (!agent) return true
  if (s.seat) return (seat === undefined ? seatOfCall(agent) : seat) === s.seat
  return !s.agents || s.agents.includes(agent)
}

/** The cap this scope has reached, if any. */
export function spendCapHit(s: SpendScope, at = nowMs()): CapReached | null {
  const who = s.scope === 'night' ? 'Tonight’s' : s.scope === 'seat' ? 'This team member’s nightly' : 'This step’s'
  if (s.capUsd !== undefined && s.spentUsd >= s.capUsd) {
    return new CapReached('dollars', s.messages?.dollars ?? `${who} spend cap (${money(s.capUsd)} API-equivalent) was reached.`, s.scope)
  }
  if (s.maxAttempts !== undefined && s.attempts >= s.maxAttempts) {
    return new CapReached('attempts', s.messages?.attempts ?? `${who} cap of ${s.maxAttempts} AI calls was reached.`, s.scope)
  }
  // A $0 cap refuses billed calls one by one before they start (reserveBilled); it never stops the
  // night, not even when billed spend shows up from outside it (a daytime ask on a paid seat while
  // a Run now night runs: syncNight counts it), round 2 of review 4a.
  if (s.capBilledUsd !== undefined && s.capBilledUsd > 0 && s.billedUsd >= s.capBilledUsd) {
    return new CapReached('dollars', billedMessage(s), s.scope)
  }
  if (s.deadlineAt !== undefined && at >= s.deadlineAt) {
    return new CapReached('minutes', s.messages?.minutes ?? `${who} time limit was reached.`, s.scope)
  }
  return null
}

function billedMessage(s: SpendScope): string {
  return s.messages?.billed ?? `${s.scope === 'night' ? 'Tonight’s' : 'This step’s'} ${money(s.capBilledUsd ?? 0)} cap on billed AI was reached.`
}

// ---- reservations (FINAL §5, Slice 4a-7) --------------------------------------------------
// Before a billed call starts, its estimate is held against every billed cap around it, so
// calls in parallel (three at once, lib/llm/limiter.ts) can't overshoot the cap by more than
// what's held. The hold is for every model the call can reach (a web search lent to another AI,
// the shape half of research-then-shape), and it is kept until the call ends, retries, repairs
// and the second half included. While a call runs, what it has already billed is counted and its
// hold is still kept, so a call in parallel waits for room a little early, never late.

/** The billed cap is $0: no billed call starts, and nothing else stops. */
export const ZERO_BILLED = 'Billed AI is set to $0 a night in Settings, so this step didn’t use a paid AI key.'

/** About what one call to this model costs: its price for 4,000 tokens each way. */
export function estimateUsd(ref: ModelRef): number {
  const { costUsd } = pricing
  const usd = costUsd(ref, { inputTokens: 4000, outputTokens: 4000, groundedRequests: 0 })
  return Number.isFinite(usd) && usd > 0 ? usd : 0
}

/** A model whose calls are billed per call (never Claude Code, whose cost is API-equivalent). */
export function billedRef(ref: ModelRef): boolean {
  return ref.provider !== 'claude-code' && whereItRuns(ref) === 'billed'
}

/** A scope around this code has billed AI at $0 a night (or a cap that can't be read). */
export function billedOff(): boolean {
  return currentSpendScopes().some(s => s.capBilledUsd !== undefined && !(Number.isFinite(s.capBilledUsd) && s.capBilledUsd > 0))
}

/** What a call holds: the billed models it can reach, and the estimate. */
export interface BilledHold { refs: ModelRef[]; usd: number }

/**
 * The hold for a call, from the models each of its stages can reach (one stage for most calls;
 * research-then-shape has a search stage and a shape stage). Each stage holds its dearest billed
 * model; null when no stage can reach a billed key.
 */
export function billedHold(stages: ModelRef[][]): BilledHold | null {
  const refs: ModelRef[] = []
  let usd = 0
  for (const stage of stages) {
    const billed = stage.filter(billedRef)
    if (!billed.length) continue
    refs.push(...billed)
    usd += Math.max(...billed.map(estimateUsd))
  }
  return refs.length ? { refs, usd } : null
}

interface Reservation { scopes: SpendScope[]; usd: number; released: boolean }

/** Holds `usd` against every billed cap around this code, or throws when one has no room. */
export function reserveBilled(usd: number): Reservation {
  const held = currentSpendScopes().filter(s => s.capBilledUsd !== undefined)
  for (const s of held) {
    const cap = Number.isFinite(s.capBilledUsd) ? s.capBilledUsd! : 0
    // $0: this call is refused, and only this call (the step fails; the night goes on).
    if (cap <= 0) throw new CapReached('dollars', ZERO_BILLED, 'call')
    if (s.billedUsd >= cap) throw new CapReached('dollars', billedMessage(s), s.scope)
    // The first call always starts while there's room; later ones only if their estimate fits.
    if (s.reservedUsd > 0 && s.billedUsd + s.reservedUsd + usd > cap) throw new CapReached('dollars', billedMessage(s), s.scope)
  }
  for (const s of held) s.reservedUsd += usd
  return { scopes: held, usd, released: false }
}

export function releaseBilled(r: Reservation | null | undefined) {
  if (!r || r.released) return
  r.released = true
  for (const s of r.scopes) s.reservedUsd = Math.max(0, s.reservedUsd - r.usd)
}

function firstSpendHit(agent?: string | null): CapReached | null {
  for (const s of currentSpendScopes()) {
    if (!countsFor(s, agent)) continue
    const hit = spendCapHit(s)
    if (hit) return hit
  }
  return null
}

/**
 * At a call's turn in the limiter (5b review): the caps again, with every attempt already under
 * way counted as made, so calls in parallel can't all start under one cap's last place.
 */
function turnHit(spend: readonly SpendScope[], agent?: string | null, seat?: string | null): CapReached | null {
  for (const s of spend) {
    if (!countsFor(s, agent, seat)) continue
    const hit = spendCapHit(s)
      ?? (s.maxAttempts !== undefined && s.attempts + (s.heldAttempts ?? 0) >= s.maxAttempts
        ? (s.messages?.held ? new CapReached('attempts', s.messages.held, s.scope) : spendCapHit({ ...s, attempts: s.maxAttempts }))
        : null)
    if (hit) return hit
  }
  return null
}

/** One attempt's place in each attempt cap around it, from its turn until it is counted. */
interface AttemptHold { scopes: SpendScope[]; released: boolean }

function holdAttempt(spend: readonly SpendScope[], agent?: string | null, seat?: string | null): AttemptHold {
  const scopes = spend.filter(s => s.maxAttempts !== undefined && countsFor(s, agent, seat))
  for (const s of scopes) s.heldAttempts = (s.heldAttempts ?? 0) + 1
  return { scopes, released: false }
}

function releaseAttempt(h: AttemptHold | undefined) {
  if (!h || h.released) return
  h.released = true
  for (const s of h.scopes) s.heldAttempts = Math.max(0, (s.heldAttempts ?? 0) - 1)
}

/**
 * One guarded call. Besides the attempt count it collects what its `call` event says: the time
 * spent waiting for a turn in lib/llm's limiter (summed over tries and nested calls), the time
 * the attempts took in all (which includes that wait), how many attempts reached the provider,
 * their cost, and the purpose of the first.
 */
interface Scope {
  attempts: number; controller: AbortController; signal: AbortSignal
  queueMs: number; latencyMs: number; calls: number; costUsd: number; priced: boolean; purpose: string | null
  provider: string | null; model: string | null
  /** The billed estimate this call holds until it ends (4a-7). */
  reservation: Reservation | null
  /** The seats whose off switch stops this call (its own, and any nested call's): re-checked before every try. */
  gates: CallGate[]
  /** The agent the call is made as: its turn in the limiter re-checks the caps that count it (5b review). */
  agent: string | null
  /** The seat the call belongs to (seatOfCall), captured when it starts, for its limiter turns (6a-2). */
  seat: string | null
  /** Attempts that got their turn and aren't counted yet, oldest first. */
  holds: AttemptHold[]
  /** The error the latest attempt failed with (not a cancel), seen by its limiter turn. */
  lastError?: unknown
  /**
   * V3 (6a review): the attempt that reached the seat's limit had itself failed. The call ends as
   * that real error, so the night logs a failure the breaker counts; the limit refuses only the
   * next attempt's turn (a retry, a repair, or the seat's next call).
   */
  failedAtCap?: unknown
}

/**
 * A call's seat (lib/company/seat-of.ts seatGate): `track` registers the call so Turn off stops it
 * in this process; `recheck` reads the seat again (cached for a second) before every try, repair
 * and limiter turn, so a Turn off made in another process stops the next one too.
 */
export interface CallGate { seat: string; track: (stop: (reason: Error) => void) => () => void; recheck: () => Promise<Error | null> }

const offByName = (e: unknown): e is Error => e instanceof Error && e.name === 'SeatOff'
// On globalThis: the limiter wrapper (installed once) must see the store of whichever module
// copy started the call.
const scopeShared = globalThis as { __markosCallScopes?: AsyncLocalStorage<Scope> }
const scopes = (scopeShared.__markosCallScopes ??= new AsyncLocalStorage<Scope>())

// ---- the item scope (Slice 3a-2): ./item-scope.ts since 6a-2, re-exported here ---------------
export { withItem, currentItem, type ItemScope } from './item-scope'

// The night scope (Slice 3b-3): every call made while a night shift runs (steps, reports, the
// marketing runs it starts) carries the night's id on its call event, so What happened counts a
// night's calls exactly. On globalThis, like the stores above.
const nightShared = globalThis as { __markosNightScopes?: AsyncLocalStorage<string> }
const nightScopes = (nightShared.__markosNightScopes ??= new AsyncLocalStorage<string>())

export function withNight<T>(nightId: string, fn: () => Promise<T>): Promise<T> {
  return nightScopes.run(nightId, fn)
}

/** The night this call runs in, or null by day (the Checker runs inside the night's step, 5a-2). */
export function currentNight(): string | null {
  return nightScopes.getStore() ?? null
}

/**
 * The call's run: its own, else the item scope's. A run filled in from the scope never brings
 * a budget with it: the task's dollar cap lives in its spend scope, and lib/llm's run-budget
 * backstop must not be armed by accident.
 */
function inItem(ctx: CallContext): CallContext {
  if (ctx.runId) return ctx
  const item = itemScopes.getStore()
  return item ? { ...ctx, runId: item.runId, budgetUsd: undefined } : ctx
}

// On globalThis, like the Pause flag in lib/utils/jobs.ts: instrumentation (which wires it)
// and the routes (which call the AI) can load separate copies of this module.
const shared = globalThis as { __markosPauseCheck?: (() => boolean | Promise<boolean>) | null }
/**
 * Asks whether MarkOS is Paused. Wired at boot to the company controls; if nothing was wired
 * (a module copy that never saw instrumentation, or a missing line there), it reads the controls
 * itself: it never fails open.
 */
const pauseCheck = async (): Promise<boolean> => {
  if (shared.__markosPauseCheck) return shared.__markosPauseCheck()
  const { isPaused } = await import('@/lib/company/controls')
  return isPaused()
}
/** Wired at boot to the company controls: while Paused, no AI call starts. null unwires it. */
export function setPauseCheck(fn: (() => boolean | Promise<boolean>) | null) {
  shared.__markosPauseCheck = fn
}

const PAUSED_MESSAGE = 'MarkOS is paused. Press Resume to let the team work.'

/** Records every attempt (as lib/llm did) and counts it against the current guarded call. */
async function recordAttempt(row: CallRecord) {
  const scope = scopes.getStore()
  if (scope) {
    scope.calls++
    scope.latencyMs += Number(row.latency_ms ?? 0)
    scope.costUsd += Number(row.cost_usd ?? 0)
    if (priceUnknown(row)) scope.priced = false
    scope.purpose ??= row.purpose
    scope.provider ??= row.provider
    scope.model ??= row.model
  }
  const { db } = await import('@/lib/db')
  const { error } = await db().from('llm_calls').insert(row)
  if (error) console.error('[markos] could not record AI call:', error.message)
  countAttempt(row)
}

/**
 * Counts one attempt against the current call and every spend scope around it, with its cost
 * when the row is given. At any cap, the call's signal aborts so lib/llm makes no further
 * attempt (a retry, a JSON repair, the second half of research-then-shape).
 */
export function countAttempt(row?: Pick<CallRecord, 'provider' | 'model' | 'cost_usd' | 'status'> & { agent?: string | null }) {
  const unknown = row ? priceUnknown(row) : false
  const billed = row ? billsPerCall(row) : false
  const scope = scopes.getStore()
  // The attempt is counted now, so its hold (taken at its turn) is given back first.
  if (scope) { const h = scope.holds.shift(); releaseAttempt(h) }
  for (const s of currentSpendScopes()) {
    if (!countsFor(s, row?.agent)) continue
    s.attempts++
    if (unknown) s.unknownCalls++
    else if (row) s.spentUsd += Number(row.cost_usd ?? 0)
    if (billed) s.billedUsd += Number(row!.cost_usd ?? 0)
  }
  if (!scope || scope.controller.signal.aborted) return
  scope.attempts++
  if (scope.attempts >= MAX_ATTEMPTS) {
    scope.controller.abort(new CapReached('attempts', `Stopped after ${MAX_ATTEMPTS} tries with the AI. Try again later, or check Settings → Your AI.`))
    return
  }
  const hit = firstSpendHit(row?.agent)
  if (hit) {
    if (row?.status === 'error' && hit.scope === 'seat' && scope.lastError !== undefined) scope.failedAtCap = scope.lastError
    scope.controller.abort(hit)
  }
}

type Runner = { run: <T>(fn: () => Promise<T>, signal?: AbortSignal) => Promise<T> }
const WRAPPED = Symbol.for('markos.limiter.wrapped')
/**
 * Wraps one of lib/llm's limiter instances (no lib/llm file changes): the time between asking
 * for a turn and the limiter starting the call is added to the current guarded call's queue
 * wait. Once per instance, whichever module copy gets there first.
 */
export function measureQueueWait(limiter: Runner) {
  const l = limiter as Runner & { [WRAPPED]?: boolean }
  if (l[WRAPPED]) return
  l[WRAPPED] = true
  const run = l.run.bind(l)
  l.run = <T>(fn: () => Promise<T>, signal?: AbortSignal) => {
    const asked = performance.now()
    const scope = scopes.getStore()
    // The spend scopes of the code asking for the turn (the turn itself may be granted from another call's context).
    const spend = currentSpendScopes()
    return run(async () => {
      let hold: AttemptHold | undefined
      if (scope) {
        scope.queueMs += Math.round(performance.now() - asked)
        // Turn off (5a-5): the seat is read again at every turn, so no try, retry, JSON repair or
        // second half starts once it is off. The call's own abort carries why; lib/llm sees a
        // cancel, which it never records or retries.
        for (const g of scope.gates) {
          const off = await g.recheck()
          if (off && !scope.controller.signal.aborted) scope.controller.abort(off)
        }
        // The caps again (5b review), a seat's nightly limit among them, counting the attempts
        // under way: checked and held with no wait in between, so two turns can't take one place.
        // Refused, the call ends as the cap it reached (guarded rethrows the abort's reason).
        if (!scope.controller.signal.aborted) {
          const hit = turnHit(spend, scope.agent, scope.seat)
          if (hit) scope.controller.abort(hit)
          else { hold = holdAttempt(spend, scope.agent, scope.seat); scope.holds.push(hold) }
        }
        if (scope.controller.signal.aborted) throw new ProviderError('Cancelled.', 'aborted')
      }
      try {
        return await fn()
      } catch (err) {
        // A real failure (not a cancel) is kept: if its count reaches the seat's limit, the call ends as it (V3).
        if (scope && !(err instanceof ProviderError && err.kind === 'aborted')) scope.lastError = err
        // A cancelled attempt is never recorded, so its hold is given back here.
        if (hold && err instanceof ProviderError && err.kind === 'aborted') {
          releaseAttempt(hold)
          // Another attempt's count may have taken it off the list already (it releases the oldest).
          const at = scope!.holds.indexOf(hold)
          if (at >= 0) scope!.holds.splice(at, 1)
        }
        throw err
      }
    }, signal).catch(err => {
      // Stopped while waiting for a turn: lib/llm's limiter rejects with the abort's reason, which
      // lib/llm would record as a failed try and retry. A cancel it is.
      if (signal?.aborted && !(err instanceof ProviderError)) throw new ProviderError('Cancelled.', 'aborted')
      throw err
    })
  }
}

let installed = false
/** Installs the attempt counter as lib/llm's recorder, and the queue-wait wrapper. Safe to call more than once. */
export function installCallCaps() {
  if (installed) return
  installed = true
  configureAccounting({ record: recordAttempt })
  measureQueueWait(aiLimiter)
  measureQueueWait(localLimiter)
}

/** The `call` event for one guarded call: never fails it. */
async function recordCallEvent(ctx: CallContext, scope: Scope, outcome: string, fault: string | null = null) {
  const item = itemScopes.getStore()
  const { recordEvent } = await import('./events')
  // Stamped from the seat run, so What happened finds the call by its ask and by its night.
  type RunIds = { directive_id: string | null; night_id: string | null; task_id: string | null }
  let run: RunIds | null = null
  if (ctx.runId) {
    const { data } = await (await import('@/lib/db')).db().from('agent_runs').select('directive_id, night_id, task_id').eq('id', ctx.runId).maybeSingle()
    run = (data as RunIds | null) ?? null
  }
  await recordEvent({
    kind: 'call', seat: item?.seat ?? ctx.agent, taskId: item?.taskId ?? run?.task_id ?? null, runId: ctx.runId ?? null,
    directiveId: run?.directive_id ?? null, nightId: run?.night_id ?? nightScopes.getStore() ?? null,
    data: {
      agent: ctx.agent, purpose: scope.purpose, provider: scope.provider, model: scope.model, outcome, tries: scope.calls,
      queue_ms: scope.queueMs, run_ms: Math.max(0, scope.latencyMs - scope.queueMs),
      cost_usd: Number(scope.costUsd.toFixed(6)), priced: scope.priced,
      // Whose fault a call that didn't end ok was (Slice 4a-2, ./faults.ts).
      ...(outcome !== 'ok' && fault ? { fault } : {}),
    },
  })
}

/** The time limit for one call to this model: its provider's own, x3, plus 15 s (Slice 4a-4). */
export function deadlineForRef(ref: Pick<ModelRef, 'provider'>): number {
  return (PROVIDER_TIMEOUT_MS[ref.provider] ?? 10 * 60_000) * 3 + 15_000
}

export function deadlineFor(ctx: CallContext): number {
  let provider = 'claude-code'
  try { provider = modelFor(ctx.agent).provider } catch { /* unknown agent: the longest */ }
  return (PROVIDER_TIMEOUT_MS[provider] ?? 10 * 60_000) * 3 + 15_000
}

/**
 * Runs one AI call under the caps. Nested guarded calls share the outer call's caps.
 * A budget on a call with no run (lib/llm enforces one only on a run) gets its own scope,
 * unless a task or report scope already holds it.
 */
export async function guarded<T>(ctx: CallContext, fn: (ctx: CallContext) => Promise<T>, opts: { deadlineMs?: number; model?: ModelRef; billed?: BilledHold | null; gate?: CallGate | null } = {}): Promise<T> {
  installCallCaps()
  // Every billed model the call can reach (./llm.ts works it out); a bare model is its only one.
  const hold = opts.billed !== undefined ? opts.billed : opts.model ? billedHold([[opts.model]]) : null
  const outer = scopes.getStore()
  if (outer) {
    const hit = firstSpendHit(ctx.agent)
    if (hit) throw hit
    // A nested call to another billed model holds its own estimate too, until it ends.
    const nested = hold ? reserveBilled(hold.usd) : null
    // A nested call for another seat: Turn off on that seat stops the outer call too, while it runs.
    const gate = opts.gate && !outer.gates.some(g => g.seat === opts.gate!.seat) ? opts.gate : null
    const untrack = gate ? gate.track(r => { if (!outer.controller.signal.aborted) outer.controller.abort(r) }) : null
    if (gate) outer.gates.push(gate)
    try {
      return await fn({ ...inItem(ctx), signal: outer.signal })
    } finally {
      releaseBilled(nested)
      if (gate) { outer.gates.splice(outer.gates.indexOf(gate), 1); untrack?.() }
    }
  }
  if (ctx.budgetUsd !== undefined && !ctx.runId && !currentSpendScopes().some(s => s.scope === 'run')) {
    return withSpend(spendScope({ scope: 'run', capUsd: ctx.budgetUsd }), () => guarded(ctx, fn, opts))
  }
  // After the budget branch: the run comes from the item scope only now (see inItem).
  ctx = inItem(ctx)
  if (await pauseCheck()) throw new CapReached('paused', PAUSED_MESSAGE)
  const hit = firstSpendHit(ctx.agent)
  if (hit) throw hit
  // A call that can reach a key that bills per call holds its estimate first (reservations, 4a-7).
  const reservation = hold ? reserveBilled(hold.usd) : null
  const controller = new AbortController()
  // Pause stops this call even mid-flight (lib/company/controls.ts pause -> stopAllCalls).
  const untrack = trackCall(() => { if (!controller.signal.aborted) controller.abort(new CapReached('paused', PAUSED_MESSAGE)) })
  const timer = setTimeout(() => controller.abort(new CapReached('minutes', 'This took longer than its time limit, so it was stopped.')), opts.deadlineMs ?? deadlineFor(ctx))
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, controller.signal]) : controller.signal
  const scope: Scope = { attempts: 0, controller, signal, queueMs: 0, latencyMs: 0, calls: 0, costUsd: 0, priced: true, purpose: null, provider: null, model: null, reservation, gates: opts.gate ? [opts.gate] : [], agent: ctx.agent ?? null, seat: ctx.agent ? seatOfCall(ctx.agent) : null, holds: [] }
  // Turn off (5a-5) stops this call even mid-flight, as Pause does, with why. In this process at
  // once (track); made in another process (a night run on its own), within about a second: while
  // the call runs, its seats are read again every second (one cached read a second per process).
  const untrackSeat = opts.gate ? opts.gate.track(r => { if (!controller.signal.aborted) controller.abort(r) }) : null
  const watch = opts.gate ? setInterval(() => {
    for (const g of scope.gates) {
      g.recheck().then(off => { if (off && !controller.signal.aborted) controller.abort(off) }, () => undefined)
    }
  }, 1000) : null
  watch?.unref?.()
  let outcome = 'ok'
  let fault: string | null = null
  try {
    return await scopes.run(scope, () => fn({ ...ctx, signal }))
  } catch (err) {
    // Turned off (5a-5), by this call's own seat or by the work it belongs to: the SeatOff itself
    // comes back, so every caller can end the work as cancelled. Nobody's fault.
    const off = [err, controller.signal.reason, ctx.signal?.reason].find(offByName)
    if (off) { outcome = 'seat_off'; throw off }
    // The founder's Stop (the parent signal) keeps its own error; a cap says which cap.
    const capped = !ctx.signal?.aborted && controller.signal.aborted && controller.signal.reason instanceof CapReached
    // V3 (6a review): the attempt that reached the seat's limit failed by itself: its real error,
    // not the limit, so the night logs it as failed with its own fault.
    if (capped && (controller.signal.reason as CapReached).scope === 'seat' && scope.failedAtCap !== undefined) {
      outcome = 'error'
      const { faultOf } = await import('./faults')
      fault = faultOf(scope.failedAtCap)
      throw scope.failedAtCap
    }
    outcome = ctx.signal?.aborted ? 'stopped' : capped ? `cap:${(controller.signal.reason as CapReached).cap}` : 'error'
    const { faultOf } = await import('./faults')
    fault = ctx.signal?.aborted ? 'stopped' : faultOf(capped ? controller.signal.reason : err)
    if (capped) throw controller.signal.reason
    throw err
  } finally {
    releaseBilled(reservation)
    // Any attempt still held (it ended without being recorded) gives its place back.
    for (const h of scope.holds.splice(0)) releaseAttempt(h)
    clearTimeout(timer)
    untrack()
    untrackSeat?.()
    if (watch) clearInterval(watch)
    await recordCallEvent(ctx, scope, outcome, fault).catch(() => {})
  }
}
