import { z } from 'zod'
import { db } from '@/lib/db'
import { CHARTER } from '../charter'
import { generateObject } from '@/lib/company/llm'
import { assertNotPaused } from '@/lib/company/controls'
import { shown } from '@/lib/company/marks'
import { routeAsk, submitAsk, type AskOrigin, type PastedRange } from '@/lib/company/router'
import { pendingCounts } from '../status'
import { MorningBriefSchema, MorningBriefSmallSchema, EXEC_KEYS, takesTasks, type ExecKey, type TeamKey, type MorningBrief } from '../schemas'
import { answersSimply, fromSmallBrief } from '@/lib/company/ai-test'
import { applyModelSettings, portfolio, renderPortfolio } from './context'
import { analyse, renderAnalytics } from './analytics'
import { CHIEF_OF_STAFF_RULES, EXECS } from './roster'
import { skillsPrompt } from './skills'
import { dispatchTask } from './tasks'
import { recordNote } from '@/lib/company/events'
import { nowIso, nowMs } from '@/lib/utils/clock'
import { cancelJob, jobPromise } from '@/lib/utils/jobs'
import { setStatus, type ItemStatus } from '@/lib/company/work'
import { refFor, sourceIds, type SourceMap } from '@/lib/company/brief-sources'
import type { CleanDecision } from '@/lib/company/decisions'
import { seatName } from '@/lib/ui/seats'

// The Chief of Staff passes every ask on (lib/company/router.ts: one router, in any language)
// and writes the morning brief. The routing is shown so the founder can see (and change) who
// got what.

/**
 * One ask, through the one router. Kept for callers that predate submitAsk: `origin` is
 * required (who asked), with no default.
 */
export async function submitDirective(text: string, targetExec: ExecKey | null | undefined, opts: { origin: AskOrigin; tainted?: boolean; threadId?: string | null }): Promise<string> {
  return submitAsk({ text, origin: opts.origin, exec: targetExec ?? null, tainted: opts.tainted, threadId: opts.threadId ?? null })
}

/** Thrown when an answer arrives for an ask that isn't waiting for one. */
export class NotWaitingError extends Error {}

/**
 * Your answer to an ask your Chief of Staff couldn't route without one (status needs_clarity).
 * It goes out as a new ask in the same thread, carrying the first ask and the question, so the
 * routing sees all three; the first ask is then settled ('clarified') and leaves Needs you. A
 * marked first ask makes a marked answer.
 */
export async function answerAsk(parentId: string, text: string, targetExec?: TeamKey | null, pasted: readonly PastedRange[] = []): Promise<string> {
  const answer = text.trim()
  if (!answer) throw new Error('Write your answer first')
  const { data: parent } = await db().from('directives').select('id, text, clarify, status, tainted, pasted, target_exec, origin, own_words').eq('id', parentId).maybeSingle()
  if (!parent || parent.status !== 'needs_clarity') throw new NotWaitingError('That ask isn’t waiting for your answer any more')
  const first = String(parent.text)
  const short = first.length > 500 ? `${first.slice(0, 497)}…` : first
  const exec = targetExec ?? (takesTasks(parent.target_exec as string) ? parent.target_exec as TeamKey : null)
  const lead = `About my earlier ask “${short}” (you asked: “${parent.clarify ?? ''}”): `
  const full = `${lead}${answer}`
  // A pasted answer is marked as pasted: one range over the whole answer (it sits inside
  // code-written words, so its own ranges would shift). An answer to a pasted ask quotes it, so
  // all of it is. An answer to an ask from a customer's words stays marked as a customer's.
  const parentPasted = parent.tainted === true && Array.isArray(parent.pasted) && parent.pasted.length > 0
  const ranges: PastedRange[] = parentPasted ? [{ start: 0, end: full.length }]
    : pasted.length ? [{ start: lead.length, end: full.length }] : []
  const id = await submitAsk({
    text: full, pasted: ranges,
    origin: 'founder', exec, threadId: parentId, tainted: parent.tainted === true || ranges.length > 0,
    // Only your answer can name a role for a hire card: the first ask was read when you sent it,
    // and the question is Myra's model-written words (6a review).
    roleWords: answer,
    // What the AI Engineer may take as your instruction (review 7b-2, S8): your first ask when you
    // typed it, then your answer; never Myra's question.
    ownWords: parent.origin === 'founder' && !parent.tainted ? `${String(parent.own_words ?? parent.text)}\n${answer}` : answer,
  })
  // The question is answered: its decision (lib/company/decisions.ts) and the first ask settle.
  const { answer: answerDecision, clarifyFor } = await import('@/lib/company/decisions')
  const decision = await clarifyFor(parentId)
  if (decision) await answerDecision(decision.id, 'edit', { directiveId: id })
  await db().from('directives').update({ status: 'clarified' }).eq('id', parentId).eq('status', 'needs_clarity')
  return id
}

