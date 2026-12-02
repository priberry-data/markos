import { FillAskBar } from '@/components/shell/ask-follow-up'
import { StatusWordChip } from '@/components/shell/status-word'
import { TaskRow, type TaskView } from '@/components/shell/task-row'
import { ClarifyActions, GapActions, GapDraft, QuestionActions } from '@/components/today/actions'
import { sentPriceText } from '@/lib/company/price-text'
import { decisionKey } from '@/lib/engine/execs/inbox'
import type { TaskResult } from '@/lib/engine/schemas'
import { askedAt, canRepeat, eventTime, isPastedWork, resendFill, type Thread, type ThreadAsk } from '@/lib/ui/asks'
import { RepeatThis } from './repeat-this'
import { WaitingLine } from './waiting-line'
import { seatName } from '@/lib/ui/seats'

// One thread, read top to bottom like a chat: each ask you sent in it (with the call band the
// Ask bar showed), how your Chief of Staff read it, every part with its seat, status word and
// what came back, the one question it needs, and the line that sums it up. You are the reader,
// so your own words and results show in full; work built from outside text says so.

/** Said on work built from text you pasted. */
export const PASTED_WORK = 'Built from text you pasted, so it ran without your files, the web or private numbers. Rewrite it in your words to give the team those.'
/** Said on a result built from a customer's words. */
export const FROM_A_CUSTOMER = 'From a customer'
/** Said on work that read your notes folder, or was made by work that did (review 6b round 2). */
export const INFORMED_BY_NOTES = 'Informed by your notes folder'
/** Results show at most this many words; the rest is one click away (the task's full result). */
export const RESULT_WORDS = 150

const button = 'inline-flex items-center rounded-lg border border-mk-control-line bg-mk-card px-3 py-1.5 text-sm text-mk-text hover:bg-mk-line/60 focus-visible:outline-2 focus-visible:outline-mk-accent'
/** "Repeat · Mon 14 Dec": a run of one of your repeats (lib/company/routines.ts runWords). */
const repeatWords = (at: string) => `Repeat · ${new Date(at).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}`
const short = (s: string | null, n = RESULT_WORDS) => {
  if (!s) return s
  const w = s.split(/\s+/).filter(Boolean)
  return w.length > n ? `${w.slice(0, n).join(' ')}…` : s
}

export function ThreadView({ thread, products }: { thread: Thread; products: Map<string, string> }) {
  const last = thread.asks[thread.asks.length - 1]
  return (
    <div className="space-y-6">
      <ol className="space-y-6" aria-label="This conversation">
        {thread.asks.map(a => <li key={a.id}><AskTurn a={a} products={products} /></li>)}
      </ol>
      {last && (
        <section aria-label="Reply" className="flex flex-wrap items-center gap-2">
          <FillAskBar threadId={thread.root} exec={thread.seat && seatName(thread.seat) ? thread.seat : null} className={button}>
            Reply{thread.seat && seatName(thread.seat) ? ` to ${seatName(thread.seat)}` : ''} in this thread
          </FillAskBar>
        </section>
      )}
    </div>
  )
}

