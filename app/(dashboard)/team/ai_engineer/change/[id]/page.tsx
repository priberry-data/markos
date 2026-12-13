import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ChangeActions } from '@/components/engineer/change-card'
import { changeCard, NOTE_LABEL, reviewLine, testsLine } from '@/lib/ui/code-change'
import { hrefFor } from '@/lib/ui/route-map'
import { windowsEngineerLabel } from '@/lib/ui/windows-label'

export const dynamic = 'force-dynamic'

// "See the change" (Slice 7b-2, D104): the files, the change as text (rendered by React, so
// escaped), the counts, Engineering's points, and the AI Engineer's note, marked. The change is
// read from the copy now, never from the database (D102). 7b-3: Open pull request while write
// access is connected for its product, with "Include its note"; no merge button.

const card = 'rounded-2xl border border-mk-line bg-mk-card px-5 py-4'
const linkCls = 'rounded font-medium text-mk-accent-soft underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent'

export default async function ChangePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const seen = await import('@/lib/engineer/actions').then(m => m.seeChange(id))
  if (!seen) notFound()
  const c = seen.change
  const { hasOutsideKey } = await import('@/lib/company/outside-keys')
  const view = changeCard(c, { canOpen: !!c.product_id && hasOutsideKey(c.product_id, 'github_write') })
  // 7b-4 (D100), review 7b-4 S11: every AI Engineer screen on Windows says how it runs there.
  const windowsLabel = windowsEngineerLabel()
  return (
    <main className="mx-auto max-w-4xl space-y-4 px-4 py-6">
      <p className="text-sm text-mk-muted"><Link href={hrefFor('team')} className={linkCls}>Team</Link> · <Link href="/team/ai_engineer" className={linkCls}>AI Engineer</Link></p>
      <h1 className="text-xl font-semibold text-mk-text">{view.title}</h1>
      {windowsLabel && <p data-windows-label className="text-sm text-mk-muted">{windowsLabel}</p>}
      <section className={card} aria-label="What you asked">
        <h2 className="font-medium text-mk-text">What you asked</h2>
        <p className="whitespace-pre-wrap text-mk-body">{c.founder_words}</p>
      </section>
      <section className={card} aria-label="Checks">
        <h2 className="font-medium text-mk-text">Checks</h2>
        <ul className="space-y-1 text-sm text-mk-body">
          <li>{testsLine(c.tests)}</li>
          <li>{reviewLine(c.review)}</li>
          {(c.review?.points ?? []).map((p, i) => <li key={i}>Engineering: {p}</li>)}
          {(c.flags?.look_closely ?? []).map((f, i) => <li key={`f${i}`}>Look closely: {f}</li>)}
          <li>Files: {(c.files ?? []).join(', ') || 'none'}</li>
        </ul>
      </section>
      {c.note && (
        <section className={card} aria-label={NOTE_LABEL}>
          <h2 className="font-medium text-mk-text">{NOTE_LABEL}</h2>
          <p className="whitespace-pre-wrap text-sm text-mk-body">{c.note}</p>
        </section>
      )}
      <section className={card} aria-label="The change">
        <h2 className="font-medium text-mk-text">The change</h2>
        {seen.patch !== null
          ? <pre className="max-h-[70vh] overflow-auto whitespace-pre text-xs text-mk-body">{seen.patch}</pre>
          : <p className="text-sm text-mk-body">{seen.why}</p>}
        {c.copy_path && <p className="mt-2 text-sm text-mk-muted">Its folder on this computer: {c.copy_path}</p>}
      </section>
      {view.lines.some(l => !/^(Files|Look closely):/.test(l)) && (
        <ul className="space-y-1 text-sm text-mk-body">{view.lines.filter(l => !/^(Files|Look closely):/.test(l)).map((l, i) => <li key={i}>{l}</li>)}</ul>
      )}
      {view.red.length > 0 && <ul role="alert" className="space-y-1 text-sm font-medium text-mk-bad">{view.red.map((l, i) => <li key={i}>{l}</li>)}</ul>}
      <ChangeActions changeId={c.id} source={c.source} buttons={view.buttons.filter(b => b !== 'see')} title={view.title} link={view.link} note={view.buttons.includes('open_pr') ? c.note : null}
        points={view.buttons.includes('open_pr') ? c.review?.points ?? [] : []} readIt={view.readIt} />
    </main>
  )
}
