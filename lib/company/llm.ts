// The only way the company calls an AI: lib/llm's functions, each run under
// the caps in ./call. A test (tests/company/call.test.ts) fails if any file
// outside lib/llm and lib/company imports these from '@/lib/llm' directly.
//
// Slice 4a-1: before any call starts, the gateway checks what this computer allows. With Keep
// everything on this computer on (./privacy.ts) it refuses a web search, a file read, every
// research-then-shape and any model that isn't on this computer, with LocalOnlyRefused. The
// refusal comes before lib/llm is reached, so lib/llm can't lend a search to another AI either.
// searchModelFor and canReadFiles below answer "none" under the switch, so work that would have
// searched or read files carries on without them instead of failing on the refusal.
import * as llm from '@/lib/llm'
import type { CallContext } from '@/lib/llm'
import { modelFor, shapeModelFor, type AgentKey } from '@/lib/llm/models'
import type { ModelRef } from '@/lib/llm/types'
import { AsyncLocalStorage } from 'node:async_hooks'
import { billedHold, billedOff, billedRef, deadlineForRef, guarded } from './call'
import { LocalOnlyRefused, fallbackAllowed, onThisComputer } from './local'
import { keepEverythingLocal } from './privacy'
import { hiredModelFor, hiredModelOf, refuseIfSeatOff, seatGate, seatOfCall } from './seat-of'
import { currentItem } from './item-scope'
import { ENGINEER_KEY } from '@/lib/engine/schemas'
import { NO_NOTES_SEATS, notesBlock } from '@/lib/engine/execs/notes-digest'
import { MEMORY_CLOSED_SEATS, memoryBlock, type MemoryArg } from './memory'

export * from '@/lib/llm'

type CallKind = 'text' | 'object' | 'research'

// ---- the night's fallback (Slice 4a-4, F1) ------------------------------------------------
// When the Claude plan runs out at night and the founder turned the fallback on, every call made
// inside withFallback goes to one model on this computer. On globalThis, like the stores in
// ./call.ts: the night (which opens the scope) and the wrappers (which read it) must share one.
const fallbackShared = globalThis as { __markosFallback?: AsyncLocalStorage<ModelRef> }
const fallbackScope = (fallbackShared.__markosFallback ??= new AsyncLocalStorage<ModelRef>())

/** Runs fn with every AI call in it sent to `ref`, a model on this computer. */
export function withFallback<T>(ref: ModelRef, fn: () => Promise<T>): Promise<T> {
  return fallbackScope.run(ref, fn)
}

/** The fallback model the current code runs under, if any. */
export function currentFallback(): ModelRef | null {
  return fallbackScope.getStore() ?? null
}

/**
 * Inside the fallback, in this order: the model is checked again (an OLLAMA_HOST changed in the
 * night can't widen it); the web, files and research-then-shape are refused before any model is
 * set (lib/llm would otherwise lend a search, or skip the model it's given); then the model is
 * set over whatever the seat, the shape tier or the caller chose, so nothing reaches a billed key;
 * and the call gets the local model's own time limit.
 */
function inFallback<A extends CallArgs>(args: A, kind: CallKind, opts: { deadlineMs?: number }): { args: A; opts: { deadlineMs?: number } } {
  const ref = fallbackScope.getStore()
  if (!ref) return { args, opts }
  if (!fallbackAllowed(ref)) throw new LocalOnlyRefused('cloud', 'Your computer’s model isn’t on this computer any more')
  if (kind === 'research' || args.grounded) throw new LocalOnlyRefused('web', 'Needs the web: waits for your plan')
  if (args.readPaths?.length) throw new LocalOnlyRefused('files', 'Needs your files: waits for your plan')
  return { args: { ...args, model: ref }, opts: { ...opts, deadlineMs: opts.deadlineMs ?? deadlineForRef(ref) } }
}

interface CallArgs { grounded?: boolean; readPaths?: string[]; model?: ModelRef; tier?: 'main' | 'shape'; notes?: string; memory?: MemoryArg }

/**
 * Your notes folder's digest, passed as its own argument (6b-4), and a seat's applied lines of what
 * the team remembers (7c-4, D109): the gateway adds each to the prompt as its quoted block.
 */
type WithNotes = { notes?: string; memory?: MemoryArg }

