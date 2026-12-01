// The Checked panel (Slice 5a-2, D39): on every draft you can approve or send. First what the
// automatic checks found, then what the Checker said (or why it didn't read it), then who checked
// it. Plain words only. Its one button, Check again, shows only when the Checker couldn't read the
// draft after its tries (5a review). The view comes from lib/company/checker.ts checkView.
import { TRIED_OUT, type CheckView } from '@/lib/company/checker'
import { cn } from '@/lib/utils'
import { CheckAgain } from './check-again'

export function CheckedPanel({ view, why, draft, className }: { view: CheckView; why?: string | null; draft?: { kind: 'post' | 'outreach' | 'pitch' | 'customer'; id: string }; className?: string }) {
  const blocks = view.code.filter(i => i.severity === 'block')
  const flags = view.code.filter(i => i.severity === 'flag')
  const notes = view.checker
  const tone = view.state === 'passed' ? 'border-mk-line' : view.state === 'code_failed' ? 'border-mk-bad/50' : 'border-mk-warn/50'
  return (
    <section aria-label="Checked" data-check={view.state} className={cn('space-y-1 rounded-xl border bg-mk-bg px-3 py-2 text-sm text-mk-body', tone, className)}>
      <p>
        <span className="font-medium text-mk-text">Automatic checks:</span>{' '}
        {blocks.length + flags.length === 0 ? 'passed' : [...blocks, ...flags].map(i => i.what).join(' · ')}
      </p>
      {view.state === 'code_failed'
        ? <p className="text-mk-text">Fix what the automatic checks found first, then approve.</p>
        : view.state === 'not_checked'
          ? <p><span className="font-medium text-mk-text">Not checked yet:</span> {view.why === 'Not checked yet' ? 'the Checker hasn’t read it' : view.why}</p>
          : notes.some(i => i.severity === 'block')
            ? <p><span className="font-medium text-mk-text">Checker flagged:</span> {notes.filter(i => i.severity === 'block').map(i => i.what).join(' · ')}</p>
            : <p><span className="font-medium text-mk-text">Checker:</span> passed{notes.length ? ` · notes: ${notes.map(i => i.what).join(' · ')}` : ''}</p>}
      {view.state === 'not_checked' && view.why === TRIED_OUT && draft && <CheckAgain kind={draft.kind} id={draft.id} />}
      {view.label && <p className="text-mk-muted">{view.label}</p>}
      {why && view.state !== 'code_failed' && <p className="text-mk-muted">Approve it on its own: {why.charAt(0).toLowerCase()}{why.slice(1)}</p>}
    </section>
  )
}
