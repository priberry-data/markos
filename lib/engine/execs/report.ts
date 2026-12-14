import { db } from '@/lib/db'
import { canReadFiles, generateObject, type CallContext } from '@/lib/company/llm'
import { ExecReportSchema, ExecReportSmallSchema, type ExecKey, type ExecReport } from '../schemas'
import { answersSimply, fromSmallReport } from '@/lib/company/ai-test'
import { applyModelSettings, citationOk, lastReport, recentWork, workContext } from './context'
import { execFacts } from './exec-facts'
import { notesDigestFor } from './notes-digest'
import { repoDigestBlock } from './repo-digest'
import { EXECS, systemFor } from './roster'
import { NOTES_TAINT, queueHandoffs, queueOwnMoves } from './tasks'
import { recordNote } from '@/lib/company/events'
import { appendFindings, memoryFor } from '@/lib/company/memory'
import { analyse, renderAnalytics } from './analytics'
import { readPathsSafe } from '@/lib/company/read-paths'
import { nowIso, nowMs } from '@/lib/utils/clock'

// One exec writes its report: per product, or once for the portfolio.
//
// The model gets FACTS gathered by code, may read the repo when its role
// allows, and must return the fixed report shape. Afterwards code — not the
// model — removes any number without a basis and any citation that isn't a
// real retrieved page or a file the exec could read.