// Tests only (round 3): a seat priced as if on another model, while every call still goes to the
// fake AI the tests force. Lets a test put one seat on a paid key (`fake:billed`) and see the $0
// cap refuse its work. Empty outside tests, so seatModel is modelFor.
const seatShared = globalThis as { __markosTestSeatModels?: Partial<Record<string, ModelRef>> }
export function setSeatModelsForTests(map: Partial<Record<string, ModelRef>> | null): void {
  if (!process.env.VITEST) throw new Error('setSeatModelsForTests is for tests only')
  seatShared.__markosTestSeatModels = map ?? undefined
}

/** The model a seat's calls are priced and allowed by: modelFor, or a test's stand-in. */
export function seatModel(agent: AgentKey): ModelRef {
  return seatShared.__markosTestSeatModels?.[agent] ?? modelFor(agent)
}

/**
 * The model a seat's own calls reach, outside any run (Turn it back on's Test, 7c fix): the same
 * order as targetModel inside that seat's runs. A test's stand-in, else the seat's own pick (a role
 * you added, 6a-2), else `fallback` (the AI Engineer's Claude Code default), else its AI key's model.
 */
export function seatOwnModel(seat: string, runsAs: AgentKey, fallback?: ModelRef | null): ModelRef {
  return seatShared.__markosTestSeatModels?.[runsAs] ?? hiredModelOf(seat) ?? fallback ?? modelFor(runsAs)
}

/** The model a call will reach, before lib/llm picks it (the same order lib/llm uses). */
export function targetModel(agent: AgentKey, args: CallArgs): ModelRef {
  const stand = seatShared.__markosTestSeatModels?.[agent]
  return args.model ?? stand ?? hiredModelFor(agent) ?? (args.tier === 'shape' ? shapeModelFor(agent) : modelFor(agent))
}

/**
 * A hired seat's own model (Slice 6a-2), set on the call so lib/llm uses it: inside that seat's
 * runs only (seatOfCall), for every call that isn't a web search with no model of its own (those
 * keep the search list of the AI key it runs as), the shaping step included. Outside a hired
 * seat's run, or with the seat on the team's AI, the call is unchanged.
 */
export function withHiredModel<A extends CallArgs>(agent: AgentKey, args: A): A {
  if (args.model || args.grounded) return args
  const hired = hiredModelFor(agent)
  return hired ? { ...args, model: hired } : args
}

/** The model a call will really reach: the night's fallback model when one is set (4a-4), else targetModel. */
export function effectiveModel(agent: AgentKey, args: CallArgs): ModelRef {
  return fallbackScope.getStore() ?? targetModel(agent, args)
}

/**
 * Every model a call can reach (S5): a web search with no model of its own goes to the first AI
 * that can search, and lib/llm moves down that list when one can't be used at all, so each of
 * them is reachable; otherwise the one model effectiveModel names.
 */
export function reachableModels(agent: AgentKey, args: CallArgs, kind: CallKind): ModelRef[] {
  const fallback = fallbackScope.getStore()
  if (fallback) return [fallback]
  if (kind === 'research' || (args.grounded && !args.model)) {
    const list = llm.searchCandidates(agent)
    return list.length ? list : [targetModel(agent, args)]
  }
  return [targetModel(agent, args)]
}

/** A call that would carry your notes where they never go (Slice 6b-4, D83). */
export class NotesRefused extends Error {
  override name = 'NotesRefused'
}

/**
 * Your notes (lib/engine/execs/notes-digest.ts) travel only as a call's own `notes` argument, and
 * this decides on that argument alone (review 6b): never a search of the prompt for the notes
 * heading, which a customer's email can contain too. A call with notes is refused with a web
 * search (grounded or research), with files to open (readPaths), for a Support, Community or
 * Recruiter call, and with a model off this computer while Keep everything on this computer is on.
 * Checked on every call.
 */
export function assertNotesAllowed(ctx: CallContext, args: unknown, kind: CallKind): void {
  const a = (args ?? {}) as { notes?: unknown; grounded?: boolean; readPaths?: string[] } & CallArgs
  if (typeof a.notes !== 'string' || !a.notes.trim()) return
  if (kind === 'research' || a.grounded) throw new NotesRefused('Your notes never go with a web search.')
  if (a.readPaths?.length) throw new NotesRefused('Your notes never go with a call that opens files.')
  const seat = seatOfCall(ctx.agent)
  if (seat && NO_NOTES_SEATS.has(seat)) throw new NotesRefused('Your notes never go to Support, Community or Recruiter.')
  if (keepEverythingLocal() && !onThisComputer(targetModel(ctx.agent, a))) throw new NotesRefused('Your notes stay on this computer: this call’s AI isn’t on it.')
}

