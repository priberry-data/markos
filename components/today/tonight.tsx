import type { TonightView } from '@/lib/ui/today'

// Tonight's plan under the status line (Slice 4a-7): one line, and the plan when opened. Part of
// the status line surface, so it adds nothing to week one.
export function Tonight({ view }: { view: TonightView | null | undefined }) {
  if (!view) return null
  return (
    <details data-surface="status-line" className="text-sm text-mk-muted">
      <summary className="cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent">{view.line}</summary>
      <ol className="mt-2 list-decimal space-y-1 pl-5">
        {view.steps.map((s, i) => <li key={i}>{s}</li>)}
      </ol>
      {view.moved.length > 0 && <p className="mt-2">Moved to tomorrow night: {view.moved.join(', ')}</p>}
      {(view.skipped?.length ?? 0) > 0 && <p className="mt-2">No room tonight, so this run is skipped (they repeat as usual): {view.skipped!.join(', ')}</p>}
    </details>
  )
}