/** The job behind every ask (`directive:<id>`): the one router. */
export async function routeDirective(id: string, signal?: AbortSignal) {
  return routeAsk(id, signal)
}

/** Move a task to another exec (the founder dragged the chip). Re-runs it if it hadn't finished. */
export async function rerouteTask(taskId: string, exec: TeamKey) {
  // Refused before anything changes: the task keeps its result while Paused.
  await assertNotPaused()
  const { data: task } = await db().from('tasks').select('status').eq('id', taskId).single()
  if (!task) throw new Error('Task not found')
  // A finished result is never wiped by a misclick; anything else goes back in the queue.
  if (task.status === 'done') throw new Error('This is already done. Ask again to give it to someone else.')
  if (task.status === 'rejected') throw new Error('This can’t be moved.')
  const { taskSeats, isTaskSeat } = await import('@/lib/company/seats')
  if (!isTaskSeat(await taskSeats(), exec)) throw new Error('That seat isn’t taking work.')
  const moved = await setStatus(taskId, task.status as ItemStatus, 'queued', {
    by: 'reroute', patch: { exec, result: null, result_summary: null, error_message: null, started_at: null, finished_at: null, outcome: null, cannot_do_reason: null },
  })
  if (!moved) throw new Error('It changed while you were moving it. Try again.')
  // A run still going for the old seat is stopped: it can't keep anything (the row is queued,
  // so its review step and its finish both fail), and the move starts once it has settled
  // (startJob would otherwise hand back the old job, leaving the task queued till the night).
  const key = `task:${taskId}`
  const old = jobPromise(key)
  if (!old) { dispatchTask(taskId); return }
  cancelJob(key, 'Moved to another seat')
  void old.finally(() => { try { dispatchTask(taskId) } catch { /* paused meanwhile: it stays queued */ } })
}

// ── the morning brief ───────────────────────────────────────────────────────

