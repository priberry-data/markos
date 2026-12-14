// The full-size Test and small-model mode (Slice 4a-3).
//
// "Reply with: ready" says an AI answers; it says nothing about whether a model can return a
// seat-sized answer in the right shape. The full-size Test sends one real job: the task result
// shape every seat fills, under a CMO-sized system prompt, about a made-up product, so none of
// your own data goes to any AI. It runs like every other call (./llm): Pause refuses it, the
// provider's own time limit applies, and Keep everything on this computer refuses a cloud model.
//
// A model whose last Test failed, or needed lib/llm to repair or widen its answer (more than one
// attempt), is asked for simple answers: one artifact or one "can't do" per call, with every other
// field filled empty by code (D25). The founder can also ask for simple answers from a model under
// Advanced. Results live in ai-policy.json (./privacy.ts), beside the AI connections.
import { db } from '@/lib/db'
import { refToString, type AgentKey } from '@/lib/llm/models'
import type { ModelRef } from '@/lib/llm/types'
import type { ExecReport, ExecReportSmall, MorningBrief, MorningBriefSmall, TaskResult, TaskResultSmall } from '@/lib/engine/schemas'
import { TaskResultSchema } from '@/lib/engine/schemas'
import { systemFor } from '@/lib/engine/execs/roster'
import { nowIso, nowMs } from '@/lib/utils/clock'
import { effectiveModel, generateObject, type targetModel } from './llm'
import { CapReached } from './call'
import { FULL_SIZE_TEST } from './seat-of'
import { aiPolicy, updateAiPolicy, type ModelTest } from './privacy'

/** Said in a thread when a task was done in small-model mode. */
export const SIMPLE_ANSWERS = 'Simple answers: this model can’t hand work on'
/** Said in a brief written in small-model mode. */
export const NO_DECISIONS = 'Decisions need a larger model'
/** A small-model item whose answer was unusable twice (FINAL §5): Couldn't do it, the model's fault. */
export const UNUSABLE_TWICE = 'This model’s answers weren’t usable twice. Try a larger model in Settings.'
/** What the Test is for, on its llm_calls rows. */
// The gateway lets this purpose through while the seat is off (Slice 5a-5), so Turn it back on works.
export const TEST_PURPOSE = FULL_SIZE_TEST

/** A made-up product: the Test never sends the founder's data. */
export const TEST_PRODUCT = `PRODUCT (made up for a test; not a real product): Lumen Notes
What it is: a note-taking app for university students that turns lecture notes into flashcards.
Audience: first-year students. Price: free, with a $4 a month plan for unlimited decks.
Goals: 500 sign-ups this term. Channels tried: none yet.`

const TEST_TASK = 'Write a one-week launch plan for Lumen Notes: three posts for its first week, each ready to post, and one line on who to approach first. No numbers you were not given.'

export function testOf(ref: ModelRef): ModelTest | null {
  return aiPolicy().tests?.[refToString(ref)] ?? null
}

/** Ask this model for simple answers: its last Test failed or needed a second try, or the founder asked. */
export function smallModel(ref: ModelRef | null | undefined): boolean {
  if (!ref) return false
  const key = refToString(ref)
  const p = aiPolicy()
  if (p.simpleAnswers?.includes(key)) return true
  const t = p.tests?.[key]
  return !!t && (!t.ok || !t.firstTry)
}

/**
 * The job the Test sends: by default a CMO-sized one. A hired seat's Test before its first task
 * (Slice 7c-2, D107) sends a seat-sized one instead: its own instructions and its own first week,
 * about the same made-up product.
 */
export interface TestJob { agent: AgentKey; system: string; task: string }

/**
 * One full-size job to this model. Writes { at, seconds, ok, firstTry } to ai-policy.json and
 * returns it. A Paused MarkOS refuses it (CapReached 'paused' is thrown, nothing is written).
 * `job`: another job of the same size and shape (a hired seat's, 7c-2). `save: false` keeps the
 * result out of ai-policy.json's per-model tests (the caller keeps its own). `rethrow`: errors that
 * aren't the model's answer (a cap, a usage limit, a seat turned off), thrown rather than counted
 * as a failed Test.
 */