/** A call that would carry what a seat remembers where it never goes (Slice 7c-4, D109). */
export class MemoryRefused extends Error {
  override name = 'MemoryRefused'
}

/**
 * What a seat remembers travels only as a call's own `memory` argument ({ seat, lines }), and this
 * decides on that argument alone, as for notes: refused with a web search (grounded or research),
 * with files to open (readPaths), for the Customer team, Support, Community, Recruiter or the AI
 * Engineer (MEMORY_CLOSED_SEATS, fix round 1: review N1), and for any call that isn't that seat's own (seatOfCall), so one seat's lines never reach another's prompt. An argument
 * of any other shape is refused too. Checked on every call.
 */
export function assertMemoryAllowed(ctx: CallContext, args: unknown, kind: CallKind): void {
  const a = (args ?? {}) as { memory?: unknown; grounded?: boolean; readPaths?: string[] }
  if (a.memory === undefined || a.memory === null) return
  const m = a.memory as Partial<MemoryArg>
  if (typeof m !== 'object' || typeof m.seat !== 'string' || typeof m.lines !== 'string') throw new MemoryRefused('What the team remembers goes only as its own lines.')
  if (!m.lines.trim()) return
  if (kind === 'research' || a.grounded) throw new MemoryRefused('What the team remembers never goes with a web search.')
  if (a.readPaths?.length) throw new MemoryRefused('What the team remembers never goes with a call that opens files.')
  const seat = seatOfCall(ctx.agent)
  if (MEMORY_CLOSED_SEATS.has(m.seat) || (seat && MEMORY_CLOSED_SEATS.has(seat))) throw new MemoryRefused('What the team remembers never goes to the Customer team, Support, Community, Recruiter or the AI Engineer.')
  if (seat !== m.seat) throw new MemoryRefused('A team member’s lines go only with its own calls.')
}

/** The args lib/llm gets: the notes and the seat's lines moved into the prompt as their quoted blocks, the arguments themselves gone. */
export function withNotesInPrompt<A extends { prompt?: unknown } & WithNotes>(args: A): Omit<A, 'notes' | 'memory'> {
  const { notes, memory, ...rest } = args
  const hasNotes = typeof notes === 'string' && !!notes.trim()
  const hasMemory = !!memory && typeof memory.lines === 'string' && !!memory.lines.trim()
  if (!hasNotes && !hasMemory) return rest
  if (typeof rest.prompt !== 'string') throw (hasNotes ? new NotesRefused('Your notes go in a written prompt only.') : new MemoryRefused('What the team remembers goes in a written prompt only.'))
  return { ...rest, prompt: [rest.prompt, hasNotes ? notesBlock(notes!) : null, hasMemory ? memoryBlock(memory!.lines) : null].filter(Boolean).join('\n\n') }
}

/** Throws LocalOnlyRefused when this computer's settings don't allow the call. */
export function assertAllowed(ctx: CallContext, args: CallArgs, kind: CallKind): void {
  assertNotesAllowed(ctx, args, kind)
  assertMemoryAllowed(ctx, args, kind)
  if (!keepEverythingLocal()) return
  if (kind === 'research' || args.grounded) throw new LocalOnlyRefused('web')
  if (args.readPaths?.length) throw new LocalOnlyRefused('files')
  if (!onThisComputer(targetModel(ctx.agent, args))) throw new LocalOnlyRefused('cloud')
}

/** The first AI that would do this agent's web searches, or null: always null while everything stays on this computer. */
export function searchModelFor(agent: AgentKey): ModelRef | null {
  if (keepEverythingLocal()) return null
  return llm.searchModelFor(agent)
}

/** Can this agent's model open files itself? Never while everything stays on this computer. */
export function canReadFiles(agent: AgentKey): boolean {
  if (keepEverythingLocal()) return false
  // A hired seat on its own model (6a-2): that model decides, by lib/llm's rule.
  const hired = hiredModelFor(agent)
  if (hired) return hired.provider === 'claude-code' || hired.provider === 'fake'
  return llm.canReadFiles(agent)
}

// Async, so a refusal is a rejected promise like any other failure, never a synchronous throw.