const DAY = 86400_000
export async function writeReport(args: {
  exec: ExecKey
  productId: string | null
  nightId: string | null
  signal?: AbortSignal
  budgetUsd?: number
  runId?: string | null
}): Promise<{ id: string; report: ExecReport }> {
  const { exec, productId, nightId } = args
  await applyModelSettings()
  const previous = await lastReport(exec, productId)
  const since = previous?.at ?? new Date(nowMs() - 7 * DAY)
  // A report that reads files gets no web-sourced sections in its brief.
  const ctx = await workContext(productId, { brief: EXECS[exec].repo ? 'files' : 'full' })
  const readPaths = EXECS[exec].repo ? (exec === 'platform' ? [process.cwd()] : ctx.readPaths) : []
  // Claude Code opens the files itself; any other AI gets a digest MarkOS reads.
  const readFiles = canReadFiles(exec) && (await readPathsSafe(readPaths)) === 'paths'
  const [facts, work, analytics, digest, notesRead] = await Promise.all([
    execFacts(exec, productId, since, readPaths), recentWork(exec, productId, since), analyse(productId),
    readFiles ? '' : repoDigestBlock(readPaths),
    // Your notes folder (6b-4): never with a call that opens files (a role with no folder to read
    // opens none, so it gets them).
    readFiles && readPaths.length ? null : notesDigestFor(exec, productId),
  ])
  const notes = notesRead?.text ?? ''
  // What this seat remembers (7c-4, D109): as for notes, never with a call that opens files.
  const memory = readFiles && readPaths.length ? undefined : await memoryFor(exec)

  const call: CallContext = { agent: exec, productId, signal: args.signal, runId: args.runId ?? null, budgetUsd: args.budgetUsd }
  // Small-model mode (Slice 4a-3, D25): headline, summary and findings; code fills the rest.
  const small = answersSimply(exec)
  const reportPrompt = `Write today's report${productId ? '' : ' for the whole portfolio'}.

${ctx.text}

## ANALYTICS (counted by code — run your daily routine on this)
${renderAnalytics(analytics)}

## FACTS (gathered by code just now — the only numbers you may state)
Reporting period: since ${since.toISOString().slice(0, 16).replace('T', ' ')}
${facts}

## YOUR WORK SINCE THE LAST REPORT
${work}

## YOUR LAST HEADLINE
${previous?.headline || '(this is your first report)'}
${readPaths.length ? (readFiles ? `\nYou may read files under: ${readPaths.join(', ')}. Read only what you need.` : `\n${digest}`) : ''}
Run your skill's daily routine. Analyse first (insights, each with its evidence), then decide: what should the company do next in your area? Use your decision rules and pick from your plays where they fit the evidence.
Moves you can do yourself right now (research, drafts, analysis, plans) are mode "doing_it" with the exact task — the team will do them tonight. Anything public, costly or hard to undo is "needs_your_ok". Don't wait to be asked.
If nothing happened, say that in one line rather than padding.`
  const data = small
    ? fromSmallReport((await generateObject(call, { system: systemFor(exec), prompt: `${reportPrompt}\n\nAnswer with headline, summary and up to 5 findings only.`, schema: ExecReportSmallSchema, purpose: 'report', memory, readPaths: readFiles ? readPaths : [], notes })).data)
    : (await generateObject(call, { system: systemFor(exec), prompt: reportPrompt, schema: ExecReportSchema, purpose: 'report', memory, readPaths: readFiles ? readPaths : [], notes })).data

  const report = sanitizeReport(data, ctx.known, readPaths, notesRead?.files ?? [])
  const { data: row, error } = await db().from('exec_reports')
    // used_notes: a report that read your notes carries a light label (review 6b round 2); its
    // words show, and only the work it makes (hand-offs, moves) is marked 'notes'.
    // read_files: it read the product's repo (Claude Code, or MarkOS's digest), so its insights are
    // marked for what the team remembers (fix round 1, review S1).
    .insert({ night_id: nightId, exec, product_id: productId, report, used_notes: !!notes, read_files: readPaths.length > 0 && (readFiles || !!digest) })
    .select('id').single()
  if (error) throw new Error(`Could not save the ${EXECS[exec].title} report: ${error.message}`)
  await recordNote({ seat: exec, about: 'report', nightId, text: report.headline })
  // Up to 3 of its insights wait for your Apply (7c-4, D109); never from a report that read your
  // notes or from the Customer team. Never fails the report.
  await appendFindings({ kind: 'report', id: row.id as string }).catch(e => console.error('[markos] could not keep the findings:', (e as Error).message))
  // Its hand-offs and its own moves are marked work when it read your notes.
  const marked = notes ? NOTES_TAINT : null
  await queueHandoffs(report.handoffs, { from: exec, productId, nightId, marked })
  await queueOwnMoves(exec, report.moves, { productId, nightId, marked })
  if (productId && report.issues.length) {
    const { error: issueError } = await db().from('issues').upsert(report.issues.map(i => ({
      product_id: productId, title: i.title, severity: i.severity, evidence: i.evidence, area: i.area,
      origin: exec, status: 'open', updated_at: nowIso(),
      // The Customer team's issues come from customers' words: marked, like the paste's own.
      // Other teams leave the mark as it is (an issue a customer raised stays marked).
      ...(exec === 'cx' ? { tainted: true } : {}),
    })), { onConflict: 'product_id,title' })
    if (issueError) throw new Error(`Could not save issues: ${issueError.message}`)
  }
  return { id: row.id as string, report }
}

/** Numbers need a basis; citations must be real. Enforced here, not trusted to the model. */
export function sanitizeReport(report: ExecReport, known: Parameters<typeof citationOk>[1], readPaths: string[], notes: Parameters<typeof citationOk>[3] = []): ExecReport {
  return {
    ...report,
    metrics: report.metrics.map(m => (m.value !== null && !m.basis ? { ...m, value: null } : m)),
    // A risk may cite a note by its id (review 6b): kept only when it names a file of this digest.
    risks: report.risks.map(r => (r.source && !citationOk(r.source, known, readPaths, notes) ? { ...r, source: null } : r)),
    decisions_needed: report.decisions_needed.slice(0, 5),
    handoffs: report.handoffs.slice(0, 3),
    insights: report.insights.slice(0, 4),
    issues: (report.issues ?? []).slice(0, 10),
    // "doing_it" without a task can't be done: it becomes a request for input.
    moves: report.moves.slice(0, 3).map(m => (m.mode === 'doing_it' && !m.task?.trim() ? { ...m, mode: 'needs_your_input' as const } : m)),
  }
}
