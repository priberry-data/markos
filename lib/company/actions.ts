// The seven actions (Slice 5a-1, F5, D34): what a seat's work can do, as the code's one contract.
//
// The wire stays flat (TaskResultSchema in lib/engine/schemas.ts): a provider never sees a union,
// which would be sent as oneOf. toActions() turns a flat result into this list on our side, in a
// fixed order, and the one applier (applyActions in lib/engine/execs/tasks.ts) applies it.
//   createChild      a hand-off to another seat (handoffs)
//   postFinding      a finding with its source (findings)
//   attachArtifact   the deliverable, a draft for Review, or a pipeline row with its pitch
//   submit           the summary
//   cannotDo         the task couldn't be done (cannot_do)
//   requestDecision  a decision for you: the seat's `decision`, else the first open question
//                    with no options (today's question card)
//   verdict          the Checker's (5a-2), never written by a task
//
// actionKey() returns today's exactly-once key strings (4b-1, departures-4b item 6): a replay
// after an upgrade matches the rows the earlier version kept, so nothing is made twice.
import { z } from 'zod'
import { EXEC_KEYS, PLATFORMS, type TaskResult } from '@/lib/engine/schemas'

const draft = z.object({ platform: z.enum(PLATFORMS), title: z.string(), body: z.string() })
const pipelineRow = z.object({
  kind: z.enum(['company', 'college', 'partner', 'community', 'candidate_source']),
  name: z.string(),
  website: z.string().nullable(),
  why_fit: z.string(),
  contact: z.string().nullable(),
  source: z.string().nullable(),
  pitch_subject: z.string().nullable(),
  pitch_body: z.string().nullable(),
})

export const IssueSchema = z.object({ what: z.string(), severity: z.enum(['block', 'flag']) })
export type Issue = z.infer<typeof IssueSchema>

// A plain union: attachArtifact has three shapes under one kind, which a discriminated union refuses.
export const ActionSchema = z.union([
  z.object({ kind: z.literal('createChild'), to: z.enum(EXEC_KEYS), task: z.string(), why: z.string() }),
  z.object({ kind: z.literal('postFinding'), point: z.string(), source: z.string().nullable() }),
  z.object({ kind: z.literal('attachArtifact'), artifact: z.literal('deliverable'), text: z.string() }),
  z.object({ kind: z.literal('attachArtifact'), artifact: z.literal('draft'), draft }),
  z.object({ kind: z.literal('attachArtifact'), artifact: z.literal('pipeline'), row: pipelineRow }),
  z.object({ kind: z.literal('submit'), summary: z.string() }),
  z.object({ kind: z.literal('cannotDo'), reason: z.enum(['needs_access', 'write_code', 'policy', 'no_data', 'other']), detail: z.string() }),
  z.object({
    kind: z.literal('requestDecision'),
    question: z.string(),
    options: z.array(z.string()).max(4),
    recommendation: z.number().int().nullable(),
    door: z.enum(['two_way', 'one_way']),
  }),
  z.object({
    kind: z.literal('verdict'),
    draft: z.string(),
    state: z.enum(['passed', 'flagged', 'code_failed', 'not_checked']),
    issues: z.array(IssueSchema),
    by: z.enum(['same_ai', 'second_ai']).nullable(),
  }),
])
export type Action = z.infer<typeof ActionSchema>
export type ActionKind = Action['kind']

/** The seven kinds, in the order toActions() lists them. */
export const ACTION_KINDS = ['createChild', 'postFinding', 'attachArtifact', 'submit', 'cannotDo', 'requestDecision', 'verdict'] as const satisfies readonly ActionKind[]

/**
 * A flat task result as actions, in a fixed order: hand-offs, findings, the deliverable, drafts,
 * pipeline rows, the summary, can't-do, then one decision. Pure. Every action is validated, and
 * one that doesn't fit the contract is left out. A task never writes a verdict.
 * `decision` wins over open questions; with none, the first open question becomes a decision
 * with no options (today's question card).
 */