export async function fullSizeTest(ref: ModelRef, signal?: AbortSignal, o: { job?: TestJob; save?: boolean; rethrow?: (err: unknown) => boolean } = {}): Promise<ModelTest & { error?: string }> {
  const started = nowIso()
  const t0 = nowMs()
  let ok = false
  let error: string | undefined
  const job = o.job ?? { agent: 'cmo' as AgentKey, system: systemFor('cmo'), task: TEST_TASK }
  try {
    await generateObject({ agent: job.agent, signal }, {
      system: job.system,
      prompt: `${TEST_PRODUCT}\n\n## YOUR TASK\n${job.task}\n\nDeliver the result in the fixed shape. cannot_do: null.`,
      schema: TaskResultSchema,
      purpose: TEST_PURPOSE,
      model: ref,
    })
    ok = true
  } catch (err) {
    if (err instanceof CapReached && err.cap === 'paused') throw err
    if (o.rethrow?.(err)) throw err
    error = (err as Error).message
  }
  // Every attempt lib/llm made for this call: exactly one, answered, is a first-try answer.
  const { data: rows } = await db().from('llm_calls').select('status, latency_ms')
    .eq('purpose', TEST_PURPOSE).eq('provider', ref.provider).eq('model', ref.model).gte('created_at', started)
  const attempts = rows ?? []
  const firstTry = ok && attempts.length === 1 && attempts[0].status === 'ok'
  const ms = attempts.reduce((n, r) => n + Number(r.latency_ms ?? 0), 0) || nowMs() - t0
  const result: ModelTest = { at: nowIso(), seconds: Math.round(ms / 100) / 10, ok, firstTry }
  if (o.save !== false) updateAiPolicy({ tests: { ...(aiPolicy().tests ?? {}), [refToString(ref)]: result } })
  return error ? { ...result, error } : result
}

/** A whole task result from a small answer: every other field empty, never a hand-off. */
export function fromSmallTask(s: TaskResultSmall): TaskResult {
  return {
    summary: s.summary, deliverable: s.deliverable, findings: [], content_drafts: [], pipeline_adds: [],
    numbers_needed: [], handoffs: [], open_questions: [], cannot_do: s.cannot_do ?? null, decision: null,
  }
}

/** A task result that says the model's answers weren't usable twice. */
export function unusableTask(): TaskResult {
  return fromSmallTask({ summary: UNUSABLE_TWICE, deliverable: '', cannot_do: { reason: 'other', detail: UNUSABLE_TWICE } })
}

/** A whole report from a small answer: findings trimmed to 5 by code, no moves or hand-offs. */
export function fromSmallReport(s: ExecReportSmall): ExecReport {
  const findings = s.findings.map(f => f.trim()).filter(Boolean).slice(0, 5)
  return {
    headline: s.headline,
    done: [s.summary, ...findings].filter(Boolean).map(what => ({ what })),
    decisions_needed: [], risks: [], metrics: [], numbers_needed: [], insights: [], moves: [], handoffs: [], issues: [], next_24h: [],
  }
}

/** A whole brief from a small answer: no decisions (they need a larger model). */
export function fromSmallBrief(s: MorningBriefSmall): MorningBrief {
  return {
    headline: s.headline,
    the_one_thing: { product: null, focus: s.today_focus[0] ?? s.headline, why: NO_DECISIONS },
    moves: [],
    top_decisions: [],
    overnight: s.overnight.slice(0, 12).map(summary => ({ product: null, summary })),
    per_product: [],
    risks: [NO_DECISIONS],
    today_focus: s.today_focus.slice(0, 3),
  }
}

/** Whether this agent's call (main or shape tier) goes to a model that answers simply. */
export function answersSimply(agent: Parameters<typeof targetModel>[0], args: { tier?: 'main' | 'shape' } = {}): boolean {
  return smallModel(effectiveModel(agent, args))
}
