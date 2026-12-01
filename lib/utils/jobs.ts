// In-process background job runner.
//
// MarkOS runs locally, so there is no serverless execution cap and no need for
// a distributed queue. A job is an async function that outlives the HTTP
// response that started it. Each job gets an AbortSignal, so Stop actually
// stops it: the signal reaches every in-flight AI call.

interface Job {
  promise: Promise<unknown>
  controller: AbortController
}

const running = new Map<string, Job>()

/**
 * Jobs that may start while Paused: founder diagnostics (ids starting 'diagnostic:'). Today
 * Settings > Test AI runs inside its request, not as a job, so nothing uses this yet.
 */
export const DIAGNOSTIC_PREFIX = 'diagnostic:'

/** Pause stops new work: startJob throws this. Routes answer 423. */
export class PausedError extends Error {
  readonly status = 423
  constructor(message = 'Paused · Resume to run this') {
    super(message)
    this.name = 'PausedError'
  }
}

/**
 * Start `fn` in the background, keyed by `id` (normally an agent_runs row id).
 * Returns immediately. If a job with the same id is already in flight, the
 * existing one is returned and `fn` is not started again.
 *
 * While Paused it throws PausedError, unless the job is a founder diagnostic or the caller
 * passes allowWhilePaused (the night does, once it runs its small Pause version). Callers
 * should check Pause (assertNotPaused in lib/company/controls.ts) before writing a row for
 * the work, so a refusal never leaves a run stuck at "running".
 */
export function startJob(id: string, fn: (signal: AbortSignal) => Promise<unknown>, opts: { allowWhilePaused?: boolean } = {}): Promise<unknown> {
  const existing = running.get(id)
  if (existing) return existing.promise
  if (pausedFlag() && !opts.allowWhilePaused && !id.startsWith(DIAGNOSTIC_PREFIX)) throw new PausedError()

  const controller = new AbortController()
  const promise = fn(controller.signal)
    .catch(err => {
      // The engine records failure on the run row itself; this is the
      // last-resort net so an unhandled rejection can't take the server down.
      if (!controller.signal.aborted) console.error(`[job ${id}] failed:`, err)
    })
    .finally(() => {
      running.delete(id)
    })

  running.set(id, { promise, controller })
  return promise
}

/**
 * Abort a running job. Returns false if no such job is running. `reason` may be a typed error (a
 * lost lease, a pre-empt), so the job can tell why it was stopped from its signal's reason.
 */
export function cancelJob(id: string, reason: string | Error = 'Cancelled by you'): boolean {
  const job = running.get(id)
  if (!job) return false
  job.controller.abort(typeof reason === 'string' ? new Error(reason) : reason)
  return true
}

/** Pause: abort every running job except founder diagnostics. Returns the ids it stopped. */
export function cancelAllJobs(reason = 'Paused by you'): string[] {
  const stopped: string[] = []
  for (const [id, job] of running) {
    if (id.startsWith(DIAGNOSTIC_PREFIX)) continue
    job.controller.abort(new Error(reason))
    stopped.push(id)
  }
  return stopped
}

/** The in-flight job's promise (it settles after the job is gone from the list), or null. */
export function jobPromise(id: string): Promise<unknown> | null {
  return running.get(id)?.promise ?? null
}

/** Whether a job with this id is currently in flight in this process. */
export function isJobRunning(id: string): boolean {
  return running.has(id)
}

/** Ids of all in-flight jobs — useful for debugging a stuck run. */
export function runningJobIds(): string[] {
  return [...running.keys()]
}

// ---- Pause ---------------------------------------------------------------------------------
// startJob is synchronous and Pause lives in the database, so the server keeps an in-process
// copy: filled at boot (lib/company/boot.ts) and on every read or change of the controls
// (lib/company/controls.ts). On globalThis, because instrumentation and the routes can load
// separate copies of this module.
const flag = globalThis as { __markosPaused?: boolean }

export function setPausedFlag(paused: boolean): void {
  flag.__markosPaused = paused
}

export function pausedFlag(): boolean {
  return flag.__markosPaused === true
}

// ---- AI calls in flight ----------------------------------------------------------------------
// Pause must stop every model call, including ones made inside a request rather than a job
// (a refine, a chat answer, a meeting reply). Each guarded call (lib/company/call.ts) registers
// how to stop itself here while it runs; Pause calls them all. On globalThis for the same reason
// as the flag above.
const calls = globalThis as { __markosGuardedCalls?: Set<() => void> }
const inFlight = () => (calls.__markosGuardedCalls ??= new Set())

/** Registers a running AI call's stop function. Returns the function that unregisters it. */
export function trackCall(stop: () => void): () => void {
  inFlight().add(stop)
  return () => { inFlight().delete(stop) }
}

/** Pause: stop every AI call in flight in this process. Returns how many it stopped. */
export function stopAllCalls(): number {
  const all = [...inFlight()]
  for (const stop of all) stop()
  return all.length
}
