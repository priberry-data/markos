import Link from 'next/link'
import { notFound } from 'next/navigation'
import { db } from '@/lib/db'
import { AutoRefresh } from '@/components/execs/brief-client'
import { TaskRow, type TaskView } from '@/components/shell/task-row'
import { FillAskBar } from '@/components/shell/ask-follow-up'
import { StatusWordChip } from '@/components/shell/status-word'
import { EXEC_LABELS } from '@/lib/engine/execs/people'
import { askedAt, getAsk } from '@/lib/ui/asks'
import { seatName } from '@/lib/ui/seats'
import { hrefFor } from '@/lib/ui/route-map'
import type { TaskResult } from '@/lib/engine/schemas'

export const dynamic = 'force-dynamic'

const button = 'inline-flex items-center rounded-lg border border-mk-control-line bg-mk-card px-3 py-1.5 text-sm text-mk-text hover:bg-mk-line/60 focus-visible:outline-2 focus-visible:outline-mk-accent'

// One ask: what you said, who took it, how far it got and what came back.
export default async function AskPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const ask = await getAsk(id)
  if (!ask) notFound()

  const { data: products } = await db().from('products').select('id, name')
  const name = new Map((products ?? []).map(p => [p.id as string, p.name as string]))
  const view = (t: (typeof ask.tasks)[number]): TaskView => ({
    id: t.id, exec: t.exec, product: t.product_id ? name.get(t.product_id) ?? null : null,
    task: t.task, status: t.status, origin: t.origin, result_summary: t.result_summary,
    deliverable: (t.result as TaskResult | null)?.deliverable ?? null, error_message: t.error_message,
  })
  // Seats you can follow up with: whoever got the work, else whoever you wrote to.
  const seats = [...new Set([...ask.tasks.map(t => t.exec), ask.target_exec].filter((s): s is string => !!s && s in EXEC_LABELS && !!seatName(s)))]

  return (
    <div className="mx-auto max-w-3xl space-y-6 px-4 py-8 md:px-8">
      <AutoRefresh active={ask.state.word === 'Working'} every={5000} />
      <Link href={hrefFor('asks')} className="text-sm text-mk-accent-soft hover:underline">← All asks</Link>

      <section aria-labelledby="ask-heading" className="space-y-3 rounded-2xl border border-mk-line bg-mk-card p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h1 id="ask-heading" className="min-w-0 flex-1 whitespace-pre-wrap text-lg font-medium text-mk-text [overflow-wrap:anywhere]">{ask.text}</h1>
          <StatusWordChip word={ask.state.word} />
        </div>
        <p className="text-sm text-mk-muted">
          You asked{seatName(ask.target_exec) ? ` ${seatName(ask.target_exec)}` : ''} · {askedAt(ask.created_at)}
        </p>
      </section>

      {ask.state.word === 'Needs you' && ask.clarify && (
        <section className="space-y-3 rounded-2xl border border-mk-accent/40 bg-mk-card p-5">
          <h2 className="font-semibold text-mk-text">One question first</h2>
          <p className="text-mk-body">{ask.clarify}</p>
          <FillAskBar answers={ask.id} className={button}>Answer in the Ask bar</FillAskBar>
        </section>
      )}

      {ask.state.word === "Couldn't do it" && ask.state.reason && (
        <section className="rounded-2xl border border-mk-bad/40 bg-mk-card p-5">
          <h2 className="font-semibold text-mk-text">Why it stopped</h2>
          <p className="mt-1 text-mk-body">{ask.state.reason}</p>
          <FillAskBar text={ask.text} exec={ask.target_exec && seatName(ask.target_exec) ? ask.target_exec : null} className={`${button} mt-3`}>Send it again</FillAskBar>
        </section>
      )}

      <section aria-labelledby="work-heading" className="space-y-3">
        <h2 id="work-heading" className="font-semibold text-mk-text">
          {ask.tasks.length === 0
            ? ask.status === 'routing' ? 'Your Chief of Staff is deciding who takes it' : 'No work came of it'
            : `What the team is doing (${ask.tasks.length})`}
        </h2>
        {ask.tasks.length > 0 && <div className="space-y-2">{ask.tasks.map(t => <TaskRow key={t.id} t={view(t)} />)}</div>}
      </section>

      {seats.length > 0 && (
        <section aria-labelledby="follow-heading" className="space-y-2">
          <h2 id="follow-heading" className="font-semibold text-mk-text">Follow up</h2>
          <div className="flex flex-wrap gap-2">
            {seats.map(s => <FillAskBar key={s} exec={s} className={button}>Follow up with {seatName(s)}</FillAskBar>)}
          </div>
        </section>
      )}
    </div>
  )
}