export async function writeBrief(nightId: string, signal?: AbortSignal): Promise<MorningBrief> {
  const supabase = db()
  await applyModelSettings()
  const products = await portfolio()
  const name = new Map(products.map(p => [p.id, p.name]))
  const { data: founderTodos } = await supabase.from('tasks').select('id, task, due').eq('exec', 'founder').eq('status', 'queued').order('due')
  const { renderGoals } = await import('./goals')
  // Every input line gets an id (5a-3, A13): a decision names the one it follows from.
  const ids = sourceIds()
  const goalsText = await renderGoals(null, { tag: g => ids.add('goal', { row: g.id, label: `the goal “${clip(g.title)}”`, marked: false }) })
  const { data: intakes } = await supabase.from('products').select('name, intake').eq('status', 'active')
  const conflictText = (intakes ?? []).flatMap(p => ((p.intake as { conflicts?: Array<{ topic: string; values: string[] }> } | null)?.conflicts ?? [])
    .map(c => `- ${p.name} · ${c.topic}: ${c.values.join(' VS ')}`)).join('\n')
  const since = new Date(nowMs() - 36 * 3600_000).toISOString()
  const [{ data: reports }, { data: night }, { data: tasks }, { count: markedIssues }] = await Promise.all([
    supabase.from('exec_reports').select('id, exec, product_id, report, used_notes').eq('night_id', nightId),
    supabase.from('nights').select('log, paused_reason, started_at').eq('id', nightId).single(),
    supabase.from('tasks').select('id, directive_id, exec, product_id, task, status, result_summary, error_message, tainted, taint_kind').gte('created_at', since),
    supabase.from('issues').select('id', { count: 'exact', head: true }).eq('tainted', true).gte('created_at', since),
  ])
  const waiting = await Promise.all(products.map(async p => `- ${p.name}: ${JSON.stringify(await pendingCounts(p.id))}`))
  // The scoreboard: the whole portfolio, then each product, counted by code.
  const [whole, ...each] = await Promise.all([analyse(null), ...products.map(p => analyse(p.id))])
  const scoreboard = [`### Portfolio\n${renderAnalytics(whole)}`, ...products.map((p, i) => `### ${p.name}\n${renderAnalytics(each[i])}`)].join('\n\n')

  const where = (pid: unknown) => (pid ? name.get(pid as string) ?? 'a product' : 'all products')
  // A report that read your notes carries a light label only (review 6b round 2): its words show.
  const reportIds = (reports ?? []).map(r => ids.add('report', { row: String(r.id), label: `${who(r.exec)}’s report on ${where(r.product_id)}${r.used_notes === true ? ` (${USED_NOTES})` : ''}`, seat: String(r.exec), marked: reportMarked(r) }))
  const taskIds = (tasks ?? []).map(t => ids.add('task', {
    row: String(t.id), seat: String(t.exec), directive: (t.directive_id as string | null) ?? null, marked: t.tainted === true,
    // A marked task's words never reach a label either: the card shows this line.
    label: t.tainted === true ? `a task for ${who(t.exec)} ${markedWhy(t.taint_kind)}` : `${who(t.exec)}’s task “${clip(String(t.task))}”`,
  }))
  const todoIds = (founderTodos ?? []).map(t => ids.add('todo', { row: String(t.id), label: `your to-do “${clip(String(t.task))}”`, marked: false }))
  const reportText = (reports ?? []).map((r, i) =>
    `[${reportIds[i]}] ### ${EXECS[r.exec as ExecKey]?.title ?? r.exec} · ${r.product_id ? name.get(r.product_id) : 'portfolio'}\n${JSON.stringify(r.report)}`,
  ).join('\n\n')

  const briefSystem = `${CHARTER}\n\nYou are the founder's Chief of Staff writing the morning brief. It is the first thing they read.
${skillsPrompt('chief_of_staff')}

- Lead with what needs them: decisions, approvals, numbers only they have.
- Pick THE ONE THING for the portfolio today, from the evidence.
- Pick the three decisions that matter most across all products. Fewer is fine.
- Gather the execs' moves into the company's next moves: deduplicated, conflicts resolved, most important first.
- Be concrete: product names, counts, what exactly is waiting. No filler, no praise.
- If the night was cut short or something failed, say so first.
- Every input line starts with an id like [R1], [T1], [G1] or [F1]. Give each decision's source as the id of the one input it follows from, or null.
${CHIEF_OF_STAFF_RULES}`
  const briefPrompt = `PRODUCTS:\n${renderPortfolio(products)}

NIGHT LOG:\n${JSON.stringify(night?.log ?? [])}
${night?.paused_reason ? `THE NIGHT WAS CUT SHORT: ${night.paused_reason}` : ''}

ANALYTICS (counted by code):\n${scoreboard}

WAITING FOR THE FOUNDER'S APPROVAL (counts):\n${waiting.join('\n')}

CONTRADICTIONS IN THE PRODUCTS' OWN FILES (only the founder can settle these — raise the important ones as decisions):\n${conflictText || '- none'}

${goalsText || 'THE COMPANY HAS NO GOALS YET — say so, and point the founder to confirm the drafted ones.'}
(Measure the night against these goals: what moved each one, what didn't.)

THE FOUNDER'S OWN TO-DOS:\n${(founderTodos ?? []).map((t, i) => `- [${todoIds[i]}] ${t.task}${t.due ? ` (due ${t.due}${String(t.due) < nowIso().slice(0, 10) ? ', OVERDUE' : ''})` : ''}`).join('\n') || '- none'}

TASKS IN THE LAST DAY:\n${(tasks ?? []).map((t, i) => `[${taskIds[i]}] ${t.tainted
      // A marked task's words stay out of the brief, whose decisions the founder can approve in one click.
      ? `${t.exec} · ${t.product_id ? name.get(t.product_id) : 'portfolio'} · ${t.status}: ${shown('', true, t.taint_kind as string | null)}`
      : `${t.exec} · ${t.product_id ? name.get(t.product_id) : 'portfolio'} · ${t.status}: ${t.task}${t.result_summary ? ` → ${t.result_summary}` : ''}${t.error_message ? ` (${t.error_message})` : ''}`}`).map(l => `- ${l}`).join('\n') || '- none'}

EXEC REPORTS:\n${reportText || '(none were written)'}`
  // Small-model mode (Slice 4a-3, D25): headline, overnight and today's focus; no decisions.
  const brief: MorningBrief = answersSimply('chief_of_staff')
    ? fromSmallBrief((await generateObject({ agent: 'chief_of_staff', signal }, { system: briefSystem, prompt: `${briefPrompt}\n\nAnswer with headline, overnight and today_focus only.`, schema: MorningBriefSmallSchema, purpose: 'brief' })).data)
    : (await generateObject({ agent: 'chief_of_staff', signal }, { system: briefSystem, prompt: briefPrompt, schema: MorningBriefSchema, purpose: 'brief' })).data

  await recordNote({ seat: 'chief_of_staff', about: 'report', nightId, text: `Morning brief is ready: ${brief.headline}` })
  const { error } = await supabase.from('nights').update({ brief, analytics: { portfolio: whole, products: products.map((p, i) => ({ name: p.name, ...each[i] })) } }).eq('id', nightId)
  if (error) throw new Error(`Could not save the brief: ${error.message}`)
  // Its decisions become rows in Needs you (lib/company/decisions.ts). The Customer team's
  // reports can't be told apart row by row, so if a marked task, a marked issue or a cx report
  // fed this brief, every decision in it is marked (assumption A13). A failure here never costs
  // the founder the brief they already have.
  const tainted = briefFedByMarked({ tasks: tasks ?? [], reports: reports ?? [], markedIssues: markedIssues ?? 0 })
  // On a marked night, one more call made only from clean inputs can bring decisions with
  // one-click Approve (5a-3, A13). A refusal, an error or a cap: none, as before.
  let clean: CleanDecision[] = []
  if (tainted && !answersSimply('chief_of_staff')) {
    clean = await cleanDecisions({
      reports: (reports ?? []).filter(r => !reportMarked(r)),
      tasks: (tasks ?? []).filter(t => t.tainted !== true),
      todos: founderTodos ?? [], products: products.map(p => p.name), name, renderGoals,
    }, signal).catch(err => {
      if (signal?.aborted) throw err
      console.error('[brief] no clean decisions tonight:', (err as Error).message)
      return []
    })
  }
  try {
    const { recordBriefDecisions } = await import('@/lib/company/decisions')
    await recordBriefDecisions(nightId, brief, { tainted, sources: ids.map, clean })
  } catch (err) {
    console.error('[brief] could not record its decisions:', (err as Error).message)
  }
  return brief
}

