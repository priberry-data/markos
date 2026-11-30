import Link from 'next/link'
import { NightControls } from '@/components/execs/brief-client'
import { settingsHref } from '@/lib/ui/settings'
import type { StatusLine as Line } from '@/lib/ui/today'

// One line under the greeting: how last night went and when the next one starts, with the
// one control that fits: Run now, Stop, or (when the night isn't scheduled) Run now and Settings.
export function StatusLine({ line }: { line: Line }) {
  const working = line.action === 'stop'
  return (
    <p data-surface="status-line" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-mk-body">
      {working && <span aria-hidden="true" className="h-2 w-2 rounded-full bg-mk-ok mk-breathe" />}
      {line.parts.map((p, i) => (
        // While a shift runs, the step's name can be long: it wraps instead of pushing the page sideways.
        <span key={i} className={working ? 'min-w-0 [overflow-wrap:anywhere]' : 'whitespace-nowrap'}>{i > 0 && <span aria-hidden="true" className="mr-2 text-mk-muted">·</span>}{p}</span>
      ))}
      {line.action && <span aria-hidden="true" className="text-mk-muted">·</span>}
      {line.action && <NightControls running={working} />}
      {line.action === 'settings' && (
        <>
          <span aria-hidden="true" className="text-mk-muted">·</span>
          <Link href={settingsHref('night-shift')} className="rounded font-medium text-mk-accent-soft underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent">Settings</Link>
        </>
      )}
    </p>
  )
}
