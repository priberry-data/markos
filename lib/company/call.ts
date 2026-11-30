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
import { modelFor } from '@/lib/llm/models'
import { trackCall } from '@/lib/utils/jobs'
import { nowMs } from '@/lib/utils/clock'
import { priceUnknown } from './spend'

export const MAX_ATTEMPTS = 3

const PROVIDER_TIMEOUT_MS: Record<string, number> = {
  'claude-code': 10 * 60_000, gemini: 180_000, anthropic: 180_000, 'openai-compat': 600_000, ollama: 900_000, fake: 60_000,
}

export class CapReached extends Error {
  /**
   * cap: which limit. scope: whose limit — this one call, a task or report ('run'), or the
   * whole night ('night'). A night-scope cap ends the night; the others fail one step.
   */
  constructor(readonly cap: 'attempts' | 'minutes' | 'paused' | 'dollars', message: string, readonly scope: 'call' | 'run' | 'night' = 'call') {
    super(message)
    this.name = 'CapReached'
  }
}

// ---- spend scopes -------------------------------------------------------------------------

export interface SpendLimits {
  scope: 'run' | 'night'
  /** Dollars (API-equivalent) for everything inside. Unknown-price calls add nothing. */
  capUsd?: number
  /** Provider attempts for everything inside. */
  maxAttempts?: number
  /** Epoch ms after which no new attempt may start. */
  deadlineAt?: number
  /** What the founder reads when each cap is reached. */
  messages?: Partial<Record<'dollars' | 'attempts' | 'minutes', string>>
}

export interface SpendScope extends SpendLimits {
  spentUsd: number
  attempts: number
  /** Calls that answered with no price MarkOS can compute. */
  unknownCalls: number
}

/** A new scope. `start` carries what was already spent before it opened (a night re-syncs it). */
export function spendScope(limits: SpendLimits, start: Partial<Pick<SpendScope, 'spentUsd' | 'attempts' | 'unknownCalls'>> = {}): SpendScope {
  return { ...limits, spentUsd: start.spentUsd ?? 0, attempts: start.attempts ?? 0, unknownCalls: start.unknownCalls ?? 0 }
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

/** The cap this scope has reached, if any. */
export function spendCapHit(s: SpendScope, at = nowMs()): CapReached | null {
  const who = s.scope === 'night' ? 'Tonight’s' : 'This step’s'
  if (s.capUsd !== undefined && s.spentUsd >= s.capUsd) {
    return new CapReached('dollars', s.messages?.dollars ?? `${who} spend cap (${money(s.capUsd)} API-equivalent) was reached.`, s.scope)
  }
  if (s.maxAttempts !== undefined && s.attempts >= s.maxAttempts) {
    return new CapReached('attempts', s.messages?.attempts ?? `${who} cap of ${s.maxAttempts} AI calls was reached.`, s.scope)
  }
  if (s.deadlineAt !== undefined && at >= s.deadlineAt) {
    return new CapReached('minutes', s.messages?.minutes ?? `${who} time limit was reached.`, s.scope)
  }
  return null
}

function firstSpendHit(): CapReached | null {
  for (const s of currentSpendScopes()) {
    const hit = spendCapHit(s)
    if (hit) return hit
  }
  return null
}

interface Scope { attempts: number; controller: AbortController; signal: AbortSignal }
const scopes = new AsyncLocalStorage<Scope>()

// ---- the item scope (Slice 3a-2) ----------------------------------------------------------
// Which seat run the calls in here belong to. executeTask runs a task inside it, so every
// attempt's llm_calls.run_id points at the task's seat run, nested calls that build their own
// context (the Data team's queries) included. On globalThis, like the stores above.

export interface ItemScope { taskId: string | null; seat: string; runId: string }
const itemShared = globalThis as { __markosItemScopes?: AsyncLocalStorage<ItemScope> }
const itemScopes = (itemShared.__markosItemScopes ??= new AsyncLocalStorage<ItemScope>())

export function withItem<T>(scope: ItemScope, fn: () => Promise<T>): Promise<T> {
  return itemScopes.run(scope, fn)
}

export function currentItem(): ItemScope | null {
  return itemScopes.getStore() ?? null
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
export function countAttempt(row?: Pick<CallRecord, 'provider' | 'model' | 'cost_usd' | 'status'>) {
  const unknown = row ? priceUnknown(row) : false
  for (const s of currentSpendScopes()) {
    s.attempts++
    if (unknown) s.unknownCalls++
    else if (row) s.spentUsd += Number(row.cost_usd ?? 0)
  }
  const scope = scopes.getStore()
  if (!scope || scope.controller.signal.aborted) return
  scope.attempts++
  if (scope.attempts >= MAX_ATTEMPTS) {
    scope.controller.abort(new CapReached('attempts', `Stopped after ${MAX_ATTEMPTS} tries with the AI. Try again later, or check Settings → Your AI.`))
    return
  }
  const hit = firstSpendHit()
  if (hit) scope.controller.abort(hit)
}

let installed = false
/** Installs the attempt counter as lib/llm's recorder. Safe to call more than once. */
export function installCallCaps() {
  if (installed) return
  installed = true
  configureAccounting({ record: recordAttempt })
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
export async function guarded<T>(ctx: CallContext, fn: (ctx: CallContext) => Promise<T>, opts: { deadlineMs?: number } = {}): Promise<T> {
  installCallCaps()
  const outer = scopes.getStore()
  if (outer) {
    const hit = firstSpendHit()
    if (hit) throw hit
    return fn({ ...inItem(ctx), signal: outer.signal })
  }
  if (ctx.budgetUsd !== undefined && !ctx.runId && !currentSpendScopes().some(s => s.scope === 'run')) {
    return withSpend(spendScope({ scope: 'run', capUsd: ctx.budgetUsd }), () => guarded(ctx, fn, opts))
  }
  // After the budget branch: the run comes from the item scope only now (see inItem).
  ctx = inItem(ctx)
  if (await pauseCheck()) throw new CapReached('paused', PAUSED_MESSAGE)
  const hit = firstSpendHit()
  if (hit) throw hit
  const controller = new AbortController()
  // Pause stops this call even mid-flight (lib/company/controls.ts pause -> stopAllCalls).
  const untrack = trackCall(() => { if (!controller.signal.aborted) controller.abort(new CapReached('paused', PAUSED_MESSAGE)) })
  const timer = setTimeout(() => controller.abort(new CapReached('minutes', 'This took longer than its time limit, so it was stopped.')), opts.deadlineMs ?? deadlineFor(ctx))
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, controller.signal]) : controller.signal
  try {
    return await scopes.run({ attempts: 0, controller, signal }, () => fn({ ...ctx, signal }))
  } catch (err) {
    // The founder's Stop (the parent signal) keeps its own error; a cap says which cap.
    if (!ctx.signal?.aborted && controller.signal.aborted && controller.signal.reason instanceof CapReached) throw controller.signal.reason
    throw err
  } finally {
    clearTimeout(timer)
    untrack()
  }
}