const clip = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s)
const who = (exec: unknown) => seatName(String(exec)) ?? String(exec)

const CleanDecisionsSchema = z.object({
  decisions: z.array(z.object({
    question: z.string(),
    recommendation: z.string(),
    exec: z.enum(EXEC_KEYS),
    product: z.string().nullable(),
    source: z.string().nullable().describe('The [id] of the one input this decision follows from'),
  })).describe('At most three, most important first. None is fine.'),
})

interface CleanInputs {
  reports: Array<{ id: unknown; exec: unknown; product_id: unknown; report: unknown }>
  tasks: Array<{ id: unknown; directive_id?: unknown; exec: unknown; product_id: unknown; task: unknown; status: unknown; result_summary?: unknown }>
  todos: Array<{ id: unknown; task: unknown; due?: unknown }>
  products: string[]
  name: Map<unknown, string>
  renderGoals: (productId: string | null, opts: { tag?: (g: { id: string; title: string }) => string }) => Promise<string>
}

/**
 * The clean decisions call (5a-3): one tool-less call as the Chief of Staff, built only from
 * inputs no customer's words or pasted text reached (no Customer team report, no marked task, not
 * even a placeholder for one). It has its own ids, and code keeps a decision only when its source
 * is one of them. The kept ones are recorded unmarked.
 */