/** opts.deadlineMs: a shorter time limit than the provider's own (Settings → Test AI connection). */
/**
 * At $0 billed a night, a web search with no model of its own goes to the first AI on the list
 * that doesn't bill per call, instead of being refused because a paid key is also on the list
 * (review 4a). When every AI that can search bills, the call is refused as before.
 */
export function unbilledSearch<A extends { grounded?: boolean; model?: ModelRef }>(agent: AgentKey, args: A): A {
  if (!args.grounded || args.model || fallbackScope.getStore() || !billedOff()) return args
  const free = pinUnbilled(llm.searchCandidates(agent))
  return free ? { ...args, model: free } : args
}

/** The first AI on a search list that doesn't bill per call, when a billed one is on it; else null. */
export function pinUnbilled(list: ModelRef[]): ModelRef | null {
  if (!list.some(billedRef)) return null
  return list.find(m => !billedRef(m)) ?? null
}

/**
 * The AI Engineer makes no call through this gateway (7a-3, D90): its runner (lib/engineer/runner.ts)
 * is its only AI, so anything inside its item scope that reaches here is refused before it starts.
 */
export function assertNoGatewayCall(): void {
  if (currentItem()?.seat === ENGINEER_KEY) throw new Error('The AI Engineer makes no calls through MarkOS’s AI gateway; only its own runner starts its AI.')
}

export async function generateText(ctx: CallContext, args: Parameters<typeof llm.generateText>[1] & WithNotes, opts: { deadlineMs?: number } = {}) {
  assertNoGatewayCall()
  // Turn off (5a-5): a call for a seat that is off never starts, and one in flight stops (the gate:
  // Turn off aborts it, and every try, repair and limiter turn reads the seat again). Myra and the
  // full-size Test pass.
  await refuseIfSeatOff(ctx.agent, (args as { purpose?: string }).purpose)
  const f = inFallback(withHiredModel(ctx.agent, unbilledSearch(ctx.agent, args)), 'text', opts)
  assertAllowed(ctx, f.args, 'text')
  const sent = withNotesInPrompt(f.args)
  return guarded(ctx, c => llm.generateText(c, sent), { ...f.opts, billed: billedHold([reachableModels(ctx.agent, f.args, 'text')]), gate: seatGate(ctx.agent, (args as { purpose?: string }).purpose) })
}

export async function generateObject<T>(ctx: CallContext, args: Parameters<typeof llm.generateObject<T>>[1] & WithNotes, opts: { deadlineMs?: number } = {}) {
  assertNoGatewayCall()
  // Turn off (5a-5): a call for a seat that is off never starts, and one in flight stops (the gate:
  // Turn off aborts it, and every try, repair and limiter turn reads the seat again). Myra and the
  // full-size Test pass.
  await refuseIfSeatOff(ctx.agent, (args as { purpose?: string }).purpose)
  const f = inFallback(withHiredModel(ctx.agent, args), 'object', opts)
  assertAllowed(ctx, f.args, 'object')
  const sent = withNotesInPrompt(f.args)
  return guarded(ctx, c => llm.generateObject<T>(c, sent), { ...f.opts, billed: billedHold([reachableModels(ctx.agent, f.args, 'object')]), gate: seatGate(ctx.agent, (args as { purpose?: string }).purpose) })
}

export async function researchThenShape<T>(ctx: CallContext, args: Parameters<typeof llm.researchThenShape<T>>[1] & WithNotes) {
  assertNoGatewayCall()
  // Turn off (5a-5): a call for a seat that is off never starts, and one in flight stops (the gate:
  // Turn off aborts it, and every try, repair and limiter turn reads the seat again). Myra and the
  // full-size Test pass.
  await refuseIfSeatOff(ctx.agent, (args as { purpose?: string }).purpose)
  inFallback({}, 'research', {})
  // Notes, and what a seat remembers, never go with a web search: refused on the argument, whatever the prompts say.
  assertNotesAllowed(ctx, args, 'research')
  assertMemoryAllowed(ctx, args, 'research')
  assertAllowed(ctx, {}, 'research')
  // Two stages: the web search (any AI that can search), then the shape half on the shape tier.
  const billed = billedHold([reachableModels(ctx.agent, {}, 'research'), [targetModel(ctx.agent, { tier: 'shape' })]])
  // An empty `memory` argument passed the check above; it never reaches lib/llm either way.
  const sent = { ...args }
  delete sent.memory
  return guarded(ctx, c => llm.researchThenShape<T>(c, sent), { billed, gate: seatGate(ctx.agent, (args as { purpose?: string }).purpose) })
}
