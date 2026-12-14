'use client'

import { cls, send } from './styles'
import { BusyDot, useSave } from './save'
import type { CalendarView } from '@/lib/ui/settings-view'
import { CALENDAR_LINE } from '@/lib/ui/settings'
import { CalendarDownload } from '@/components/today/calendar-file'

// Settings → Calendar (Slice 7c-1, D106): where the combined calendar file is, a download of it,
// and the events you made from a card, each with Remove. No feed and no AI call.
export function CalendarSettings({ c, tz }: { c: CalendarView; tz?: string }) {
  const { busy, run } = useSave()
  const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', ...(tz ? { timeZone: tz } : {}) })
  return (
    <div className="space-y-3">
      <p className="text-mk-body">{CALENDAR_LINE}</p>
      <p><code className={`${cls.code} break-all`} data-calendar-file>{c.file}</code></p>
      <p className="flex flex-wrap items-center gap-3">
        <CalendarDownload href="/api/calendar/file?event=all" className={cls.secondary}>Download the calendar file</CalendarDownload>
        <span className={cls.note}>{c.dates === 0 ? 'No dates in it yet.' : `${c.dates} date${c.dates === 1 ? '' : 's'} in it now.`}</span>
      </p>
      {c.typed.length > 0 && (
        <ul className={cls.list} aria-label="Events you made">
          {c.typed.map(e => (
            <li key={e.id} className={cls.row}>
              <span className="min-w-0 text-mk-text">{e.title} <span className="text-sm text-mk-muted">· {when(e.startsAt)} · {e.minutes} min</span></span>
              <button type="button" className={cls.secondary} disabled={busy !== null}
                onClick={() => run(`cal-${e.id}`, () => send('/api/calendar/events', 'DELETE', { id: e.id }), 'Removed from the calendar file')}>
                <BusyDot on={busy === `cal-${e.id}`} />Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