export async function cleanDecisions(input: CleanInputs, signal?: AbortSignal): Promise<CleanDecision[]> {
  const ids = sourceIds()
  const where = (pid: unknown) => (pid ? input.name.get(pid) ?? 'a product' : 'all products')
  const goals = await input.renderGoals(null, { tag: g => ids.add('goal', { row: g.id, label: `the goal “${clip(g.title)}”`, marked: false }) })
  const reports = input.reports.map(r => `[${ids.add('report', { row: String(r.id), label: `${who(r.exec)}’s report on ${where(r.product_id)}`, seat: String(r.exec), marked: false })}] ${who(r.exec)} · ${where(r.product_id)}\n${JSON.stringify(r.report)}`)
  const tasks = input.tasks.map(t => `- [${ids.add('task', { row: String(t.id), label: `${who(t.exec)}’s task “${clip(String(t.task))}”`, seat: String(t.exec), directive: (t.directive_id as string | null) ?? null, marked: false })}] ${t.exec} · ${where(t.product_id)} · ${t.status}: ${t.task}${t.result_summary ? ` → ${t.result_summary}` : ''}`)
  const todos = input.todos.map(t => `- [${ids.add('todo', { row: String(t.id), label: `your to-do “${clip(String(t.task))}”`, marked: false })}] ${t.task}${t.due ? ` (due ${t.due})` : ''}`)
  if (!Object.keys(ids.map).length) return []
  const { data } = await generateObject({ agent: 'chief_of_staff', signal }, {
    system: `${CHARTER}\n\nYou are the founder's Chief of Staff. From the inputs below, and nothing else, pick at most three decisions only the founder can make today. Every decision must follow from one input line: give that line's id as its source. If no input calls for a decision, return none.`,
    prompt: `PRODUCTS: ${input.products.join(', ') || '(none yet)'}\n\nREPORTS:\n${reports.join('\n\n') || '- none'}\n\nTASKS IN THE LAST DAY:\n${tasks.join('\n') || '- none'}\n\n${goals || 'GOALS: - none'}\n\nTHE FOUNDER'S OWN TO-DOS:\n${todos.join('\n') || '- none'}`,
    schema: CleanDecisionsSchema,
    maxOutputTokens: 1500,
    purpose: 'brief:clean',
  })
  return keepClean(data.decisions, ids.map)
}

/** Only decisions whose source is a clean input in this call's own map; at most three. Pure. */
export function keepClean(decisions: Array<{ question: string; recommendation: string; exec: ExecKey; product: string | null; source: string | null }>, map: SourceMap): CleanDecision[] {
  return decisions.flatMap(d => {
    const ref = refFor(map, d.source, { cleanOnly: true })
    return ref && d.question?.trim() ? [{ question: d.question, recommendation: d.recommendation, exec: d.exec, product: d.product, source: ref }] : []
  }).slice(0, 3)
}

/**
 * A report is outside text when it is the Customer team's. One that read your notes folder is not
 * (review 6b round 2, the founder's decision: notes inform but must not steer): its words show,
 * with the light USED_NOTES label, and only the moves and hand-offs it made are marked 'notes'.
 * Pure.
 */
export function reportMarked(r: { exec?: unknown; used_notes?: unknown }): boolean {
  return r.exec === 'cx'
}

/** The light label on a report that read your notes folder. */
export const USED_NOTES = 'used your notes'

/** Why a marked task's words are left out, by its kind. Pure. */
export function markedWhy(kind: unknown): string {
  return kind === 'notes' ? 'informed by your notes folder' : kind === 'pasted' ? 'built from text you pasted' : 'built from a customer’s words'
}

/** Whether a customer's words, pasted text or work marked from your notes fed a brief: a marked task, a marked issue, or a cx report. */
export function briefFedByMarked(fed: { tasks: Array<{ tainted?: unknown }>; reports: Array<{ exec?: unknown; used_notes?: unknown }>; markedIssues: number }): boolean {
  return fed.tasks.some(t => t.tainted === true) || fed.reports.some(reportMarked) || fed.markedIssues > 0
}