export function toActions(r: TaskResult): Action[] {
  const out: unknown[] = []
  for (const h of r.handoffs ?? []) out.push({ kind: 'createChild', to: h.to, task: h.task, why: h.why })
  for (const f of r.findings ?? []) out.push({ kind: 'postFinding', point: f.point, source: f.source ?? null })
  if (r.deliverable?.trim()) out.push({ kind: 'attachArtifact', artifact: 'deliverable', text: r.deliverable })
  for (const d of r.content_drafts ?? []) out.push({ kind: 'attachArtifact', artifact: 'draft', draft: { platform: d.platform, title: d.title, body: d.body } })
  for (const p of r.pipeline_adds ?? []) out.push({ kind: 'attachArtifact', artifact: 'pipeline', row: p })
  if (r.summary?.trim()) out.push({ kind: 'submit', summary: r.summary })
  if (r.cannot_do) out.push({ kind: 'cannotDo', reason: r.cannot_do.reason, detail: r.cannot_do.detail })
  const decision = decisionOf(r)
  if (decision) out.push(decision)
  return out.flatMap(a => {
    const ok = ActionSchema.safeParse(a)
    return ok.success ? [ok.data] : []
  })
}

/** The one decision a result brings: the seat's own (options trimmed to 2-4), else the first open question. */
function decisionOf(r: TaskResult): Action | null {
  const d = r.decision
  if (d && d.question?.trim()) {
    const options = fixDecisionOptions(d.options)
    // Fewer than two real choices: a question only, answered in your own words.
    const rec = options.length && typeof d.recommendation === 'number' && d.recommendation >= 0 && d.recommendation < options.length ? d.recommendation : null
    return { kind: 'requestDecision', question: d.question.trim(), options, recommendation: options.length ? rec : null, door: d.one_way ? 'one_way' : 'two_way' }
  }
  const q = (r.open_questions ?? []).find(x => typeof x === 'string' && x.trim())
  return q ? { kind: 'requestDecision', question: q.trim(), options: [], recommendation: null, door: 'two_way' } : null
}

/** 2 to 4 distinct, non-empty choices, each at most 200 characters; fewer than 2 gives none. */
export function fixDecisionOptions(options: unknown): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const o of Array.isArray(options) ? options : []) {
    const t = typeof o === 'string' ? o.replace(/\s+/g, ' ').trim().slice(0, 200) : ''
    if (!t || seen.has(t.toLowerCase())) continue
    seen.add(t.toLowerCase())
    out.push(t)
    if (out.length === 4) break
  }
  return out.length >= 2 ? out : []
}

/** A door the model may only tighten: a code-set one_way stays one_way. */
export const tightenDoor = (code: 'two_way' | 'one_way', model: 'two_way' | 'one_way'): 'two_way' | 'one_way' =>
  code === 'one_way' || model === 'one_way' ? 'one_way' : 'two_way'

/** The kind segment of an exactly-once key (4b-1): today's strings, unchanged. */
export function keySegment(a: Action): 'handoff' | 'draft' | 'pipeline' | null {
  if (a.kind === 'createChild') return 'handoff'
  if (a.kind === 'attachArtifact' && a.artifact === 'draft') return 'draft'
  if (a.kind === 'attachArtifact' && a.artifact === 'pipeline') return 'pipeline'
  return null
}

/**
 * The exactly-once key of the action that is the i-th of its own segment, byte for byte as 4b
 * wrote it: `task:<id>:<seat>:handoff:0`, `…:draft:1`, `…:pipeline:2`. Null for actions that keep
 * no row of their own.
 */
export function actionKey(keyBase: string, a: Action, i: number): string | null {
  const seg = keySegment(a)
  return seg ? segmentKey(keyBase, seg, i) : null
}

/** The one place the key string is built (queueHandoffs uses it for the hand-offs it passes on). */
export const segmentKey = (keyBase: string, seg: 'handoff' | 'draft' | 'pipeline', i: number) => `${keyBase}:${seg}:${i}`

/** The actions of one kind (and artifact), in order, so each one's index is its place in that kind. */
export function ofSegment(actions: Action[], seg: 'handoff' | 'draft' | 'pipeline'): Action[] {
  return actions.filter(a => keySegment(a) === seg)
}

/** The event data an applied action records (kind 'action'): its kind and place, never its text. */
export function actionEventData(a: Action, index: number): Record<string, unknown> {
  return { action: a.kind, ...(a.kind === 'attachArtifact' ? { artifact: a.artifact } : {}), index }
}