function AskTurn({ a, products }: { a: ThreadAsk; products: Map<string, string> }) {
  const view = (t: ThreadAsk['tasks'][number]): TaskView => ({
    id: t.id, exec: t.exec, product: t.product_id ? products.get(t.product_id) ?? null : null,
    task: t.task, status: t.status, origin: t.origin, result_summary: short(t.result_summary),
    deliverable: (t.result as TaskResult | null)?.deliverable ?? null, error_message: t.error_message,
  })
  const price = sentPriceText(a.price)
  const to = seatName(a.target_exec)
  return (
    <article aria-label="An ask" className="space-y-3">
      <div className="space-y-2 rounded-2xl border border-mk-line bg-mk-card p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <p className="min-w-0 flex-1 whitespace-pre-wrap font-medium text-mk-text [overflow-wrap:anywhere]">{a.text}</p>
          <StatusWordChip word={a.state.word} />
        </div>
        <p className="text-sm text-mk-muted">{a.origin === 'routine' ? `${repeatWords(a.created_at)}${to ? ` · ${to}` : ''}` : `You asked${to ? ` ${to}` : ''} · ${askedAt(a.created_at)}${price ? ` · ${price}` : ''}`}</p>
        {a.tainted && (
          <p className="text-sm text-mk-body">{isPastedWork(a) ? PASTED_WORK : `${FROM_A_CUSTOMER}: it ran without your files, the web or private numbers.`}</p>
        )}
      </div>

      {a.understanding && <p className="px-1 text-sm text-mk-body"><span className="font-medium text-mk-text">Your Chief of Staff:</span> {a.understanding}</p>}

      {a.answer && (
        <section className="rounded-2xl border border-mk-line bg-mk-card p-5">
          <h3 className="font-semibold text-mk-text">From MarkOS’s records</h3>
          <p className="mt-1 whitespace-pre-wrap text-mk-body">{a.answer}</p>
        </section>
      )}

      {a.decisions.map(d => (
        <section key={d.id} className="space-y-3 rounded-2xl border border-mk-accent/40 bg-mk-card p-5">
          <h3 className="font-semibold text-mk-text">{d.kind === 'clarify' ? 'One question first' : d.kind === 'gap' ? 'Only you can do this' : d.options.length ? 'A decision for you' : 'Left open'}</h3>
          <p className="text-mk-body">{d.question}</p>
          {d.kind === 'gap' && d.why && !d.tainted && <p className="text-sm text-mk-body">{d.why}</p>}
          {d.kind === 'clarify'
            ? <ClarifyActions itemKey={decisionKey(d.id)} directiveId={a.id} title={d.question} options={d.options} tainted={d.tainted} />
            : d.kind === 'gap'
              ? <GapActions itemKey={decisionKey(d.id)} title={d.question} options={d.options} optionKeys={d.optionKeys} fix={d.fix} directiveId={a.id} tainted={d.tainted} />
              : <QuestionActions itemKey={decisionKey(d.id)} exec={a.tasks[0]?.exec ?? a.target_exec} title={d.question} directiveId={a.id} tainted={d.tainted} options={d.options} recommended={d.recommendation ?? null} />}
        </section>
      ))}

      {a.gaps.filter(g => g.draft).map(g => (
        <section key={g.id} className="space-y-3 rounded-2xl border border-mk-line bg-mk-card p-5">
          <h3 className="font-semibold text-mk-text">A draft for you</h3>
          <p className="text-sm text-mk-muted">Your Chief of Staff prepared this. Nothing was filed or sent.</p>
          <GapDraft draft={g.draft!} />
        </section>
      ))}

      {a.status === 'needs_clarity' && !a.decisions.some(d => d.kind === 'clarify') && a.clarify && (
        <section className="space-y-3 rounded-2xl border border-mk-accent/40 bg-mk-card p-5">
          <h3 className="font-semibold text-mk-text">One question first</h3>
          <p className="text-mk-body">{a.clarify}</p>
          <FillAskBar answers={a.id} className={button}>Answer in the Ask bar</FillAskBar>
        </section>
      )}

      {a.state.reason && a.state.word !== 'Needs you' && (
        <p className="px-1 text-sm text-mk-body">{a.state.reason}</p>
      )}

      {a.tasks.length > 0 && (
        <div className="space-y-2">
          {a.tasks.map(t => (
            <div key={t.id} className="space-y-1">
              <TaskRow t={view(t)} />
              {t.tainted && t.taint_kind !== 'pasted' && t.taint_kind !== 'notes' && <p className="px-1 text-xs text-mk-muted">{FROM_A_CUSTOMER}</p>}
              {(t.taint_kind === 'notes' || (!t.tainted && t.used_notes)) && <p className="px-1 text-xs text-mk-muted">{INFORMED_BY_NOTES}</p>}
              {t.outcome && <p className="whitespace-pre-wrap px-1 text-sm text-mk-body">{t.outcome}</p>}
            </div>
          ))}
        </div>
      )}
      {a.tasks.length === 0 && a.status === 'routing' && <p className="px-1 text-sm text-mk-muted">Your Chief of Staff is deciding who takes it.</p>}
      {(a.status === 'routing' || a.tasks.some(t => t.status === 'queued')) && (
        <WaitingLine keys={[`directive:${a.id}`, ...a.tasks.filter(t => t.status === 'queued').map(t => `task:${t.id}`)]} />
      )}

      {a.outcome && <p className="whitespace-pre-wrap rounded-xl bg-mk-line/40 px-4 py-3 text-sm text-mk-text">{a.outcome}</p>}

      {a.events && a.events.length > 0 && (
        <details className="rounded-xl border border-mk-line bg-mk-card px-4 py-3" data-surface="ask-what-happened">
          <summary className="cursor-pointer text-sm font-medium text-mk-text">What happened <span className="font-normal text-mk-muted">· {a.events.length} step{a.events.length === 1 ? '' : 's'}</span></summary>
          <ol className="mt-3 space-y-1.5">
            {a.events.map((e, i) => (
              <li key={i} className="flex gap-3 text-sm">
                <time dateTime={e.at} className="w-16 shrink-0 tabular-nums text-mk-muted">{eventTime(e.at)}</time>
                <span className="min-w-0 text-mk-body">{e.text}</span>
              </li>
            ))}
          </ol>
        </details>
      )}

      {a.repeat && <p className="px-1 text-sm text-mk-muted">Repeats: {a.repeat.words}. Change it in Settings, Repeats.</p>}
      {canRepeat(a) && <RepeatThis directiveId={a.id} className={button} />}

      {a.state.word === "Couldn't do it" && (
        <FillAskBar {...resendFill(a, a.target_exec && seatName(a.target_exec) ? a.target_exec : null)} className={button}>Send it again</FillAskBar>
      )}
    </article>
  )
}
